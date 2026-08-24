import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { ProService } from './pro.service';
import { ProfileStore } from './profile-store.service';

/**
 * Wraps cordova-plugin-purchase for native IAP (Apple / Google).
 *
 * Import CdvPurchase at runtime only — it is injected by Capacitor at build time.
 * In browser dev mode the store will not be available; the service gracefully degrades.
 */

// CdvPurchase is a global injected by cordova-plugin-purchase at native build time.
// We declare it loosely here so the app compiles in browser dev mode without the plugin installed.
declare const CdvPurchase: any;

export interface IAPProduct {
  id: string;
  title: string;
  description: string;
  price: string | null;    // Localized price string from native store, null if metadata unavailable
  priceMicros: number | null;
  currency: string | null;
  type: 'subscription' | 'non-consumable' | 'consumable';
}

// Pricing — lifetime ships at a "Founders price" for the launch window
// (forward-looking framing only: "price rises after launch"). There is NO
// crossed-out reference price anywhere — a synthetic "was" price that was
// never actually charged is a fictitious-former-price violation (EU Omnibus /
// FTC) and rejectable in App Review. After the window closes, raise the
// ASC + Play tier and flip `launchOfferActive` in upgrade-modal.ts. The live
// price is read from the native store via `pricing?.price`.
// Note: the original `stepovr_pro_lifetime` SKU was deleted in ASC and Play
// during the launch-pricing reset. Apple/Google product IDs are permanent
// at the team/account level even after deletion, so the launch product
// ships under a v2 suffix. Do NOT rename this back — the v1 ID can never
// be reused for this team.
const PRODUCT_LIFETIME = 'stepovr_pro_lifetime_v2';

// Monetization v2 Phase 7: Pro subscriptions (backend-validated ids — kept on
// the original SKUs, which were never re-usable anyway) + consumable Points
// packs (amounts are server-authoritative in POINTS_PACKS on the backend).
// Monetization v3 ladder ($0.99–$19.99, replaced the v2 SKUs pre-store-setup):
// 100 / 210 (+5%) / 550 (+10%) / 1200 (+20%) / 2800 (+40%).
// `_v2`: the original monthly ID was created (and deleted) in ASC in the
// past — Apple subscription product IDs are burned at the team level forever,
// same story as the lifetime SKU. Google uses the same id for cross-platform
// consistency.
export const PRODUCT_PRO_MONTHLY = 'stepovr_pro_monthly_v2';
export const PRODUCT_PRO_YEARLY = 'stepovr_pro_yearly';
export const POINTS_PACK_PRODUCTS = [
  'stepovr_points_100',
  'stepovr_points_210',
  'stepovr_points_550',
  'stepovr_points_1200',
  'stepovr_points_2800',
] as const;

// Set of IAP product IDs we actually validate server-side. Anything outside
// this set (Apple's bundle-level "application" receipt, unregistered SKUs)
// must be ignored — those transactions arrive on every app open and the
// backend correctly rejects them as productId mismatches, spamming 400s.
const KNOWN_IAP_PRODUCTS: ReadonlySet<string> = new Set([
  PRODUCT_LIFETIME,
  PRODUCT_PRO_MONTHLY,
  PRODUCT_PRO_YEARLY,
  ...POINTS_PACK_PRODUCTS,
]);

@Injectable({ providedIn: 'root' })
export class IapService {
  private http = inject(HttpClient);
  private pro = inject(ProService);
  private profileStore = inject(ProfileStore);
  private base = `${environment.apiUrl}/api/subscription`;

  readonly products = signal<IAPProduct[]>([]);
  readonly purchasing = signal(false);
  readonly initialized = signal(false);
  /**
   * Stepover Points credited by the most recent Pro activation, as reported
   * by the backend (`welcome_points` on /validate-receipt — 0 on restores and
   * re-validations, which never re-grant). Display only: the upgrade sheet's
   * success state reads it; the balance itself comes from ProfileStore.
   */
  readonly lastWelcomePoints = signal(0);

  private store: any = null;

