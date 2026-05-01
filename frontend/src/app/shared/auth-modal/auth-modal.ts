import {
  Component, inject, signal, computed, ElementRef, HostListener,
  ChangeDetectionStrategy, OnDestroy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Keyboard } from '@capacitor/keyboard';
import type { PluginListenerHandle } from '@capacitor/core';
import { AuthService } from '../../core/auth.service';
import { AuthModalService, AuthOpenReason, AuthOpenContext } from '../../core/auth-modal.service';
import { PlatformService } from '../../core/platform.service';
import { AnalyticsService } from '../../core/analytics.service';
import { CrashlyticsService } from '../../core/crashlytics.service';
import { ScrollLockService } from '../../core/scroll-lock.service';

type Mode = 'signup' | 'signin';
type Outcome = 'success' | 'dismissed' | 'error_bail';

interface ContextCopy { headline: string; subtitle: string; }

/** RFC 5322-lite check: requires "@" with non-empty halves and a TLD. Good enough for client-side gating. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Supabase enforces this server-side; mirroring it client-side avoids the round-trip on weak passwords. */
const PASSWORD_MIN_LENGTH = 6;
/** localStorage key for the last successful auth method. Read on open to render
 *  the "Last signed in with X" caption — collapses choice paralysis for
 *  returning users without taking up button-internal real estate. */
const LAST_AUTH_KEY = 'last_auth_method';
type LastAuthMethod = 'apple' | 'google' | 'email';

const COPY_BY_REASON: Record<AuthOpenReason, ContextCopy> = {
  'default':         { headline: 'Step onto the pitch',   subtitle: 'Sign up to compete on the leaderboard and track your progress.' },
  'play-solo':       { headline: 'Save your match',        subtitle: 'Takes 5 seconds. Your ELO and stats start counting from question 1.' },
  'play-news':       { headline: "Tonight's round is live", subtitle: 'Sign up to play the daily news quiz and lock in your score.' },
  'play-online':     { headline: 'Join the lobby',         subtitle: 'Sign up to play live against other fans.' },
  'save-score':      { headline: 'Lock in your score',     subtitle: 'Sign up to save this result on the global leaderboard.' },
  'session-expired': { headline: 'Welcome back',           subtitle: 'Your session expired — sign in to pick up where you left off.' },
};

