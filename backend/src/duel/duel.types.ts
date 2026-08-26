import {
  IsString,
  MaxLength,
  IsInt,
  Min,
  IsOptional,
  IsIn,
} from 'class-validator';
import { GeneratedQuestion } from '../questions/question.types';
import type { AnalyticsTags } from '../common/interfaces/question.interface';

export type DuelGameType = 'standard' | 'logo';

// ── DTOs ──────────────────────────────────────────────────────────────────────

export class CreateDuelDto {
  @IsOptional()
  @IsString()
  @IsIn(['standard', 'logo'])
  gameType?: DuelGameType;
}

export class JoinQueueDto {
  @IsOptional()
  @IsString()
  @IsIn(['standard', 'logo'])
  gameType?: DuelGameType;
}

export class JoinDuelByCodeDto {
  @IsString()
  @MaxLength(10)
  inviteCode: string;

  /** The game type the joining player expects — must match the duel's game_type */
  @IsOptional()
  @IsString()
  @IsIn(['standard', 'logo'])
  gameType?: DuelGameType;
}

export class DuelAnswerDto {
  @IsString()
  @MaxLength(500)
  answer: string;

  /** Must match the game's current_question_index — prevents stale submissions */
  @IsInt()
  @Min(0)
  questionIndex: number;
}

// ── Stored types (server-side JSONB) ─────────────────────────────────────────

export interface DuelQuestionResult {
  index: number;
  winner: 'host' | 'guest' | null;
  question_text: string;
  correct_answer: string;
  is_pro_logo?: boolean;
  host_answer?: string | null;
  guest_answer?: string | null;
  /** Milliseconds elapsed between question_started_at and the host's submission.
   *  null when the host never answered (timeout or opponent claimed it). */
  host_answer_ms?: number | null;
  guest_answer_ms?: number | null;
  tags?: AnalyticsTags;
  /** Set when this question was ended by a skip power rather than answered.
   *  Drives the "opponent skipped" toast + the endscreen power recap. */
  skipped_by?: 'host' | 'guest';
}

// ── Public view (correct_answer stripped) ────────────────────────────────────

export interface DuelPublicQuestion {
  index: number;
  /**
   * question_pool row id. Safe to ship — `question_pool` is RLS-locked with no
   * client policy, so the id reveals nothing on its own — and the report
   * endpoint needs it to file against a real row (problem_reports.question_id
   * is a NOT NULL uuid). Absent on LLM-fallback questions that never hit the
   * pool.
   */
  id?: string;
  question_text: string;
  explanation: string;
  category: string;
  difficulty: string;
  image_url?: string;
  original_image_url?: string;
  /**
   * Per-category question payload. Whitelisted field-by-field — the raw pool
   * `meta` also carries answer-adjacent keys, so only what a body needs to
   * RENDER the question ships.
   *
   *  • GUESS_SCORE — team names + competition/date so the client can render
   *    the real teams (and resolve their crests). DELIBERATELY omits
   *    `home_score`/`away_score`: both racers see this live question, so the
   *    score is the answer and must never leave the server.
   *  • PLAYER_ID — the club career rail IS the question; without it the body
   *    falls back to bare `question_text` and the duel is unanswerable.
   */
  meta?: {
    home_team?: string;
    away_team?: string;
    competition?: string;
    date?: string;
    career?: Array<{
      club: string;
      from: string;
      to: string;
      is_loan?: boolean;
    }>;
  };
}

export interface DuelPublicView {
  id: string;
  status: 'waiting' | 'reserved' | 'active' | 'finished' | 'abandoned';
  inviteCode: string | null;
  myRole: 'host' | 'guest';
  myUserId: string;
  hostUsername: string;
  guestUsername: string | null;
  scores: { host: number; guest: number };
  /** The live question. OMITTED (key absent, not null) on `?omit_deck=1` slim
   *  reads — opted-in clients cache it from a full fetch and re-request full
   *  on any currentQuestionIndex change. Always present (object or null) for
   *  clients that don't send the param. */
  currentQuestion?: DuelPublicQuestion | null;
  currentQuestionIndex: number;
  questionResults: DuelQuestionResult[];
  hostReady: boolean;
  guestReady: boolean;
  gameType: DuelGameType;
  /** Server timestamp marking the start of the current question (ISO 8601).
   *  null when no question is active (waiting/reserved/finished). Drives the
   *  client's deadline-based countdown — the client computes
   *  `deadline = questionStartedAt + questionTimeMs` and renders accordingly,
   *  rather than running a paused-on-background local interval. */
  questionStartedAt: string | null;
  /** Per-question deadline window in milliseconds (server constant). */
  questionTimeMs: number;
  /** Server clock at the moment this view was produced. The client computes
   *  `serverClockOffsetMs = serverNow - clientNow` to render an accurate
   *  deadline regardless of device clock skew. */
  serverNow: string;
  /** Present when status === 'reserved' — drives the floating queue widget's
   *  match-found state on the client. Absent for any other status. */
  reservation?: DuelReservationInfo;
  /** Endscreen-only: identifies which side abandoned, from this viewer's PoV.
   *  null when the game finished normally; undefined on older rows. */
  abandonedBy?: 'me' | 'opponent' | null;
  /** Endscreen-only: viewer's ELO snapshot at finalize time. Null when the
   *  duel ended without writing snapshots (legacy rows, pre-migration). */
  myEloBefore?: number | null;
  myEloAfter?: number | null;
  opponentEloAfter?: number | null;
  /** Powers state from THIS viewer's perspective (Monetization v3 Phase 2).
   *  The opponent's armed 2x is intentionally exposed — hidden-information
   *  losses read as cheating, and visible arming invites counter-arming. */
  powers?: {
    myArmed2x: boolean;
    opponentArmed2x: boolean;
    /** Per-duel uses already spent, keyed by power — drives the client's cap
     *  display so a doomed tap is never offered. */
    myUsed: Record<string, number>;
  };
}

