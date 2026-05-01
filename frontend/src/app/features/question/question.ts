import { Component, inject, computed, signal, OnDestroy, HostListener, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule, NgOptimizedImage } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { GameApiService } from '../../core/game-api.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { createReportCooldown } from '../../core/report-cooldown';
import { LanguageService } from '../../core/language.service';

@Component({
  selector: 'app-question',
  standalone: true,
  imports: [CommonModule, FormsModule, NgOptimizedImage],
  templateUrl: './question.html',
  styleUrl: './question.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuestionComponent implements OnDestroy {
  store = inject(GAME_STORE_TOKEN, { optional: true }) ?? inject(GameStore);
  gameApi = inject(GameApiService);
  lang = inject(LanguageService);
  private logoApi = inject(LogoQuizApiService);
  private destroyRef = inject(DestroyRef);
  answer = '';

  private reportCooldown = createReportCooldown();
  reportDisabled = this.reportCooldown.disabled;
  problemReported = this.reportCooldown.reported;

  question = this.store.currentQuestion;

  // ─── Logo Quiz: searchable team-name select ───────────────────
  // Mirrors the solo logo-quiz UX (shared/game-question). Free-text
  // input + suggestion dropdown; server still fuzzy-matches on submit
  // so missing/aliased names ("Inter" vs "Internazionale") still score.
  teamNames = signal<string[]>([]);
  logoSearchQuery = signal('');
  logoDropdownOpen = signal(false);

  filteredTeams = computed(() => {
    const query = this.logoSearchQuery().toLowerCase().trim();
    const names = this.teamNames();
    if (!query || query.length < 2) return [];
    return names.filter((n) => n.toLowerCase().includes(query)).slice(0, 8);
  });

  constructor() {
    // Cached via shareReplay(1) — second consumer pays nothing after first load.
    this.logoApi
      .getTeamNames()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((names) => this.teamNames.set(names));
  }

  categoryLabel = computed(() => {
    const t = this.lang.t();
    const labels: Record<string, string> = {
      HISTORY: t.catHistoryQ,
      PLAYER_ID: t.catPlayerIdQ,
      LOGO_QUIZ: t.catLogoQuizQ,
      HIGHER_OR_LOWER: t.catHigherLowerQ,
      GUESS_SCORE: t.catGuessScoreQ,
      TOP_5: t.catTop5Q,
      GEOGRAPHY: t.catGeographyQ,
      GOSSIP: t.catGossipQ,
    };
    return labels[this.question()?.category ?? ''] ?? '';
  });

  currentPoints = computed(() => {
    const board = this.store.boardState();
    const qId = this.store.currentQuestionId();
    if (!board || !qId) return this.question()?.points ?? 0;
    const cell = board.board.flat().find((c: { question_id: string; points: number }) => c.question_id === qId);
    return cell?.points ?? this.question()?.points ?? 0;
  });

  showLifeline = computed(() => {
    if (!this.question()?.fifty_fifty_applicable) return false;
    const player = this.store.currentPlayer();
    return !player?.lifelineUsed;
  });

  careerPath = computed(() => {
    const meta = this.question()?.meta;
    if (!meta?.['career']) return null;
    return meta['career'] as Array<{ club: string; from: string; to: string; is_loan?: boolean }>;
  });

  matchMeta = computed(() => {
    const meta = this.question()?.meta;
    if (!meta?.['home_team']) return null;
    return meta as { home_team: string; away_team: string; competition: string; date: string };
  });

  difficultyBadgeClass = computed(() => {
    const diff = this.question()?.difficulty;
    if (diff === 'EASY') return 'bg-win/10 text-win border border-win/50';
    if (diff === 'MEDIUM') return 'bg-yellow-900/50 text-yellow-400 border border-yellow-700';
    return 'bg-loss/10 text-loss border border-loss/50';
  });

  playerDotClass(): string {
    const idx = this.store.boardState()?.currentPlayerIndex ?? 0;
    return idx === 0 ? 'question-player-dot--p1' : 'question-player-dot--p2';
  }

  async submit(): Promise<void> {
    if (!this.answer.trim()) return;
    await this.store.submitAnswer(this.answer.trim());
    this.answer = '';
    this.logoSearchQuery.set('');
    this.logoDropdownOpen.set(false);
  }

  onLogoSearchInput(value: string): void {
    this.answer = value;
    this.logoSearchQuery.set(value);
    this.logoDropdownOpen.set(value.trim().length >= 2);
  }

  selectTeam(team: string): void {
    // Fill-and-confirm (matches solo). Player still has to press Submit —
    // protects against mistaps, which matter more in 2P scoring.
    this.answer = team;
    this.logoSearchQuery.set(team);
    this.logoDropdownOpen.set(false);
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.question-logo-select-wrap')) {
      this.logoDropdownOpen.set(false);
    }
  }

  async submitHol(choice: 'higher' | 'lower'): Promise<void> {
    await this.store.submitAnswer(choice);
  }

  async useLifeline(): Promise<void> {
    await this.store.useLifeline();
  }

  async submitFiftyFifty(option: string): Promise<void> {
    await this.store.submitAnswer(option);
  }

  top5Answer = '';

  async stopTop5Early(): Promise<void> {
    await this.store.stopTop5Early();
  }

  async submitTop5Guess(): Promise<void> {
    if (!this.top5Answer.trim()) return;
    const guess = this.top5Answer.trim();
    this.top5Answer = '';
    await this.store.submitTop5Guess(guess);
  }

  async reportQuestion(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const q = this.question();
    const gameId = this.store.gameId();
    if (!q) return;

    this.reportCooldown.start();
    try {
      await firstValueFrom(this.gameApi.reportProblem({
        questionId: q.id,
        gameId: gameId ?? undefined,
        category: q.category,
        difficulty: q.difficulty,
        points: q.points,
        questionText: q.question_text,
        fiftyFiftyApplicable: q.fifty_fifty_applicable,
        imageUrl: q.image_url ?? undefined,
        meta: q.meta ?? undefined,
      }));
      this.reportCooldown.markReported();
    } catch {
      this.reportCooldown.cancel();
    }
  }

  dismissProblemReported(): void {
    this.reportCooldown.dismiss();
  }

  ngOnDestroy(): void {
    this.reportCooldown.destroy();
  }
}
