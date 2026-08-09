import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { MetricsInterceptor } from './metrics.interceptor';
import type { MetricsService } from './metrics.service';
import {
  recordRedisCommand,
  recordUpstreamCall,
  resetProcessCountersForTest,
  runWithRequestContext,
} from './request-context';

/**
 * The interceptor's post-cleanup contract: it records the registry sample
 * behind GET /api/metrics (route pattern + status + request counters) and
 * emits NO log line of its own — the separate per-request line doubled log
 * volume and tripped Railway's 500 logs/sec replica cap at boot. Counters
 * reach the logs via pinoHttpCustomProps on the pino-http completion line
 * (covered in request-context.spec.ts).
 */
describe('MetricsInterceptor', () => {
  let metrics: { recordRequest: jest.Mock };
  let interceptor: MetricsInterceptor;

  beforeEach(() => {
    metrics = { recordRequest: jest.fn() };
    interceptor = new MetricsInterceptor(metrics as unknown as MetricsService);
    resetProcessCountersForTest();
  });

  afterEach(() => jest.restoreAllMocks());

  function makeHttpContext(
    over: { routePath?: string; url?: string; statusCode?: number } = {},
  ): ExecutionContext {
    const req = {
      method: 'GET',
      url: over.url ?? '/api/solo/session/abc-123/next',
      originalUrl: over.url ?? '/api/solo/session/abc-123/next',
      route: over.routePath ? { path: over.routePath } : undefined,
    };
    const res = { statusCode: over.statusCode ?? 200 };
    return {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;
  }

  it('records one registry sample carrying the request-context counters', async () => {
    const ctx = makeHttpContext({ routePath: '/api/solo/session/:id/next' });

    await runWithRequestContext(async () => {
      recordUpstreamCall(512, 20);
      recordRedisCommand('get');
      recordRedisCommand('set');
      await lastValueFrom(
        interceptor.intercept(ctx, { handle: () => of('body') }),
      );
    });

    expect(metrics.recordRequest).toHaveBeenCalledTimes(1);
    expect(metrics.recordRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        route: '/api/solo/session/:id/next',
        statusCode: 200,
        upstreamCalls: 1,
        upstreamBytes: 512,
        upstreamMs: 20,
        redisCommands: 2,
      }),
    );
    expect(typeof metrics.recordRequest.mock.calls[0][0].durationMs).toBe(
      'number',
    );
  });

  it('emits NO log line of its own (the Railway log-volume fix)', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log');
    const debugSpy = jest.spyOn(Logger.prototype, 'debug');

    await lastValueFrom(
      interceptor.intercept(makeHttpContext(), { handle: () => of('body') }),
    );

    expect(metrics.recordRequest).toHaveBeenCalledTimes(1);
    expect(logSpy).not.toHaveBeenCalled();
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('samples a thrown HttpException with its real status and rethrows', async () => {
    const ctx = makeHttpContext({ routePath: '/api/duel/:id' });

    await expect(
      lastValueFrom(
        interceptor.intercept(ctx, {
          handle: () => throwError(() => new HttpException('nope', 404)),
        }),
      ),
    ).rejects.toThrow('nope');

    expect(metrics.recordRequest).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 }),
    );
  });

  it('falls back to a param-collapsed URL when no Express route matched', async () => {
    const ctx = makeHttpContext({ url: '/api/duel/12345' });

    await lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of('body') }),
    );

    expect(metrics.recordRequest).toHaveBeenCalledWith(
      expect.objectContaining({ route: expect.not.stringContaining('12345') }),
    );
  });

  it('passes non-http contexts through untouched', async () => {
    const ctx = {
      getType: () => 'ws',
    } as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of('body') }),
    );

    expect(metrics.recordRequest).not.toHaveBeenCalled();
  });
});
