import { Component, inject, Injector, OnInit, OnDestroy, signal, effect, afterNextRender, ChangeDetectionStrategy } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { Router, RouterOutlet, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs';
import { SwUpdate } from '@angular/service-worker';
import { AuthModalComponent } from './shared/auth-modal/auth-modal';
import { AuthModalService } from './core/auth-modal.service';
import { UsernameModalComponent } from './shared/username-modal/username-modal';
import { UsernameModalService } from './core/username-modal.service';
import { AchievementUnlockModalComponent } from './shared/achievement-unlock-modal/achievement-unlock-modal';
import { AchievementUnlockService } from './core/achievement-unlock.service';
import { AuthService } from './core/auth.service';
import { AnalyticsService } from './core/analytics.service';
import { ConfigApiService } from './core/config-api.service';
import { AdService } from './core/ad.service';
import { ToastComponent } from './shared/toast/toast';
import { UpdateService } from './core/update.service';
import { ForceUpdateBannerComponent } from './shared/force-update-banner/force-update-banner';
import { LevelUpOverlayComponent } from './shared/level-up-overlay/level-up-overlay';
import { TierPromotionOverlayComponent } from './shared/tier-promotion-overlay/tier-promotion-overlay';
import { OfflineBannerComponent } from './shared/offline-banner/offline-banner';
import { VerifyEmailBannerComponent } from './shared/verify-email-banner/verify-email-banner';
import { App as CapacitorApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { PlatformService } from './core/platform.service';
import { CrashlyticsService } from './core/crashlytics.service';
import { ParticleBurstService } from './core/particle-burst.service';
import { BackButtonService } from './core/back-button.service';
import { KeyboardLayoutService } from './core/keyboard-layout.service';
import { isLandingContext } from './core/landing-mode';

@Component({
  selector: 'app-root',
  standalone: true,
  // NOTE: Modal/overlay components below are referenced inside @defer blocks in
  // app.html. Angular's compiler detects @defer-only usage and code-splits them
  // out of the initial bundle automatically — they must remain in `imports:`.
  imports: [RouterOutlet, AuthModalComponent, UsernameModalComponent, AchievementUnlockModalComponent, ToastComponent, NgOptimizedImage, ForceUpdateBannerComponent, LevelUpOverlayComponent, TierPromotionOverlayComponent, OfflineBannerComponent, VerifyEmailBannerComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit, OnDestroy {
  authModal = inject(AuthModalService);
  usernameModal = inject(UsernameModalService);
  achievementUnlock = inject(AchievementUnlockService);
  private auth = inject(AuthService);
  private router = inject(Router);
  private swUpdate = inject(SwUpdate, { optional: true });
  private navSub?: ReturnType<typeof this.router.events.subscribe>;
  private analytics = inject(AnalyticsService);
  private configApi = inject(ConfigApiService);
  private adService = inject(AdService);
  private updateService = inject(UpdateService);
  private platform = inject(PlatformService);
  private crashlytics = inject(CrashlyticsService);
  private particles = inject(ParticleBurstService);
  private backButton = inject(BackButtonService);
  private keyboardLayout = inject(KeyboardLayoutService);
  private injector = inject(Injector);
  isAdminRoute = signal(false);
  /** True when the marketing landing page is showing (route `/` in a landing
   *  context — marketing host like stepover.xyz, or an explicit landing build).
   *  Lets app.html opt the container out of the 480 px --app-max-width so the
   *  landing renders full-bleed. */
  isLandingRoute = signal(false);
  private lastUsernameCheckUserId: string | null = null;
  private freshSignInSub?: ReturnType<typeof this.auth.freshSignIn$.subscribe>;

  showSplash = signal(true);
  splashFading = signal(false);

  constructor() {
    // First-run onboarding is shown AFTER the user logs in (once per device),
    // not on first visit — freshSignIn$ only fires on actual sign-in actions,
    // never on session restore or token refresh, so returning users who already
    // completed it (flag set) or merely reopen the app are never hijacked.
    this.freshSignInSub = this.auth.freshSignIn$.subscribe(() => {
      if (!localStorage.getItem('onboarding_done')) {
        this.router.navigate(['/onboarding']);
      }
    });
    effect(() => {
      const user = this.auth.user();
      if (user) {
        this.analytics.identify(user.id);
        void this.crashlytics.setUserId(user.id);
        // Push notifications are initialized in shell.ts via PushNotificationsService
        // (the plural service). The previous singular PushNotificationService
        // was a duplicate that called the same FirebaseMessaging methods at
        // boot — both fired on every login, producing two identical
        // {"code":"UNIMPLEMENTED"} log lines on TestFlight/Android-release
        // builds whose native bridge wasn't re-synced after JS plugin changes.
        // Only check username setup once per user id. Without this guard the
        // effect re-fires on every Supabase token auto-refresh (~hourly) and
        // on any local user-metadata patch, which can spuriously re-open the
        // username modal if a transient profile fetch fails or races with the
        // server-side username write.
        if (this.lastUsernameCheckUserId !== user.id) {
          this.lastUsernameCheckUserId = user.id;
          this.checkUsernameSetup(user.id);
        }
      } else {
        this.lastUsernameCheckUserId = null;
        this.analytics.reset();
        this.usernameModal.close();
      }
    });
  }

  private async checkUsernameSetup(userId: string): Promise<void> {
    try {
      const { usernameSet, username } = await this.auth.fetchProfileMeta(userId);
      // Force the modal even if username_set is true when the stored username
      // is still an Apple Hide-My-Email relay id (legacy rows from before
      // migration 20260616000001) — it's effectively unusable as a display name.
      const looksLikeRelayId = !!username && /^[a-f0-9]{16,}$/i.test(username);
      if (!usernameSet || looksLikeRelayId) {
        this.usernameModal.open();
      } else {
        this.usernameModal.close();
      }
    } catch {
      // Silently ignore — don't block the user
    }
  }

  ngOnInit(): void {
    // Wired BEFORE the landing early-return below, and deliberately so: the SW
    // is registered for every non-native web build (app.config.ts keys only off
    // Capacitor), marketing host included. While this sat below the return,
    // stepover.xyz installed a service worker and then served its cached shell
    // forever — so once a deploy renamed the hashed chunks, that stale shell's
    // lazy imports 404'd and the route died on "Failed to fetch dynamically
    // imported module" (JAVASCRIPT-ANGULAR-5, /privacy). Activating the staged
    // version is what keeps the marketing origin current.
    this.registerSwUpdates();

    // Landing context (marketing host like stepover.xyz, or an explicit landing
    // build): render the landing + legal pages and skip the full app's bootstrap
    // — ad init, the unconditional /api/config + feature-flag fetches, update
    // check, deep links, splash, prewarm, native keyboard. (The post-login
    // onboarding redirect lives in the constructor's freshSignIn$ subscription;
    // it stays dormant here because the landing origin has no auth session.)
    // The root component boots regardless of which routes are active, so without
    // this guard those calls (the unconditional /api/config ones in particular)
    // fire on the marketing origin and CORS-fail against the Railway backend.
    //
    // The two OTHER backend paths reachable at boot — ProService.loadStatus()
    // (GET /api/subscription/status, via the AdService→ProService constructor
    // effect) and the username-setup effect's Supabase profile read — are NOT
    // gated by this early return; they live in service constructors that run
    // before ngOnInit. They stay dormant here because both guard on a logged-in
    // user, and Supabase sessions are origin-scoped localStorage: a fresh
    // marketing origin (stepover.xyz) has no session, so auth.user() is null and
    // neither fires. Net effect on the marketing host is zero backend calls, but
    // that's origin-isolation + login guards doing the work, not this return.
    //
    // Only the full-bleed route signal is wired below so legal pages
    // (/terms, /privacy) still render at the constrained width while the
    // landing ('/') renders full-bleed.
    if (isLandingContext()) {
      this.showSplash.set(false);
      this.isLandingRoute.set(isLandingUrl(this.router.url));
      this.navSub = this.router.events
        .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
        .subscribe((e) => {
          this.isLandingRoute.set(isLandingUrl(e.urlAfterRedirects));
        });
      return;
    }
    void this.configApi.loadAdConfig();
    void this.configApi.loadFeatureFlags();
    void this.adService.initialize();
    void this.updateService.check();
    this.registerDeepLinkListener();
    void this.backButton.register();
    this.isAdminRoute.set(this.router.url.startsWith('/admin'));
    this.isLandingRoute.set(isLandingUrl(this.router.url));
    this.navSub = this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => {
        this.isAdminRoute.set(e.urlAfterRedirects.startsWith('/admin'));
        this.isLandingRoute.set(isLandingUrl(e.urlAfterRedirects));
      });

    this.initSplash();
    this.scheduleIdlePrewarm();
    this.configureNativeKeyboard();
    this.keyboardLayout.init();
  }

  /** Activate and reload onto a new build as soon as ngsw has one staged.
   *  `checkForUpdate()` rejects when the SW is unreachable — it must not take
   *  the rest of ngOnInit down with it. */
  private registerSwUpdates(): void {
    if (!this.swUpdate?.isEnabled) return;
    this.swUpdate.versionUpdates
      .pipe(filter(e => e.type === 'VERSION_READY'))
      .subscribe(() => {
        this.swUpdate!.activateUpdate().then(
          () => location.reload(),
          () => { /* activation lost a race with another tab — next boot retries */ },
        );
      });
    void this.swUpdate.checkForUpdate().catch(() => {
      /* SW unreachable — the chunk-load recovery path is the remaining net */
    });
  }

  /**
   * iOS-only: hide the keyboard's input accessory bar (the toolbar with
   * Done / arrow buttons). Two reasons:
   *
   * 1. It overlaps the auth modal's submit area on smaller devices.
   * 2. It's been correlated with first-focus jank — UIKit instantiates the
   *    accessory view lazily on the first text input focus, which extends
   *    the freeze window when our heavy-glass auth sheet animates in.
   *
   * Best-effort: silently no-ops on Android (the plugin throws), web, or
   * older Capacitor versions where the API isn't exposed.
   */
  private async configureNativeKeyboard(): Promise<void> {
    if (!this.platform.isIos) return;
    try {
      const { Keyboard } = await import('@capacitor/keyboard');
      await Keyboard.setAccessoryBarVisible({ isVisible: false });
    } catch {
      /* plugin unavailable or unsupported on this platform — no-op */
    }
  }

  /** Pre-create the fullscreen particle canvas at idle so the first correct-answer
   *  reveal doesn't pay the cold-start GPU layer alloc. */
  private idlePrewarmDone = false;
  private firstGestureCleanup?: () => void;
  private scheduleIdlePrewarm(): void {
    if (this.idlePrewarmDone) return;
    this.idlePrewarmDone = true;
    // Run particle-canvas prewarm on a hard 200ms tail off first paint rather
    // than via requestIdleCallback. Onboarding's first answer reveal can land
    // before idle ever fires (heavy image decode keeps the main thread busy),
    // and a missed prewarm shows up as the visible 100-300ms hitch on the
    // first correct/wrong reveal.
    setTimeout(() => {
      try { this.particles.prewarm(); } catch { /* prewarm is best-effort */ }
    }, 200);
    // Pre-warm WKWebView's text-input infrastructure on first user gesture.
    // First focus on any <input> inside a WKWebView lazily instantiates the
    // UITextInput proxy, autocorrect bar, dictation handler, etc. — a 200-600ms
    // cold cost that lands on whatever modal opens first (typically the auth
    // sheet). Forcing focus + blur on a hidden offscreen input here amortises
    // that cost during the first innocuous tap. inputmode="none" + readonly
    // suppress the soft keyboard so nothing is visible to the user. iOS only —
    // Android WebView has no equivalent UITextInput cold-start, and Mobile
    // Safari handles input init differently.
    if (!this.platform.isIos) return;
    const onGesture = () => {
      this.firstGestureCleanup?.();
      this.firstGestureCleanup = undefined;
      this.warmNativeTextInput();
    };
    document.addEventListener('pointerdown', onGesture, { once: true, passive: true });
    document.addEventListener('keydown', onGesture, { once: true });
    this.firstGestureCleanup = () => {
      document.removeEventListener('pointerdown', onGesture);
      document.removeEventListener('keydown', onGesture);
    };
  }

  /**
   * Inserts a hidden offscreen <input>, focuses it, then immediately blurs
   * and removes it. Warms WKWebView's UITextInput stack so the first real
   * input focus (usually the auth modal email field) doesn't pay the
   * cold-start cost. inputmode="none" + readonly prevents the soft keyboard
   * from inflating, and the synchronous-on-microtask blur cancels any UIKit
   * work that would have shown a keyboard frame.
   */
  private warmNativeTextInput(): void {
    try {
      const probe = document.createElement('input');
      probe.type = 'text';
      probe.readOnly = true;
      probe.inputMode = 'none';
      probe.setAttribute('aria-hidden', 'true');
      probe.tabIndex = -1;
      probe.style.cssText =
        'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
      document.body.appendChild(probe);
      probe.focus({ preventScroll: true });
      queueMicrotask(() => {
        probe.blur();
        probe.remove();
      });
    } catch {
      /* defensive — offscreen probe is best-effort */
    }
  }

  private splashHidden = false;
  private splashBackstopTimer?: ReturnType<typeof setTimeout>;
  private splashMinDisplayTimer?: ReturnType<typeof setTimeout>;
  private splashFirstRendered = false;
  /** Minimum time the native splash stays visible after launch so it's
   *  actually perceptible to the user (a flash <300ms reads as "no splash"). */
  private static readonly NATIVE_SPLASH_MIN_MS = 1200;
  private readonly splashStartedAt = Date.now();

  private hideNativeSplashOnce(): void {
    if (this.splashHidden) return;
    this.splashHidden = true;
    if (this.splashBackstopTimer !== undefined) {
      clearTimeout(this.splashBackstopTimer);
      this.splashBackstopTimer = undefined;
    }
    if (this.splashMinDisplayTimer !== undefined) {
      clearTimeout(this.splashMinDisplayTimer);
      this.splashMinDisplayTimer = undefined;
    }
    SplashScreen.hide({ fadeOutDuration: 400 }).catch(() => {
      // Plugin not registered (e.g. early dev build) — no-op.
    });
  }

  /** Hide once both first-render has happened AND the minimum display
   *  window has elapsed. Either condition arriving last triggers the hide. */
  private maybeHideNativeSplash(): void {
    if (!this.splashFirstRendered) return;
    const elapsed = Date.now() - this.splashStartedAt;
    const remaining = App.NATIVE_SPLASH_MIN_MS - elapsed;
    if (remaining <= 0) {
      this.hideNativeSplashOnce();
      return;
    }
    if (this.splashMinDisplayTimer !== undefined) return;
    this.splashMinDisplayTimer = setTimeout(() => {
      this.splashMinDisplayTimer = undefined;
      this.hideNativeSplashOnce();
    }, remaining);
  }

  /**
   * Splash handoff strategy:
   * - Native (iOS/Android): Capacitor's SplashScreen plugin covers the launch
   *   through first paint. We hide the web CSS splash immediately (would only
   *   duplicate the native splash) and hide the Capacitor splash only after
   *   BOTH (a) Angular's first render has flushed (afterNextRender) AND
   *   (b) a minimum display window has elapsed so the splash is actually
   *   perceptible. Without the min-display gate the splash flashes away
   *   in <100ms on warm starts and reads as "no splash shown".
   *   `launchAutoHide` is `false` in capacitor.config.ts so the native splash
   *   stays up until we explicitly hide it — avoiding a white flash on cold
   *   starts that exceed launchShowDuration. A 4s backstop hides it anyway
   *   if first render somehow never fires.
   * - Web, deep-linked URL: skip splash — the user wants the destination page.
   * - Web, root URL: show the CSS splash for 2s, fade 600ms, then proceed.
   */
  private initSplash(): void {
    if (this.platform.isNative) {
      this.showSplash.set(false);
      // Hide only after Angular has actually painted. afterNextRender fires
      // after the next change-detection + browser paint, so the WebView has
      // real pixels behind the splash before we fade it out.
      afterNextRender(() => {
        this.splashFirstRendered = true;
        this.maybeHideNativeSplash();
      }, { injector: this.injector });
      // Backstop: force-hide after 4s in case first render never completes
      // (matches launchShowDuration in capacitor.config.ts). Cleared by
      // hideNativeSplashOnce on the success path and by ngOnDestroy if the
      // root component is torn down before either fires.
      this.splashBackstopTimer = setTimeout(() => this.hideNativeSplashOnce(), 4000);
      return;
    }

    if (this.router.url !== '/' && this.router.url !== '') {
      this.showSplash.set(false);
      return;
    }

    setTimeout(() => {
      this.splashFading.set(true);
      setTimeout(() => {
        this.showSplash.set(false);
      }, 600);
    }, 2000);
  }

  ngOnDestroy(): void {
    this.navSub?.unsubscribe();
    this.freshSignInSub?.unsubscribe();
    void this.backButton.unregister();
    if (this.splashBackstopTimer !== undefined) {
      clearTimeout(this.splashBackstopTimer);
      this.splashBackstopTimer = undefined;
    }
    if (this.splashMinDisplayTimer !== undefined) {
      clearTimeout(this.splashMinDisplayTimer);
      this.splashMinDisplayTimer = undefined;
    }
    this.firstGestureCleanup?.();
    this.firstGestureCleanup = undefined;
  }

  private registerDeepLinkListener(): void {
    CapacitorApp.addListener('appUrlOpen', (event) => {
      const route = this.resolveDeepLink(event.url);
      if (route) this.router.navigateByUrl(route);
    }).catch(() => {
      // Capacitor not available (e.g. running in browser dev) — no-op
    });
  }

  private resolveDeepLink(url: string): string | null {
    // Expected forms:
    //   stepovr://duel/ABC123         -> /duel/ABC123
    //   stepovr://game/ABC123         -> /join/ABC123
    //   stepovr://br/ABC123           -> /battle-royale/ABC123
    //   stepovr://invite              -> /invite
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'stepovr:') return null;
      const host = parsed.host || parsed.pathname.replace(/^\/+/, '').split('/')[0];
      const code = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean).pop();
      switch (host) {
        case 'duel':          return code ? `/duel/${code}` : '/duel';
        case 'game':          return code ? `/join/${code}` : '/online-game';
        case 'br':            return code ? `/battle-royale/${code}` : '/battle-royale';
        case 'battle-royale': return code ? `/battle-royale/${code}` : '/battle-royale';
        case 'invite':        return '/invite';
        default:              return null;
      }
    } catch {
      return null;
    }
  }
}

/** True for the marketing landing route. Landing only exists in a landing
 *  context (marketing host like stepover.xyz, or an explicit landing build),
 *  and it's exclusively mounted at `/` (any `?query` / `#fragment` still
 *  counts). Legal pages mounted under /terms, /privacy, /delete-account keep
 *  the constrained 480 px width. */
function isLandingUrl(url: string): boolean {
  if (!isLandingContext()) return false;
  const path = url.split(/[?#]/, 1)[0];
  return path === '/' || path === '';
}
