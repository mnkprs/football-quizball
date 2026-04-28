import { Component, inject, signal, OnInit, OnDestroy, computed, viewChild, ElementRef, ChangeDetectionStrategy, DestroyRef, Injector } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { skip } from 'rxjs/operators';
import { Router, RouterLink, ActivatedRoute } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { LanguageService } from '../../core/language.service';
import { SoloApiService, LeaderboardEntry } from '../../core/solo-api.service';
import { AchievementsApiService, Achievement } from '../../core/achievements-api.service';
import { MatchHistoryApiService, MatchHistoryEntry } from '../../core/match-history-api.service';
import { getEloTier, nextTierThreshold, xpForLevel } from '../../core/elo-tier';
import { ProfileEditService } from '../../core/profile-edit.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { IapService } from '../../core/iap.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import { PlatformService } from '../../core/platform.service';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state';
import { ConfirmModalComponent } from '../../shared/confirm-modal/confirm-modal';
import { environment } from '../../../environments/environment';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import {
  SoAvatarComponent,
  SoSectionHeaderComponent,
  SoHistoryRowComponent,
  SoProgressCardComponent,
  SoRatingCardComponent,
  type SoHistoryRowData,
} from '../../shared/ui';

/**
 * ELO floor → ceiling pairs for each tier (descending).
 * Used to find the floor of the user's current tier for the progress card.
 * Keep in sync with elo-tier.ts boundaries.
 */
