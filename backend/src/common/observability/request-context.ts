import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * W1 request-level instrumentation — the shared counter plumbing.
 *
 * A middleware registered in `main.ts` (via `app.use`, so even routes bound
 * directly on the http adapter pass through it) enters an AsyncLocalStorage
 * context per request. The Supabase fetch wrapper and the Redis sendCommand
 * patch record into that context, and the metrics interceptor reads it back
 * when the request completes.
 *
 * Two invariants every consumer relies on:
 * - `getStore() === undefined` is NORMAL (boot-time calls, crons, tests).
 *   Recording functions fall back to the process-wide totals and never throw.
 * - All numbers here are PER-WORKER: production runs in cluster mode
 *   (MAX_WORKERS), so each worker accumulates its own counters. Aggregate
 *   across pids when reading them off /api/metrics or the logs.
 */
export interface RequestCounters {
  /** Supabase (PostgREST/Storage) round trips issued while handling this request. */
  upstreamCalls: number;
  /** Upstream response bytes as reported by `content-length` headers (see gap note below). */
  upstreamBytes: number;
  /** Wall-clock ms spent awaiting upstream responses — summed, not overlap-aware. */
  upstreamMs: number;
  /** Redis commands dispatched while handling this request. */
  redisCommands: number;
}

export interface ProcessCounters extends RequestCounters {
  /**
   * Upstream responses whose `content-length` was absent or unparseable
   * (gzip + chunked transfer can legitimately omit it). We never buffer or
   * clone bodies to size them, so this tally makes the blind spot in
   * `upstreamBytes` visible instead of silently under-counting.
   */
  upstreamNoContentLength: number;
  /** Every Redis command by name, e.g. { get: 1200, set: 300, evalsha: 240 }. */
  redisCommandsByName: Record<string, number>;
}

const storage = new AsyncLocalStorage<RequestCounters>();

// Process-wide totals. These include in-request activity too — they are the
// full per-worker picture, while the ALS store is only the current request's
// slice of it.
let totals: RequestCounters = newCounters();
let upstreamNoContentLength = 0;
let redisCommandsByName = new Map<string, number>();

function newCounters(): RequestCounters {
  return { upstreamCalls: 0, upstreamBytes: 0, upstreamMs: 0, redisCommands: 0 };
}

/** Runs `fn` inside a fresh per-request counter context. */
export function runWithRequestContext<T>(fn: () => T): T {
  return storage.run(newCounters(), fn);
}

/**
 * Express middleware form of {@link runWithRequestContext}. Registered with
 * `app.use` in `main.ts` before any route so the whole downstream chain
 * (guards, pino-http, handlers, adapter routes) shares one context.
 */
export function requestContextMiddleware(
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  runWithRequestContext(() => next());
}

/** The active request's counters, or undefined outside a request. */
export function getRequestCounters(): RequestCounters | undefined {
  return storage.getStore();
}

/**
 * pino-http `customProps` — merges the request's accumulated counters into
 * the pino request-completed line, replacing the separate per-request line
 * the metrics interceptor used to emit (which doubled log volume and tripped
 * Railway's 500 logs/sec replica cap at boot).
 *
 * pino-http v10 calls customProps TWICE per request: once in its middleware
 * (bindings would be baked into `req.log`'s chindings) and once in
 * `onResFinished`, evaluated at response time and child-merged into the
 * completion line. The first call runs inside the ALS context (the context
 * middleware is `app.use`d in main.ts BEFORE nestjs-pino's middleware binds)
 * and only stashes the live counter object on `res.locals`, returning no
 * bindings — so no stale zeros get baked into chindings. The second call
 * reads the stash, which by then holds the final values; going through the
 * stash instead of ALS also makes the completion line independent of context
 * propagation into the response 'finish'/'close' event emit.
 */
export function pinoHttpCustomProps(
  _req: unknown,
  res: { locals?: { requestCounters?: RequestCounters } },
): Record<string, number> {
  try {
    const locals = (res.locals ??= {});
    const counters = locals.requestCounters;
    if (!counters) {
      // Request-start evaluation (or no ALS context): stash only, bind nothing.
      const store = storage.getStore();
      if (store) locals.requestCounters = store;
      return {};
    }
    return {
      upstreamCalls: counters.upstreamCalls,
      upstreamBytes: counters.upstreamBytes,
      redisCommands: counters.redisCommands,
    };
  } catch {
    return {}; // fail open — instrumentation must never break a request
  }
}

/**
 * Records one upstream (Supabase) round trip. `bytes === undefined` (or any
 * non-finite/negative value) means the response size is unknown and bumps
 * the no-content-length tally instead. Never throws — instrumentation must
 * never break a request.
 */
export function recordUpstreamCall(bytes: number | undefined, ms: number): void {
  try {
    const sized = bytes !== undefined && Number.isFinite(bytes) && bytes >= 0;
    totals.upstreamCalls += 1;
    totals.upstreamMs += ms;
    if (sized) totals.upstreamBytes += bytes;
    else upstreamNoContentLength += 1;

    const store = storage.getStore();
    if (store) {
      store.upstreamCalls += 1;
      store.upstreamMs += ms;
      if (sized) store.upstreamBytes += bytes;
    }
  } catch {
    // fail open
  }
}

/** Records one dispatched Redis command. Never throws. */
export function recordRedisCommand(name: string): void {
  try {
    totals.redisCommands += 1;
    const key = name.toLowerCase();
    redisCommandsByName.set(key, (redisCommandsByName.get(key) ?? 0) + 1);

    const store = storage.getStore();
    if (store) store.redisCommands += 1;
  } catch {
    // fail open
  }
}

/** Point-in-time copy of the process-wide (per-worker) totals. */
export function getProcessCounters(): ProcessCounters {
  return {
    ...totals,
    upstreamNoContentLength,
    redisCommandsByName: Object.fromEntries(redisCommandsByName),
  };
}

/** Test seam — module-level counters would otherwise leak between specs. */
export function resetProcessCountersForTest(): void {
  totals = newCounters();
  upstreamNoContentLength = 0;
  redisCommandsByName = new Map();
}
