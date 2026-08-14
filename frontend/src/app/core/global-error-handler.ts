import { ErrorHandler, Injectable, inject } from '@angular/core';
import * as Sentry from '@sentry/angular';
import { CrashlyticsService } from './crashlytics.service';
import { ChunkLoadRecoveryService } from './chunk-load-recovery';

@Injectable()
export class GlobalErrorHandler implements ErrorHandler {
  private readonly crashlytics = inject(CrashlyticsService);
  private readonly chunkRecovery = inject(ChunkLoadRecoveryService);

  handleError(error: unknown): void {
    // Unwrap Angular / Promise rejection wrappers to get the real error
    const unwrapped = this.unwrap(error);

    console.error('[GlobalErrorHandler]', unwrapped);

    // A stale-deploy chunk failure aborts the navigation outright — the lazy
    // route never renders. Recovery reloads onto the current build; the event
    // is reported either way, since how often this fires is what tells us
    // whether the reload path is actually holding.
    const recovering = this.chunkRecovery.handle(unwrapped);

    void this.crashlytics.recordException(unwrapped);
    // Sentry.captureException is a no-op when the SDK was not initialised
    // (DSN empty), so dev/test runs incur zero network cost.
    Sentry.captureException(unwrapped, recovering ? { tags: { chunk_reload: 'attempted' } } : undefined);
  }

  private unwrap(error: unknown): unknown {
    if (error && typeof error === 'object') {
      // Angular wraps promise rejections
      if ('rejection' in error) return (error as { rejection: unknown }).rejection;
      // Older Angular wraps errors
      if ('ngOriginalError' in error) return (error as { ngOriginalError: unknown }).ngOriginalError;
    }
    return error;
  }
}