@Component({
  selector: 'app-auth-modal',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './auth-modal.html',
  styleUrl: './auth-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuthModalComponent implements OnDestroy {
  modalService = inject(AuthModalService);
  platform = inject(PlatformService);
  private auth = inject(AuthService);
  private analytics = inject(AnalyticsService);
  private crashlytics = inject(CrashlyticsService);

  /** Default to 'signup' — 100% of first-time visitors land here, so the most-common path is one less tap. */
  mode = signal<Mode>('signup');
  loading = signal(false);
  googleLoading = signal(false);
  appleLoading = signal(false);
  magicLinkLoading = signal(false);
  resetLoading = signal(false);
  showPassword = signal(false);
  /** Hides password row + uses passwordless magic-link path. Eliminates the typing-on-mobile friction. */
  useMagicLink = signal(false);
  /** Default view shows only OAuth — email form is collapsed behind a reveal to cut the visible-element count. */
  emailRevealed = signal(false);
  error = signal<string | null>(null);
  notice = signal<string | null>(null);
  emailSent = signal(false);
  sentEmail = signal('');
  /** Captured at confirmation-screen entry so resend uses the exact same credentials.
   *  Empty string means magic-link flow (no password to replay). */
  private sentPassword = '';
  resendCooldown = signal(0);

  /** Form fields as signals so validation can be `computed()`. */
  email = signal('');
  password = signal('');
  /** Touched flags flip on blur — keeps the form quiet while the user is still typing. */
  emailTouched = signal(false);
  passwordTouched = signal(false);

  /**
   * Flips true when the slide-in animation finishes, which strips
   * `will-change: transform` from the sheet (see `.auth-modal-sheet--settled`
   * in the CSS). This is one half of the WKWebView "View <(null):0x0> does
   * not conform to UITextInput protocol" workaround — the other half is the
   * `:focus-within` rule that kills `backdrop-filter` while typing.
   */
  sheetSettled = signal(false);

  /**
   * Bridges the gap between `pointerdown` and `:focus-within`. The
   * focus-within selector only fires AFTER focus is committed — but the
   * costly backdrop-filter snapshot stall happens during the first-focus
   * frame itself. Flipping this on `pointerdown` (which fires ~1 frame
   * before focus on iOS) drops the filter early so the keyboard inflation
   * frame is already cheap. Sticky for the modal's lifetime — once armed,
   * the user is committed to typing.
   */
  inputArmed = signal(false);

  /** RFC 5322-lite check via module-level EMAIL_RE constant. */
  emailValid = computed(() => EMAIL_RE.test(this.email().trim()));
  /** Sign-in only requires non-empty; sign-up enforces the Supabase ≥6 char minimum. */
  passwordValid = computed(() => {
    const len = this.password().length;
    return this.mode() === 'signup' ? len >= PASSWORD_MIN_LENGTH : len > 0;
  });

  /** Show error styling only after the field was touched OR the user attempted submit. */
  emailError = computed(() => (this.emailTouched() || this.submitAttempted()) && this.email().length > 0 && !this.emailValid());
  emailEmptyError = computed(() => this.submitAttempted() && this.email().length === 0);
  passwordError = computed(() => (this.passwordTouched() || this.submitAttempted()) && this.password().length > 0 && !this.passwordValid());
  passwordEmptyError = computed(() => !this.useMagicLink() && this.submitAttempted() && this.password().length === 0);
  /** Submit button is enabled when the active path's required fields are valid. */
  formValid = computed(() => {
    if (!this.emailValid()) return false;
    if (this.useMagicLink()) return true;
    return this.passwordValid();
  });

  private submitAttempted = signal(false);

  /** Copy keyed off the reason the modal was opened. */
  copy = computed<ContextCopy>(() => COPY_BY_REASON[this.modalService.reason()] ?? COPY_BY_REASON.default);

  /** Optional payload from open(reason, context). Drives the score-preview
   *  strip rendered above the headline for post-quiz / save-score gates.
   *  Reads cleanly as null whenever the caller didn't pass anything. */
  context = computed<AuthOpenContext | null>(() => this.modalService.context());
  showScorePreview = computed(() => {
    const ctx = this.context();
    if (!ctx || ctx.score == null || ctx.total == null) return false;
    const r = this.modalService.reason();
    return r === 'play-solo' || r === 'save-score';
  });

  /** Last successful auth method, read once at construction from localStorage.
   *  Used to render a tiny "Last signed in with Apple/Google/email" caption
   *  above the OAuth stack — the lowest-friction signal for returning users. */
  readonly lastAuthMethod: LastAuthMethod | null = (() => {
    if (typeof localStorage === 'undefined') return null;
    const v = localStorage.getItem(LAST_AUTH_KEY);
    return v === 'apple' || v === 'google' || v === 'email' ? v : null;
  })();
  lastAuthLabel = computed<string | null>(() => {
    switch (this.lastAuthMethod) {
      case 'apple': return 'Apple';
      case 'google': return 'Google';
      case 'email': return 'email';
      default: return null;
    }
  });

  /** Soft-keyboard height in px; written directly to `--kb-height` on the host. */
  private keyboardHeight = 0;
  /** Capacitor + VisualViewport both feed in; we take the max so neither under-reports. */
  private capacitorKbHeight = 0;
  private viewportKbHeight = 0;
  private kbListeners: PluginListenerHandle[] = [];
  private viewportListenerCleanup: (() => void) | null = null;
  private hostEl!: HTMLElement;
  /** Polls visualViewport on demand (used from onInputFocus to compensate for late events). */
  private forceKbRecompute: (() => void) | null = null;
  private resendTimer: ReturnType<typeof setInterval> | null = null;
  /** Tracks pending focus-scroll timeouts so we can clear them in ngOnDestroy. */
  private focusScrollTimers: ReturnType<typeof setTimeout>[] = [];
  private destroyed = false;
  /** Tracks how the sheet was closed so we can fire one analytics event in ngOnDestroy. */
  private outcome: Outcome = 'dismissed';

  constructor() {
    inject(ScrollLockService).acquireForLifetime();

    // We hold a direct reference to the host element so the keyboard listeners can
    // write `--kb-height` *synchronously* via el.style.setProperty (the only API that
    // works for CSS custom properties — Renderer2.setStyle silently no-ops on `--*`).
    this.hostEl = inject(ElementRef<HTMLElement>).nativeElement;

    // Capacitor's Keyboard plugin only fires on native; resize: 'none' in capacitor.config
    // means the WebView doesn't shrink, so we manually pad the host to keep the sheet visible.
    if (this.platform.isNative) {
      void this.bindKeyboardListeners();
    }

    // VisualViewport API works everywhere a soft keyboard exists (mobile web Safari/Chrome,
    // Capacitor WebView). Primary signal on web; fallback on native for OEMs where the
    // Capacitor plugin lags or reports 0.
    this.bindVisualViewportListener();

    // Returning users land on the password path with the form already open.
    if (this.modalService.reason() === 'session-expired') {
      this.mode.set('signin');
      this.emailRevealed.set(true);
    }

    // Single funnel event — split downstream by reason.
    this.analytics.track('auth_modal_opened', { reason: this.modalService.reason() });
  }

  private async bindKeyboardListeners(): Promise<void> {
    try {
      if (this.platform.isIos) {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardWillShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recomputeKbHeight();
          }),
          await Keyboard.addListener('keyboardWillHide', () => {
            this.capacitorKbHeight = 0;
            this.recomputeKbHeight();
          }),
        );
      } else {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardDidShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recomputeKbHeight();
          }),
          await Keyboard.addListener('keyboardDidHide', () => {
            this.capacitorKbHeight = 0;
            this.recomputeKbHeight();
          }),
        );
      }
    } catch {
      // Plugin unavailable (e.g. web) — safe to ignore.
    }
  }

  /** VisualViewport API: the only reliable signal on mobile web, and a useful fallback on native.
   *  When the soft keyboard appears, visualViewport.height shrinks; the difference equals the
   *  obscured area. We also factor in offsetTop in case the layout viewport has been scrolled. */
  private bindVisualViewportListener(): void {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      // The layout viewport's bottom is at innerHeight; the visual viewport's bottom is at
      // offsetTop + height. Anything in between is obscured by the soft keyboard.
      const obscured = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      // 50px threshold filters address-bar fluctuations without missing real keyboards
      // (smallest soft keyboards on Android — emoji-only — are ~180px).
      this.viewportKbHeight = obscured > 50 ? obscured : 0;
      this.recomputeKbHeight();
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    // window.resize is a belt-and-suspenders fallback — some Android Chromes fire it
    // (because the WebView shrinks) without firing visualViewport.resize.
    window.addEventListener('resize', update);
    this.viewportListenerCleanup = () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
    this.forceKbRecompute = update;
    // Sync once at startup in case the keyboard is already up (e.g. modal reopens during typing).
    update();
  }

  private recomputeKbHeight(): void {
    const next = Math.max(this.capacitorKbHeight, this.viewportKbHeight);
    if (next === this.keyboardHeight) return;
    this.keyboardHeight = next;
    // Coalesce style writes through rAF — visualViewport.resize + .scroll +
    // window.resize all fire in close succession during keyboard inflation,
    // and writing --kb-height on a backdrop-filter sheet triggers a fresh
    // GPU snapshot every time. One write per frame is plenty.
    if (this.kbWriteScheduled) return;
    this.kbWriteScheduled = true;
    requestAnimationFrame(() => {
      this.kbWriteScheduled = false;
      if (this.destroyed) return;
      // CRITICAL: use setProperty for CSS custom properties.
      // Renderer2.setStyle silently no-ops on `--*` props (it sets el.style['--kb-height']
      // instead of el.style.setProperty('--kb-height', ...)) — that's why the signal logged
      // the correct height but the sheet didn't move.
      this.hostEl.style.setProperty('--kb-height', `${this.keyboardHeight}px`);
    });
  }
  private kbWriteScheduled = false;

  ngOnDestroy(): void {
    this.destroyed = true;
    for (const l of this.kbListeners) { void l.remove(); }
    this.kbListeners = [];
    this.viewportListenerCleanup?.();
    this.viewportListenerCleanup = null;
    if (this.resendTimer) { clearInterval(this.resendTimer); this.resendTimer = null; }
    for (const t of this.focusScrollTimers) { clearTimeout(t); }
    this.focusScrollTimers = [];
    this.analytics.track('auth_modal_closed', {
      outcome: this.outcome,
      reason: this.modalService.reason(),
    });
  }

  setMode(m: Mode): void {
    this.mode.set(m);
    this.error.set(null);
    this.notice.set(null);
    this.submitAttempted.set(false);
  }

  revealEmail(): void {
    this.emailRevealed.set(true);
    this.analytics.track('auth_email_revealed', { reason: this.modalService.reason() });
  }

  /** Returning-user shortcut: jumps straight into the email form in sign-in mode.
   *  Rendered as a small text link below the OAuth stack so password users
   *  don't have to tap "Continue with email" then flip the tabs. */
  revealSignIn(): void {
    this.emailRevealed.set(true);
    this.mode.set('signin');
    this.error.set(null);
    this.notice.set(null);
    this.submitAttempted.set(false);
    this.analytics.track('auth_signin_link_tapped', { reason: this.modalService.reason() });
  }

  /** Persist the last successful method + close the modal with the right
   *  outcome. Single chokepoint so every success path agrees on the
   *  bookkeeping (analytics outcome, last_auth_method, modal close). */
  private completeAuthSuccess(method: LastAuthMethod): void {
    try {
      localStorage.setItem(LAST_AUTH_KEY, method);
    } catch { /* private mode / quota — non-fatal */ }
    this.outcome = 'success';
    this.modalService.close();
  }

  /** True when the user has typed something — used to guard accidental backdrop dismissals. */
  hasFormContent = computed(() => this.email().length > 0 || this.password().length > 0);

  /** Backdrop / close handler. If the user typed something, ask before closing — typed credentials are easy to lose. */
  requestClose(): void {
    if (this.hasFormContent() && !this.emailSent()) {
      const confirmed = typeof window !== 'undefined'
        ? window.confirm("Discard what you've typed?")
        : true;
      if (!confirmed) return;
    }
    this.modalService.close();
  }

  togglePassword(): void { this.showPassword.update(v => !v); }

  /** Tap-anywhere-to-dismiss-keyboard. The native pattern for bottom sheets:
   *  any tap on inert chrome (whitespace, headings, the grabber) blurs the focused
   *  input — which collapses the soft keyboard. Taps on inputs/buttons/links pass
   *  through untouched so they still trigger their own behavior. */
  dismissKeyboardOnTap(ev: MouseEvent): void {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    // Walk up to find an interactive ancestor inside the sheet — if the tap originated on
    // (or inside) one of these, leave focus alone. Everything else dismisses the keyboard.
    if (target.closest('input, textarea, select, button, a, label, [contenteditable="true"]')) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === 'function' &&
        active.matches('input, textarea, [contenteditable="true"]')) {
      active.blur();
    }
  }

  /** Bound to a delegated pointerdown on the sheet — flips `inputArmed`
   *  the moment the user touches any text-input target, BEFORE focus
   *  commits. Combined with the `--armed` CSS class, this kills the
   *  backdrop-filter snapshot stall on the first-focus frame.
   *  Pointerdown fires for both touch and mouse on iOS WKWebView. */
  onSheetPointerDown(ev: PointerEvent): void {
    if (this.inputArmed()) return;
    const t = ev.target as HTMLElement | null;
    if (!t) return;
    if (t.matches('input, textarea, [contenteditable="true"]')) {
      this.inputArmed.set(true);
    }
  }

  /** When an input gains focus, re-poll the visualViewport so --kb-height catches
   *  up — iOS Safari's `resize` event for the soft keyboard can lag 150-500ms,
   *  sometimes never fires inside transformed containers. We deliberately do NOT
   *  call scrollIntoView({behavior:'smooth'}) here: the smooth-scroll animation
   *  runs concurrently with the keyboard inflation animation and produces a
   *  visible 800ms+ stutter on the first focus. The browser's native
   *  scrollIntoView-to-focused-input behaviour handles the common case fine. */
  onInputFocus(_ev: FocusEvent): void {
    const repoll = this.forceKbRecompute;
    if (!repoll) return;
    const id1 = setTimeout(() => {
      this.focusScrollTimers = this.focusScrollTimers.filter(t => t !== id1);
      if (this.destroyed) return;
      repoll();
    }, 300);
    const id2 = setTimeout(() => {
      this.focusScrollTimers = this.focusScrollTimers.filter(t => t !== id2);
      if (this.destroyed) return;
      repoll();
    }, 600);
    this.focusScrollTimers.push(id1, id2);
  }

  /**
   * Bound to the sheet's `animationend` event. Flips `sheetSettled` once the
   * slide-in completes so the CSS can drop `will-change: transform`. We filter
   * by `animationName` because animationend bubbles from descendants too —
   * the password-toggle button has its own active-state animation, and the
   * confirmation envelope check has a draw-in keyframe.
   */
  onSheetAnimationEnd(ev: AnimationEvent): void {
    if (ev.target !== ev.currentTarget) return;
    if (ev.animationName !== 'am-slide' && ev.animationName !== 'am-fade-in') return;
    this.sheetSettled.set(true);
  }

  toggleMagicLink(): void {
    this.useMagicLink.update(v => !v);
    this.emailRevealed.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.submitAttempted.set(false);
  }

  async submitEmail(): Promise<void> {
    if (this.loading()) return;
    this.submitAttempted.set(true);
    if (!this.formValid()) {
      // Field-level errors will now render via emailError/passwordError computeds.
      return;
    }
    if (this.useMagicLink()) {
      await this.sendMagicLink();
      return;
    }
    this.error.set(null);
    this.loading.set(true);
    try {
      if (this.mode() === 'signup') {
        const { session } = await this.auth.signUpWithEmail(this.email().trim(), this.password());
        this.analytics.track('sign_up', { method: 'email' });
        await this.successHaptic();
        if (session) {
          // Email-confirmation disabled in Supabase — user is already signed in.
          // Skip the "check your email" wall: the whole point of the lazy-verification
          // change. The verify-email banner takes over from here at the app shell.
          this.completeAuthSuccess('email');
          return;
        }
        // No session = either (a) confirmation email pending OR (b) Supabase's
        // anti-enumeration response for an existing email. Show an ambiguous
        // "check your email" screen with both paths surfaced.
        this.sentEmail.set(this.email().trim());
        this.sentPassword = this.password();
        this.emailSent.set(true);
        this.startResendCooldown();
      } else {
        await this.auth.signInWithEmail(this.email().trim(), this.password());
        this.analytics.track('login', { method: 'email' });
        await this.successHaptic();
        this.completeAuthSuccess('email');
      }
    } catch (err: any) {
      const msg = this.extractMessage(err);
      this.error.set(msg ? `${this.mode() === 'signup' ? 'Sign-up' : 'Sign-in'} failed: ${msg}` : 'Authentication failed. Please try again.');
      this.outcome = 'error_bail';
      this.reportAuthError('email', err);
      await this.errorHaptic();
    } finally {
      this.loading.set(false);
    }
  }

  /** Passwordless. Same call handles both first-time signups and returning users (shouldCreateUser=true). */
  async sendMagicLink(): Promise<void> {
    if (this.loading()) return;
    this.submitAttempted.set(true);
    if (!this.emailValid()) { return; }
    this.error.set(null);
    this.loading.set(true);
    this.magicLinkLoading.set(true);
    try {
      await this.auth.signInWithOtp(this.email().trim());
      this.sentEmail.set(this.email().trim());
      this.sentPassword = '';
      this.emailSent.set(true);
      this.startResendCooldown();
      this.analytics.track('auth_magic_link_requested', { reason: this.modalService.reason() });
      await this.successHaptic();
    } catch (err: any) {
      const msg = this.extractMessage(err);
      this.error.set(msg ? `Couldn't send the sign-in link: ${msg}` : "Couldn't send the sign-in link. Try again in a moment.");
      this.outcome = 'error_bail';
      this.reportAuthError('email', err);
      await this.errorHaptic();
    } finally {
      this.loading.set(false);
      this.magicLinkLoading.set(false);
    }
  }

  async forgotPassword(): Promise<void> {
    if (!this.emailValid()) { this.emailTouched.set(true); this.error.set('Add a valid email above first.'); return; }
    if (this.resetLoading()) return;
    this.error.set(null);
    this.notice.set(null);
    this.resetLoading.set(true);
    try {
      await this.auth.resetPasswordForEmail(this.email().trim());
      this.notice.set(`If an account exists for ${this.email().trim()}, a reset link is on its way.`);
      this.analytics.track('auth_password_reset_requested');
    } catch (err: any) {
      // Surface only generic errors — don't reveal whether the email is registered.
      this.notice.set(`If an account exists for ${this.email().trim()}, a reset link is on its way.`);
      this.reportAuthError('email', err);
    } finally {
      this.resetLoading.set(false);
    }
  }

  /** Re-trigger the same email path that sent the original message. */
  async resend(): Promise<void> {
    if (this.resendCooldown() > 0) return;
    // Decide flow by what was actually sent — not by the current toggle state,
    // which the user may have flipped while staring at the confirmation screen.
    if (!this.sentPassword) {
      await this.sendMagicLink();
    } else {
      // Use Supabase's dedicated resend endpoint instead of replaying signUp.
      // signUp would re-trigger anti-enumeration logic and (rarely) auto-sign
      // the user in if confirmation was disabled mid-flow. resend() just
      // re-issues the confirmation email — the only thing the user is waiting on.
      try {
        this.loading.set(true);
        await this.auth.resendVerificationEmail(this.sentEmail());
        this.startResendCooldown();
        this.notice.set('Email resent.');
      } catch {
        // Even on failure we surface success copy to dodge enumeration; the
        // cooldown still arms so users don't hammer the endpoint.
        this.startResendCooldown();
        this.notice.set('Email resent.');
      } finally {
        this.loading.set(false);
      }
    }
  }

  /** Edit the email address from the confirmation screen. */
  changeEmail(): void {
    this.emailSent.set(false);
    this.sentPassword = '';
    this.notice.set(null);
    if (this.resendTimer) { clearInterval(this.resendTimer); this.resendTimer = null; }
    this.resendCooldown.set(0);
  }

  /** Deep-link to the user's mail app — eliminates the cold-context-switch friction. */
  openMailApp(): void {
    if (this.platform.isIos) {
      // Apple's "Mail" client URL scheme. If absent, falls through to no-op.
      window.location.href = 'message://';
    } else if (this.platform.isAndroid) {
      // Gmail is near-universal on Android; falls back to a generic intent.
      window.location.href = 'googlegmail://';
    } else {
      window.open('https://mail.google.com', '_blank');
    }
    this.analytics.track('auth_open_mail_clicked');
  }

  private startResendCooldown(): void {
    if (this.resendTimer) clearInterval(this.resendTimer);
    this.resendCooldown.set(30);
    this.resendTimer = setInterval(() => {
      const next = this.resendCooldown() - 1;
      if (next <= 0) {
        this.resendCooldown.set(0);
        if (this.resendTimer) { clearInterval(this.resendTimer); this.resendTimer = null; }
      } else {
        this.resendCooldown.set(next);
      }
    }, 1000);
  }

  async signInWithGoogle(): Promise<void> {
    if (this.loading()) return;
    this.error.set(null);
    this.loading.set(true);
    this.googleLoading.set(true);
    try {
      await this.auth.signInWithGoogle();
      this.analytics.track('login', { method: 'google' });
      await this.successHaptic();
      if (this.platform.isNative) {
        this.completeAuthSuccess('google');
      }
    } catch (err: any) {
      const msg = this.extractMessage(err);
      const code = err?.code != null ? ` (code ${err.code})` : '';
      this.error.set(msg ? `Google sign-in failed: ${msg}${code}` : `Google sign-in failed${code}. Please try again.`);
      this.outcome = 'error_bail';
      this.reportAuthError('google', err);
      await this.errorHaptic();
      this.loading.set(false);
      this.googleLoading.set(false);
    }
  }

  async signInWithApple(): Promise<void> {
    if (this.loading()) return;
    this.error.set(null);
    this.loading.set(true);
    this.appleLoading.set(true);
    try {
      await this.auth.signInWithApple();
      this.analytics.track('login', { method: 'apple' });
      await this.successHaptic();
      if (this.platform.isNative) {
        this.completeAuthSuccess('apple');
      }
    } catch (err: any) {
      // Capacitor / Apple cancellations shouldn't be surfaced as errors
      const code = err?.code ?? err?.error;
      if (code === 'ERR_CANCELED' || code === '1001' || /cancel/i.test(String(err?.message ?? ''))) {
        this.error.set(null);
      } else {
        const msg = this.extractMessage(err);
        const codeSuffix = err?.code != null ? ` (code ${err.code})` : '';
        this.error.set(msg ? `Apple sign-in failed: ${msg}${codeSuffix}` : `Apple sign-in failed${codeSuffix}. Please try again.`);
        this.outcome = 'error_bail';
        this.reportAuthError('apple', err);
        await this.errorHaptic();
      }
    } finally {
      this.loading.set(false);
      this.appleLoading.set(false);
    }
  }

  /** Quick win + brand voice: matches the "Competitive. Premium. Visceral." direction. */
  loadingLabel(): string {
    if (this.useMagicLink()) return 'Sending your link…';
    return this.mode() === 'signup' ? 'Setting up your locker…' : 'Stepping in…';
  }

  primaryLabel(): string {
    if (this.useMagicLink()) return 'Send me a sign-in link';
    return this.mode() === 'signup' ? 'Create account' : 'Sign in';
  }

  private async successHaptic(): Promise<void> { /* haptics removed */ }

  private async errorHaptic(): Promise<void> { /* haptics removed */ }

  private extractMessage(err: any): string | undefined {
    return err?.error?.message ?? err?.error_description ?? err?.message;
  }

  private reportAuthError(provider: 'email' | 'google' | 'apple', err: any): void {
    const msg = this.extractMessage(err) ?? 'unknown';
    const code = err?.code ?? err?.status ?? err?.error?.code ?? 'none';
    void this.crashlytics.recordException(new Error(`auth(${provider}) failed: ${msg}`), {
      provider,
      auth_error_code: String(code),
      auth_error_message: String(msg).slice(0, 200),
      platform: this.platform.isNative ? (this.platform.isIos ? 'ios' : 'android') : 'web',
    });
  }

  @HostListener('document:keydown.escape')
  onEscape(): void { this.requestClose(); }
}