  // Deferred promises keyed by productId so `purchase()` can wait for
  // receipt validation to complete (it runs in an event-listener callback
  // that is NOT awaited by `store.order()`). Holding the timeout id lets us
  // cancel it on the success/cancel path so we don't leak closures for 60s.
  // `correlationId` threads through every funnel event for this attempt and
  // is also sent to backend on /validate-receipt for cross-tier joins.
  // `startedAt` lets the backend_recorded event report latency_ms.
  private pendingApproval = new Map<
    string,
    {
      resolve: () => void;
      reject: (e: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
      correlationId: string;
      startedAt: number;
    }
  >();

  // Auth header is attached by `auth-token.interceptor` for every request to
  // `environment.apiUrl` — never build one manually here.

  /**
   * Register products and set up purchase listeners.
   * Call once at app startup (e.g. in APP_INITIALIZER or root component).
   */
  async initialize(): Promise<void> {
    if (this.initialized()) return;

    // CdvPurchase is a global added by the plugin
    if (typeof CdvPurchase === 'undefined') {
      console.warn('IapService: cordova-plugin-purchase not available (browser mode)');
      // Short-circuit future calls so the warning fires exactly once per session,
      // not every time upgrade-modal reopens. Callers should check `products()`
      // (or `store`) for actual IAP availability — `initialized()` only gates bootstrap.
      this.initialized.set(true);
      return;
    }

    const store = CdvPurchase.store;
    this.store = store;

    // Determine platform
    const platform =
      store.defaultPlatform() === CdvPurchase.Platform.APPLE_APPSTORE
        ? CdvPurchase.Platform.APPLE_APPSTORE
        : CdvPurchase.Platform.GOOGLE_PLAY;

    // Register the full v2 catalog: lifetime (anchor), Pro subs, Points packs.
    store.register([
      {
        id: PRODUCT_LIFETIME,
        type: CdvPurchase.ProductType.NON_CONSUMABLE,
        platform,
      },
      {
        id: PRODUCT_PRO_MONTHLY,
        type: CdvPurchase.ProductType.PAID_SUBSCRIPTION,
        platform,
      },
      {
        id: PRODUCT_PRO_YEARLY,
        type: CdvPurchase.ProductType.PAID_SUBSCRIPTION,
        platform,
      },
      ...POINTS_PACK_PRODUCTS.map((id) => ({
        id,
        type: CdvPurchase.ProductType.CONSUMABLE,
        platform,
      })),
    ]);

    // Listen for approved transactions — validate receipt on backend
    store.when()
      .approved((transaction: any) => this.onApproved(transaction))
      .finished((transaction: any) => this.onFinished(transaction))
      .verified((receipt: any) => receipt.finish());

    // Initialize the store
    await store.initialize([platform]);

    // Map registered products to our IAPProduct interface
    this.refreshProducts();
    this.initialized.set(true);
  }

  /** Returns the current product list (call after initialize). */
  getProducts(): IAPProduct[] {
    return this.products();
  }

  /** Trigger native lifetime purchase. */
  async purchaseLifetime(): Promise<void> {
    await this.purchase(PRODUCT_LIFETIME);
  }

  /** Trigger a Pro subscription purchase (monthly or yearly SKU). */
  async purchaseSubscription(productId: string): Promise<void> {
    if (productId !== PRODUCT_PRO_MONTHLY && productId !== PRODUCT_PRO_YEARLY) {
      throw new Error(`Unknown subscription product: ${productId}`);
    }
    await this.purchase(productId);
  }

  /**
   * Trigger a consumable Points-pack purchase. The credit is applied by the
   * backend (record_iap_consumption → ledger) during onApproved's
   * validate-receipt call; the store transaction is finished only AFTER that
   * succeeds, so a failed credit is retried by the store and never lost.
   */
  async purchasePointsPack(productId: string): Promise<void> {
    if (!(POINTS_PACK_PRODUCTS as readonly string[]).includes(productId)) {
      throw new Error(`Unknown points pack: ${productId}`);
    }
    await this.purchase(productId);
  }

  /** Restore previous purchases (required by Apple guidelines). */
  async restore(): Promise<void> {
    if (!this.store) return;
    this.purchasing.set(true);
    try {
      await this.store.restorePurchases();
    } finally {
      this.purchasing.set(false);
    }
  }

  // ------------------------------------------------------------------
  // Private helpers
  // ------------------------------------------------------------------

  /**
   * Emit a named IAP funnel event. Phase 5 observability: stable event names
   * (`iap.attempt_started`, `iap.store_returned`, `iap.backend_recorded`,
   * `iap.entitlement_granted`) plus a per-attempt `correlation_id`. Payload
   * MUST NEVER include raw receipts, purchase tokens, or signed JWS bodies —
   * the redaction pattern used at onApproved's debug log applies here too.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  logIapEvent(name: string, payload: Record<string, any>): void {
    // console.info both in dev and prod: these are observability events, not
    // diagnostics. Production reads them via attached log shippers. Callers
    // are responsible for never passing raw receipt/token strings.
    console.info('[iap.event]', name, payload);
  }

  private generateCorrelationId(): string {
    // crypto.randomUUID is available in modern browsers / Capacitor WebViews.
    // Fall back to a timestamp+random hex when not available (e.g. older
    // browser dev mode).
    const cryptoApi = (globalThis as any).crypto;
    if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }

  private currentCorrelationId(productId: string): string | null {
    return this.pendingApproval.get(productId)?.correlationId ?? null;
  }

  private async purchase(productId: string): Promise<void> {
    if (!this.store) {
      console.error('IapService: store not initialized');
      return;
    }

    const offer = this.store.get(productId)?.getOffer();
    if (!offer) {
      console.error(`IapService: no offer found for ${productId}`);
      return;
    }

    // Re-entrancy guard: if a purchase for this product is already in flight,
    // refuse to start a second one. The UI gates this via the `purchasing`
    // signal, but we don't want correctness depending on the UI alone.
    if (this.pendingApproval.has(productId)) {
      console.warn(`IapService: purchase for ${productId} already in flight`);
      return;
    }

    const platform =
      typeof CdvPurchase !== 'undefined' &&
      this.store.defaultPlatform &&
      this.store.defaultPlatform() === CdvPurchase.Platform.APPLE_APPSTORE
        ? 'ios'
        : 'android';
    const correlationId = this.generateCorrelationId();

    // Funnel event 1/4: attempt started. Fires before store.order() so we
    // capture user intent even when the store throws synchronously.
    this.logIapEvent('iap.attempt_started', {
      product_id: productId,
      platform,
      correlation_id: correlationId,
      ts: Date.now(),
    });

    this.purchasing.set(true);

    const startedAt = Date.now();
    const approval = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingApproval.delete(productId)) {
          reject(new Error('Receipt validation timed out'));
        }
      }, 60_000);
      this.pendingApproval.set(productId, {
        resolve,
        reject,
        timer,
        correlationId,
        startedAt,
      });
    });

    const clearPending = () => {
      const pending = this.pendingApproval.get(productId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingApproval.delete(productId);
      }
    };

    try {
      // store.order() in cordova-plugin-purchase v13 RESOLVES with an IError
      // on failure — INCLUDING user cancellation — instead of rejecting
      // (store.js:3615 `callResolve(appStoreError(PAYMENT_CANCELLED, …))`,
      // returned verbatim by store.js:2107). So we MUST inspect the resolved
      // value: relying on `catch` alone lets a cancel fall through to
      // `await approval`, which then hangs until the 60s timeout and surfaces
      // to the user as a bogus "Purchase failed" with the button stuck on
      // "Processing…". The inner try/catch also folds in the rare platform or
      // path that genuinely throws, so both shapes land in `orderError`.
      let orderError: any;
      try {
        orderError = await this.store.order(offer);
      } catch (thrown) {
        orderError = thrown;
      }

      if (orderError) {
        // Funnel event 2/4: store returned (error/cancel path). Capture the
        // store error code (never the raw error object) so cancels and real
        // failures are distinguishable in funnel reports.
        this.logIapEvent('iap.store_returned', {
          correlation_id: correlationId,
          success: false,
          store_error_code: orderError.code ?? null,
        });
        // User-cancelled purchase is not an error — return quietly so the
        // modal drops back to its idle state instead of hanging on approval.
        if (orderError.code === CdvPurchase.ErrorCode.PAYMENT_CANCELLED) {
          return;
        }
        throw orderError instanceof Error
          ? orderError
          : new Error(orderError.message || 'Purchase failed');
      }

      // Funnel event 2/4: store returned (success path — no error).
      this.logIapEvent('iap.store_returned', {
        correlation_id: correlationId,
        success: true,
      });
      // store.order() resolves when Apple/Google confirms — but receipt
      // validation runs in the `approved` event listener afterwards, so we
      // must wait for that to complete before returning to the caller.
      //
      // Sandbox edge case (ENTITLEMENTS only): re-buying an already-owned
      // non-consumable (Apple's "already purchased — download for free" flow)
      // does NOT fire `approved` again because the transaction is already
      // finished. In that case the user is already pro server-side, so we
      // short-circuit before hitting the 60s approval timeout. Consumable
      // packs must NEVER take this shortcut — being Pro says nothing about a
      // pack credit landing.
      const isPack = (POINTS_PACK_PRODUCTS as readonly string[]).includes(productId);
      if (!isPack) {
        await this.pro.refreshStatus();
        if (this.pro.isPro()) {
          // Funnel event 4/4: entitlement granted (idempotent short-circuit path).
          this.logIapEvent('iap.entitlement_granted', {
            correlation_id: correlationId,
          });
          return;
        }
      }
      await approval;
    } finally {
      // Tear down the pending-approval timer on every exit path (cancel,
      // throw, short-circuit, normal completion). Idempotent — guards on the
      // map entry — so it can never leak the 60s timeout into a later reject
      // of an already-abandoned approval promise.
      clearPending();
      this.purchasing.set(false);
    }
  }

  /**
   * Called when a purchase is approved by the native store.
   * Sends the receipt to the backend for server-side validation, then
   * forces a Pro-status refresh so `isPro` flips immediately — without
   * this, the frontend cache stayed stale until the next sign-in and the
   * user could pay successfully but still hit "Pro required" gates.
   */
  private async onApproved(transaction: any): Promise<void> {
    let productId: string = '';
    try {
      const platform = transaction.platform === CdvPurchase.Platform.APPLE_APPSTORE ? 'ios' : 'android';

      const native = transaction.nativePurchase ?? {};
      const parent = transaction.parentReceipt ?? {};

      productId =
        transaction.products?.[0]?.id ??
        native.productId ??
        transaction.productId ??
        '';

      // Skip the application-level receipt that cordova-plugin-purchase emits
      // at app open. It carries the bundle id (e.g. `com.stepovr.app`) and a
      // transactionId like `appstore.application` — not a real purchase.
      if (!KNOWN_IAP_PRODUCTS.has(productId)) {
        return;
      }

      // Resolve correlation_id from the pending-approval map (set in
      // purchase()) so backend logs can be joined to client funnel events.
      // Fall back to a fresh UUID for store-driven approvals that did not
      // originate from our purchase() entrypoint (e.g. restore flow).
      const pending = this.pendingApproval.get(productId);
      const correlationId = pending?.correlationId ?? this.generateCorrelationId();
      const startedAt = pending?.startedAt ?? Date.now();

      // iOS: cordova-plugin-purchase v13 does not expose the StoreKit 2 JWS
      // anywhere readable, so we send `transactionId` and the backend looks
      // up the signed transaction via Apple's App Store Server API.
      // Android: send the purchaseToken (Google Play receipt).
      let body: { platform: 'ios' | 'android'; productId: string; transactionId?: string; receipt?: string; correlation_id: string };
      if (platform === 'ios') {
        const transactionId = transaction.transactionId ?? native.transactionId ?? '';
        body = { platform, productId, transactionId, correlation_id: correlationId };
      } else {
        const purchaseToken =
          native.purchaseToken ??
          parent.nativeData?.purchaseToken ??
          transaction.purchaseToken ??
          '';
        body = { platform, productId, receipt: purchaseToken, correlation_id: correlationId };
      }

      // Diagnostic log for the iOS transactionId / Android purchaseToken extraction.
      // Gated to non-prod builds: production purchases would otherwise emit per-purchase
      // transaction shape into device logs that ship with crash reports and Apple App
      // Privacy traces. The backend's /validate-receipt diag is gated the same way.
      if (!environment.production) {
        console.debug('IapService.onApproved tx shape:', {
          platform,
          productId,
          body: { ...body, receipt: body.receipt ? `<${body.receipt.length} chars>` : undefined },
          nativeKeys: Object.keys(native),
          parentKeys: Object.keys(parent),
          txKeys: Object.keys(transaction),
        });
      }

      const validation = await firstValueFrom(
        this.http.post<{
          success?: boolean;
          purchaseType?: string;
          /** Pro welcome grant credited by this activation (0 = none). */
          welcome_points?: number;
        } | null>(`${this.base}/validate-receipt`, body),
      );

      // Funnel event 3/4: backend recorded the validation. Latency measured
      // from purchase() entry (or onApproved entry for store-driven flows).
      this.logIapEvent('iap.backend_recorded', {
        correlation_id: correlationId,
        latency_ms: Date.now() - startedAt,
      });

      const isPack = (POINTS_PACK_PRODUCTS as readonly string[]).includes(productId);
      if (isPack) {
        // Pack credit landed in the Points ledger — refresh the balance the
        // UI reads (recharge sheet / upgrade modal).
        void this.profileStore.refresh();
        this.logIapEvent('iap.pack_credited', {
          correlation_id: correlationId,
          product_id: productId,
        });
      } else {
        // Pro welcome grant (server-decided, once per tier): surface the
        // amount for the success sheet and refresh the balance it came from.
        const welcomePoints = validation?.welcome_points ?? 0;
        this.lastWelcomePoints.set(welcomePoints);
        if (welcomePoints > 0) {
          void this.profileStore.refresh();
        }

        // Backend has flipped is_pro — pull the new status before the store
        // finishes the transaction so the success UI sees Pro state.
        await this.pro.refreshStatus();

        if (this.pro.isPro()) {
          // Funnel event 4/4: entitlement granted (validated path).
          this.logIapEvent('iap.entitlement_granted', {
            correlation_id: correlationId,
          });
        }
      }

      // Verification succeeded — tell the store to finish
      transaction.verify();

      // Unblock any caller of purchase() that's awaiting receipt validation.
      const pendingDone = this.pendingApproval.get(productId);
      if (pendingDone) {
        clearTimeout(pendingDone.timer);
        this.pendingApproval.delete(productId);
        pendingDone.resolve();
      }
    } catch (err) {
      console.error('IapService: receipt validation failed', err);
      const pending = this.pendingApproval.get(productId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingApproval.delete(productId);
        pending.reject(err);
      }
      // The transaction stays in approved state — will retry on next app
      // open. ProService's foreground refresh also picks up the flip if
      // refreshStatus() failed transiently here.
    }
  }

  /**
   * Called when a transaction is fully finished (acknowledged by both backend and store).
   */
  private onFinished(_transaction: any): void {
    this.purchasing.set(false);
    this.refreshProducts();
  }

  private refreshProducts(): void {
    if (!this.store) return;

    const mapped: IAPProduct[] = [];
    const push = (
      id: string,
      type: IAPProduct['type'],
      fallbackTitle: string,
    ): void => {
      const product = this.store.get(id);
      if (!product) return;
      const pricing = product.pricing ?? product.getOffer?.()?.pricingPhases?.[0];
      mapped.push({
        id,
        title: product.title || fallbackTitle,
        description: product.description || '',
        price: pricing?.price ?? null,
        priceMicros: pricing?.priceMicros ?? null,
        currency: pricing?.currency ?? null,
        type,
      });
    };

    push(PRODUCT_LIFETIME, 'non-consumable', 'STEPOVER Pro Lifetime');
    push(PRODUCT_PRO_MONTHLY, 'subscription', 'STEPOVER Pro Monthly');
    push(PRODUCT_PRO_YEARLY, 'subscription', 'STEPOVER Pro Yearly');
    for (const id of POINTS_PACK_PRODUCTS) {
      push(id, 'consumable', `Stepover Points (${id.split('_').pop()})`);
    }

    this.products.set(mapped);
  }
}
