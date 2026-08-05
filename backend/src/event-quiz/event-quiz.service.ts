import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { getEventQuiz } from './event-quiz.registry';

/** Outcome of an unlock attempt (POST /api/event-quiz/:key/unlock). */
export interface EventQuizUnlockResult {
  unlocked: true;
  /** True when the user already owned it — call was an idempotent no-op (no charge). */
  already_unlocked: boolean;
  /** Stepover Points balance after the spend. */
  remaining_points: number;
}

/** Shape the dedicated frontend event-quiz engine consumes (one per question). */
export interface EventQuizApiQuestion {
  id: string;
  question_text: string;
  options: string[];
  correct_answer: string;
  explanation?: string;
  difficulty?: 'EASY' | 'MEDIUM' | 'HARD';
}

interface PoolRow {
  id: string;
  difficulty: string;
  question: {
    question_text?: string;
    correct_answer?: string;
    wrong_choices?: string[];
    explanation?: string;
  };
}

@Injectable()
export class EventQuizService {
  private readonly logger = new Logger(EventQuizService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  /**
   * Read-only themed fetch of an event's questions from `question_pool`.
   *
   * Filters by the event's category + competition_id + event_year + the
   * generation_version marker (see the registry) and returns only MCQ-shaped rows
   * (correct_answer + 3 wrong_choices). This is a pure SELECT — it never touches
   * `used`, so the dedicated mode can't dead-end and doesn't disturb the general
   * category rotation.
   *
   * The marker is what makes the set *curated*: competition + year alone would
   * also match anything the general generator later emits for the same
   * tournament, silently mixing unreviewed questions into the paid mode.
   */
  async getQuestions(key: string): Promise<EventQuizApiQuestion[]> {
    const cfg = getEventQuiz(key);
    if (!cfg) throw new NotFoundException(`Unknown event quiz "${key}"`);

    const { data, error } = await this.supabaseService.client
      .from('question_pool')
      .select('id, difficulty, question')
      .eq('category', cfg.category)
      .eq('competition_id', cfg.competitionId)
      .eq('event_year', cfg.eventYear)
      .eq('generation_version', cfg.generationVersion)
      .limit(500);

    if (error) {
      this.logger.error(`[event-quiz] ${key} fetch failed: ${error.message}`);
      return [];
    }

    const questions = ((data ?? []) as PoolRow[])
      .map((r) => this.toApiQuestion(r))
      .filter((q): q is EventQuizApiQuestion => q !== null);

    if (questions.length === 0) {
      this.logger.warn(
        `[event-quiz] ${key}: no MCQ questions matched the filter`,
      );
    }
    return questions;
  }

  /** Pool row → API question. Returns null for non-MCQ rows (no/insufficient distractors). */
  private toApiQuestion(row: PoolRow): EventQuizApiQuestion | null {
    const q = row.question;
    const text = q?.question_text?.trim();
    const correct = q?.correct_answer?.trim();
    const wrong = (q?.wrong_choices ?? [])
      .map((w) => (typeof w === 'string' ? w.trim() : ''))
      .filter(Boolean);
    if (!text || !correct || wrong.length < 3) return null;

    return {
      id: row.id,
      question_text: text,
      options: this.shuffle([correct, ...wrong.slice(0, 3)]),
      correct_answer: correct,
      explanation: q.explanation?.trim() || undefined,
      difficulty: row.difficulty as 'EASY' | 'MEDIUM' | 'HARD',
    };
  }

  private shuffle<T>(items: T[]): T[] {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /**
   * Spend Stepover Points to permanently unlock a themed quiz for this user.
   *
   * Cost is read from the registry (server-authoritative — never the request),
   * and the whole check-deduct-record is done atomically in the
   * spend_points_unlock_quiz RPC (FOR UPDATE), so it cannot double-spend, go
   * negative, or re-charge a quiz the user already owns. Already-owned is a
   * success no-op (idempotent), insufficient balance is a 409.
   */
  async unlockQuiz(userId: string, key: string): Promise<EventQuizUnlockResult> {
    const cfg = getEventQuiz(key);
    if (!cfg) throw new NotFoundException(`Unknown event quiz "${key}"`);

    const { data, error } = await this.supabaseService.client.rpc(
      'spend_points_unlock_quiz',
      {
        p_user_id: userId,
        p_quiz_key: key,
        p_points_cost: cfg.pointsCost,
      },
    );

    if (error) {
      this.logger.error(
        `[event-quiz] ${key} unlock RPC failed: ${error.message}`,
      );
      throw new ServiceUnavailableException('Could not unlock quiz');
    }

    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      remaining_points?: number;
      already_unlocked?: boolean;
      available?: number;
      required?: number;
    };

    if (!result.success) {
      if (result.error === 'insufficient_points') {
        throw new ConflictException({
          error: 'insufficient_points',
          message: `Not enough Stepover Points to unlock this quiz (need ${result.required ?? cfg.pointsCost}, have ${result.available ?? 0}).`,
          required: result.required ?? cfg.pointsCost,
          available: result.available ?? 0,
        });
      }
      // user_not_found or any unexpected shape → treat as missing profile.
      throw new NotFoundException('Profile not found');
    }

    return {
      unlocked: true,
      already_unlocked: result.already_unlocked ?? false,
      remaining_points: result.remaining_points ?? 0,
    };
  }
}
