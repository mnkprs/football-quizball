import { IpThrottlerGuard } from './ip-throttler.guard';

/**
 * Unit tests for IpThrottlerGuard.getTracker.
 *
 * This guard is designed for anonymous endpoints (e.g. POST /api/reports/problem)
 * where req.user is absent. It keys rate-limit buckets off the caller's IP address,
 * resolving through:
 *   1. X-Forwarded-For header (Railway/Vercel inject this; first IP in the chain
 *      is the originating client)
 *   2. req.ip (Express-assigned, populated when trust proxy is configured)
 *   3. req.socket.remoteAddress (raw TCP connection address — last resort)
 *   4. 'unknown' (defensive fallback so the bucket always has a key)
 *
 * NOTE: X-Forwarded-For is read directly from the header, NOT from req.ips,
 * because main.ts does not call app.set('trust proxy', ...) — Express will
 * not populate req.ips in that configuration.
 */
describe('IpThrottlerGuard.getTracker', () => {
  const getGuard = () => {
    // Bypass Nest DI — we only call getTracker, which does not touch
    // the injected options/storage/reflector from the parent constructor.
    const guard = new (IpThrottlerGuard as unknown as new (...args: unknown[]) => unknown)(
      null,
      null,
      null,
    ) as unknown as { getTracker(req: Record<string, unknown>): Promise<string> };
    return guard;
  };

  // ---------------------------------------------------------------------------
  // X-Forwarded-For header (highest priority — injected by Railway / Vercel)
  // ---------------------------------------------------------------------------

  it('uses the first IP from X-Forwarded-For header when present', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1, 172.16.0.1' },
      ip: '172.16.0.1',
    });
    // First entry in XFF chain is the originating client IP.
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('trims whitespace from X-Forwarded-For first entry', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': '  203.0.113.7  , 10.0.0.1' },
      ip: '10.0.0.1',
    });
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('handles single-entry X-Forwarded-For (no proxy chain)', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': '198.51.100.4' },
    });
    expect(tracker).toBe('ip:198.51.100.4');
  });

  // ---------------------------------------------------------------------------
  // req.ip fallback (when no X-Forwarded-For header)
  // ---------------------------------------------------------------------------

  it('falls back to req.ip when X-Forwarded-For header is absent', async () => {
    const tracker = await getGuard().getTracker({
      headers: {},
      ip: '203.0.113.55',
    });
    expect(tracker).toBe('ip:203.0.113.55');
  });

  it('falls back to req.ip when headers object is absent', async () => {
    const tracker = await getGuard().getTracker({
      ip: '10.1.2.3',
    });
    expect(tracker).toBe('ip:10.1.2.3');
  });

  // ---------------------------------------------------------------------------
  // req.socket.remoteAddress fallback (when req.ip is also absent)
  // ---------------------------------------------------------------------------

  it('falls back to req.socket.remoteAddress when req.ip is absent', async () => {
    const tracker = await getGuard().getTracker({
      headers: {},
      socket: { remoteAddress: '192.0.2.100' },
    });
    expect(tracker).toBe('ip:192.0.2.100');
  });

  it('falls back to socket when headers is absent and req.ip is absent', async () => {
    const tracker = await getGuard().getTracker({
      socket: { remoteAddress: '192.0.2.200' },
    });
    expect(tracker).toBe('ip:192.0.2.200');
  });

  // ---------------------------------------------------------------------------
  // Ultimate fallback — defensive key when nothing is resolvable
  // ---------------------------------------------------------------------------

  it('returns ip:unknown when no IP source is resolvable', async () => {
    const tracker = await getGuard().getTracker({});
    expect(tracker).toBe('ip:unknown');
  });

  it('returns ip:unknown when headers, ip, and socket are all absent', async () => {
    const tracker = await getGuard().getTracker({ user: { id: 'some-user' } });
    // IpThrottlerGuard ignores req.user — it always keys by IP.
    expect(tracker).toBe('ip:unknown');
  });

  // ---------------------------------------------------------------------------
  // Bucket namespace — must not collide with UserThrottlerGuard's user: prefix
  // ---------------------------------------------------------------------------

  it('always uses ip: prefix (namespace isolation from user: buckets)', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': 'user-abc-123' }, // adversarial header
      ip: 'user-abc-123',
    });
    // Even if someone crafts a header that looks like a user id, the prefix
    // ensures the bucket key will never collide with a UserThrottlerGuard key.
    expect(tracker).toMatch(/^ip:/);
    expect(tracker).not.toMatch(/^user:/);
  });

  // ---------------------------------------------------------------------------
  // X-Forwarded-For: empty-string edge case
  // ---------------------------------------------------------------------------

  it('skips empty X-Forwarded-For and falls back to req.ip', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': '' },
      ip: '10.10.10.10',
    });
    expect(tracker).toBe('ip:10.10.10.10');
  });

  it('skips whitespace-only X-Forwarded-For and falls back to req.ip', async () => {
    const tracker = await getGuard().getTracker({
      headers: { 'x-forwarded-for': '   ' },
      ip: '10.10.10.11',
    });
    expect(tracker).toBe('ip:10.10.10.11');
  });
});
