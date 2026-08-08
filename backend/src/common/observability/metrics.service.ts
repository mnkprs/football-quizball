import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { monitorEventLoopDelay } from 'perf_hooks';
import { getProcessCounters } from './request-context';

/**
 * Per-route latency samples kept in a ring buffer — bounds memory while the
 * percentiles track recent behaviour instead of lifetime averages.
 */
export const LATENCY_SAMPLE_SIZE = 500;
/**
 * Route-cardinality cap. Route keys come from the matched Express route
 * pattern (or a param-collapsed URL when there is none), so legitimate keys
 * number in the dozens; anything past the cap folds into one bucket rather
 * than letting a scanner grow the map unboundedly.
 */
export const MAX_TRACKED_ROUTES = 200;
const OVERFLOW_ROUTE_KEY = 'OTHER';
const TOP_REDIS_COMMANDS = 15;

export interface RequestSample {
  method: string;
  /** Route pattern with params, e.g. `/api/solo/session/:id/next`. */
  route: string;
  statusCode: number;
  durationMs: number;
  upstreamCalls: number;
  upstreamBytes: number;
  upstreamMs: number;
  redisCommands: number;
}

interface RouteStats {
  count: number;
  latencies: number[];
  nextSlot: number;
  upstreamCalls: number;
  upstreamBytes: number;
  upstreamMs: number;
  redisCommands: number;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
const LONG_HEX_SEGMENT = /^[0-9a-f]{16,}$/i;

/**
 * Collapses concrete path params (:id-shaped segments) so URLs aggregate
 * under one route key. Fallback only — the interceptor prefers the matched
 * `req.route.path`, which already carries the declared param names.
 */
export function normalizeRoutePath(url: string): string {
  const path = url.split('?')[0];
  return path
    .split('/')
    .map((segment) =>
      UUID_SEGMENT.test(segment) ||
      NUMERIC_SEGMENT.test(segment) ||
      LONG_HEX_SEGMENT.test(segment)
        ? ':param'
        : segment,
    )
    .join('/');
}

/**
 * Nearest-rank percentile over an ascending-sorted sample. Exported for
 * tests.
 */
export function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sortedAsc.length);
  return sortedAsc[Math.min(sortedAsc.length, Math.max(1, rank)) - 1];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function nsToMs(ns: number): number {
  return Number.isFinite(ns) ? round2(ns / 1e6) : 0;
}

/**
 * W1.3 — in-process metrics registry, zero dependencies. Everything in here
 * is PER-WORKER (cluster mode): each worker owns its own registry and the
 * snapshot carries the pid so callers can tell samples apart.
 */
@Injectable()
export class MetricsService implements OnModuleDestroy {
  private readonly routes = new Map<string, RouteStats>();
  private readonly startedAtMs = Date.now();
  // Event-loop delay is the earliest saturation signal a worker gives —
  // 20ms resolution keeps the sampler itself cheap.
  private readonly loopDelay = monitorEventLoopDelay({ resolution: 20 });

  constructor() {
    this.loopDelay.enable();
  }

  onModuleDestroy(): void {
    this.loopDelay.disable();
  }

  /** Folds one completed request into the registry. Never throws. */
  recordRequest(sample: RequestSample): void {
    try {
      let key = `${sample.method} ${sample.route}`;
      let stats = this.routes.get(key);
      if (!stats && this.routes.size >= MAX_TRACKED_ROUTES) {
        key = OVERFLOW_ROUTE_KEY;
        stats = this.routes.get(key);
      }
      if (!stats) {
        stats = {
          count: 0,
          latencies: [],
          nextSlot: 0,
          upstreamCalls: 0,
          upstreamBytes: 0,
          upstreamMs: 0,
          redisCommands: 0,
        };
        this.routes.set(key, stats);
      }

      stats.count += 1;
      if (stats.latencies.length < LATENCY_SAMPLE_SIZE) {
        stats.latencies.push(sample.durationMs);
      } else {
        stats.latencies[stats.nextSlot] = sample.durationMs;
      }
      stats.nextSlot = (stats.nextSlot + 1) % LATENCY_SAMPLE_SIZE;
      stats.upstreamCalls += sample.upstreamCalls;
      stats.upstreamBytes += sample.upstreamBytes;
      stats.upstreamMs += sample.upstreamMs;
      stats.redisCommands += sample.redisCommands;
    } catch {
      // fail open — instrumentation must never break a request
    }
  }

  snapshot() {
    const uptimeSeconds = (Date.now() - this.startedAtMs) / 1000;
    const counters = getProcessCounters();

    const topCommands = Object.entries(counters.redisCommandsByName)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_REDIS_COMMANDS)
      .map(([command, count]) => ({ command, count }));

    const routes = [...this.routes.entries()]
      .map(([route, stats]) => {
        const sorted = [...stats.latencies].sort((a, b) => a - b);
        return {
          route,
          count: stats.count,
          // Lifetime average — routes that only became hot recently read low.
          ratePerMin: round2(stats.count / Math.max(uptimeSeconds / 60, 1 / 60)),
          latencyMs: {
            p50: round2(percentile(sorted, 50)),
            p95: round2(percentile(sorted, 95)),
            p99: round2(percentile(sorted, 99)),
            samples: sorted.length,
          },
          avgUpstreamCalls: round2(stats.upstreamCalls / stats.count),
          avgUpstreamBytes: Math.round(stats.upstreamBytes / stats.count),
          avgUpstreamMs: round2(stats.upstreamMs / stats.count),
          avgRedisCommands: round2(stats.redisCommands / stats.count),
        };
      })
      .sort((a, b) => b.count - a.count);

    return {
      // Cluster mode: this is ONE worker's view. Repeated calls round-robin
      // across workers behind Railway — group by pid before comparing.
      perWorker: true,
      pid: process.pid,
      uptimeSeconds: Math.round(uptimeSeconds),
      eventLoopDelayMs: {
        mean: nsToMs(this.loopDelay.mean),
        p50: nsToMs(this.loopDelay.percentile(50)),
        p95: nsToMs(this.loopDelay.percentile(95)),
        p99: nsToMs(this.loopDelay.percentile(99)),
        max: nsToMs(this.loopDelay.max),
      },
      upstream: {
        calls: counters.upstreamCalls,
        bytes: counters.upstreamBytes,
        ms: Math.round(counters.upstreamMs),
        // Responses not counted in `bytes` because content-length was absent.
        noContentLength: counters.upstreamNoContentLength,
      },
      redis: {
        commandsTotal: counters.redisCommands,
        topCommands,
      },
      routes,
    };
  }
}
