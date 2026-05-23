/**
 * DuelQuotaService — characterization specs (Wave 3, Step 6).
 *
 * Uses Vitest fake timers to control the 1s ticker interval.
 * No HTTP — all state is driven by applyStatus() / applyDuelQueueBlock() calls.
 */

import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { DuelQuotaService } from './duel-quota.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): DuelQuotaService {
  TestBed.configureTestingModule({ providers: [DuelQuotaService] });
  return TestBed.inject(DuelQuotaService);
}

/** Returns an ISO timestamp N seconds from now. */
function futureIso(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/** Returns an ISO timestamp N seconds in the past. */
function pastIso(seconds: number): string {
  return new Date(Date.now() - seconds * 1000).toISOString();
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('DuelQuotaService — initial state', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('dailyDuelsRemaining starts at 1', () => {
    const svc = buildService();
    expect(svc.dailyDuelsRemaining()).toBe(1);
  });

  it('duelQueueBlockedUntil starts as null', () => {
    const svc = buildService();
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });

  it('isDuelQueueBlocked starts as false', () => {
    const svc = buildService();
    expect(svc.isDuelQueueBlocked()).toBe(false);
  });

  it('duelQueueRetryLabel starts as null', () => {
    const svc = buildService();
    expect(svc.duelQueueRetryLabel()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// applyStatus()
// ---------------------------------------------------------------------------

describe('DuelQuotaService — applyStatus()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets dailyDuelsRemaining from status.daily_duels_remaining', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.applyStatus({ daily_duels_remaining: 3 });

    // Assert
    expect(svc.dailyDuelsRemaining()).toBe(3);
  });

  it('defaults dailyDuelsRemaining to 1 when field is absent', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.applyStatus({});

    // Assert
    expect(svc.dailyDuelsRemaining()).toBe(1);
  });

  it('applies a future duel_queue_blocked_until and marks queue blocked', () => {
    // Arrange
    const svc = buildService();
    const until = futureIso(3600);

    // Act
    svc.applyStatus({ duel_queue_blocked_until: until });

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(true);
    expect(svc.duelQueueBlockedUntil()).toBe(until);
  });

  it('clears any prior block when duel_queue_blocked_until is null', () => {
    // Arrange
    const svc = buildService();
    svc.applyStatus({ duel_queue_blocked_until: futureIso(3600) });
    expect(svc.isDuelQueueBlocked()).toBe(true);

    // Act
    svc.applyStatus({ duel_queue_blocked_until: null });

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });

  it('treats a past timestamp as no block', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.applyStatus({ duel_queue_blocked_until: pastIso(60) });

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// applyDuelQueueBlock()
// ---------------------------------------------------------------------------

describe('DuelQuotaService — applyDuelQueueBlock()', () => {
  // NOTE: vi.useFakeTimers() is called INSIDE each it() body that needs time control,
  // NOT in beforeEach — zone.js wraps beforeEach and breaks Date when fake timers
  // replace it before zone initialisation completes.
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('starts the countdown ticker and sets isDuelQueueBlocked true for a future timestamp', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z
    // Arrange
    const svc = buildService();

    // Act — block until 10s from pinned clock origin
    svc.applyDuelQueueBlock('2026-01-01T00:00:10.000Z');

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(true);
    expect(svc.duelQueueRetryLabel()).not.toBeNull();
  });

  it('formats the retry label as HH:MM:SS', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z
    // Arrange — block for exactly 1 hour + 2 minutes + 3 seconds from pinned clock
    const svc = buildService();

    // Act
    svc.applyDuelQueueBlock('2026-01-01T01:02:03.000Z');

    // Assert — label should be "01:02:03" (ceiling of remaining seconds)
    const label = svc.duelQueueRetryLabel();
    expect(label).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('ticker auto-clears the block when the timestamp elapses', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z
    // Arrange — block until 2 seconds from the pinned origin
    const svc = buildService();
    svc.applyDuelQueueBlock('2026-01-01T00:00:02.000Z');
    expect(svc.isDuelQueueBlocked()).toBe(true);

    // Act — advance the fake clock past the block window
    vi.advanceTimersByTime(3000);

    // Assert — block auto-cleared by ticker
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });

  it('stops the ticker after the block elapses (no leak)', fakeAsync(() => {
    // fakeAsync provides its own zone-compatible timer control — no vi.useFakeTimers needed
    const svc = buildService();
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    svc.applyDuelQueueBlock(futureIso(1));

    // Act
    tick(2000);

    // Assert — clearInterval was called to tear down the ticker
    expect(clearSpy).toHaveBeenCalled();
  }));

  it('clears immediately when called with null', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z
    // Arrange
    const svc = buildService();
    svc.applyDuelQueueBlock('2026-01-01T01:00:00.000Z'); // 1h future
    expect(svc.isDuelQueueBlocked()).toBe(true);

    // Act
    svc.applyDuelQueueBlock(null);

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });

  it('clears immediately when called with a past timestamp', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z
    // Arrange — 10s before pinned clock origin = in the past
    const svc = buildService();

    // Act
    svc.applyDuelQueueBlock('2025-12-31T23:59:50.000Z');

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// applyDuelQueueBlockFromError()
// ---------------------------------------------------------------------------

describe('DuelQuotaService — applyDuelQueueBlockFromError()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('returns false for non-429 error codes', () => {
    // Arrange — no timer needed; these paths never reach startBlockTicker
    const svc = buildService();

    // Act + Assert
    expect(svc.applyDuelQueueBlockFromError({ status: 400, error: {} })).toBe(false);
    expect(svc.applyDuelQueueBlockFromError({ status: 500, error: {} })).toBe(false);
  });

  it('returns false for a 429 without retry_after', () => {
    // Arrange — no timer needed; guard exits before startBlockTicker
    const svc = buildService();
    const err = { status: 429, error: { message: 'Too Many Requests' } };

    // Act + Assert
    expect(svc.applyDuelQueueBlockFromError(err)).toBe(false);
    expect(svc.isDuelQueueBlocked()).toBe(false);
  });

  it('applies block and returns true for a queue-related 429 with retry_after', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin to 2026-01-01T00:00:00Z before buildService
    // Arrange
    const svc = buildService();
    const err = {
      status: 429,
      error: {
        retry_after: '2026-01-01T01:00:00.000Z', // 1 hour from pinned clock
        message: 'duel queue cooldown active',
      },
    };

    // Act
    const result = svc.applyDuelQueueBlockFromError(err);

    // Assert
    expect(result).toBe(true);
    expect(svc.isDuelQueueBlocked()).toBe(true);
  });

  it('returns false for a daily-limit 429 whose message does not contain "queue"', () => {
    // Arrange — returns false before startBlockTicker; no timer needed
    const svc = buildService();
    const err = {
      status: 429,
      error: {
        retry_after: '2026-01-02T00:00:00.000Z',
        message: 'Daily duel limit reached',
      },
    };

    // Act
    const result = svc.applyDuelQueueBlockFromError(err);

    // Assert
    expect(result).toBe(false);
    expect(svc.isDuelQueueBlocked()).toBe(false);
  });

  it('handles null/undefined error gracefully — returns false', () => {
    // Arrange — guard exits immediately; no timer needed
    const svc = buildService();

    // Act + Assert
    expect(svc.applyDuelQueueBlockFromError(null)).toBe(false);
    expect(svc.applyDuelQueueBlockFromError(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// reset()
// ---------------------------------------------------------------------------

describe('DuelQuotaService — reset()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('resets dailyDuelsRemaining to 1', () => {
    // Arrange — no timer needed; applyStatus does not touch setInterval
    const svc = buildService();
    svc.applyStatus({ daily_duels_remaining: 5 });

    // Act
    svc.reset();

    // Assert
    expect(svc.dailyDuelsRemaining()).toBe(1);
  });

  it('clears the duel queue block', () => {
    vi.useFakeTimers({ now: 1767225600000 }); // pin clock before buildService
    // Arrange — block 1 hour in the future relative to pinned clock
    const svc = buildService();
    svc.applyDuelQueueBlock('2026-01-01T01:00:00.000Z');
    expect(svc.isDuelQueueBlocked()).toBe(true);

    // Act
    svc.reset();

    // Assert
    expect(svc.isDuelQueueBlocked()).toBe(false);
    expect(svc.duelQueueBlockedUntil()).toBeNull();
  });

  it('reset() when already idle is safe — no throw', () => {
    // Arrange — no timer needed; reset() on idle state is trivial
    const svc = buildService();

    // Act + Assert
    expect(() => svc.reset()).not.toThrow();
  });
});
