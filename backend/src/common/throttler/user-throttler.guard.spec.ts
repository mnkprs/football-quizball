import { UserThrottlerGuard } from './user-throttler.guard';
import { VerifiedTokenCacheService } from '../../auth/verified-token-cache.service';

/**
 * Regression tests for the per-user rate-limit tracker
 * (feat/anti-cheat-answer-hardening).
 *
 * The guard's job is singular: key rate-limit buckets off the authenticated
 * user id, not the IP. A silent regression here collapses per-user limits
 * back to per-IP, which — on carrier NAT — lets thousands of mobile users
 * share one bucket (innocent users get 429s, or a single cheater gets a
 * thousand-users-worth of budget).
 *
 * getTracker is protected; we bypass TS visibility via the `any` cast.
 * The ThrottlerGuard parent constructor wants DI (options, storage, reflector)
 * but getTracker itself never touches them — we construct a bare instance
 * with nulls and only exercise the tracker path.
 */
describe('UserThrottlerGuard.getTracker', () => {
  const getGuard = (cache?: VerifiedTokenCacheService) => {
    // Bypass Nest DI — we only call getTracker. The verified-token cache is
    // property-injected in production; attach it the same way here.
    const guard = new (UserThrottlerGuard as unknown as new (...args: unknown[]) => unknown)(
      null,
      null,
      null,
    ) as unknown as { getTracker(req: Record<string, unknown>): Promise<string> };
    if (cache) (guard as any).verifiedTokens = cache;
    return guard;
  };

  it('keys off req.user.id when authenticated', async () => {
    const tracker = await getGuard().getTracker({
      user: { id: 'user-abc-123' },
      ip: '10.0.0.1',
    });
    expect(tracker).toBe('user:user-abc-123');
  });

  it('prefers user id over ip when both present (NAT defence)', async () => {
    const tracker = await getGuard().getTracker({
      user: { id: 'user-xyz' },
      ip: '8.8.8.8',
    });
    // Critical: must NOT fall through to the IP branch when a user is present,
    // otherwise carrier-NAT users share a single bucket with a cheater.
    expect(tracker).not.toContain('ip:');
    expect(tracker).toBe('user:user-xyz');
  });

  it('falls back to ip: prefix when user is absent (anon routes)', async () => {
    const tracker = await getGuard().getTracker({
      ip: '203.0.113.7',
    });
    expect(tracker).toBe('ip:203.0.113.7');
  });

  it('falls back to ip:unknown when neither user nor ip is present', async () => {
    const tracker = await getGuard().getTracker({});
    expect(tracker).toBe('ip:unknown');
  });

  it('falls back to ip when user object is present but has no id', async () => {
    const tracker = await getGuard().getTracker({
      user: {},
      ip: '198.51.100.4',
    });
    expect(tracker).toBe('ip:198.51.100.4');
  });

  /**
   * Builds a structurally-valid unsigned JWT. The guard never verifies the
   * signature, so the third segment is irrelevant to these tests.
   */
  const bearerFor = (payload: Record<string, unknown>) => {
    const b64 = (o: unknown) =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    return `Bearer ${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
  };

  // ── Verified-token path ─────────────────────────────────────────────────
  // This guard is an APP_GUARD, so it runs BEFORE the route-scoped AuthGuard
  // and `req.user` is always undefined in production. A token maps to a
  // per-user bucket ONLY once AuthGuard has verified it (the cache below is
  // populated by AuthService.validateToken). Trusting the unverified `sub`
  // made the limiter attacker-controlled: rotating forged subjects minted
  // unlimited buckets and a forged victim UUID drained the victim's bucket.

  it('keys off the verified token subject when req.user is absent (the real prod path)', async () => {
    const cache = new VerifiedTokenCacheService();
    const auth = bearerFor({ sub: 'jwt-user-1' });
    cache.set(auth.slice(7), 'jwt-user-1'); // AuthGuard verified this token earlier
    const tracker = await getGuard(cache).getTracker({
      headers: { authorization: auth },
      ip: '203.0.113.7',
    });
    expect(tracker).toBe('user:jwt-user-1');
  });

  it('gives two verified users different buckets on the same IP', async () => {
    const cache = new VerifiedTokenCacheService();
    const authA = bearerFor({ sub: 'user-a' });
    const authB = bearerFor({ sub: 'user-b' });
    cache.set(authA.slice(7), 'user-a');
    cache.set(authB.slice(7), 'user-b');
    const guard = getGuard(cache);
    const a = await guard.getTracker({
      headers: { authorization: authA },
      ip: '203.0.113.7',
    });
    const b = await guard.getTracker({
      headers: { authorization: authB },
      ip: '203.0.113.7',
    });
    // Same IP (a shared Railway edge) must not mean a shared bucket.
    expect(a).not.toBe(b);
  });

  it('an UNVERIFIED token falls to the IP bucket — a forged sub buys nothing', async () => {
    const tracker = await getGuard(new VerifiedTokenCacheService()).getTracker({
      headers: { authorization: bearerFor({ sub: 'forged-victim-uuid' }) },
      ip: '198.51.100.9',
    });
    expect(tracker).toBe('ip:198.51.100.9');
  });

  it('rotating forged subjects from one IP all share that IP bucket (bypass closed)', async () => {
    const cache = new VerifiedTokenCacheService();
    const guard = getGuard(cache);
    const trackers = await Promise.all(
      ['fake-1', 'fake-2', 'fake-3'].map((sub) =>
        guard.getTracker({
          headers: { authorization: bearerFor({ sub }) },
          ip: '198.51.100.9',
        }),
      ),
    );
    expect(new Set(trackers)).toEqual(new Set(['ip:198.51.100.9']));
  });

  it('a forged token naming a real victim cannot touch the victim bucket (poisoning closed)', async () => {
    const cache = new VerifiedTokenCacheService();
    const victimAuth = bearerFor({ sub: 'victim-uuid' });
    cache.set(victimAuth.slice(7), 'victim-uuid'); // victim's REAL token, verified
    const guard = getGuard(cache);

    // Attacker forges a DIFFERENT token claiming the victim's sub.
    const attacker = await guard.getTracker({
      headers: { authorization: bearerFor({ sub: 'victim-uuid', forged: true }) },
      ip: '198.51.100.66',
    });
    const victim = await guard.getTracker({
      headers: { authorization: victimAuth },
      ip: '203.0.113.7',
    });
    expect(attacker).toBe('ip:198.51.100.66');
    expect(victim).toBe('user:victim-uuid');
  });

  it('prefers a verified req.user over the token', async () => {
    const tracker = await getGuard().getTracker({
      user: { id: 'verified' },
      headers: { authorization: bearerFor({ sub: 'from-token' }) },
    });
    expect(tracker).toBe('user:verified');
  });

  it('degrades to IP buckets when the cache is not injected (bare instance)', async () => {
    const tracker = await getGuard().getTracker({
      headers: { authorization: bearerFor({ sub: 'someone' }) },
      ip: '198.51.100.9',
    });
    expect(tracker).toBe('ip:198.51.100.9');
  });

  it.each([
    ['malformed token', 'Bearer not-a-jwt'],
    ['wrong scheme', 'Basic abc123'],
    ['payload without sub', `Bearer ${Buffer.from('{}').toString('base64url')}.x.y`],
  ])('falls back to ip on %s', async (_label, authorization) => {
    const tracker = await getGuard().getTracker({
      headers: { authorization },
      ip: '198.51.100.9',
    });
    // Must not throw, and must not silently skip rate limiting.
    expect(tracker).toBe('ip:198.51.100.9');
  });

  it('namespaces user vs ip buckets so they never collide', async () => {
    // If a legitimate user has id "203.0.113.7" (unlikely but adversarial)
    // and another request comes from ip 203.0.113.7, the buckets must differ.
    const userTracker = await getGuard().getTracker({ user: { id: '203.0.113.7' } });
    const ipTracker = await getGuard().getTracker({ ip: '203.0.113.7' });
    expect(userTracker).not.toBe(ipTracker);
    expect(userTracker).toBe('user:203.0.113.7');
    expect(ipTracker).toBe('ip:203.0.113.7');
  });
});
