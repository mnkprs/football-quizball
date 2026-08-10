import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import type { LeaderboardEntry } from './solo-api.service';
import type { BlitzLeaderboardEntry } from '../_legacy/blitz/blitz-api.service';

export type { LeaderboardEntry, BlitzLeaderboardEntry };

/** Current-ISO-week solo-normal Score ladder row (resets every UTC Monday). */
export interface SoloWeeklyLeaderboardEntry {
  id: string;
  username: string | null;
  country_code: string | null;
  score: number;
  sessions: number;
  best_session: number;
}

export interface LogoQuizLeaderboardEntry {
  id: string;
  username: string;
  logo_quiz_elo: number;
  logo_quiz_games_played: number;
}

export interface LogoQuizHardcoreLeaderboardEntry {
  id: string;
  username: string;
  logo_quiz_hardcore_elo: number;
  logo_quiz_hardcore_games_played: number;
}

export interface DuelLeaderboardEntry {
  user_id: string;
  username: string;
  wins: number;
  losses: number;
  games_played: number;
}

export interface LeaderboardResponse {
  solo: LeaderboardEntry[];
  soloWeekly?: SoloWeeklyLeaderboardEntry[];
  blitz: BlitzLeaderboardEntry[];
  logoQuiz: LogoQuizLeaderboardEntry[];
  logoQuizHardcore: LogoQuizHardcoreLeaderboardEntry[];
  duel: DuelLeaderboardEntry[];
  logoDuel: DuelLeaderboardEntry[];
  /** UTC instant the solo-weekly ladder rolls over (absent on old backends). */
  soloWeeklyResetsAt?: string;
  /** Payload keys of boards whose fetch failed server-side — their arrays are
   *  empty placeholders, not real "nobody is ranked" results. */
  failedBoards?: string[];
}

export interface MyLeaderboardEntriesResponse {
  soloMe: (LeaderboardEntry & { rank: number }) | null;
  soloWeeklyMe?: (SoloWeeklyLeaderboardEntry & { rank: number }) | null;
  blitzMe: (BlitzLeaderboardEntry & { rank: number }) | null;
  logoQuizMe: (LogoQuizLeaderboardEntry & { rank: number }) | null;
  logoQuizHardcoreMe: (LogoQuizHardcoreLeaderboardEntry & { rank: number }) | null;
  duelMe: (DuelLeaderboardEntry & { rank: number }) | null;
  logoDuelMe: (DuelLeaderboardEntry & { rank: number }) | null;
}

@Injectable({ providedIn: 'root' })
export class LeaderboardApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/leaderboard`;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  getLeaderboard(): Observable<LeaderboardResponse> {
    return this.http.get<LeaderboardResponse>(this.base);
  }

  getMyLeaderboardEntries(): Observable<MyLeaderboardEntriesResponse> {
    return this.http.get<MyLeaderboardEntriesResponse>(`${this.base}/me`, {
      headers: this.headers(),
    });
  }
}