const TIER_BOUNDARIES: ReadonlyArray<readonly [number, number | null]> = [
  [2400, null], [2000, 2399], [1650, 1999], [1300, 1649],
  [1000, 1299], [750, 999], [500, 749],
];

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [
    RouterLink,
    DecimalPipe,
    MatButtonModule, MatIconModule, MatProgressSpinnerModule,
    EmptyStateComponent,
    ConfirmModalComponent,
    SoAvatarComponent, SoSectionHeaderComponent,
    SoHistoryRowComponent, SoProgressCardComponent,
    SoRatingCardComponent,
  ],
  templateUrl: './profile.html',
  styleUrl: './profile.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfileComponent implements OnInit, OnDestroy {
  avatarInput = viewChild<ElementRef<HTMLInputElement>>('avatarInput');

  auth = inject(AuthService);
  pro = inject(ProService);
  lang = inject(LanguageService);
  private router = inject(Router);
  private authModal = inject(AuthModalService);
  private route = inject(ActivatedRoute);
  private soloApi = inject(SoloApiService);
  private achievementsApi = inject(AchievementsApiService);
  private matchHistoryApi = inject(MatchHistoryApiService);
  private profileEdit = inject(ProfileEditService);
  private iap = inject(IapService);
  private shellUi = inject(ShellUiService);
  private refreshSvc = inject(RefreshService);
  private platform = inject(PlatformService);
  private destroyRef = inject(DestroyRef);
  private injector = inject(Injector);
  private http = inject(HttpClient);

  // Account-action state (was in top-nav settings panel)
  showDeleteConfirm = signal(false);
  deleting = signal(false);
  deleteError = signal<string | null>(null);
  readonly buyMeACoffeeUrl = environment.buyMeACoffeeUrl;

  profile = signal<LeaderboardEntry | null>(null);
  duelStats     = signal<{ wins: number; losses: number; rank: number | null } | null>(null);
  logoDuelStats = signal<{ wins: number; losses: number; rank: number | null } | null>(null);
  achievements = signal<Achievement[]>([]);
  matchHistory = signal<MatchHistoryEntry[]>([]);
  loading = signal(true);
  avatarUrl = signal<string | null>(null);
  avatarUploading = signal(false);

  userId = signal<string | null>(null);

  isOwnProfile = computed(() => {
    const uid = this.userId();
    return !uid || uid === this.auth.user()?.id;
  });

  currentUserId = computed(() => this.auth.user()?.id ?? null);

  displayName = computed(() => {
    const p = this.profile();
    if (p?.username) return p.username;
    if (this.isOwnProfile()) {
      const u = this.auth.user();
      return u?.user_metadata?.['full_name'] ?? u?.email ?? 'User';
    }
    return 'Player';
  });

  initials = computed(() => {
    const name = this.displayName();
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  });

  xp = computed(() => this.profile()?.xp ?? 0);
  level = computed(() => this.profile()?.level ?? 1);
  xpLevelStart = computed(() => xpForLevel(this.level()));
  xpNextLevel = computed(() => xpForLevel(this.level() + 1));

  /**
   * Shape MatchHistoryEntry rows for the so-history-row component.
   * Mirrors the mapper in ProfileHistoryComponent — see features/profile-history/
   * for the full version with filter chips. The profile's main-screen list
   * intentionally hides the ELO delta column (MatchHistoryEntry doesn't carry
   * per-match deltas; a backend join with elo_history would light this up later).
   */
  historyRows = computed<Array<SoHistoryRowData & { matchId: string }>>(() => {
    const uid = this.currentUserId();
    if (!uid) return [];
    return this.matchHistory().slice(0, 10).map(m => {
      const isBr = m.match_mode === 'battle_royale' || m.match_mode === 'team_logo_battle';
      const result: SoHistoryRowData['result'] =
        isBr ? 'draw'
        : m.winner_id === null ? 'draw'
        : m.winner_id === uid ? 'win' : 'loss';
      const modeLabel =
        m.match_mode === 'online' ? 'Online' :
        m.match_mode === 'duel' ? 'Duel' :
        m.match_mode === 'logo_duel' ? 'Logo Duel' :
        m.match_mode === 'local' ? '2-Player' :
        m.match_mode === 'battle_royale' ? 'Battle Royale' :
        m.match_mode === 'team_logo_battle' ? 'Team Logo' :
        m.match_mode;
      const opponent = isBr
        ? undefined
        : (m.player1_id === uid ? m.player2_username : m.player1_username);
      const score = isBr
        ? `${m.player1_id === uid ? m.player1_score : m.player2_score} pts`
        : (m.player1_id === uid
            ? `${m.player1_score} - ${m.player2_score}`
            : `${m.player2_score} - ${m.player1_score}`);
      return {
        matchId: m.id,
        mode: modeLabel,
        result,
        elo: 0, // Unknown — column is hidden via so-history-row's [hideElo].
        score,
        opponent,
        time: this.relativeTime(m.played_at),
        initials: modeLabel.slice(0, 2).toUpperCase(),
      };
    });
  });

  /** "2h ago" style relative formatting; beyond a week falls back to Mon D. */
  private relativeTime(iso: string): string {
    const then = new Date(iso).getTime();
    const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
    if (diffSec < 60) return 'just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
    if (diffSec < 604_800) return `${Math.floor(diffSec / 86_400)}d ago`;
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  onHistoryRowClicked(row: SoHistoryRowData & { matchId: string }): void {
    this.router.navigate(['/match', row.matchId]);
  }

  winRecord = computed(() => {
    const userId = this.currentUserId();
    return this.matchHistory().reduce(
      (acc, m) => {
        if (m.match_mode === 'battle_royale' || m.match_mode === 'team_logo_battle') return acc;
        if (m.winner_id === null) acc.draws++;
        else if (m.winner_id === userId) acc.wins++;
        else acc.losses++;
        return acc;
      },
      { wins: 0, draws: 0, losses: 0 },
    );
  });

  achievementsEarned = computed(() => this.achievements().filter(a => a.earned_at).length);

  /** Whole-percent accuracy from lifetime question counts. 0 when no questions answered. */
  accuracy = computed(() => {
    const q = this.profile()?.questions_answered ?? 0;
    const c = this.profile()?.correct_answers ?? 0;
    return q > 0 ? Math.round((c / q) * 100) : 0;
  });

  /** Open the global upgrade modal from the analytics preview's non-Pro CTA. */
  openUpgrade(): void {
    this.pro.triggerContext.set('general');
    this.pro.showUpgradeModal.set(true);
  }

  recentAchievements = computed(() => {
    // filter() guarantees earned_at is non-null, so the sort comparator
    // can use the non-null assertion directly.
    return this.achievements()
      .filter(a => !!a.earned_at)
      .sort((a, b) => b.earned_at!.localeCompare(a.earned_at!))
      .slice(0, 5);
  });

  memberSince = computed(() => {
    const p = this.profile();
    if (!p?.created_at) return null;
    return new Date(p.created_at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  });

  rankTier = computed(() => getEloTier(this.profile()?.elo ?? 1000));

  soloTier = computed(() => {
    const t = this.rankTier();
    return { label: t.label, color: t.color };
  });

  logoQuizTier = computed(() => {
    const t = getEloTier(this.profile()?.logo_quiz_elo ?? 1000);
    return { label: t.label, color: t.color };
  });

  // Dormant — Hardcore Logo Quiz is currently casual/unranked so the rating
  // card was removed from the template. Backend still tracks the ELO; this
  // computed stays so re-enabling the card is a one-line template change.
  logoHardcoreTier = computed(() => {
    const t = getEloTier(this.profile()?.logo_quiz_hardcore_elo ?? 1000);
    return { label: t.label, color: t.color };
  });

  nextTierLabel = computed(() => {
    const elo = this.profile()?.elo ?? 1000;
    const next = nextTierThreshold(elo);
    if (next === null) return null;
    return getEloTier(next).label;
  });

  currentTierStart = computed(() => {
    // Floor of the user's current tier — needed by so-progress-card for fill math.
    const elo = this.profile()?.elo ?? 1000;
    const currentKey = getEloTier(elo).tier;
    const row = TIER_BOUNDARIES.find(([min]) => getEloTier(min).tier === currentKey);
    return row?.[0] ?? 500;
  });

  nextTierElo = computed(() => nextTierThreshold(this.profile()?.elo ?? 1000) ?? (this.profile()?.elo ?? 1000));

  ngOnInit(): void {
    this.shellUi.showTopNavBar.set(true);
    // Silent refresh — re-fetch without flashing the page-level spinner.
    this.refreshSvc.register(() => this.loadProfile(true));
    this.userId.set(this.route.snapshot.paramMap.get('userId'));
    this.auth.sessionReady.then(() => {
      if (this.auth.isLoggedIn()) {
        this.loadProfile();
      } else {
        this.loading.set(false);
      }
    });

    // Refresh profile data when the user saves edits via top-nav's edit panel.
    // skip(1) drops the initial value emit so we only react to subsequent saves.
    toObservable(this.profileEdit.savedTrigger, { injector: this.injector })
      .pipe(skip(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.isOwnProfile()) this.loadProfile();
      });
  }

  ngOnDestroy(): void {
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  async loadProfile(silent = false): Promise<void> {
    const paramUserId = this.route.snapshot.paramMap.get('userId');
    const userId = paramUserId ?? this.auth.user()?.id ?? null;
    if (!userId) { this.loading.set(false); return; }
    if (!silent) this.loading.set(true);
    try {
      const [profileRes, achievementsRes, matchHistoryRes, avatarUrl] = await Promise.all([
        firstValueFrom(this.soloApi.getProfile(userId)).catch(() => ({ profile: null, blitz_stats: null, mayhem_stats: null, duel_stats: null, logo_duel_stats: null, history: [] })),
        firstValueFrom(this.achievementsApi.getForUser(userId)).catch(() => [] as Achievement[]),
        firstValueFrom(this.matchHistoryApi.getHistory(userId)).catch(() => [] as MatchHistoryEntry[]),
        this.auth.fetchAvatarUrl(userId).catch(() => null),
      ]);
      this.profile.set(profileRes?.profile ?? null);
      this.duelStats.set(profileRes?.duel_stats ?? { wins: 0, losses: 0, rank: null });
      this.logoDuelStats.set(profileRes?.logo_duel_stats ?? { wins: 0, losses: 0, rank: null });
      this.achievements.set(achievementsRes);
      this.matchHistory.set(matchHistoryRes);
      this.avatarUrl.set(avatarUrl);
    } catch {
      this.profile.set(null);
    } finally {
      if (!silent) this.loading.set(false);
    }
  }

  triggerAvatarUpload(): void {
    if (!this.isOwnProfile()) return;
    this.avatarInput()?.nativeElement.click();
  }

  async onAvatarFileChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const userId = this.auth.user()?.id;
    if (!userId) return;
    this.avatarUploading.set(true);
    try {
      const url = await this.auth.uploadAvatar(userId, file);
      this.avatarUrl.set(url);
    } catch {
      // silently ignore
    } finally {
      this.avatarUploading.set(false);
      input.value = '';
    }
  }

  openMatchDetail(match: MatchHistoryEntry): void {
    this.router.navigate(['/match', match.id]);
  }

  openSubscriptionManagement(): void {
    const url = this.platform.isIos
      ? 'itms-apps://apps.apple.com/account/subscriptions'
      : 'https://play.google.com/store/account/subscriptions';
    window.open(url, '_system');
  }

  async restorePurchases(): Promise<void> {
    await this.iap.restore();
  }

  async signOut(): Promise<void> {
    await this.auth.signOut();
    this.router.navigate(['/']);
  }

  managePro(): void {
    this.pro.showUpgradeModal.set(true);
  }

  async confirmDeleteAccount(): Promise<void> {
    this.deleting.set(true);
    this.deleteError.set(null);
    try {
      const token = this.auth.accessToken();
      await firstValueFrom(
        this.http.delete(`${environment.apiUrl}/api/profile/account`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      await this.auth.signOut();
      this.router.navigate(['/']);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete account. Please try again.';
      this.deleteError.set(msg);
    } finally {
      this.deleting.set(false);
      this.showDeleteConfirm.set(false);
    }
  }

  goToLogin(): void {
    this.authModal.open();
  }

  /** Hero pencil entry point. Top-nav owns the actual edit panel UI. */
  openEdit(): void {
    this.profileEdit.open();
  }

}
