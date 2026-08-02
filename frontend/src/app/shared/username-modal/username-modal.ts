import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { UsernameModalService } from '../../core/username-modal.service';
import { ProfileApiService } from '../../core/profile-api.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AuthService } from '../../core/auth.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ScrollLockService } from '../../core/scroll-lock.service';
import { COUNTRIES, Country } from './country-list';
import {
  USERNAME_PATTERN,
  USERNAME_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  COUNTRY_PATTERN,
  BIO_MAX_LENGTH,
} from './profile-validation';

@Component({
  selector: 'app-username-modal',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './username-modal.html',
  styleUrl: './username-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UsernameModalComponent {
  private modalService = inject(UsernameModalService);
  private profileApi = inject(ProfileApiService);
  private profileStore = inject(ProfileStore);
  private auth = inject(AuthService);
  private analytics = inject(AnalyticsService);

  username = '';
  countryCode = '';
  bio = '';
  // Leaderboard-consent gate (App Store guideline 5.1.2): the user must
  // explicitly agree that their username, country and scores are published to
  // the public leaderboard BEFORE the profile (and therefore any score) is
  // uploaded. Save is disabled until this is true; submit() double-guards it.
  consent = false;

  loading = signal(false);
  fieldError = signal<string | null>(null);
  serverError = signal<string | null>(null);
  countryError = signal<string | null>(null);
  bioError = signal<string | null>(null);
  consentError = signal<string | null>(null);

  readonly countries: readonly Country[] = COUNTRIES;
  // Alias keeps the template binding unchanged while the source is the shared constant.
  readonly BIO_MAX = BIO_MAX_LENGTH;

  constructor() {
    inject(ScrollLockService).acquireForLifetime();
  }

  onInput(): void {
    this.serverError.set(null);
    const v = this.username.trim();
    if (v.length > 0 && v.length < USERNAME_MIN_LENGTH) {
      this.fieldError.set('At least 3 characters required');
    } else if (!USERNAME_PATTERN.test(v) && v.length > 0) {
      this.fieldError.set('Only letters, numbers, and underscores');
    } else {
      this.fieldError.set(null);
    }
  }

  onCountryChange(): void {
    this.countryError.set(null);
  }

  onBioInput(): void {
    if (this.bio.length > BIO_MAX_LENGTH) {
      this.bioError.set(`Bio must be ${BIO_MAX_LENGTH} characters or fewer`);
    } else {
      this.bioError.set(null);
    }
  }

  onConsentChange(): void {
    if (this.consent) this.consentError.set(null);
  }

  isValid(): boolean {
    const v = this.username.trim();
    const usernameOk =
      v.length >= USERNAME_MIN_LENGTH &&
      v.length <= USERNAME_MAX_LENGTH &&
      USERNAME_PATTERN.test(v);
    const countryOk = COUNTRY_PATTERN.test(this.countryCode);
    const bioOk = this.bio.trim().length <= BIO_MAX_LENGTH;
    return usernameOk && countryOk && bioOk && this.consent;
  }

  async submit(): Promise<void> {
    if (this.loading()) return;

    // Validate country explicitly so countryError fires even when username is also invalid.
    // isValid() is kept side-effect-free for the disabled-button binding.
    if (!COUNTRY_PATTERN.test(this.countryCode)) {
      this.countryError.set('Please select a country');
      return;
    }

    // Consent is required before any profile/score upload (guideline 5.1.2).
    // Guarded here too so the flow can never write a profile without it, even
    // if the disabled-button binding is bypassed.
    if (!this.consent) {
      this.consentError.set('Please agree before joining the leaderboard');
      return;
    }

    if (!this.isValid()) return;

    this.serverError.set(null);
    this.loading.set(true);
    try {
      const trimmed = this.username.trim();
      await this.profileApi.setProfileSetup({
        username: trimmed,
        country_code: this.countryCode,
        bio: this.bio.trim() || null,
        // Carries the ticked consent to the server, which stamps
        // profiles.leaderboard_consent_at. Every public leaderboard query
        // filters on that stamp, so dismissing this modal (e.g. via the
        // Android back button) leaves the profile unpublished rather than
        // relying on this component being the only gate.
        leaderboard_consent: this.consent,
      });
      this.analytics.track('username_set', {
        has_bio: this.bio.trim().length > 0,
        country: this.countryCode,
      });

      // Refresh both signals the header binds to so it updates without a page reload:
      //  - ProfileStore.profile (read by top-nav `username`)
      //  - auth.user().user_metadata.username (read by top-nav `displayName`)
      await Promise.all([
        this.profileStore.refresh().catch(() => undefined),
        this.auth.refreshUserMetadata({ username: trimmed }).catch(() => undefined),
      ]);

      this.modalService.close();
    } catch (err: unknown) {
      const e = err as Record<string, any>;
      const status = e?.['status'] ?? e?.['error']?.['statusCode'];
      if (status === 409) {
        this.serverError.set('Username already taken — try another');
      } else {
        const apiMsg = e?.['error']?.['message'] ?? e?.['error']?.['error'];
        const msg = apiMsg ?? e?.['message'];
        this.serverError.set(
          msg ? `Couldn't save username: ${msg}` : "Couldn't save username. Please try again.",
        );
      }
    } finally {
      this.loading.set(false);
    }
  }
}