export interface DuelAnswerResult {
  correct: boolean;
  /** True when answer was correct but opponent submitted the correct answer first (lost CAS race) */
  lostRace?: boolean;
  correct_answer?: string;
  explanation?: string;
  winner?: 'host' | 'guest';
  scores?: { host: number; guest: number };
  gameFinished?: boolean;
  gameWinner?: 'host' | 'guest' | 'draw';
  xp?: {
    xp_gained: number;
    total_xp: number;
    level: number;
    leveled_up: boolean;
  };
}

export interface DuelGameSummary {
  id: string;
  status: 'waiting' | 'reserved' | 'active' | 'finished' | 'abandoned';
  inviteCode: string | null;
  scores: { host: number; guest: number };
  opponentUsername: string | null;
  updatedAt: string;
  gameType: DuelGameType;
}

export class DuelTimeoutDto {
  @IsInt()
  @Min(0)
  questionIndex: number;
}

/** POST /api/duel/:id/power (Monetization v3 Phase 2). */
export class DuelPowerDto {
  @IsString()
  power: string;

  /** Guards against a stale tap landing on the next question. */
  @IsInt()
  @Min(0)
  questionIndex: number;
}

/** What POST /api/duel/:id/power returns. */
export interface DuelPowerResult {
  power: string;
  /** False when the effect did not land (e.g. a skip that lost the CAS race). */
  applied: boolean;
  /** Charges left for this power after the spend. */
  charges: number;
  /** skip: the opponent claimed the question first — charge refunded, their
   *  point stands, but the per-duel attempt is still spent. */
  lostRace?: boolean;
  /** skip: the question index that was skipped for BOTH players. */
  skippedIndex?: number;
  /** double_points: armed until this player's next claimed question. */
  armed?: boolean;
  /** letter_reveal: revealed (index, char) pairs of the correct answer. */
  revealed?: Array<{ index: number; char: string }>;
}

/** Raw DB row shape */
export interface DuelGameRow {
  id: string;
  invite_code: string | null;
  host_id: string;
  guest_id: string | null;
  status: 'waiting' | 'reserved' | 'active' | 'finished' | 'abandoned';
  questions: GeneratedQuestion[];
  current_question_index: number;
  current_question_answered_by: 'host' | 'guest' | null;
  host_ready: boolean;
  guest_ready: boolean;
  scores: { host: number; guest: number };
  question_results: DuelQuestionResult[];
  pool_question_ids: string[];
  question_started_at: string | null;
  game_type: DuelGameType;
  /** Monetization v3 Phase 2: per-role armed-2x + per-duel attempt counters.
   *  Opponent-visible by design (rides the realtime publication). */
  power_state?: unknown;
  /** Set when matchmaker transitions waiting → reserved. NULL otherwise. */
  reserved_at: string | null;
  /** Acceptance timestamps for the 10s tap-to-enter window. NULL = not yet accepted. */
  host_accepted_at: string | null;
  guest_accepted_at: string | null;
  /** Endscreen fields, added in 20260516105936_duel_endscreen_fields.sql.
   *  abandoned_by: profile id of the player who left when status flipped to abandoned.
   *  *_elo_before / *_elo_after: snapshot of each player's profile.elo at finalize
   *  time. Same value when the duel didn't move ELO (no per-duel ELO formula yet);
   *  differ only on forfeit (-5 penalty path). NULL for legacy rows. */
  abandoned_by: string | null;
  host_elo_before: number | null;
  host_elo_after: number | null;
  guest_elo_before: number | null;
  guest_elo_after: number | null;
  created_at: string;
  updated_at: string;
}

/**
 * Public view extension for the floating queue widget.
 * Surfaces only what the client needs to render the reserved-state UI:
 * remaining seconds and which side has accepted (informational; the server
 * always enforces the deadline).
 */
export interface DuelReservationInfo {
  reservedAt: string;
  /** Seconds left in the 10s window, server-clamped to [0, 10]. */
  secondsRemaining: number;
  hostAccepted: boolean;
  guestAccepted: boolean;
}
