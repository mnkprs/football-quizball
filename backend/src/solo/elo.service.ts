import { Injectable } from '@nestjs/common';
import { Difficulty } from '../questions/question.types';
import { DIFFICULTY_ELO } from './solo.types';

@Injectable()
export class EloService {
  private getProvisionalMultiplier(totalAnswered: number): number {
    if (totalAnswered < 30) return 1.5;
    if (totalAnswered < 100) return 1.25;
    return 1.0;
  }

  private getK(elo: number, totalAnswered: number): number {
    const base = elo < 900 ? 40 : elo < 1300 ? 32 : elo < 1800 ? 24 : 16;
    return Math.round(base * this.getProvisionalMultiplier(totalAnswered));
  }

  calculate(
    playerElo: number,
    difficulty: Difficulty,
    correct: boolean,
    timedOut: boolean,
    totalQuestionsAnswered: number,
  ): number {
    const questionElo = DIFFICULTY_ELO[difficulty];
    return this.calculateWithQuestionElo(
      playerElo,
      questionElo,
      correct,
      timedOut,
      totalQuestionsAnswered,
    );
  }

  calculateWithQuestionElo(
    playerElo: number,
    questionElo: number,
    correct: boolean,
    timedOut: boolean,
    totalQuestionsAnswered: number,
  ): number {
    const K = this.getK(playerElo, totalQuestionsAnswered);
    const expected = 1 / (1 + Math.pow(10, (questionElo - playerElo) / 400));
    const actual = correct ? 1 : 0;
    let change = Math.round(K * (actual - expected));
    if (timedOut) change -= 5;
    return change;
  }

  /**
   * Question-side K-factor, decaying with the number of games the question has
   * been scored against (32 → 16 → 8). Mirrors the SQL RPC.
   */
  getKQuestion(eloGames: number): number {
    return eloGames < 30 ? 32 : eloGames < 100 ? 16 : 8;
  }

  /**
   * Reference implementation of the question-side ELO delta.
   *
   * The authoritative, atomic compute lives in the `update_question_elo` RPC
   * (SELECT FOR UPDATE inside a SECURITY DEFINER function); this mirrors it for
   * unit-testing / parity and is NOT the production write path.
   *
   * actualQ is inverted relative to the player side: a correct player answer is
   * a "loss" for the question (actualQ = 0), a wrong answer is a "win" (1).
   * There is no timeout penalty on the question side — timeouts are excluded
   * from question-side updates entirely (guarded in the RPC, so a timed-out
   * answer moves neither question_elo nor elo_games), hence no timedOut param
   * here. Player-side timeout handling is unchanged.
   */
  calculateQuestionEloDelta(
    questionElo: number,
    eloGames: number,
    playerElo: number,
    correct: boolean,
  ): number {
    const expectedQ = 1 / (1 + Math.pow(10, (playerElo - questionElo) / 400));
    const actualQ = correct ? 0 : 1;
    return Math.round(this.getKQuestion(eloGames) * (actualQ - expectedQ));
  }

  applyChange(playerElo: number, change: number): number {
    return Math.max(500, playerElo + change);
  }

  getDifficultyForElo(elo: number): Difficulty {
    if (elo < 900) return 'EASY';
    if (elo < 1300) return 'MEDIUM';
    if (elo < 1800) return 'HARD';
    return 'EXPERT';
  }
}
