import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';

/** Solo's two modes (Monetization v3): normal = MC-4 ±Score ladder with
 *  powers; hardcore = the ELO mode — free text, zero powers. */
export type SoloMode = 'normal' | 'hardcore';

export interface StartSessionResponse {
  session_id: string;
  user_elo: number;
  mode: SoloMode;
  /** Normal mode: an unfired 2x reserved in a previous session is still armed
   *  and will fire on this session's first correct answer. */
  double_armed?: boolean;
}

export interface NextQuestionResponse {
  question_id: string;
  question_text: string;
  category: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  points: number;
  time_limit: number;
  questions_answered: number;
  current_elo: number;
  // Optional category-specific fields
  options?: string[];
  /** Normal mode: running session Score. */
  session_score?: number;
  image_url?: string;
  career_path?: { club: string; from: string; to: string; is_loan?: boolean }[];
  match_meta?: { competition: string; date: string; home_team: string; away_team: string };
  fifty_fifty_hint?: string;
}

export interface AnswerResponse {
  correct: boolean;
  timed_out: boolean;
  correct_answer: string;
  explanation: string;
  elo_before: number;
  elo_after: number;
  elo_change: number;
  questions_answered: number;
  correct_answers: number;
  /** Normal mode: applied ±Score delta for this answer (post-floor). */
  score_change?: number;
  /** Normal mode: running session Score after this answer. */
  session_score?: number;
  /** Normal mode: streak bonus included in score_change (+3 at 5, +5 at 10). */
  score_streak_bonus?: number;
  /** Normal mode: a previously-armed 2x fired on this answer (gain doubled). */
  double_fired?: boolean;
  xp?: { xp_gained: number; total_xp: number; level: number; leveled_up: boolean; streak_bonus?: number };
  /**
   * True when the submission was a duplicate/stale answer for a question that
   * was already scored. The client treats it as a no-op (no reveal, no error)
   * rather than surfacing "Failed to submit answer".
   */
  already_answered?: boolean;
}

export interface UnlockedAchievement {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
}

export interface EndSessionResponse {
  questions_answered: number;
  correct_answers: number;
  elo_start: number;
  elo_end: number;
  elo_delta: number;
  newly_unlocked?: UnlockedAchievement[];
  /** Normal mode only. */
  mode?: SoloMode;
  session_score?: number;
  week_score?: number;
}

export interface WeeklyScoreMe {
  week_score: number;
  sessions: number;
  best_session: number;
  rank: number | null;
}

export interface LeaderboardEntry {
  id: string;
  username: string;
  elo: number;
  logo_quiz_elo?: number;
  logo_quiz_hardcore_elo?: number;
  /** Logo quiz answers given per mode. */
  logo_quiz_games_played?: number;
  logo_quiz_hardcore_games_played?: number;
  logo_quiz_best_streak?: number;
  logo_quiz_hardcore_best_streak?: number;
  logo_quiz_normal_correct?: number;
  logo_quiz_hardcore_correct?: number;
  games_played: number;
  questions_answered: number;
  correct_answers: number;
  rank?: number;
  max_elo?: number;
  created_at?: string;
  xp?: number;
  level?: number;
  current_daily_streak?: number;
  /** Stepover Points balance — soft currency earned by streaking, spent to unlock themed quizzes. */
  stepovr_points?: number;
}

@Injectable({ providedIn: 'root' })
export class SoloApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/solo`;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  startSession(mode: SoloMode = 'normal'): Observable<StartSessionResponse> {
    return this.http.post<StartSessionResponse>(`${this.base}/session`, { mode }, { headers: this.headers() });
  }

  getMyWeeklyScore(): Observable<WeeklyScoreMe> {
    return this.http.get<WeeklyScoreMe>(`${this.base}/score/me`, { headers: this.headers() });
  }

  getNextQuestion(sessionId: string): Observable<NextQuestionResponse> {
    return this.http.get<NextQuestionResponse>(`${this.base}/session/${sessionId}/next`, { headers: this.headers() });
  }

  submitAnswer(sessionId: string, questionId: string | undefined, answer: string): Observable<AnswerResponse> {
    return this.http.post<AnswerResponse>(
      `${this.base}/session/${sessionId}/answer`,
      { question_id: questionId, answer },
      { headers: this.headers() },
    );
  }

  endSession(sessionId: string): Observable<EndSessionResponse> {
    return this.http.post<EndSessionResponse>(`${this.base}/session/${sessionId}/end`, {}, { headers: this.headers() });
  }

  getLeaderboard(): Observable<LeaderboardEntry[]> {
    return this.http.get<LeaderboardEntry[]>(`${this.base}/leaderboard`);
  }

  getMyLeaderboardEntry(): Observable<(LeaderboardEntry & { rank: number }) | null> {
    return this.http.get<(LeaderboardEntry & { rank: number }) | null>(`${this.base}/leaderboard/me`, {
      headers: this.headers(),
    });
  }

  getProfile(userId: string): Observable<{
    profile: LeaderboardEntry;
    blitz_stats?: { bestScore: number; totalGames: number; rank: number | null };
    mayhem_stats?: { best_session_score: number; games_played: number; questions_answered: number; correct_answers: number; } | null;
    duel_stats: { wins: number; losses: number; rank: number | null };
    logo_duel_stats: { wins: number; losses: number; rank: number | null };
    history: any[];
    /** Keys of themed quizzes this user has unlocked with Stepover Points (e.g. ['ucl2026']). */
    unlocked_quiz_keys?: string[];
    /** Whether the daily streak Stepover Points reward can be claimed right now. */
    streak_reward_claimable?: boolean;
    /** Whether the daily streak reward has already been claimed today. */
    streak_reward_claimed_today?: boolean;
  }> {
    return this.http.get<any>(`${this.base}/profile/${userId}`, { headers: this.headers() });
  }
}
