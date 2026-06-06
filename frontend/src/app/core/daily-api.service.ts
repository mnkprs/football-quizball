import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, finalize, shareReplay } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

/**
 * localStorage key for "this user finished today's daily". USER-SCOPED so that
 * accounts sharing a device don't read each other's completion (the old
 * date-only key leaked one account's "already played" to every other account on
 * the device). Date is UTC, matching the server's daily key.
 */
export function dailyCompletedKey(userId: string | null | undefined): string {
  const uid = userId ?? 'anon';
  return `daily:completed:${uid}:${new Date().toISOString().slice(0, 10)}`;
}

export interface DailyQuestionTranslation {
  question_text: string;
  explanation: string;
}

export interface DailyQuestionRef {
  question_text: string;
  correct_answer: string;
  choices: string[];
  explanation: string;
  translations?: { el?: DailyQuestionTranslation };
}

export interface DailyQuestionsResponse {
  questions: DailyQuestionRef[];
}

export interface DailyMetadata {
  count: number;
  resetsAt: string;
  publishedAt: string | null;
  headline: string | null;
}

export interface DailyAnswerResponse {
  correct: boolean;
  correct_answer: string;
  explanation: string;
  xp?: {
    xp_gained: number;
    total_xp: number;
    level: number;
    leveled_up: boolean;
    streak_bonus?: number;
  };
}

@Injectable({ providedIn: 'root' })
export class DailyApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/daily`;

  /** In-flight cache: top-nav notifications + /today both subscribe at boot;
   *  shareReplay collapses the burst into a single network request, then
   *  finalize evicts so a later subscription (e.g. pull-to-refresh) refetches. */
  private metadata$: Observable<DailyMetadata> | null = null;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  getQuestions(): Observable<DailyQuestionsResponse> {
    return this.http.get<DailyQuestionsResponse>(`${this.base}/questions`);
  }

  getMetadata(): Observable<DailyMetadata> {
    if (this.metadata$) return this.metadata$;
    this.metadata$ = this.http.get<DailyMetadata>(`${this.base}/metadata`).pipe(
      finalize(() => { this.metadata$ = null; }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this.metadata$;
  }

  /** Submits a single answer for grading and XP. Auth required. */
  submitAnswer(questionIndex: number, answer: string): Observable<DailyAnswerResponse> {
    return this.http.post<DailyAnswerResponse>(
      `${this.base}/answer`,
      { question_index: questionIndex, answer },
      { headers: this.headers() },
    );
  }
}
