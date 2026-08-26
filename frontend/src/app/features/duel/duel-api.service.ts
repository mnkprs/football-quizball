import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../core/auth.service';

// ── Types (mirror backend duel.types.ts) ─────────────────────────────────────

export type DuelGameType = 'standard' | 'logo';

export interface DuelPublicQuestion {
  index: number;
  /** question_pool row id — needed to file a problem report. Absent on
   *  LLM-fallback questions that never came from the pool. */
  id?: string;
  question_text: string;
  explanation: string;
  category: string;
  difficulty: string;
  image_url?: string;
  original_image_url?: string;
  /** Per-category render payload, whitelisted server-side.
   *   • GUESS_SCORE — team names + competition/date (scores stripped). Fed to
   *     TeamLogosService.buildMatchMeta to render the real teams + crests.
   *   • PLAYER_ID — the club career rail <so-body-player-id> draws. */
  meta?: {
    home_team?: string;
    away_team?: string;
    competition?: string;
    date?: string;
    career?: Array<{ club: string; from: string; to: string; is_loan?: boolean }>;
  };
}

export interface DuelQuestionResult {
  index: number;
  winner: 'host' | 'guest' | null;
  question_text: string;
  correct_answer: string;
  is_pro_logo?: boolean;
  /** Per-round answer timing, ms from question_started_at to submission.
   *  null if that side never submitted (timeout or lost the race). */
  host_answer_ms?: number | null;
  guest_answer_ms?: number | null;
  /** Set when the question was ended by a skip power rather than answered.
   *  Drives the "opponent skipped" toast and the endscreen power recap. */
  skipped_by?: 'host' | 'guest';
}

export interface DuelReservationInfo {
  reservedAt: string;
  /** Server-clamped to [0, 10]. Used by the floating queue widget countdown. */
  secondsRemaining: number;
  hostAccepted: boolean;
  guestAccepted: boolean;
}

/** Powers usable inside a duel. 50/50 (typed answers) and time_plus (shared
 *  deadline) are deliberately absent. */
export type DuelPowerKey = 'skip' | 'double_points' | 'letter_reveal';

export interface DuelPowerResult {
  power: string;
  /** False when the effect didn't land — e.g. a skip that lost the race to
   *  the opponent's correct answer. The charge is refunded server-side. */
  applied: boolean;
  charges: number;
  lostRace?: boolean;
  skippedIndex?: number;
  armed?: boolean;
  revealed?: Array<{ index: number; char: string }>;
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
  /** The live question. OMITTED (key absent, not null) on slim polls
   *  (`getGame(..., { omitDeck: true })`) — the store caches it from its
   *  initial full fetch and refetches full on any index change. */
  currentQuestion?: DuelPublicQuestion | null;
  currentQuestionIndex: number;
  questionResults: DuelQuestionResult[];
  hostReady: boolean;
  guestReady: boolean;
  gameType: DuelGameType;
  /** Server timestamp marking the start of the current question (ISO 8601);
   *  null when no question is active. The client computes
   *  `deadline = questionStartedAt + questionTimeMs` and renders the timer
   *  from that — so backgrounding/disconnect doesn't pause the deadline. */
  questionStartedAt: string | null;
  /** Per-question deadline window in ms (server constant — currently 30000). */
  questionTimeMs: number;
  /** Server clock at the moment this view was produced. Used to compute
   *  `serverClockOffsetMs = serverNow - clientNow` so device clock skew
   *  doesn't drift the displayed countdown. */
  serverNow: string;
  /** Present only when status === 'reserved' — drives the queue widget. */
  reservation?: DuelReservationInfo;
  /** Endscreen — identifies which side abandoned, from this viewer's PoV.
   *  null when the game finished normally. */
  abandonedBy?: 'me' | 'opponent' | null;
  /** Endscreen — viewer's ELO snapshot. Null for legacy rows / pre-finalize. */
  myEloBefore?: number | null;
  myEloAfter?: number | null;
  opponentEloAfter?: number | null;
  /** Powers state from this viewer's perspective. The opponent's armed 2x is
   *  intentionally visible — a hidden double reads as cheating when it lands. */
  powers?: {
    myArmed2x: boolean;
    opponentArmed2x: boolean;
    myUsed: Record<string, number>;
  };
}

