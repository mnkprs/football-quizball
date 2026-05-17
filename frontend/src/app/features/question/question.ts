import {
  Component,
  ChangeDetectionStrategy,
  HostListener,
  OnDestroy,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';

import {
  GameQuestionComponent,
  type PlayerInfo,
  type QuestionData,
} from '../../shared/game-question/game-question';
import {
  QuestionChromeComponent,
  PlayerCellComponent,
  TurnIndicatorCellComponent,
} from '../../shared/question-chrome';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { GameApiService } from '../../core/game-api.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { TeamLogosService } from '../../core/team-logos.service';
import { LanguageService } from '../../core/language.service';
import { createReportCooldown } from '../../core/report-cooldown';

/**
 * 2-Player phase-board question screen.
 *
 * Thin adapter — wraps the shared <app-game-question> with the
 * project's <so-question-chrome> for header + meta-strip, populating
 * the strip with a turn-indicator on the left and two player score
 * cells on the right. The chrome is timer-less (2P phase-board is
 * paced socially, not by a per-question clock).
 *
 * Translates the GameStore's domain types (`Question`, `BoardCell`,
 * `Player`) into the shell's public input shapes (`QuestionData`,
 * `PlayerInfo`).
 */
@Component({
  selector: 'app-question',
  standalone: true,
  imports: [
    CommonModule,
    GameQuestionComponent,
    QuestionChromeComponent,
    PlayerCellComponent,
    TurnIndicatorCellComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <so-question-chrome
      modeLabel="2-PLAYER · LOCAL"
      [timer]="null"
      [reportDisabled]="reportDisabled()"
      (closed)="onClose()"
      (reported)="onReport()">

      <ng-container left>
        @if (currentPlayer(); as cp) {
          <so-turn-indicator-cell
            [name]="cp.name"
            [palette]="cp.index === 0 ? p1Palette : p2Palette" />
        }
      </ng-container>

      <ng-container right>
        @if (currentPlayer(); as cp) {
          @if (opponent(); as op) {
            <div class="q2p__scoreboard">
              <so-player-cell
                [name]="cp.name"
                [score]="cp.score ?? 0"
                [active]="true"
                [accent]="cp.index === 0 ? 'accent' : 'ember'" />
              <so-player-cell
                [name]="op.name"
                [score]="op.score ?? 0"
                [active]="false"
                [accent]="op.index === 0 ? 'accent' : 'ember'" />
            </div>
          }
        }
      </ng-container>

      <app-game-question
        mode="2p-local"
        [hostsChrome]="true"
        [question]="questionData()"
        [showPoints]="true"
        [submitting]="store.loading()"
        [doubleArmed]="store.doubleArmed()"
        [showLifeline]="showLifeline()"
        [fiftyFiftyOptions]="store.fiftyFiftyOptions()"
        [top5State]="store.top5State()"
        [reportDisabled]="reportDisabled()"
        [currentPlayer]="currentPlayer()"
        [opponent]="opponent()"
        [teamNames]="teamNames()"
        (answerSubmitted)="onAnswerSubmitted($event)"
        (optionSelected)="onAnswerSubmitted($event)"
        (holAnswered)="onAnswerSubmitted($event)"
        (lifelineUsed)="onUseLifeline()"
        (fiftyFiftySelected)="onAnswerSubmitted($event)"
        (top5Guessed)="onTop5Guessed($event)"
        (top5StopEarly)="onStopTop5Early()"
        (reportClicked)="onReport()"
        (closeClicked)="onClose()" />
    </so-question-chrome>

    @if (problemReported()) {
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
           (click)="dismissProblemReported()">
        <div class="bg-card rounded-2xl p-8 border border-border shadow-2xl max-w-sm text-center backdrop-blur-xl"
             (click)="$event.stopPropagation()">
          <p class="text-foreground font-semibold text-xl mb-1">{{ lang.t().problemReported }}</p>
          <p class="text-muted-foreground text-sm mb-6">Thank you for your feedback</p>
          <button (click)="dismissProblemReported()"
                  class="px-8 py-3 rounded-xl bg-accent text-accent-foreground font-bold hover:bg-accent-light transition-all duration-300 text-base">
            OK
          </button>
        </div>
      </div>
    }
  `,
  styles: [`
    .q2p__scoreboard {
      display: flex;
      gap: 12px;
      align-items: center;
    }
  `],
})
export class QuestionComponent implements OnDestroy {
  readonly store = inject(GAME_STORE_TOKEN, { optional: true }) ?? inject(GameStore);
  readonly lang = inject(LanguageService);
  private readonly gameApi = inject(GameApiService);
  private readonly logoApi = inject(LogoQuizApiService);
  private readonly teamLogos = inject(TeamLogosService);

  /** Avatar palettes for the 2P chrome — P1 (iOS blue) / P2 (loss red) tints. */
  readonly p1Palette = ['#007AFF', '#3395FF'] as const;
  readonly p2Palette = ['#FF3B30', '#FF6B62'] as const;

  private readonly reportCooldown = createReportCooldown();
  readonly reportDisabled = this.reportCooldown.disabled;
  readonly problemReported = this.reportCooldown.reported;

  /** Team names cache for LOGO_QUIZ autocomplete (shell filters per-keystroke). */
  readonly teamNames = signal<string[]>([]);

  /** Chrome's ✕ "Quit session" — bubbles up to <app-game> for walk-off modal. */
  readonly closeRequested = output<void>();

  /**
   * Adapt store's `Question` (id/category/difficulty/points/question_text/
   * image_url/meta?) → shell's `QuestionData`. The category-specific
   * sub-shapes (career_path, match_meta) live under `meta` on the
   * server-side Question and are unpacked here for the body components.
   */
  readonly questionData = computed<QuestionData | null>(() => {
    const q = this.store.currentQuestion();
    if (!q) return null;
    const meta = q.meta as Record<string, unknown> | undefined;
    return {
      id: q.id,
      question_id: q.id,
      category: q.category,
      difficulty: q.difficulty,
      points: this.currentPoints(),
      question_text: q.question_text,
      image_url: q.image_url ?? undefined,
      options: meta?.['options'] as string[] | undefined,
      career_path: meta?.['career'] as QuestionData['career_path'],
      match_meta: this.matchMetaFromMeta(meta),
    };
  });

  private matchMetaFromMeta(
    meta: Record<string, unknown> | undefined,
  ): QuestionData['match_meta'] | undefined {
    if (!meta || !meta['home_team']) return undefined;
    const homeTeam = meta['home_team'] as string;
    const awayTeam = meta['away_team'] as string;
    // Read the `loaded` signal so the computed re-runs once the team-logo
    // map arrives — keeps the body's `match_meta` reactive without coupling
    // the body to the resolver service.
    this.teamLogos.loaded();
    return {
      home_team: homeTeam,
      away_team: awayTeam,
      competition: meta['competition'] as string,
      date: meta['date'] as string,
      home_crest_url: this.teamLogos.resolveCrest(homeTeam),
      away_crest_url: this.teamLogos.resolveCrest(awayTeam),
    };
  }

  /** Points for the current cell on the board (drives the chrome's points pill). */
  readonly currentPoints = computed<number>(() => {
    const board = this.store.boardState();
    const qId = this.store.currentQuestionId();
    if (!board || !qId) return this.store.currentQuestion()?.points ?? 0;
    const cell = board.board.flat().find((c: { question_id: string; points: number }) => c.question_id === qId);
    return cell?.points ?? this.store.currentQuestion()?.points ?? 0;
  });

  /** Map the active player → shell's PlayerInfo (name + index + score). */
  readonly currentPlayer = computed<PlayerInfo | null>(() => {
    const board = this.store.boardState();
    if (!board) return null;
    const idx = board.currentPlayerIndex;
    const p = board.players[idx];
    if (!p) return null;
    return { name: p.name, index: idx, score: p.score };
  });

  /** Map the OTHER player → opponent (consumed by the 2P chrome cell). */
  readonly opponent = computed<PlayerInfo | null>(() => {
    const board = this.store.boardState();
    if (!board) return null;
    const idx = (1 - board.currentPlayerIndex) as 0 | 1;
    const p = board.players[idx];
    if (!p) return null;
    return { name: p.name, index: idx, score: p.score };
  });

  /** Show 50-50 CTA only when applicable AND the current player still has the lifeline. */
  readonly showLifeline = computed<boolean>(() => {
    const q = this.store.currentQuestion();
    if (!q?.fifty_fifty_applicable) return false;
    const board = this.store.boardState();
    if (!board) return false;
    return !board.players[board.currentPlayerIndex]?.lifelineUsed;
  });

  constructor() {
    // Cached via shareReplay(1) — second consumer pays nothing after first load.
    this.logoApi.getTeamNames().subscribe((names) => this.teamNames.set(names));
    // Warm the team-logo map so GUESS_SCORE crests are ready on first question.
    void this.teamLogos.ensureLoaded();
  }

  // ─── EVENT HANDLERS ──────────────────────────────────────────────
  async onAnswerSubmitted(answer: string): Promise<void> {
    if (!answer.trim()) return;
    await this.store.submitAnswer(answer.trim());
  }

  async onUseLifeline(): Promise<void> {
    await this.store.useLifeline();
  }

  async onTop5Guessed(guess: string): Promise<void> {
    if (!guess.trim()) return;
    await this.store.submitTop5Guess(guess.trim());
  }

  async onStopTop5Early(): Promise<void> {
    await this.store.stopTop5Early();
  }

  async onReport(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const q = this.store.currentQuestion();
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

  /** Chrome's ✕ "Quit session" — emits up to <app-game> which owns the walk-off confirmation modal. */
  onClose(): void {
    this.closeRequested.emit();
  }

  /** Tap-anywhere dismissal for the problem-reported popup. */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.problemReported()) this.dismissProblemReported();
  }

  dismissProblemReported(): void {
    this.reportCooldown.dismiss();
  }

  ngOnDestroy(): void {
    this.reportCooldown.destroy();
  }
}
