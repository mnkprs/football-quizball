import { Component, inject, OnInit, OnDestroy, signal, computed, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { OnlineGameStore } from './online-game.store';
import { ShareService } from '../../core/share.service';
import { TeamLogosService } from '../../core/team-logos.service';
import { GameApiService } from '../../core/game-api.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { createReportCooldown } from '../../core/report-cooldown';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { firstValueFrom } from 'rxjs';
import { BoardComponent } from '../board/board';
import {
  GameQuestionComponent,
  type PlayerInfo,
  type QuestionData,
  type Top5State,
} from '../../shared/game-question/game-question';
import {
  QuestionChromeComponent,
  PlayerCellComponent,
} from '../../shared/question-chrome';

@Component({
  selector: 'app-online-play',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    BoardComponent,
    GameQuestionComponent,
    QuestionChromeComponent,
    PlayerCellComponent,
  ],
  providers: [
    OnlineGameStore,
    // Lets <app-board> (and other shared GAME_STORE_TOKEN consumers) read
    // from this OnlinePlayComponent's OnlineGameStore instance.
    { provide: GAME_STORE_TOKEN, useExisting: OnlineGameStore },
  ],
  templateUrl: './online-play.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnlinePlayComponent implements OnInit, OnDestroy {
  store = inject(OnlineGameStore);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private shareService = inject(ShareService);
  private teamLogos = inject(TeamLogosService);
  private gameApi = inject(GameApiService);
  private logoApi = inject(LogoQuizApiService);

  private readonly reportCooldown = createReportCooldown();
  readonly reportDisabled = this.reportCooldown.disabled;
  readonly problemReported = this.reportCooldown.reported;

  /** Team names for LOGO_QUIZ autocomplete — the shell filters per keystroke.
   *  Online boards carry two LOGO_QUIZ cells, and without this the crest
   *  question was a bare text box while every other mode offers the picker. */
  readonly teamNames = signal<string[]>([]);

  copied = signal(false);
  answer = signal('');
  top5Answer = signal('');
  wrongFeedback = signal(false);
  /** Set while a Delete-Code request is in flight from the waiting screen. */
  deletingCode = signal(false);

  // Tracked timers so ngOnDestroy can clear them. Without this, late-firing
  // setTimeouts after navigation away from the component still attempt to
  // mutate signals on a destroyed component — noop at runtime, but a stranded
  // handle (and a foot-gun the next time someone wires a side effect in here).
  private wrongFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether current user is ready (derives from host/guest role + view flags) */
  imReady = computed(() => {
    const view = this.store.gameView();
    if (!view) return false;
    return view.myRole === 'host' ? view.hostReady : view.guestReady;
  });

  /** Whether opponent is ready */
  opponentReady = computed(() => {
    const view = this.store.gameView();
    if (!view) return false;
    return view.myRole === 'host' ? view.guestReady : view.hostReady;
  });

  /** Adapt the store's OnlineQuestionDetail → shell's QuestionData. */
  questionDataForShell = computed<QuestionData | null>(() => {
    const ts = this.store.turnState();
    if (!ts) return null;
    const q = ts.question;
    return {
      id: q.id,
      question_id: q.id,
      category: q.category,
      difficulty: q.difficulty,
      question_text: q.question_text,
      image_url: q.image_url ?? undefined,
      fifty_fifty_hint: undefined,
      // Category-specific payloads live under the question's `meta`, which the
      // backend ships whole to the active player. Unpack them the same way the
      // local 2P board (<app-question>) does:
      //  • GUESS_SCORE — home_team/away_team/competition/date, so the match
      //    card renders real teams + crests instead of "Home/Away".
      //  • PLAYER_ID — the club career rail. Left unmapped, the body fell back
      //    to bare `question_text` and the question was unanswerable.
      match_meta: this.teamLogos.buildMatchMeta(q.meta),
      career_path: q.meta?.['career'] as QuestionData['career_path'],
    };
  });

  /** Adapt OnlineTop5Progress → shell's Top5State (computes filled/wrong counts). */
  top5StateForShell = computed<Top5State | null>(() => {
    const ts = this.store.turnState();
    const p = ts?.top5Progress;
    if (!p) return null;
    return {
      filledCount: p.filledSlots.filter((s) => s !== null).length,
      wrongCount: p.wrongGuesses.length,
      filledSlots: p.filledSlots,
      wrongGuesses: p.wrongGuesses.map((w) => ({ name: w.name })),
      complete: p.complete,
      won: p.won,
    };
  });

  /** Top-5 "bank early" appears when the player has ≥1 filled and the round
   *  isn't complete. Mirrors the existing manual visibility rule. */
  top5CanBank = computed<boolean>(() => {
    const s = this.top5StateForShell();
    return !!s && !s.complete && s.filledCount >= 1 && s.filledCount < 5;
  });

  /** Local player → PlayerInfo for the chrome's left scoreboard cell. */
  currentPlayerInfo = computed<PlayerInfo | null>(() => {
    const me = this.store.myPlayer();
    if (!me) return null;
    return { name: me.name, index: 0, score: me.score };
  });

  /** Opponent → PlayerInfo for the chrome's right scoreboard cell. */
  opponentPlayerInfo = computed<PlayerInfo | null>(() => {
    const opp = this.store.opponentPlayer();
    if (!opp) return null;
    return { name: opp.name, index: 1, score: opp.score };
  });

  /** Show the 50/50 lifeline CTA — applicable question, not yet used, no
   *  in-flight options. Mirrors the previous inline condition. */
  showLifeline = computed<boolean>(() => {
    const ts = this.store.turnState();
    if (!ts?.question.fifty_fifty_applicable) return false;
    if (this.store.myPlayer()?.lifelineUsed) return false;
    if (this.store.fiftyFiftyOptions()) return false;
    return true;
  });

  ngOnInit(): void {
    const gameId = this.route.snapshot.params['id'] as string;
    // Warm the team-logo map so GUESS_SCORE crests resolve on the first turn.
    void this.teamLogos.ensureLoaded();
    // Cached via shareReplay(1) — free once any other screen has loaded it.
    this.logoApi.getTeamNames().subscribe((names) => this.teamNames.set(names));
    this.store.loadGame(gameId).then(() => {
      this.store.subscribeRealtime(gameId);
    });
  }

  ngOnDestroy(): void {
    this.store.unsubscribeRealtime();
    this.reportCooldown.destroy();
    if (this.wrongFeedbackTimer) clearTimeout(this.wrongFeedbackTimer);
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
  }

  /** Chrome's report affordance. The button has always rendered here; it just
   *  had no `(reported)` handler, so tapping it did nothing. */
  async onReport(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const ts = this.store.turnState();
    const q = ts?.question;
    if (!q) return;

    this.reportCooldown.start();
    try {
      await firstValueFrom(
        this.gameApi.reportProblem({
          questionId: q.id,
          gameId: this.store.gameView()?.id,
          category: q.category,
          difficulty: q.difficulty,
          points:
            this.store
              .board()
              ?.flat()
              .find((c) => c.question_id === q.id)?.points ?? 0,
          questionText: q.question_text,
          fiftyFiftyApplicable: q.fifty_fifty_applicable,
          imageUrl: q.image_url ?? undefined,
          meta: q.meta ?? undefined,
        }),
      );
      this.reportCooldown.markReported();
    } catch {
      this.reportCooldown.cancel();
    }
  }

  dismissProblemReported(): void {
    this.reportCooldown.dismiss();
  }

  /** Reset the wrongFeedback flash after WRONG_FEEDBACK_MS, replacing any
   *  in-flight timer so back-to-back wrong submits don't queue up multiple
   *  clears. */
  private flashWrongFeedback(): void {
    this.wrongFeedback.set(true);
    if (this.wrongFeedbackTimer) clearTimeout(this.wrongFeedbackTimer);
    this.wrongFeedbackTimer = setTimeout(() => this.wrongFeedback.set(false), 1200);
  }

  goBack(): void {
    this.router.navigate(['/online-game']);
  }

  async markReady(): Promise<void> {
    await this.store.markReady();
  }

  async selectQuestion(questionId: string): Promise<void> {
    this.answer.set('');
    this.top5Answer.set('');
    await this.store.selectQuestion(questionId);
  }

  async submitAnswer(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    const text = this.answer().trim();
    if (!text || this.store.submitting()) return;
    await this.store.submitAnswer(ts.questionId, text);
    if (this.store.phase() === 'question') {
      this.answer.set('');
      this.flashWrongFeedback();
    } else {
      this.answer.set('');
      this.wrongFeedback.set(false);
    }
  }

  async submitHol(choice: 'higher' | 'lower'): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.submitAnswer(ts.questionId, choice);
  }

  async submitFiftyFifty(option: string): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.submitAnswer(ts.questionId, option);
  }

  async useLifeline(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.useLifeline(ts.questionId);
  }

  async submitTop5Guess(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    const text = this.top5Answer().trim();
    if (!text || this.store.submitting()) return;
    await this.store.submitTop5Guess(ts.questionId, text);
    this.top5Answer.set('');
  }

  async stopTop5Early(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.stopTop5Early(ts.questionId);
  }

  armDouble(): void {
    this.store.armDouble();
  }

  /** Single entry point from <app-game-question> for every body's submit
   *  output: body-classic (answerSubmitted), body-mc (optionSelected),
   *  body-hol (holAnswered), body-logo (answerSubmitted). All route to
   *  store.submitAnswer(questionId, text). */
  async onAnswerSubmitted(value: string): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    const text = value?.trim();
    if (!text || this.store.submitting()) return;
    await this.store.submitAnswer(ts.questionId, text);
    // Preserve the wrongFeedback flash on a wrong submission (phase stays
    // 'question' rather than transitioning to 'spectating'/'board').
    if (this.store.phase() === 'question') {
      this.flashWrongFeedback();
    } else {
      this.wrongFeedback.set(false);
    }
  }

  /** body-top-5 (guess) → store.submitTop5Guess. */
  async onTop5Guessed(value: string): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    const text = value?.trim();
    if (!text || this.store.submitting()) return;
    await this.store.submitTop5Guess(ts.questionId, text);
  }

  /** body-top-5 (bank) → store.stopTop5Early. */
  async onTop5Bank(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.stopTop5Early(ts.questionId);
  }

  /** Shell's 50/50 lifeline CTA → store.useLifeline. */
  async onLifelineUsed(): Promise<void> {
    const ts = this.store.turnState();
    if (!ts) return;
    await this.store.useLifeline(ts.questionId);
  }

  /** Shell's 50/50 picker selection → store.submitAnswer with the chosen option. */
  async onFiftyFiftySelected(option: string): Promise<void> {
    const ts = this.store.turnState();
    if (!ts || this.store.submitting()) return;
    await this.store.submitAnswer(ts.questionId, option);
  }

  async continueToBoard(): Promise<void> {
    await this.store.continueToBoard();
  }

  async copyCode(): Promise<void> {
    const code = this.store.inviteCode();
    if (!code) return;
    await this.shareService.copyCode(code);
    this.copied.set(true);
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), 2000);
  }

  async shareLink(): Promise<void> {
    const code = this.store.inviteCode();
    if (!code) return;
    await this.shareService.shareCode('game', code);
  }

  categoryIcon(key: string | undefined): string {
    if (!key) return '❓';
    const icons: Record<string, string> = {
      HISTORY: '📜', PLAYER_ID: '🕵️', HIGHER_OR_LOWER: '📊',
      GUESS_SCORE: '⚽', TOP_5: '🏆', CLUB_COMBO: '🔀', LOGO_QUIZ: '🛡️',
    };
    return icons[key] ?? '❓';
  }

  async abandon(): Promise<void> {
    await this.store.abandonGame();
    this.router.navigate(['/online-game']);
  }

  /**
   * Delete the open invite code from the waiting screen. Mirrors the lobby's
   * delete-code affordance — abandons the host's own outstanding game and
   * routes back to the lobby so the user can immediately create a new one.
   */
  async deleteCode(): Promise<void> {
    if (this.deletingCode()) return;
    this.deletingCode.set(true);
    try {
      await this.store.abandonGame();
      this.router.navigate(['/online-game']);
    } finally {
      this.deletingCode.set(false);
    }
  }
}
