import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, finalize, shareReplay } from 'rxjs';
import { environment } from '../../environments/environment';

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

@Injectable({ providedIn: 'root' })
export class DailyApiService {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/api/daily`;

  /** In-flight cache: top-nav notifications + /today both subscribe at boot;
   *  shareReplay collapses the burst into a single network request, then
   *  finalize evicts so a later subscription (e.g. pull-to-refresh) refetches. */
  private metadata$: Observable<DailyMetadata> | null = null;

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
}
