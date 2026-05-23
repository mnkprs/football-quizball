/**
 * IapStatsService unit tests.
 *
 * Rolling-window counter: single 5-minute window (300 s). Window expiry is
 * tested with jest.useFakeTimers() + jest.advanceTimersByTime(...) — no
 * setInterval involved, so teardown is clean. Mirrors the push.service.spec
 * pattern.
 */

import { IapStatsService, IapStatsSnapshot } from './iap-stats.service';

// ---------------------------------------------------------------------------
// Snapshot shape — all fields present with zero defaults
// ---------------------------------------------------------------------------
describe('IapStatsService — snapshot shape', () => {
  it('getStats returns a snapshot with all required fields at zero on init', () => {
    const svc = new IapStatsService();
    const snapshot = svc.getStats();

    expect(snapshot).toMatchObject<Partial<IapStatsSnapshot>>({
      window_seconds: 300,
      attempts: 0,
      validated_ios: 0,
      validated_android: 0,
      rejected_invalid_signature: 0,
      rejected_unknown_product: 0,
      rejected_state: 0,
      rejected_other: 0,
      apple_notifications_received: 0,
      apple_notifications_rejected: 0,
      google_notifications_received: 0,
      google_notifications_rejected: 0,
      attempts_by_product: {},
      validated_by_product: {},
    });
    expect(typeof snapshot.observed_at_iso).toBe('string');
    // Must be a valid ISO 8601 timestamp
    expect(new Date(snapshot.observed_at_iso).toISOString()).toBe(
      snapshot.observed_at_iso,
    );
  });
});

