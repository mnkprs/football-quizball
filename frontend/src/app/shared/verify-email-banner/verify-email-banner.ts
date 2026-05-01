import { Component, inject, computed, signal, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { AnalyticsService } from '../../core/analytics.service';

/**
 * Thin top banner that nudges users to verify their email after the
 * lazy-verification signup path. The banner is informational, never
 * blocking — gameplay stays open the whole time. Dismissal is scoped to
 * the user id (not global) so signing into another account re-shows it.
 *
 * Visibility rules:
 *   - User is signed in
 *   - User has an email (excludes Apple Hide-My-Email-only edge cases that
 *     never expose a real address; nothing to verify there)
 *   - `email_confirmed_at` is null  (canonical Supabase verification field;
 *     fallback to `confirmed_at` for legacy users)
 *   - Not already dismissed for this user id this session
 */
const DISMISS_KEY_PREFIX = 'verify_banner_dismissed:';

@Component({
  selector: 'app-verify-email-banner',
  standalone: true,
  templateUrl: './verify-email-banner.html',
  styleUrl: './verify-email-banner.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VerifyEmailBannerComponent {
  private auth = inject(AuthService);
  private analytics = inject(AnalyticsService);

  /** Per-render version stamp — bumping it re-evaluates the dismissed check
   *  after the user taps "Dismiss" without needing to listen on storage. */
  private dismissTick = signal(0);

  resending = signal(false);
  resendNotice = signal<string | null>(null);

  readonly visible = computed(() => {
    const user = this.auth.user();
    if (!user || !user.email) return false;
    const confirmedAt = (user as any).email_confirmed_at ?? (user as any).confirmed_at;
    if (confirmedAt) return false;
    // Touch dismissTick so dismiss() can force a re-eval.
    this.dismissTick();
    try {
      return sessionStorage.getItem(DISMISS_KEY_PREFIX + user.id) !== '1';
    } catch {
      return true;
    }
  });

  async resend(): Promise<void> {
    if (this.resending()) return;
    const email = this.auth.user()?.email;
    if (!email) return;
    this.resending.set(true);
    this.resendNotice.set(null);
    try {
      await this.auth.resendVerificationEmail(email);
      this.resendNotice.set('Sent — check your email.');
      this.analytics.track('auth_verify_resend', { source: 'banner' });
      // The user often verifies before returning to the app; refresh the
      // user object so the banner can disappear without a full app reload.
      void this.auth.refreshUser();
    } catch {
      this.resendNotice.set("Couldn't send. Try again in a moment.");
    } finally {
      this.resending.set(false);
    }
  }

  dismiss(): void {
    const id = this.auth.user()?.id;
    if (!id) return;
    try {
      sessionStorage.setItem(DISMISS_KEY_PREFIX + id, '1');
    } catch { /* private mode — banner stays this session */ }
    this.dismissTick.update(n => n + 1);
    this.analytics.track('auth_verify_banner_dismissed');
  }
}
