import { Injectable, signal, computed } from '@angular/core';
import { Subject } from 'rxjs';
import { createClient, SupabaseClient, Session, User } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { environment } from '../../environments/environment';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private supabase: SupabaseClient;
  private _session = signal<Session | null>(null);
  private _user = signal<User | null>(null);

  readonly session = this._session.asReadonly();
  readonly user = this._user.asReadonly();
  readonly isLoggedIn = computed(() => !!this._user());
  readonly accessToken = computed(() => this._session()?.access_token ?? null);

  /**
   * Emits once per actual sign-in action (email, OTP, Google, Apple) — NOT on
   * session restore at boot (INITIAL_SESSION) and NOT on token refreshes.
   * Supabase can re-fire SIGNED_IN for the same session (e.g. on tab refocus),
   * so emissions are deduped by user id until a SIGNED_OUT resets the guard.
   */
  readonly freshSignIn$: Subject<User> = new Subject<User>();
  private lastFreshSignInUserId: string | null = null;

  /** Resolves when the initial session has been restored from storage (e.g. after refresh). */
  readonly sessionReady: Promise<void>;

  /**
   * Promise-chain mutex for serializing Supabase Auth operations
   * (getSession / refresh). Replaces the previous no-op lock — that band-aid
   * silenced `NavigatorLockAcquireTimeoutError` but allowed concurrent token
   * refreshes to race, which produced spurious 401s on physical devices.
   * Each acquire awaits the previous holder, so refreshes serialize cleanly.
   */
  private lockChain: Promise<unknown> = Promise.resolve();

  constructor() {
    this.supabase = createClient(environment.supabaseUrl, environment.supabaseAnonKey, {
      auth: {
        // Promise-chain lock: serializes refresh attempts without depending on
        // the Web Locks API (which times out in Capacitor WebViews and across
        // multiple tabs in strict mode).
        lock: async (_name, _acquireTimeout, fn) => {
          const run = this.lockChain.then(fn, fn);
          this.lockChain = run.catch(() => undefined);
          return run;
        },
        // Use PKCE for browser OAuth — avoids implicit-flow nonce mismatches
        // ("Passed nonce and nonce in id_token should either both exist or not")
        // when redirecting back from Google / Apple.
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
    // Restore session from localStorage — guard must await sessionReady before checking
    this.sessionReady = this.supabase.auth.getSession().then(({ data }) => {
      this._session.set(data.session);
      this._user.set(data.session?.user ?? null);
    }).then(() => undefined);
    // Listen for auth changes
    this.supabase.auth.onAuthStateChange((event, session) => {
      this._session.set(session);
      this._user.set(session?.user ?? null);
      if (event === 'SIGNED_OUT') {
        this.lastFreshSignInUserId = null;
      } else if (event === 'SIGNED_IN' && session?.user && session.user.id !== this.lastFreshSignInUserId) {
        this.lastFreshSignInUserId = session.user.id;
        this.freshSignIn$.next(session.user);
      }
    });

    this.bindNativeAutoRefreshLifecycle();
  }

  /**
   * Returns a non-expired access token, refreshing it if necessary.
   *
   * Why not just read the `accessToken` signal? The signal is a snapshot from
   * the last `onAuthStateChange` event. Calling `getSession()` here forces
   * supabase-js to evaluate expiry and refresh in-place when the JWT is past
   * its proactive-refresh threshold — guaranteeing the caller (our HTTP
   * interceptor) ships a token the backend will accept.
   *
   * Error-path behaviour (getSession() throws — network blip / transient error):
   *   1. Decode the `exp` claim from the cached JWT using atob on the payload
   *      segment (no external dependency required).
   *   2. If the cached token is still valid (exp > now), return it as a safe
   *      fallback so in-flight requests aren't unnecessarily dropped.
   *   3. If the token is expired OR undecodable, clear both signals and return
   *      null so the interceptor (#208) knows to skip header injection and let
   *      the 401 surface to the caller — never ship a stale JWT to the backend.
   *
   * Return contract (preserved for interceptor #208):
   *   Promise<string | null>  — null means "no usable token / treat as unauthenticated"
   */
  async freshToken(): Promise<string | null> {
    try {
      const { data } = await this.supabase.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      // Network blip or transient Supabase Auth error.
      // Inspect the cached token's exp before deciding whether to use it.
      const cached = this._session()?.access_token ?? null;
      if (cached !== null && this.isJwtStillValid(cached)) {
        return cached;
      }
      // Expired or undecodable — clear the stale session so the next call to
      // any authenticated method forces a fresh login rather than retrying
      // with a known-bad token.
      this._session.set(null);
      this._user.set(null);
      return null;
    }
  }

  /**
   * Returns true when the JWT's `exp` claim is in the future.
   * Uses atob on the base64url payload segment — no external JWT library needed.
   * Returns false if the token is malformed or the exp claim is missing.
   */
  private isJwtStillValid(token: string): boolean {
    try {
      const payloadSegment = token.split('.')[1];
      if (!payloadSegment) return false;
      // base64url → base64: replace URL-safe chars then pad to a multiple of 4
      const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      const payload = JSON.parse(atob(padded)) as { exp?: number };
      if (typeof payload.exp !== 'number') return false;
      return payload.exp * 1000 > Date.now();
    } catch {
      return false;
    }
  }

  /**
   * On Capacitor, `autoRefreshToken: true` alone isn't sufficient — the
   * proactive refresh scheduler in supabase-js piggybacks on browser-style
   * `visibilitychange` events that don't fire reliably in a WebView. We
   * mirror the official guidance: explicitly start auto-refresh when the app
   * is foregrounded and stop it on background, so the JWT never silently
   * expires while the user is away from the app.
   *
   * Web builds keep the default scheduler — no-op here.
   */
  private bindNativeAutoRefreshLifecycle(): void {
    if (!Capacitor.isNativePlatform()) return;
    // Initial foreground — guarantee the scheduler is running.
    void this.supabase.auth.startAutoRefresh().catch(() => undefined);

    CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        void this.supabase.auth.startAutoRefresh().catch(() => undefined);
        // Pick up out-of-band changes to the user object — the most common is
        // `email_confirmed_at` flipping after the user taps the verify link
        // in their mail app. Without this, the verify-email banner would
        // stay on screen until the JWT next refreshed (~1h).
        void this.refreshUser();
      } else {
        void this.supabase.auth.stopAutoRefresh().catch(() => undefined);
      }
    }).catch(() => {
      // Capacitor App plugin not available — no-op.
    });
  }

  /**
   * Returns the resulting session if Supabase auto-signed the user in.
   * Two ways `session` can be non-null here:
   *   1. The Supabase project has email-confirmation disabled.
   *   2. The user was already signed in (rare; we don't open the modal then).
   * When `session` is null the caller MUST treat the outcome as ambiguous —
   * it could be "verification email sent" OR Supabase's anti-enumeration
   * response for a duplicate email. The UI copy should not assume "account
   * created" in either case.
   *
   * The `_session` / `_user` signals are updated by `onAuthStateChange`
   * (which fires synchronously inside `signUp` for sign-in events) — no
   * manual signal writes here, otherwise we'd race the listener and risk
   * stomping a fresher session if Supabase's timing ever shifts.
   */
  async signUpWithEmail(email: string, password: string): Promise<{ session: Session | null }> {
    const { data, error } = await this.supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${window.location.origin}/` },
    });
    if (error) throw error;
    return { session: data.session };
  }

  /**
   * Re-issues the signup confirmation email. Mirrors the original signUp's
   * `emailRedirectTo` so the resent link behaves identically to the first one.
   */
  async resendVerificationEmail(email: string): Promise<void> {
    const { error } = await this.supabase.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: `${window.location.origin}/` },
    });
    if (error) throw error;
  }

  /**
   * Force-refreshes the cached `user` from Supabase. The `email_confirmed_at`
   * field flips to a timestamp once the user clicks the verification link in
   * their mail app, but `onAuthStateChange` doesn't always fire when that
   * happens out-of-band (separate app, separate tab). Call this on app
   * foreground / after a successful resend so the verify-email banner
   * disappears as soon as verification lands.
   */
  async refreshUser(): Promise<void> {
    try {
      const { data, error } = await this.supabase.auth.getUser();
      if (error) return;
      if (data.user) this._user.set(data.user);
    } catch {
      // Network blip — ignore; signal stays stale until next refresh.
    }
  }

  async signInWithEmail(email: string, password: string): Promise<void> {
    const { error } = await this.supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }

  /**
   * Passwordless email sign-in. Sends a magic link that works for both new
   * and returning users (Supabase auto-creates the account on first click
   * when shouldCreateUser is true). Eliminates the password-typing friction
   * AND the separate signup-confirmation dead-end — the same email is the
   * sign-in link.
   */
  async signInWithOtp(email: string): Promise<void> {
    const { error } = await this.supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${window.location.origin}/`,
      },
    });
    if (error) throw error;
  }

  async fetchUsernameSet(userId: string): Promise<boolean> {
    const { data } = await this.supabase
      .from('profiles')
      .select('username_set')
      .eq('id', userId)
      .single();
    return (data as { username_set?: boolean } | null)?.username_set ?? false;
  }

  /**
   * Returns both `username_set` and the current `username` so callers can
   * decide whether to (re)open the username modal — e.g. when the stored
   * username is still an Apple Hide-My-Email relay id from a legacy signup.
   */
  async fetchProfileMeta(userId: string): Promise<{ usernameSet: boolean; username: string | null }> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('username_set, username')
      .eq('id', userId)
      .single();
    // Throw on transient errors (network blip, JWT mid-refresh, RLS hiccup) so
    // callers can ignore them instead of mistaking a missing row for
    // "username not set" and re-opening the username modal.
    if (error) throw error;
    const row = data as { username_set?: boolean; username?: string | null } | null;
    return {
      usernameSet: row?.username_set ?? false,
      username: row?.username ?? null,
    };
  }

  async signInWithGoogle(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      const { GoogleAuth } = await import('@southdevs/capacitor-google-auth');
      await GoogleAuth.initialize();
      const googleUser = await GoogleAuth.signIn({
        scopes: ['profile', 'email'],
        serverClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
      });
      // Note: requires "Skip nonce checks" enabled on the Google provider in
      // Supabase — the native @southdevs/capacitor-google-auth SDK doesn't
      // expose the nonce used when issuing the id_token.
      const { error } = await this.supabase.auth.signInWithIdToken({
        provider: 'google',
        token: googleUser.authentication.idToken,
      });
      if (error) throw error;
    } else {
      const redirectUrl = `${window.location.origin}/`;
      const { error } = await this.supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          queryParams: { access_type: 'offline', prompt: 'select_account' },
        },
      });
      if (error) throw error;
    }
  }

  async signInWithApple(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      const { SignInWithApple } = await import('@capacitor-community/apple-sign-in');
      const result = await SignInWithApple.authorize({
        clientId: environment.appleClientId,
        redirectURI: `https://${environment.supabaseUrl.replace('https://', '')}/auth/v1/callback`,
        scopes: 'email name',
      });
      const { error } = await this.supabase.auth.signInWithIdToken({
        provider: 'apple',
        token: result.response.identityToken!,
      });
      if (error) throw error;
    } else {
      const redirectUrl = `${window.location.origin}/`;
      const { error } = await this.supabase.auth.signInWithOAuth({
        provider: 'apple',
        options: { redirectTo: redirectUrl },
      });
      if (error) throw error;
    }
  }

  async fetchAvatarUrl(userId: string): Promise<string | null> {
    const { data } = await this.supabase
      .from('profiles')
      .select('avatar_url')
      .eq('id', userId)
      .single();
    return (data as { avatar_url?: string } | null)?.avatar_url ?? null;
  }

  async uploadAvatar(userId: string, file: File): Promise<string> {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? 'jpg';
    const path = `${userId}/avatar.${ext}`;
    const { error } = await this.supabase.storage
      .from('avatars')
      .upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw error;
    const { data } = this.supabase.storage.from('avatars').getPublicUrl(path);
    const url = `${data.publicUrl}?t=${Date.now()}`;
    await this.supabase.from('profiles').update({ avatar_url: url }).eq('id', userId);
    return url;
  }

  /** Expose the Supabase client for Realtime subscriptions (e.g. online game updates). */
  get supabaseClient(): SupabaseClient {
    return this.supabase;
  }

  async signOut(): Promise<void> {
    await this.supabase.auth.signOut();
  }

  async updateEmail(email: string): Promise<void> {
    const { error } = await this.supabase.auth.updateUser({ email });
    if (error) throw error;
  }

  async resetPasswordForEmail(email: string): Promise<void> {
    const { error } = await this.supabase.auth.resetPasswordForEmail(email);
    if (error) throw error;
  }

  /**
   * Patch the locally-cached Supabase user metadata (e.g. after the user picks
   * a username for the first time) so any signal computed from `auth.user()`
   * — like the top-nav `displayName` — updates immediately, without waiting
   * for a page reload or the next auth event.
   */
  async refreshUserMetadata(patch: Record<string, unknown>): Promise<void> {
    const { data, error } = await this.supabase.auth.updateUser({ data: patch });
    if (error) throw error;
    if (data.user) this._user.set(data.user);
  }

  /**
   * Apple Sign in with Hide-My-Email returns an address of the form
   *   {hex}@privaterelay.appleid.com
   * which is fine for delivery but ugly to display in the UI. This helper
   * lets the UI substitute a friendlier label.
   */
  static isPrivateRelayEmail(email: string | null | undefined): boolean {
    return !!email && /@privaterelay\.appleid\.com$/i.test(email);
  }
}