export interface DuelAnswerResult {
  correct: boolean;
  lostRace?: boolean;
  correct_answer?: string;
  explanation?: string;
  winner?: 'host' | 'guest';
  scores?: { host: number; guest: number };
  gameFinished?: boolean;
  gameWinner?: 'host' | 'guest' | 'draw';
  /** Per-answer XP award. Backend returns this on submitAnswer (correct,
   *  wrong, and race-loss paths). Optional to match older callers; consumers
   *  should fall back to 0. */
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

// ── Service ───────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class DuelApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/duel`;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  createGame(gameType?: DuelGameType): Observable<DuelPublicView> {
    return this.http.post<DuelPublicView>(this.base, { gameType }, { headers: this.headers() });
  }

  /**
   * Spend Stepover Points for +1 duel today (Monetization v2 Phase 3).
   * Server-atomic and once/day idempotent; 409 = insufficient_points or
   * bonus_already_active (normal buy-flow states, not errors).
   */
  purchaseBonus(): Observable<{ success: true; remaining_points: number }> {
    return this.http.post<{ success: true; remaining_points: number }>(
      `${this.base}/bonus/purchase`,
      {},
      { headers: this.headers() },
    );
  }

  listMyGames(gameType?: DuelGameType): Observable<DuelGameSummary[]> {
    const options: Record<string, unknown> = { headers: this.headers() };
    if (gameType) options['params'] = { gameType };
    return this.http.get<DuelGameSummary[]>(this.base, options);
  }

  joinQueue(gameType?: DuelGameType): Observable<DuelPublicView> {
    return this.http.post<DuelPublicView>(`${this.base}/queue`, { gameType }, { headers: this.headers() });
  }

  joinByCode(inviteCode: string, gameType?: DuelGameType): Observable<DuelPublicView> {
    return this.http.post<DuelPublicView>(`${this.base}/join`, { inviteCode, gameType }, { headers: this.headers() });
  }

  /** `omitDeck` (W2-B slim polling) sends `?omit_deck=1` so the server leaves
   *  out the immutable question payload — poll ticks fetch only mutable state
   *  while callers re-use the question they cached from a full fetch. */
  getGame(gameId: string, opts?: { omitDeck?: boolean }): Observable<DuelPublicView> {
    const options: { headers: HttpHeaders; params?: { omit_deck: string } } = {
      headers: this.headers(),
    };
    if (opts?.omitDeck) options.params = { omit_deck: '1' };
    return this.http.get<DuelPublicView>(`${this.base}/${gameId}`, options);
  }

  markReady(gameId: string): Observable<DuelPublicView> {
    return this.http.post<DuelPublicView>(`${this.base}/${gameId}/ready`, {}, { headers: this.headers() });
  }

  /** Accept a match-found reservation within the 10s window. */
  acceptGame(gameId: string): Observable<DuelPublicView> {
    return this.http.post<DuelPublicView>(`${this.base}/${gameId}/accept`, {}, { headers: this.headers() });
  }

  submitAnswer(gameId: string, answer: string, questionIndex: number): Observable<DuelAnswerResult> {
    return this.http.post<DuelAnswerResult>(
      `${this.base}/${gameId}/answer`,
      { answer, questionIndex },
      { headers: this.headers() },
    );
  }

  /** Spend a charge on a power inside a live duel (Monetization v3 Phase 2).
   *  The per-duel caps, the skip race arbitration and every refund are
   *  server-side; the client only renders the outcome. */
  usePower(
    gameId: string,
    power: DuelPowerKey,
    questionIndex: number,
  ): Observable<DuelPowerResult> {
    return this.http.post<DuelPowerResult>(
      `${this.base}/${gameId}/power`,
      { power, questionIndex },
      { headers: this.headers() },
    );
  }

  abandonGame(gameId: string): Observable<{ ok: boolean }> {
    return this.http.post<{ ok: boolean }>(`${this.base}/${gameId}/abandon`, {}, { headers: this.headers() });
  }

  timeoutQuestion(gameId: string, questionIndex: number): Observable<{ ok: boolean }> {
    return this.http.post<{ ok: boolean }>(
      `${this.base}/${gameId}/timeout`,
      { questionIndex },
      { headers: this.headers() },
    );
  }
}
