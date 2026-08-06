import { ChangeDetectionStrategy, Component, inject, computed, signal, effect, HostListener, OnInit, Injector, Input } from '@angular/core';
import { NgOptimizedImage, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { A11yModule } from '@angular/cdk/a11y';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { NotificationsApiService } from '../../core/notifications-api.service';
import { LanguageService } from '../../core/language.service';
import { ProService } from '../../core/pro.service';
import { ProfileStore } from '../../core/profile-store.service';
import { ProfileEditService } from '../../core/profile-edit.service';
import { SettingsSheetService } from '../../core/settings-sheet.service';
import { SettingsSheetComponent } from '../settings-sheet/settings-sheet';
import { StreakRewardsModalComponent } from '../streak-rewards-modal/streak-rewards-modal';
import { xpForLevel } from '../../core/elo-tier';
import { environment } from '../../../environments/environment';

/**
 * Refactored top nav (V2 direction):
 *   - Avatar wrapped in a tier-colored circular XP progress ring
 *   - LV badge tucked at bottom-right corner of the avatar
 *   - Inline tier name (e.g. ELITE) + xp / nextLevelXp progress text
 *   - Streak chip (right cluster) when user has an active correct-answer streak
 *   - Logged-out: primary blue Sign In CTA (was a ghost button)
 *
 * Behavioural surface is identical to the previous top-nav: same Edit Profile
 * modal, same SettingsSheetService, same routing — drop-in replacement.
 */
@Component({
  selector: 'app-top-nav',
  standalone: true,
  imports: [RouterLink, NgOptimizedImage, A11yModule, SettingsSheetComponent, StreakRewardsModalComponent, DecimalPipe],
  templateUrl: './top-nav.html',
  styleUrl: './top-nav.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TopNavComponent implements OnInit {
  /** When false, the visual bar hides but the Edit Profile modal still
   *  renders so other surfaces (e.g. /profile pencil → ProfileEditService)
   *  can trigger it from anywhere. */
  @Input() showBar = true;

  auth = inject(AuthService);
  lang = inject(LanguageService);
  pro = inject(ProService);
  store = inject(ProfileStore);
  readonly notificationsApi = inject(NotificationsApiService);
  private profileEdit = inject(ProfileEditService);
  private settingsSheet = inject(SettingsSheetService);
  private authModal = inject(AuthModalService);
  private injector = inject(Injector);

  private http = inject(HttpClient);

  avatarFailed = signal(false);

  /** Streak & rewards sheet, opened by tapping the streak chip. */
  streakOpen = signal(false);

  // Edit profile panel
  editPanelOpen = signal(false);
  editUsername = '';
  editEmail = '';
  editCountryCode = '';
  editSaving = signal(false);
  editError = signal<string | null>(null);
  editSuccess = signal<string | null>(null);
  resetSending = signal(false);

  // ── Tier / XP / level surface ───────────────────────────
  tierColor = computed(() => this.store.tier().color);
  tierGlow = computed(() => this.store.tier().glow);
  /** Uppercased tier display name (e.g. "STARTING XI"). Falls back to "ROOKIE". */
  tierName = computed(() => (this.store.tier().label ?? 'ROOKIE').toUpperCase());
  level = computed(() => this.store.level());
  xp = computed(() => this.store.xp());
  /** Total XP threshold for the *next* level — what we render after the slash. */
  nextLevelXp = computed(() => xpForLevel(this.level() + 1));
  /** SVG circle circumference is 2π·18 ≈ 113.097.
   *  stroke-dashoffset = circumference × (1 − progress). */
  ringOffset = computed(() => {
    const pct = Math.max(0, Math.min(100, this.store.xpProgressPct()));
    return 113.097 * (1 - pct / 100);
  });

  // ── Streak ──────────────────────────────────────────────
  /** Daily-login streak surfaced from ProfileStore. Hidden when 0. */
  streak = computed(() => this.store.dailyStreak());

  // ── Stepover Points ──────────────────────────────────────
  /** Soft-currency balance surfaced from ProfileStore. The chip taps through to
   *  the streak & rewards sheet (claim + spend live there). */
  stepOvrPoints = computed(() => this.store.stepOvrPoints());
  /** Show the rewards chip once the user has a streak or any points — a played-
   *  but-unclaimed user has 0 points but needs the chip to reach the claim. */
  showRewardsChip = computed(() => this.streak() > 0 || this.stepOvrPoints() > 0);
  /** Pulse a nudge dot on the chip when today's reward is claimable. */
  rewardClaimable = computed(() => this.store.streakRewardClaimable());

  // ── Pro state ──────────────────────────────────────────
  proPending = computed(() => this.pro.statusLoading());

  avatarUrl = computed(() => {
    const u = this.auth.user();
    if (!u) return null;
    const fromMeta = u.user_metadata?.['avatar_url'] ?? u.user_metadata?.['picture'];
    if (fromMeta) return fromMeta as string;
    const idData = u.identities?.[0]?.identity_data as Record<string, unknown> | undefined;
    const fromIdentity = idData?.['avatar_url'] ?? idData?.['picture'];
    return typeof fromIdentity === 'string' ? fromIdentity : null;
  });

  initials = computed(() => {
    const name = this.store.profile()?.username ?? this.auth.user()?.email ?? 'Player';
    const parts = String(name).split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return String(name).slice(0, 2).toUpperCase();
  });

  ngOnInit(): void {
    // Re-load profile when user signs in (e.g. via auth modal on home page)
    effect(() => {
      const loggedIn = this.auth.isLoggedIn();
      if (loggedIn) {
        this.store.loadProfile();
        this.pro.ensureLoaded();
      }
    }, { injector: this.injector });

    // Other surfaces (profile page hero pencil, profile Account section)
    // request edit via the service. Fire on every *increment* of openTrigger.
    let lastSeen = this.profileEdit.openTrigger();
    effect(() => {
      const t = this.profileEdit.openTrigger();
      if (t !== lastSeen) {
        lastSeen = t;
        if (this.auth.isLoggedIn()) {
          this.openEditPanel();
        }
      }
    }, { injector: this.injector });
  }

  openAuth(): void { this.authModal.open(); }

  openSettings(): void { this.settingsSheet.open(); }
  openStreak(): void {
    // Refresh so the sheet reflects the latest claimable state (e.g. right after
    // finishing today's daily) rather than a stale snapshot.
    void this.store.refresh();
    this.streakOpen.set(true);
  }
  closeStreak(): void { this.streakOpen.set(false); }

  openEditPanel(): void {
    this.editUsername = this.store.profile()?.username ?? '';
    this.editEmail = this.auth.user()?.email ?? '';
    this.editCountryCode = (this.store.profile() as any)?.country_code ?? '';
    this.editError.set(null);
    this.editSuccess.set(null);
    this.editPanelOpen.set(true);
  }

  closeEditPanel(): void {
    this.editPanelOpen.set(false);
    this.editError.set(null);
    this.editSuccess.set(null);
  }

  async saveProfile(): Promise<void> {
    this.editSaving.set(true);
    this.editError.set(null);
    this.editSuccess.set(null);
    const token = this.auth.accessToken();
    const headers = { Authorization: `Bearer ${token}` };

    try {
      const trimmedUsername = this.editUsername.trim();
      if (trimmedUsername && trimmedUsername !== this.store.profile()?.username) {
        await firstValueFrom(
          this.http.patch(`${environment.apiUrl}/api/profile/username`, { username: trimmedUsername }, { headers }),
        );
      }

      const trimmedEmail = this.editEmail.trim();
      if (trimmedEmail && trimmedEmail !== this.auth.user()?.email) {
        await this.auth.updateEmail(trimmedEmail);
      }

      const trimmedCountry = this.editCountryCode.trim().toUpperCase();
      const currentCountry = (this.store.profile() as any)?.country_code ?? '';
      if (trimmedCountry !== currentCountry) {
        await firstValueFrom(
          this.http.patch(`${environment.apiUrl}/api/profile/country`, { country_code: trimmedCountry || null }, { headers }),
        );
      }

      this.editSuccess.set('Profile updated');
      this.store.loadProfile();
      this.profileEdit.notifySaved();
    } catch (err: any) {
      const msg = err?.error?.message ?? err?.message ?? 'Failed to save';
      this.editError.set(msg);
    } finally {
      this.editSaving.set(false);
    }
  }

  async resetPassword(): Promise<void> {
    this.resetSending.set(true);
    this.editError.set(null);
    this.editSuccess.set(null);
    try {
      const email = this.auth.user()?.email;
      if (!email) throw new Error('No email on account');
      await this.auth.resetPasswordForEmail(email);
      this.editSuccess.set('Password reset email sent to ' + email);
    } catch (err: any) {
      this.editError.set(err?.message ?? 'Failed to send reset email');
    } finally {
      this.resetSending.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.editPanelOpen()) {
      this.closeEditPanel();
    }
  }
}
