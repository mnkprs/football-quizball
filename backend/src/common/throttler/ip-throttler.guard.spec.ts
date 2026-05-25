import { IpThrottlerGuard } from './ip-throttler.guard';

/**
 * Regression tests for the per-IP rate-limit tracker.
 *
 * Used on anonymous-by-design endpoints (e.g. POST /api/reports/problem) where
 * UserThrottlerGuard would collapse every anonymous caller into a single
 * shared bucket because `req.user.id` is undefined.
 *
 * getTracker is protected; we bypass TS visibility via a cast. The
 * ThrottlerGuard parent constructor wants DI (options, storage, reflector),
 * but getTracker never touches them — we construct a bare instance with nulls
 * and only exercise the tracker path. Same pattern used by
 * user-throttler.guard.spec.ts.
 */
describe('IpThrottlerGuard.getTracker', () => {
  const getGuard = () => {
    const guard = new (IpThrottlerGuard as unknown as new (...args: unknown[]) => unknown)(
      null,
      null,
      null,
    ) as unknown as { getTracker(req: Record<string, unknown>): Promise<string> };
    return guard;
  };

  it('keys off req.ip when no X-Forwarded-For chain is present', async () => {
    const tracker = await getGuard().getTracker({ ip: '203.0.113.7' });
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('prefers the leftmost req.ips entry (original client) over req.ip', async () => {
    // Express populates req.ips from X-Forwarded-For when trust-proxy is on.
    // The leftmost entry is the original client; intermediate proxies follow.
    const tracker = await getGuard().getTracker({
      ips: ['198.51.100.42', '10.0.0.1'],
      ip: '10.0.0.1',
    });
    expect(tracker).toBe('ip:198.51.100.42');
  });

  it('falls back to req.ip when req.ips is an empty array', async () => {
    const tracker = await getGuard().getTracker({
      ips: [],
      ip: '203.0.113.7',
    });
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('returns ip:unknown sentinel when neither req.ips nor req.ip is set', async () => {
    const tracker = await getGuard().getTracker({});
    expect(tracker).toBe('ip:unknown');
  });

  it('ignores req.user — IP is the only key, even when a user is present', async () => {
    // Critical: this guard is for explicitly-anonymous endpoints. If a user
    // happens to be authenticated and hits one of these routes, we still key
    // by IP — the endpoint's threat model is per-IP abuse, not per-user abuse.
    const tracker = await getGuard().getTracker({
      user: { id: 'user-abc' },
      ip: '203.0.113.7',
    });
    expect(tracker).toBe('ip:203.0.113.7');
    expect(tracker).not.toContain('user:');
  });

  it('skips non-string leftmost entries in req.ips and falls back to req.ip', async () => {
    // Adversarial: defend against malformed proxy chains.
    const tracker = await getGuard().getTracker({
      ips: ['' as string],
      ip: '203.0.113.7',
    });
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('produces distinct buckets per distinct client IP', async () => {
    const a = await getGuard().getTracker({ ip: '203.0.113.1' });
    const b = await getGuard().getTracker({ ip: '203.0.113.2' });
    expect(a).not.toBe(b);
  });
});
