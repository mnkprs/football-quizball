import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { SupabaseService } from '../supabase/supabase.service';
import { AdsPowerService } from './ads-power.service';

/**
 * AdMob rewarded Server-Side Verification (SSV) for the "+1 duel" reward.
 *
 * Why SSV (and not a client-trust grant like the logo bonus): a duel is a
 * competitive, server-enforced, rate-limited resource. If the client could ask
 * the backend to "grant me a duel", a tampered client would mint unlimited free
 * duels without watching anything — exactly the bypass the daily quota exists to
 * prevent. So the grant is applied ONLY here, after verifying AdMob's ECDSA
 * signature over the callback query string. There is deliberately no
 * client-facing endpoint that credits a duel.
 *
 * Verification protocol (developers.google.com/admob/android/ssv):
 *   • Google publishes rotating EC public keys at KEYS_URL, keyed by key_id.
 *   • The signed content is the raw query string from the first parameter up to
 *     (but not including) "&signature=" — signature and key_id are always last.
 *   • signature is base64url(DER ECDSA over SHA-256). key_id selects the key.
 */
@Injectable()
export class AdsSsvService {
  private readonly logger = new Logger(AdsSsvService.name);

  private static readonly KEYS_URL =
    'https://www.gstatic.com/admob/reward/verifier-keys.json';
  /** Re-fetch keys at most daily; Google rotates them slowly. */
  private static readonly KEYS_TTL_MS = 24 * 60 * 60 * 1000;
  private static readonly UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  private keys = new Map<string, string>(); // key_id -> PEM public key
  private keysFetchedAt = 0;
  private refreshInFlight: Promise<void> | null = null;
  private lastForcedRefresh = 0;

  /**
   * Allowlist of our own duel rewarded ad_unit value(s), from
   * ADMOB_DUEL_AD_UNITS (comma-separated). Google's SSV verifier keys are
   * GLOBAL across all AdMob advertisers, so a valid signature alone does NOT
   * prove the callback came from our ad unit — without this bind, another AdMob
   * account could point its SSV at our URL and mint duels for arbitrary user
   * ids. Opt-in: when unset we log and still grant (so launch isn't blocked
   * before the exact ad_unit value is confirmed from a live callback) — SET IT
   * before scaling.
   */
  private readonly allowedAdUnits: Set<string>;

  /**
   * Allowlist for the generic Points rewarded unit (ADMOB_POINTS_AD_UNITS),
   * same trust rationale and opt-in semantics as allowedAdUnits.
   */
  private readonly allowedPointsAdUnits: Set<string>;

