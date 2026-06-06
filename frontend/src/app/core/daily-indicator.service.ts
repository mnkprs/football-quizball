import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { DailyApiService, DailyMetadata, dailyCompletedKey } from './daily-api.service';
import { NewsApiService, NewsMetadata } from './news-api.service';

/**
 * Tracks whether the user has unplayed Daily mode questions today.
 *
 * Two pending sources combine into a single `hasPending` signal that drives
 * the bottom-nav dot on the Daily tab (issue #154):
 *
 *   1. Today-in-Football daily questions — backend provides today's question
 *      count via `daily.getMetadata().count`. Completion is mirrored in
 *      localStorage by `DailyComponent` under a USER-SCOPED key
 *      (`dailyCompletedKey`: `daily:completed:<userId>:YYYY-MM-DD`) so accounts
 *      sharing a device don't share the flag. Pending iff `count > 0` AND that
 *      marker is absent for the signed-in user.
 *
 *   2. News round questions — backend tracks per-user remaining via
 *      `news.getMetadata().questions_remaining`. Pending iff `> 0`.
 *
 * Refresh is cheap: both API services use shareReplay+finalize, so
 * concurrent refreshers collapse to one network round-trip.
 */
@Injectable({ providedIn: 'root' })
export class DailyIndicatorService {
  private auth = inject(AuthService);
  private dailyApi = inject(DailyApiService);
  private newsApi = inject(NewsApiService);

  private readonly dailyMeta = signal<DailyMetadata | null>(null);
  private readonly newsMeta = signal<NewsMetadata | null>(null);
  /** Bumped on each refresh so `hasPending` re-reads localStorage even when
   *  the metadata signals are unchanged (e.g. another tab finished daily). */
  private readonly localTick = signal(0);

  readonly hasPending = computed<boolean>(() => {
    if (!this.auth.isLoggedIn()) return false;
    this.localTick();
    return this.dailyPending() || this.newsPending();
  });

  private dailyPending(): boolean {
    const meta = this.dailyMeta();
    if (!meta || meta.count <= 0) return false;
    return !this.isDailyCompletedToday();
  }

  private newsPending(): boolean {
    const meta = this.newsMeta();
    return !!meta && meta.questions_remaining > 0;
  }

  private isDailyCompletedToday(): boolean {
    try {
      // User-scoped: reading auth.user() here also makes hasPending re-evaluate
      // when the signed-in account changes.
      const key = dailyCompletedKey(this.auth.user()?.id);
      return localStorage.getItem(key) !== null;
    } catch {
      // localStorage unavailable (private mode / disabled) — best to assume
      // not completed so the user gets the prompt to play.
      return false;
    }
  }

  /**
   * Refetch both metadata sources. Safe to call frequently — the underlying
   * services dedupe inflight requests via shareReplay. No-op when logged out.
   */
  async refresh(): Promise<void> {
    if (!this.auth.isLoggedIn()) {
      this.dailyMeta.set(null);
      this.newsMeta.set(null);
      return;
    }
    const [daily, news] = await Promise.all([
      firstValueFrom(this.dailyApi.getMetadata()).catch(() => null),
      firstValueFrom(this.newsApi.getMetadata()).catch(() => null),
    ]);
    this.dailyMeta.set(daily);
    this.newsMeta.set(news);
    this.localTick.update((v) => v + 1);
  }

  /** Hook for callers that just persisted a `daily:completed:*` localStorage
   *  key and want the dot to drop without a network round-trip. Cheap. */
  notifyLocalCompletionChanged(): void {
    this.localTick.update((v) => v + 1);
  }
}
