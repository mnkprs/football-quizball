import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, finalize, shareReplay } from 'rxjs';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

export interface NewsMetadata {
  round_id: string | null;
  questions_total: number;
  questions_remaining: number;
  expires_at: string | null;
  round_created_at: string | null;
  streak: number;
  max_streak: number;
}

export interface NewsQuestion {
  id: string;
  question_text: string;
  fifty_fifty_hint: string | null;
  wrong_choices: string[] | null;
  source_url: string | null;
  /** Present on multiple-choice rounds; absent on older free-text rounds. */
  options?: string[] | null;
}

export interface NewsAnswerResponse {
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
export class NewsApiService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private base = `${environment.apiUrl}/api/news`;

  /** In-flight cache: top-nav notifications + /today both subscribe at boot;
   *  shareReplay collapses the burst into a single network request, then
   *  finalize evicts so a later subscription (e.g. pull-to-refresh) refetches. */
  private metadata$: Observable<NewsMetadata> | null = null;

  private headers(): HttpHeaders {
    const token = this.auth.accessToken();
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  getMetadata(): Observable<NewsMetadata> {
    if (this.metadata$) return this.metadata$;
    this.metadata$ = this.http.get<NewsMetadata>(`${this.base}/metadata`, { headers: this.headers() }).pipe(
      finalize(() => { this.metadata$ = null; }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this.metadata$;
  }

  getQuestions(): Observable<NewsQuestion[]> {
    return this.http.get<NewsQuestion[]>(`${this.base}/mode/questions`, { headers: this.headers() });
  }

  checkAnswer(questionId: string, answer: string) {
    return this.http.post<NewsAnswerResponse>(`${this.base}/mode/answer`, { questionId, answer }, { headers: this.headers() });
  }
}