  /**
   * Allowlist for the power-charge rewarded unit (ADMOB_POWER_AD_UNITS),
   * same trust rationale and opt-in semantics as allowedAdUnits.
   */
  private readonly allowedPowerAdUnits: Set<string>;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly adsPower: AdsPowerService,
  ) {
    this.allowedAdUnits = new Set(
      (process.env.ADMOB_DUEL_AD_UNITS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    this.allowedPointsAdUnits = new Set(
      (process.env.ADMOB_POINTS_AD_UNITS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    this.allowedPowerAdUnits = new Set(
      (process.env.ADMOB_POWER_AD_UNITS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  /**
   * Verify a duel SSV callback and, if genuine, credit +1 duel for the day.
   * Returns an HTTP status + plain body for the controller to send:
   *   200 → verified and applied (or a verified duplicate — idempotent)
   *   400 → malformed or signature could not be verified (no point retrying)
   *   500 → transient grant failure (AdMob should retry)
   * @param rawUrl the request's original URL incl. the exact received query string
   */
  async handleDuelCallback(
    rawUrl: string,
  ): Promise<{ status: number; body: string }> {
    return this.handleRewardCallback(rawUrl, {
      label: 'duel',
      allowed: this.allowedAdUnits,
      envName: 'ADMOB_DUEL_AD_UNITS',
      apply: async (userId, transactionId) => {
        const granted = await this.supabase.grantDuelBonusFromAd(
          userId,
          transactionId,
        );
        return granted ? 'granted' : 'duplicate';
      },
    });
  }

  /**
   * GET /api/ads/ssv/points — the generic rewarded→Points faucet
   * (Monetization v2 Phase 3). Identical verification pipeline; the applied
   * grant is grant_points_from_ad: +AD_REWARD Points through the ledger,
   * deduped on the AdMob transaction id, capped at AD_REWARD_DAILY_CAP/day.
   * Duplicates and capped ads are both acked 200 so AdMob stops retrying.
   */
  async handlePointsCallback(
    rawUrl: string,
  ): Promise<{ status: number; body: string }> {
    return this.handleRewardCallback(rawUrl, {
      label: 'points',
      allowed: this.allowedPointsAdUnits,
      envName: 'ADMOB_POINTS_AD_UNITS',
      apply: async (userId, transactionId) => {
        const res = await this.supabase.grantPointsFromAd(
          userId,
          transactionId,
        );
        if (res.granted) return 'granted';
        if (res.duplicate) return 'duplicate';
        if (res.cap_reached) return 'cap_reached';
        // user_not_found / invalid_amount — a bad grant is not retryable,
        // but it IS anomalous enough to surface loudly.
        throw new Error(`points grant rejected: ${res.error ?? 'unknown'}`);
      },
    });
  }

  /**
   * GET /api/ads/ssv/power — the watch-ad-for-a-power-charge rescue
   * (Monetization v3 Phase 3, advisory §4). Identical verification pipeline;
   * the applied grant is grant_power_charge_from_ad: +1 charge of the power
   * recorded in the user's server-side ad-intent. custom_data, when present,
   * carries ONLY the opaque intent id — a power name (or any non-UUID) in
   * custom_data is ignored and the RPC falls back to the user's most recent
   * live intent, so a modded client can never name the power at grant time.
   * Duplicates and capped ads ack 200 so AdMob stops retrying; a missing
   * intent also acks 200 (no retry can ever make an intent appear).
   */
  async handlePowerCallback(
    rawUrl: string,
  ): Promise<{ status: number; body: string }> {
    return this.handleRewardCallback(rawUrl, {
      label: 'power',
      allowed: this.allowedPowerAdUnits,
      envName: 'ADMOB_POWER_AD_UNITS',
      apply: async (userId, transactionId, customData) => {
        const intentId =
          customData && AdsSsvService.UUID_RE.test(customData)
            ? customData
            : null;
        const res = await this.adsPower.grantChargeFromAd(
          userId,
          transactionId,
          intentId,
        );
        if (res.granted) return 'granted';
        if (res.duplicate) return 'duplicate';
        if (res.cap_reached) return 'cap_reached';
        if (res.error === 'no_intent') return 'no_intent';
        // user_not_found / power_not_ad_fundable — not retryable, but
        // anomalous enough to surface loudly (500 → AdMob retries → alarms).
        throw new Error(`power grant rejected: ${res.error ?? 'unknown'}`);
      },
    });
  }

  /** Shared SSV pipeline: parse → ping-ack → verify → ad-unit bind → apply. */
  private async handleRewardCallback(
    rawUrl: string,
    opts: {
      label: string;
      allowed: Set<string>;
      envName: string;
      apply: (
        userId: string,
        transactionId: string,
        customData: string | null,
      ) => Promise<string>;
    },
  ): Promise<{ status: number; body: string }> {
    const parsed = this.parse(rawUrl);
    // No signature/key_id ⇒ this is NOT a grantable reward callback. AdMob's
    // "Verify URL" console check (and uptime probes) hit the endpoint without a
    // signed payload and require HTTP 200 to accept the URL. Ack with 200 — no
    // grant happens, because the grant path below only runs once a real signed
    // callback (signature + key_id present) verifies.
    if (!parsed) return { status: 200, body: 'OK' };

    const { content, signature, keyId, userId, transactionId, adUnit, customData } =
      parsed;

    // AdMob's console "Verify URL" check sends a signed-but-identity-less ping:
    // it has signature + key_id but NO user_id and a dummy transaction_id
    // (e.g. user_id absent, transaction_id=123456789). It only needs HTTP 200 to
    // accept the URL — it is NOT a grant. A real reward callback always carries
    // the UUID user_id we set via ssv.userId, so acking these as 200/no-grant
    // here lets the URL verify without weakening the grant path below.
    if (!AdsSsvService.UUID_RE.test(userId) || !transactionId) {
      this.logger.log(
        `[ssv:${opts.label}] ack non-grant ping (no UUID user_id / dummy tx) — likely AdMob Verify-URL check`,
      );
      return { status: 200, body: 'OK' };
    }

    const verdict = await this.verify(content, signature, keyId);
    if (verdict === 'keys_unavailable') {
      // Couldn't load Google's verifier keys (transient) — 500 so AdMob retries
      // instead of permanently dropping a legitimate reward on a 4xx.
      this.logger.error(
        `[ssv:${opts.label}] verifier keys unavailable — requesting retry`,
      );
      return { status: 500, body: 'keys unavailable' };
    }
    if (verdict !== 'ok') {
      this.logger.warn(
        `[ssv:${opts.label}] reject: signature verification failed (key_id=${keyId})`,
      );
      return { status: 400, body: 'invalid signature' };
    }

    // Bind the verified grant to our own ad unit (verifier keys are global
    // across AdMob, so the signature alone doesn't prove origin). Opt-in until
    // the live ad_unit value is confirmed from a real callback log.
    if (opts.allowed.size === 0) {
      this.logger.warn(
        `[ssv:${opts.label}] ${opts.envName} unset — granting without ad_unit binding (set it before scaling)`,
      );
    } else if (!opts.allowed.has(adUnit)) {
      this.logger.warn(
        `[ssv:${opts.label}] reject: ad_unit not allowlisted (ad_unit=${adUnit})`,
      );
      return { status: 400, body: 'unexpected ad_unit' };
    }

    try {
      const outcome = await opts.apply(userId, transactionId, customData);
      this.logger.log(
        `[ssv:${opts.label}] ${outcome} tx=${transactionId.slice(0, 12)} user=${userId}`,
      );
      // First grant, verified duplicate, and capped ack are all success → 200
      // so AdMob stops retrying. The dedup lives in the grant RPCs.
      return { status: 200, body: 'OK' };
    } catch (err) {
      this.logger.error(
        `[ssv:${opts.label}] grant failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { status: 500, body: 'grant failed' };
    }
  }

  /**
   * Split the raw URL into the signed content and the SSV params. The signed
   * content MUST be the raw (still percent-encoded) query substring before
   * "&signature=" — re-encoding via URLSearchParams would change the bytes and
   * break verification.
   */
  private parse(rawUrl: string): {
    content: string;
    signature: string;
    keyId: string;
    userId: string;
    transactionId: string;
    adUnit: string;
    customData: string | null;
  } | null {
    const qIndex = rawUrl.indexOf('?');
    if (qIndex < 0) return null;
    const query = rawUrl.slice(qIndex + 1);
    const marker = '&signature=';
    const sigIdx = query.indexOf(marker);
    if (sigIdx <= 0) return null;

    const content = query.slice(0, sigIdx);
    const params = new URLSearchParams(query);
    const signature = params.get('signature') ?? '';
    const keyId = params.get('key_id') ?? '';
    const userId = params.get('user_id') ?? '';
    const transactionId = params.get('transaction_id') ?? '';
    // ad_unit is part of the signed content (before &signature=), so it can't
    // be spoofed once the signature verifies.
    const adUnit = params.get('ad_unit') ?? '';
    // custom_data is also inside the signed content — but its VALUE is
    // client-supplied at prepare time, so callers must treat it as untrusted
    // (the power flow only accepts an opaque intent id from it).
    const customData = params.get('custom_data');
    if (!signature || !keyId) return null;
    return { content, signature, keyId, userId, transactionId, adUnit, customData };
  }

  private async verify(
    content: string,
    signatureB64Url: string,
    keyId: string,
  ): Promise<'ok' | 'invalid' | 'keys_unavailable'> {
    let pem = await this.getKey(keyId);
    if (!pem) {
      // Unknown key_id: Google may have rotated keys. Force at most one refresh
      // per minute so a flood of bogus key_ids can't amplify outbound fetches.
      if (Date.now() - this.lastForcedRefresh > 60_000) {
        this.lastForcedRefresh = Date.now();
        await this.refreshKeys(true);
        pem = this.keys.get(keyId) ?? null;
      }
    }
    if (!pem) {
      // Empty cache → keys never loaded (transient outage): ask AdMob to retry.
      // Populated cache but unknown key → genuinely invalid.
      return this.keys.size === 0 ? 'keys_unavailable' : 'invalid';
    }
    try {
      const sig = Buffer.from(signatureB64Url, 'base64url'); // DER ECDSA
      const ok = crypto.verify(
        'sha256',
        Buffer.from(content, 'utf8'),
        { key: pem, dsaEncoding: 'der' },
        sig,
      );
      return ok ? 'ok' : 'invalid';
    } catch (err) {
      this.logger.warn(
        `[ssv:duel] verify threw: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'invalid';
    }
  }

  private async getKey(keyId: string): Promise<string | null> {
    if (
      this.keys.size === 0 ||
      Date.now() - this.keysFetchedAt > AdsSsvService.KEYS_TTL_MS
    ) {
      await this.refreshKeys(false);
    }
    return this.keys.get(keyId) ?? null;
  }

  /** Fetch + cache Google's verifier keys. Coalesces concurrent refreshes. */
  private async refreshKeys(force: boolean): Promise<void> {
    if (
      !force &&
      this.keys.size > 0 &&
      Date.now() - this.keysFetchedAt <= AdsSsvService.KEYS_TTL_MS
    ) {
      return;
    }
    if (this.refreshInFlight) return this.refreshInFlight;

    this.refreshInFlight = (async () => {
      try {
        const res = await fetch(AdsSsvService.KEYS_URL);
        if (!res.ok) {
          this.logger.error(`[ssv] verifier keys fetch HTTP ${res.status}`);
          return;
        }
        const json = (await res.json()) as {
          keys?: { keyId?: number | string; pem?: string }[];
        };
        const next = new Map<string, string>();
        for (const k of json.keys ?? []) {
          if (k.keyId != null && k.pem) next.set(String(k.keyId), k.pem);
        }
        if (next.size > 0) {
          this.keys = next;
          this.keysFetchedAt = Date.now();
        } else {
          this.logger.error('[ssv] verifier keys response had no usable keys');
        }
      } catch (err) {
        this.logger.error(
          `[ssv] verifier keys fetch failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        this.refreshInFlight = null;
      }
    })();
    return this.refreshInFlight;
  }
}
