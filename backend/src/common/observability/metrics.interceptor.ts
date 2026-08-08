import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request, Response } from 'express';
import { MetricsService, normalizeRoutePath } from './metrics.service';
import { getRequestCounters } from './request-context';

/**
 * W1 — emits one log line and one registry sample per handled request,
 * carrying the upstream/Redis counters accumulated in the request context.
 *
 * Scope caveats, all deliberate:
 * - Runs as APP_INTERCEPTOR, i.e. AFTER global guards — requests the
 *   throttler or admin guard rejects never reach it and only appear on the
 *   pino-http line. Same for adapter-registered routes (/api/health).
 * - Fires at handler completion, before Nest serializes the response: the
 *   status is the code known at that point (an @HttpCode(201) POST reads as
 *   200 here; thrown HttpExceptions report their real status). Exact wire
 *   codes live on the pino-http line — this line's job is the counters.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  private readonly logger = new Logger('RequestMetrics');

  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const startedAt = performance.now();
    return next.handle().pipe(
      tap({
        next: () => this.finish(context, startedAt),
        error: (err: unknown) => this.finish(context, startedAt, err),
      }),
    );
  }

  private finish(
    context: ExecutionContext,
    startedAt: number,
    err?: unknown,
  ): void {
    try {
      const req = context.switchToHttp().getRequest<Request>();
      const res = context.switchToHttp().getResponse<Response>();
      const durationMs = performance.now() - startedAt;
      const status =
        err === undefined
          ? res.statusCode
          : err instanceof HttpException
            ? err.getStatus()
            : 500;
      // Prefer the matched Express pattern (`/api/solo/session/:id/next`);
      // fall back to a param-collapsed URL if somehow unmatched.
      const route =
        (req.route as { path?: string } | undefined)?.path ??
        normalizeRoutePath(req.originalUrl ?? req.url);
      const counters = getRequestCounters();

      this.metrics.recordRequest({
        method: req.method,
        route,
        statusCode: status,
        durationMs,
        upstreamCalls: counters?.upstreamCalls ?? 0,
        upstreamBytes: counters?.upstreamBytes ?? 0,
        upstreamMs: counters?.upstreamMs ?? 0,
        redisCommands: counters?.redisCommands ?? 0,
      });
      this.logger.log({
        method: req.method,
        route,
        status,
        ms: Math.round(durationMs),
        upstreamCalls: counters?.upstreamCalls ?? 0,
        upstreamBytes: counters?.upstreamBytes ?? 0,
        redisCommands: counters?.redisCommands ?? 0,
      });
    } catch {
      // fail open — instrumentation must never break a request
    }
  }
}
