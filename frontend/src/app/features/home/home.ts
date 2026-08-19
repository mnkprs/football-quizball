import { Component, inject, signal, OnInit, computed, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { LanguageService } from '../../core/language.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AnalyticsService } from '../../core/analytics.service';
import { OnlineGameApiService } from '../../core/online-game-api.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { AuthModalService } from '../../core/auth-modal.service';
import {
  SoModeCardComponent,
  SoMultiplayerCardComponent,
  SoSectionHeaderComponent,
  SoQuizShelfComponent,
  SoResumeStripComponent,
  type SoQuizShelfItem,
  type SoQuizTileTone,
  type SoMpEmphasis,
} from '@app/shared/ui';
import {
  THEMED_QUIZZES,
  HOME_QUIZ_PREVIEW_COUNT,
  QUIZ_CATEGORY_ORDER,
  type QuizCategory,
  type ThemedQuiz,
} from '../quizzes/themed-quizzes';

/** From this many catalog entries the shelf gains its scaling chrome:
 *  header count, category filter chips, and the "Browse all" terminal tile. */
const SHELF_SCALE_THRESHOLD = 5;

/** Category → tile badge color pair (home-redesign contract). */
const CATEGORY_TONE: Record<QuizCategory, SoQuizTileTone> = {
  event: 'red',
  competition: 'cyan',
  club: 'mint',
};

@Component({
  selector: 'app-home',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    SoModeCardComponent,
    SoMultiplayerCardComponent,
    SoSectionHeaderComponent,
    SoQuizShelfComponent,
    SoResumeStripComponent,
  ],
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class HomeComponent implements OnInit {
  auth = inject(AuthService);
  lang = inject(LanguageService);
  pro = inject(ProService);
  private duelQuota = inject(DuelQuotaService);
  store = inject(ProfileStore);
  private router = inject(Router);
  private analytics = inject(AnalyticsService);
  private onlineApi = inject(OnlineGameApiService);
  private quizUnlock = inject(QuizUnlockService);
  private authModal = inject(AuthModalService);

  /** Live count of players currently in a ranked online game. null = unknown / not loaded. */
  onlinePlayers = signal<number | null>(null);

  /** True once the restored auth session has been checked — gates the guest
   *  banner so it can't flash for logged-in users during session restore. */
  sessionChecked = signal(false);

  /** Saved local 2-player game exists (read once per visit — the component is
   *  recreated on every navigation, so this stays current). */
  hasSavedLocalGame = signal(false);

  /** Sub-copy for the Online CTA: live count when known, honest fallbacks otherwise. */
  onlineSub = computed(() => {
    const t = this.lang.t();
    if (!this.auth.isLoggedIn()) return t.loginRequired;
    const n = this.onlinePlayers();
    return n != null && n > 0 ? `${n} ${t.onlineCountSuffix}` : t.playRanked;
  });

  localSub = computed(() => {
    const t = this.lang.t();
    return this.auth.isLoggedIn() ? t.sameDevice : t.noAccountNeeded;
  });

  /** Resume state flips the accent gradient onto the Local CTA. */
  mpEmphasis = computed<SoMpEmphasis>(() => (this.hasSavedLocalGame() ? 'secondary' : 'primary'));

  localCta = computed(() => {
    const t = this.lang.t();
    return this.hasSavedLocalGame()
      ? { label: t.resumeLabel, sub: t.sameDevice, icon: 'resume' }
      : { label: t.localLabel, sub: this.localSub(), icon: 'smartphone' };
  });

  heroSubtitle = computed(() => {
    const t = this.lang.t();
    return this.auth.isLoggedIn() ? t.logoQuizHeroSubtitle : t.logoQuizHeroSubtitleGuest;
  });

  /** Themed event-quiz catalog (UCL 2026, …). The shelf shows ALL entries —
   *  it grows sideways, so there is no vertical preview cap anymore. */
  readonly quizCatalog: readonly ThemedQuiz[] = THEMED_QUIZZES;
  /** "See all" appears once the catalog outgrows the old stacked preview. */
  readonly hasMoreQuizzes = THEMED_QUIZZES.length > HOME_QUIZ_PREVIEW_COUNT;

  /** Categories that actually have entries, in canonical display order. */
  readonly populatedCategories: readonly QuizCategory[] = QUIZ_CATEGORY_ORDER.filter((c) =>
    THEMED_QUIZZES.some((q) => q.category === c),
  );

  /** Active category chip ('all' = no filter). */
  chipFilter = signal<'all' | QuizCategory>('all');

  /** Scaling chrome (count, chips, Browse-all tile) from 5+ entries. */
  readonly showScaleChrome = THEMED_QUIZZES.length >= SHELF_SCALE_THRESHOLD;
  readonly showChips = this.showScaleChrome && this.populatedCategories.length >= 2;
  readonly quizCount = this.showScaleChrome ? THEMED_QUIZZES.length : null;

  shelfItems = computed<SoQuizShelfItem[]>(() => {
    const t = this.lang.t();
    const badgeFallback: Record<QuizCategory, string> = {
      event: t.badgeEvent,
      competition: t.badgeCompetition,
      club: t.badgeClub,
    };
    const filter = this.chipFilter();
    const entries = filter === 'all' ? this.quizCatalog : this.quizCatalog.filter((q) => q.category === filter);
    return entries.map((q) => ({
      id: q.config.id,
      title: q.config.title,
      subtitle: q.config.subtitle,
      image: q.config.heroImage,
      badge: q.config.badge ?? badgeFallback[q.category],
      tone: CATEGORY_TONE[q.category],
      locked: !this.store.isQuizUnlocked(q.quizKey),
      cost: q.unlockCost,
    }));
  });

  chipLabel(category: QuizCategory): string {
    const t = this.lang.t();
    const labels: Record<QuizCategory, string> = {
      event: t.chipEvents,
      competition: t.chipCompetitions,
      club: t.chipClubs,
    };
    return labels[category];
  }

  setChip(filter: 'all' | QuizCategory): void {
    this.chipFilter.set(filter);
  }

  private userElo(): number { return this.store.elo(); }

  soloSub = computed(() => {
    const t = this.lang.t();
    return this.auth.isLoggedIn() ? t.soloSubRanked : t.soloSubLoggedOut;
  });

  duelHint = computed(() => {
    const t = this.lang.t();
    if (!this.auth.isLoggedIn()) return t.duelSubLoggedOut;
    if (this.pro.isPro()) return `${t.duelSub} · ${t.duelUnlimited}`;
    const left = this.duelQuota.dailyDuelsRemaining();
    return left > 0 ? `${t.duelSub} · ${left} ${t.duelFreeToday}` : `${t.duelSub} · ${t.duelComeBack}`;
  });

  soloBadge = computed(() => {
    if (!this.auth.isLoggedIn() || !this.store.profile()) return undefined;
    return `${this.lang.t().soloStatsHint} ${this.userElo()}`;
  });

  duelBadge = computed(() => {
    if (!this.auth.isLoggedIn()) return undefined;
    const ds = this.store.duelStats();
    if (!ds) return undefined;
    if (ds.wins === 0 && ds.losses === 0) return undefined;
    return `${ds.wins}W · ${ds.losses}L`;
  });

  /** Ranked shelf (Turn 3 contract): Duel + Solo as stat-chip tiles, then the
   *  SOON tiles (Battle Royale, Blitz) always last — dimmed, non-interactive. */
  rankedItems = computed<SoQuizShelfItem[]>(() => {
    const t = this.lang.t();
    return [
      {
        id: 'duel',
        title: t.modeDuel,
        subtitle: this.duelHint(),
        image: '/duel-mode.png',
        badge: t.badgeRanked,
        tone: 'red',
        stat: this.duelBadge(),
        statTone: 'red',
      },
      {
        id: 'solo',
        title: t.btnSolo,
        subtitle: this.soloSub(),
        image: '/solo-mode.png',
        badge: t.badgeRanked,
        tone: 'gold',
        stat: this.soloBadge(),
        statTone: 'gold',
      },
      {
        id: 'battle_royale',
        title: t.comingSoonRoyale,
        subtitle: t.royaleSoonSub,
        image: '/royale.png',
        badge: t.comingSoon,
        tone: 'soon',
        disabled: true,
      },
      {
        id: 'blitz',
        title: t.comingSoonBlitz,
        subtitle: t.blitzSoonSub,
        image: '/blitz-mode.png',
        badge: t.comingSoon,
        tone: 'soon',
        disabled: true,
      },
    ];
  });

  /** Ranked shelf tap: SOON tiles never emit (disabled at the tile level). */
  onRankedItem(item: SoQuizShelfItem): void {
    if (item.id === 'duel') this.goDuel();
    else if (item.id === 'solo') this.goSolo();
  }

  showGuestBanner = computed(() => this.sessionChecked() && !this.auth.isLoggedIn());

  ngOnInit(): void {
    this.hasSavedLocalGame.set(this.readSavedLocalGame());

    this.auth.sessionReady.then(() => {
      this.sessionChecked.set(true);
      if (this.auth.isLoggedIn()) {
        this.store.loadProfile();
        this.pro.ensureLoaded();
      }
    });

    // Fire-and-forget: live online count for the Online CTA social proof.
    // Endpoint is public (no auth) and server-cached for 15s. Errors are swallowed
    // — onlineSub() falls back to "Play ranked" when the count is null.
    this.onlineApi.getOnlineCount().subscribe({
      next: (res) => this.onlinePlayers.set(res?.count ?? null),
      error: () => this.onlinePlayers.set(null),
    });
  }

  private readSavedLocalGame(): boolean {
    try { return !!localStorage.getItem('quizball_game_id'); } catch { return false; }
  }

  go2Player(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: '2player' });
    this.router.navigate(['/game']);
  }
  goOnline(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'online' });
    this.router.navigate(['/online-game']);
  }
  goSolo(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'solo' });
    this.router.navigate(['/solo']);
  }
  goLogoQuiz(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'logo_quiz' });
    this.router.navigate(['/logo-quiz']);
  }
  /** Shelf tile tap: owned quizzes open directly; locked ones open the
   *  Stepover Points unlock modal (never navigates). */
  onShelfItem(item: SoQuizShelfItem): void {
    const quiz = this.quizCatalog.find((q) => q.config.id === item.id);
    if (quiz) this.goQuiz(quiz);
  }
  goQuiz(quiz: ThemedQuiz): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: quiz.config.id });
    if (this.store.isQuizUnlocked(quiz.quizKey)) {
      this.router.navigate([quiz.route]);
    } else {
      this.quizUnlock.open(quiz);
    }
  }
  /** "See all" / "Browse all" → the full themed-quiz catalog page. */
  goQuizzes(): void {
    this.analytics.track('select_content', { content_type: 'home_section', item_id: 'quizzes_see_all' });
    this.router.navigate(['/quizzes']);
  }
  goDuel(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'duel' });
    this.router.navigate(['/duel']);
  }
  openLogin(): void {
    this.analytics.track('select_content', { content_type: 'home_section', item_id: 'guest_login' });
    this.authModal.open('default');
  }
}