// ---------------------------------------------------------------------------
// Increment counters
// ---------------------------------------------------------------------------
describe('IapStatsService — increment counters', () => {
  it('incrementAttempt increments the attempts counter', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt();
    svc.incrementAttempt();
    svc.incrementAttempt();
    expect(svc.getStats().attempts).toBe(3);
  });

  it('incrementValidation(validated_ios) increments validated_ios only', () => {
    const svc = new IapStatsService();
    svc.incrementValidation('validated_ios');
    svc.incrementValidation('validated_ios');
    const snapshot = svc.getStats();
    expect(snapshot.validated_ios).toBe(2);
    expect(snapshot.validated_android).toBe(0);
  });

  it('incrementValidation(validated_android) increments validated_android only', () => {
    const svc = new IapStatsService();
    svc.incrementValidation('validated_android');
    const snapshot = svc.getStats();
    expect(snapshot.validated_android).toBe(1);
    expect(snapshot.validated_ios).toBe(0);
  });

  it.each([
    ['rejected_invalid_signature' as const],
    ['rejected_unknown_product' as const],
    ['rejected_state' as const],
    ['rejected_other' as const],
  ])(
    'incrementValidation(%s) increments the matching reject counter',
    (outcome) => {
      const svc = new IapStatsService();
      svc.incrementValidation(outcome);
      expect(svc.getStats()[outcome]).toBe(1);
    },
  );

  it.each([
    ['apple_received' as const, 'apple_notifications_received' as const],
    ['apple_rejected' as const, 'apple_notifications_rejected' as const],
    ['google_received' as const, 'google_notifications_received' as const],
    ['google_rejected' as const, 'google_notifications_rejected' as const],
  ])('incrementNotification(%s) increments %s', (outcome, field) => {
    const svc = new IapStatsService();
    svc.incrementNotification(outcome);
    expect(svc.getStats()[field]).toBe(1);
  });

  it('accumulates counts across multiple increments within the same window', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt();
    svc.incrementAttempt();
    svc.incrementValidation('validated_ios');
    svc.incrementValidation('rejected_unknown_product');
    svc.incrementNotification('apple_received');
    svc.incrementNotification('google_received');

    const snapshot = svc.getStats();
    expect(snapshot.attempts).toBe(2);
    expect(snapshot.validated_ios).toBe(1);
    expect(snapshot.rejected_unknown_product).toBe(1);
    expect(snapshot.apple_notifications_received).toBe(1);
    expect(snapshot.google_notifications_received).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Per-product mix (Phase 5 acceptance: $4.99 vs $9.99 anchor uptake)
// ---------------------------------------------------------------------------
describe('IapStatsService — per-product mix', () => {
  it('incrementAttempt(productId) records the productId in attempts_by_product', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt('stepovr_pro_lifetime_v2');
    svc.incrementAttempt('stepovr_pro_lifetime_v2');
    svc.incrementAttempt('stepovr_pro_anchor_v3');
    const snap = svc.getStats();
    expect(snap.attempts).toBe(3);
    expect(snap.attempts_by_product).toEqual({
      stepovr_pro_lifetime_v2: 2,
      stepovr_pro_anchor_v3: 1,
    });
  });

  it('incrementAttempt without productId still increments total attempts', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt();
    expect(svc.getStats().attempts).toBe(1);
    expect(svc.getStats().attempts_by_product).toEqual({});
  });

  it('incrementValidation(validated_ios, productId) records into validated_by_product', () => {
    const svc = new IapStatsService();
    svc.incrementValidation('validated_ios', 'stepovr_pro_lifetime_v2');
    svc.incrementValidation('validated_android', 'stepovr_pro_lifetime_v2');
    svc.incrementValidation('validated_ios', 'stepovr_pro_anchor_v3');
    const snap = svc.getStats();
    expect(snap.validated_by_product).toEqual({
      stepovr_pro_lifetime_v2: 2,
      stepovr_pro_anchor_v3: 1,
    });
  });

  it('incrementValidation rejections do NOT touch validated_by_product', () => {
    const svc = new IapStatsService();
    svc.incrementValidation('rejected_other', 'stepovr_pro_lifetime_v2');
    svc.incrementValidation('rejected_unknown_product', 'foo');
    expect(svc.getStats().validated_by_product).toEqual({});
  });

  it('getStats returns a defensive copy of the per-product maps', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt('p1');
    const snap = svc.getStats();
    snap.attempts_by_product['p1'] = 999;
    expect(svc.getStats().attempts_by_product['p1']).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Rolling-window expiry
// ---------------------------------------------------------------------------
describe('IapStatsService — rolling-window expiry', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('resets all counters after the 5-minute window expires', () => {
    const svc = new IapStatsService();

    // Populate counters within the window
    svc.incrementAttempt();
    svc.incrementValidation('validated_ios');
    svc.incrementNotification('apple_received');
    expect(svc.getStats().attempts).toBe(1);
    expect(svc.getStats().validated_ios).toBe(1);
    expect(svc.getStats().apple_notifications_received).toBe(1);

    // Advance past the 5-minute window (300 001 ms)
    jest.advanceTimersByTime(300_001);

    // Next increment triggers lazy rotation and the prior counts are gone.
    svc.incrementAttempt();
    const snapshot = svc.getStats();
    expect(snapshot.attempts).toBe(1);
    expect(snapshot.validated_ios).toBe(0);
    expect(snapshot.apple_notifications_received).toBe(0);
  });

  it('getStats alone (no increment) also rotates the window after expiry', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt();
    expect(svc.getStats().attempts).toBe(1);

    jest.advanceTimersByTime(300_001);

    // No increment between the time advance and the getStats — rotation
    // must still fire on read.
    expect(svc.getStats().attempts).toBe(0);
  });

  it('does NOT rotate the window before expiry', () => {
    const svc = new IapStatsService();
    svc.incrementAttempt();

    // Advance only 299 999 ms — still inside the 5-minute window
    jest.advanceTimersByTime(299_999);

    expect(svc.getStats().attempts).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Fail-open semantics — increments must never throw
// ---------------------------------------------------------------------------
describe('IapStatsService — fail-open', () => {
  it('does not throw if an internal increment hits an unexpected error', () => {
    const svc = new IapStatsService();
    // Force a transient bookkeeping fault by stubbing the internal window
    // object to a non-incrementable shape, then restoring it. Even if it
    // throws internally, the public API must swallow.
    const original = (svc as any).window;
    (svc as any).window = null;

    expect(() => svc.incrementAttempt()).not.toThrow();
    expect(() => svc.incrementValidation('validated_ios')).not.toThrow();
    expect(() => svc.incrementNotification('apple_received')).not.toThrow();

    // Restore so getStats below works
    (svc as any).window = original;
    expect(svc.getStats().attempts).toBe(0);
  });
});
