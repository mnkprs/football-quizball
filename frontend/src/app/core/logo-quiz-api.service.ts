import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, shareReplay } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

/**
 * Shape of GET /api/logo-quiz/question — intentionally omits answer-revealing
 * fields. team_name / slug / league / country / original_image_url now arrive
 * only on the POST /answer reveal response (see LogoAnswerResponse).
 */
export interface LogoQuestionResponse {
  id: string;
  // MEDIUM is a real question_pool.difficulty value (≈1100 LOGO_QUIZ rows); a
  // high-ELO draw can surface it. chromeDifficulty() normalizes it for display.
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  image_url: string;
  question_elo?: number;
}

export interface LogoAnswerResponse {
  correct: boolean;
  timed_out: boolean;
  correct_answer: string;
  /** Unobscured logo — revealed only after submission. */
  original_image_url?: string;
  /** Metadata revealed only after submission (reveal screen + profile surface). */
  team_metadata?: { slug: string; league: string; country: string };
  elo_before: number;
  elo_after: number;
  elo_change: number;
  /** @deprecated Always undefined since 0.10.0.83 — free-tier ELO is no longer clamped. */
  elo_capped?: boolean;
  rejected_too_fast?: boolean;
  // Streak fields — optional at runtime: absent on backends older than this client.
  /** Current streak after this answer (server-counted). */
  streak?: number;
  /** The player's saved best for this mode after this answer. */
  best_streak?: number;
  /** XP streak bonus paid on this answer (0 when none). */
  streak_bonus_xp?: number;
  /** Present only on a qualifying break (normal mode, lost streak >= 5, no save used yet this session). */
  streak_save?: LogoStreakSaveOffer;
}

export interface LogoStreakSaveOffer {
  lost_streak: number;
  cost: number;
  /** Real percentile from the server, or null below the data threshold — never invent one. */
  beats_percent: number | null;
}

export interface LogoStreakSaveResponse {
  streak: number;
  points_balance: number;
}

export interface TeamLogoEntry {
  name: string;
  image_url: string;
}

/**
 * Anonymous (signed-out) free pool entry. Returned by GET /api/logo-quiz/anon-pool
 * with answers + image URLs baked in so the client can play the 300 free logos
 * entirely offline (no ELO, no leaderboard, no achievements for anon sessions).
 */
export interface LogoAnonPoolEntry {
  id: string;
  // See LogoQuestionResponse.difficulty — the band/pool can include MEDIUM.
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  correct_answer: string;
  image_url: string;
  hard_image_url: string;
  original_image_url: string;
  league: string;
  country: string;
  slug: string;
}

@Injectable({ providedIn: 'root' })
export class LogoQuizApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/logo-quiz`;

  /** Cached team names list (loaded once, shared across subscribers). */
  private teamNames$: Observable<string[]> | null = null;
  /** Cached anon free pool (one network call per app session). */
  private anonPool$: Observable<LogoAnonPoolEntry[]> | null = null;
  /** Cached team→logo map (one network call per app session). */
  private teamLogos$: Observable<TeamLogoEntry[]> | null = null;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token
      ? new HttpHeaders({ Authorization: `Bearer ${token}` })
      : new HttpHeaders();
  }

  getQuestion(difficulty?: string, hardcore = false, sessionId?: string): Observable<LogoQuestionResponse> {
    const parts: string[] = [];
    if (difficulty) parts.push(`difficulty=${difficulty}`);
    if (hardcore) parts.push('hardcore=true');
    if (sessionId) parts.push(`session_id=${encodeURIComponent(sessionId)}`);
    const qs = parts.length ? `?${parts.join('&')}` : '';
    return this.http.get<LogoQuestionResponse>(
      `${this.base}/question${qs}`,
      { headers: this.headers() },
    );
  }

  submitAnswer(
    questionId: string,
    answer: string,
    timedOut = false,
    hardcore = false,
    sessionId?: string,
  ): Observable<LogoAnswerResponse> {
    return this.http.post<LogoAnswerResponse>(
      `${this.base}/answer`,
      { question_id: questionId, answer, timed_out: timedOut, hardcore, session_id: sessionId },
      { headers: this.headers() },
    );
  }

  /** Spend Points to keep the streak that just broke (409 insufficient_points / no_streak_to_save). */
  saveStreak(sessionId: string): Observable<LogoStreakSaveResponse> {
    return this.http.post<LogoStreakSaveResponse>(
      `${this.base}/streak/save`,
      { session_id: sessionId },
      { headers: this.headers() },
    );
  }

  checkAchievements(
    sessionCorrect: number,
    sessionAnswered = 0,
    sessionEloDelta = 0,
    sessionId?: string,
  ): Observable<{ newly_unlocked: Array<{ id: string; name: string; description: string; icon: string; category: string }> }> {
    return this.http.post<{ newly_unlocked: Array<{ id: string; name: string; description: string; icon: string; category: string }> }>(
      `${this.base}/check-achievements`,
      {
        session_correct: sessionCorrect,
        session_answered: sessionAnswered,
        session_elo_delta: sessionEloDelta,
        // Enables the server-side Points drip (idempotent per session).
        session_id: sessionId,
      },
      { headers: this.headers() },
    );
  }

  getTeamNames(): Observable<string[]> {
    if (!this.teamNames$) {
      this.teamNames$ = this.http
        .get<string[]>(`${this.base}/teams`)
        .pipe(shareReplay(1));
    }
    return this.teamNames$;
  }

  /** Public 300-logo pool for signed-out solo play. Cached for the app session. */
  getAnonPool(): Observable<LogoAnonPoolEntry[]> {
    if (!this.anonPool$) {
      this.anonPool$ = this.http
        .get<LogoAnonPoolEntry[]>(`${this.base}/anon-pool`)
        .pipe(shareReplay(1));
    }
    return this.anonPool$;
  }

  /**
   * Full team→logo list (every LOGO_QUIZ row, un-obscured crest).
   * Used by `TeamLogosService` to render crests on non-LogoQuiz surfaces
   * (e.g. the GUESS_SCORE match-meta card). Cached for the app session.
   */
  getTeamLogos(): Observable<TeamLogoEntry[]> {
    if (!this.teamLogos$) {
      this.teamLogos$ = this.http
        .get<TeamLogoEntry[]>(`${this.base}/team-logos`)
        .pipe(shareReplay(1));
    }
    return this.teamLogos$;
  }
}
