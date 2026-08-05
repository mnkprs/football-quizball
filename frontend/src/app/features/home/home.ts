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
import {
  SoModeCardComponent,
  SoModeRowComponent,
  SoMultiplayerCardComponent,
  SoSectionHeaderComponent,
} from '@app/shared/ui';
import {
  THEMED_QUIZZES,
  HOME_QUIZ_PREVIEW_COUNT,
  type ThemedQuiz,
} from '../quizzes/themed-quizzes';

@Component({
  selector: 'app-home',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    SoModeCardComponent,
    SoModeRowComponent,
    SoMultiplayerCardComponent,
    SoSectionHeaderComponent,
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

  /** Live count of players currently in a ranked online game. null = unknown / not loaded. */
  onlinePlayers = signal<number | null>(null);

  /** Sub-copy for the Online primary CTA. Surfaces live count when known, falls back otherwise. */
  onlineSub = computed(() => {
    const n = this.onlinePlayers();
    return n != null && n > 0 ? `${n} online · ranked` : 'Play ranked';
  });

  /** Themed event-quiz catalog (UCL 2026, …): capped preview on home; the full
   *  grouped list lives on /quizzes (the "See all" target). */
  readonly homeQuizzes: readonly ThemedQuiz[] = THEMED_QUIZZES.slice(0, HOME_QUIZ_PREVIEW_COUNT);
  readonly hasMoreQuizzes = THEMED_QUIZZES.length > HOME_QUIZ_PREVIEW_COUNT;

  private userElo(): number { return this.store.elo(); }
  private eloRank(): string {
    const r = this.store.rank();
    return r != null ? String(r) : '—';
  }

  soloHint = computed(() => {
    const t = this.lang.t();
    if (!this.auth.isLoggedIn()) return `${t.btnSoloDesc} · ${t.loginRequired}`;
    return `${t.soloStatsHint} ${this.userElo()} · ${t.rankLabel} #${this.eloRank()}`;
  });

  duelHint = computed(() => {
    if (!this.auth.isLoggedIn()) return '1v1 · Login required';
    if (this.pro.isPro()) return '1v1 · Unlimited';
    const left = this.duelQuota.dailyDuelsRemaining();
    return left > 0 ? `1v1 · ${left} free today` : '1v1 · Come back tomorrow';
  });

  soloBadge = computed(() => {
    if (!this.auth.isLoggedIn() || !this.store.profile()) return undefined;
    return `ELO ${this.userElo()}`;
  });

  duelBadge = computed(() => {
    if (!this.auth.isLoggedIn()) return undefined;
    const ds = this.store.duelStats();
    if (!ds) return undefined;
    if (ds.wins === 0 && ds.losses === 0) return undefined;
    return `${ds.wins}W · ${ds.losses}L`;
  });

  battleRoyaleBadge = computed(() => {
    if (!this.auth.isLoggedIn() || this.pro.isPro()) return undefined;
    const n = this.pro.trialBattleRoyaleRemaining();
    return n > 0 ? `${n} free` : undefined;
  });

  ngOnInit(): void {
    this.auth.sessionReady.then(() => {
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

  hasActive2PlayerGame(): boolean {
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
  /** Navigate to a themed quiz (UCL 2026, …) from the "Football Quizzes" section.
   *  Owned quizzes open directly; locked ones open the Stepover Points unlock modal. */
  goQuiz(quiz: ThemedQuiz): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: quiz.config.id });
    if (this.store.isQuizUnlocked(quiz.quizKey)) {
      this.router.navigate([quiz.route]);
    } else {
      this.quizUnlock.open(quiz);
    }
  }
  /** "See all" → the full themed-quiz catalog page. */
  goQuizzes(): void {
    this.analytics.track('select_content', { content_type: 'home_section', item_id: 'quizzes_see_all' });
    this.router.navigate(['/quizzes']);
  }
  goBattleRoyale(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'battle_royale' });
    this.router.navigate(['/battle-royale']);
  }
  goDuel(): void {
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: 'duel' });
    this.router.navigate(['/duel']);
  }
  goBlitz(): void { /* locked — noop */ }
}
