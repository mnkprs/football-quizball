/**
 * game-timer.spec.ts — characterization tests for `createGameTimer`.
 *
 * All time advancement uses Vitest fake timers. There are NO real wall-clock
 * waits in this file. `vi.useFakeTimers()` is engaged in `beforeEach` and
 * `vi.useRealTimers()` in `afterEach`.
 *
 * Timer drift note (see bottom of file for the `.skip`'d test):
 *   The timer is used to auto-submit answers and end sessions in production
 *   callers (solo.ts → submitTimeout(), blitz.ts → finishSession()). These
 *   are authoritative game-flow actions, NOT cosmetic countdowns. Using
 *   setInterval with a 1000 ms cadence means the timer drifts under background-
 *   tab throttling (Chrome/Safari throttle setInterval to ~1 Hz minimum, but
 *   desktop tabs can be far more constrained). This is classified as
 *   [suspected bug] — the expire callback should be anchored to a wall-clock
 *   deadline, not an interval count.
 */

import { createGameTimer } from './game-timer';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildTimer() {
  return createGameTimer();
}

// ---------------------------------------------------------------------------
// start / expire
// ---------------------------------------------------------------------------

describe('GameTimer — start() and expire', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sets timeLeft to the given seconds immediately on start()', () => {
    // Arrange
    const timer = buildTimer();

    // Act
    timer.start(30, vi.fn());

    // Assert — no time advanced yet
    expect(timer.timeLeft()).toBe(30);
  });

  it('decrements timeLeft by 1 for each elapsed second', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000);

    // Assert
    expect(timer.timeLeft()).toBe(7);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('fires the expire callback exactly once when time reaches 0', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(5, onExpire);
    vi.advanceTimersByTime(5000);

    // Assert
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(timer.timeLeft()).toBe(0);
  });

  it('fires expire callback exactly once even when advanceTimersByTime overshoots', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act — advance well past the deadline
    timer.start(3, onExpire);
    vi.advanceTimersByTime(10000);

    // Assert — callback must not fire more than once even on overshoot
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('sets timeLeft to 0 exactly when the timer expires', () => {
    // Arrange
    const timer = buildTimer();

    // Act
    timer.start(2, vi.fn());
    vi.advanceTimersByTime(2000);

    // Assert
    expect(timer.timeLeft()).toBe(0);
  });

  it('does not fire expire before the full duration has elapsed', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act — advance one tick short of expiry
    timer.start(5, onExpire);
    vi.advanceTimersByTime(4999);

    // Assert
    expect(onExpire).not.toHaveBeenCalled();
    expect(timer.timeLeft()).toBe(1);
  });

  it('replaces a running timer when start() is called again', () => {
    // Arrange — first timer with 10s
    const timer = buildTimer();
    const firstExpire = vi.fn();
    const secondExpire = vi.fn();

    // Act — start first, advance partially, then start a fresh one
    timer.start(10, firstExpire);
    vi.advanceTimersByTime(4000); // 4s in on first timer

    timer.start(3, secondExpire); // reset to a new 3s timer
    vi.advanceTimersByTime(3000); // expire the second timer

    // Assert — second expires, first never fires
    expect(secondExpire).toHaveBeenCalledTimes(1);
    expect(firstExpire).not.toHaveBeenCalled();
    expect(timer.timeLeft()).toBe(0);
  });

  it('expire callback receives no arguments', () => {
    // Arrange
    const timer = buildTimer();
    let callArgs: unknown[] = [];
    const onExpire = vi.fn((...args: unknown[]) => { callArgs = args; });

    // Act
    timer.start(1, onExpire);
    vi.advanceTimersByTime(1000);

    // Assert
    expect(callArgs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// stop / pause
// ---------------------------------------------------------------------------

describe('GameTimer — stop()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('halts the countdown when stop() is called mid-timer', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000); // timeLeft = 7
    timer.stop();
    vi.advanceTimersByTime(10000); // would expire if still running

    // Assert — halted at 7, callback never fired
    expect(timer.timeLeft()).toBe(7);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('stop() is idempotent — calling twice does not throw', () => {
    // Arrange
    const timer = buildTimer();

    // Act
    timer.start(5, vi.fn());
    timer.stop();

    // Assert — no error on second stop
    expect(() => timer.stop()).not.toThrow();
  });

  it('stop() on an unstarted timer is safe', () => {
    // Arrange
    const timer = buildTimer();

    // Assert
    expect(() => timer.stop()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// pause / resume
// ---------------------------------------------------------------------------

describe('GameTimer — pause() and resume()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('freezes timeLeft and suppresses expiry while paused', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act — pause 3s into a 10s run, then let far more than 10s elapse
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000); // timeLeft = 7
    timer.pause();
    vi.advanceTimersByTime(60000);

    // Assert — frozen at 7, no expiry
    expect(timer.timeLeft()).toBe(7);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('resume() continues from the remaining time and expires on schedule', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act — 10s run, pause at 4s (6s left), long gap, resume
    timer.start(10, onExpire);
    vi.advanceTimersByTime(4000);
    timer.pause();
    vi.advanceTimersByTime(30000); // the ad plays — clock must not count this
    timer.resume();

    // Assert — one second short of the remaining 6s: still alive
    vi.advanceTimersByTime(5000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(timer.timeLeft()).toBe(1);

    // The final second expires it exactly once
    vi.advanceTimersByTime(1000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(timer.timeLeft()).toBe(0);
  });

  it('pause() before start(), after stop(), and after expiry are safe no-ops', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Never started
    expect(() => timer.pause()).not.toThrow();

    // After stop
    timer.start(5, onExpire);
    timer.stop();
    expect(() => timer.pause()).not.toThrow();

    // After expiry
    timer.start(2, onExpire);
    vi.advanceTimersByTime(2000);
    expect(() => timer.pause()).not.toThrow();

    // A no-op pause must not arm resume() into restarting a dead timer
    timer.resume();
    vi.advanceTimersByTime(10000);
    expect(onExpire).toHaveBeenCalledTimes(1); // only the natural expiry above
  });

  it('resume() without a preceding pause() is a no-op', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act — resume mid-run must not reset the countdown
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000); // timeLeft = 7
    timer.resume();
    vi.advanceTimersByTime(2000);

    // Assert — countdown continued undisturbed: 10 - 5 = 5
    expect(timer.timeLeft()).toBe(5);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('double pause() keeps the first freeze; a later resume() honors it', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000); // 7s left
    timer.pause();
    timer.pause(); // second pause must not discard the frozen remainder
    timer.resume();
    vi.advanceTimersByTime(7000);

    // Assert
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('start() clears a paused state — resume() afterwards is a no-op', () => {
    // Arrange
    const timer = buildTimer();
    const firstExpire = vi.fn();
    const secondExpire = vi.fn();

    // Act — pause the first run, replace it with a fresh start, then resume
    timer.start(10, firstExpire);
    vi.advanceTimersByTime(2000);
    timer.pause();
    timer.start(3, secondExpire);
    timer.resume(); // must not clobber the fresh run with the stale remainder
    vi.advanceTimersByTime(3000);

    // Assert — only the fresh run expires
    expect(secondExpire).toHaveBeenCalledTimes(1);
    expect(firstExpire).not.toHaveBeenCalled();
  });

  it('stop() while paused clears the paused state', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(10, onExpire);
    vi.advanceTimersByTime(3000);
    timer.pause();
    timer.stop();
    timer.resume(); // nothing to resume
    vi.advanceTimersByTime(60000);

    // Assert
    expect(onExpire).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// destroy
// ---------------------------------------------------------------------------

describe('GameTimer — destroy()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears the interval and prevents expire from firing after destroy()', () => {
    // Arrange
    const timer = buildTimer();
    const onExpire = vi.fn();

    // Act
    timer.start(5, onExpire);
    vi.advanceTimersByTime(2000);
    timer.destroy();
    vi.advanceTimersByTime(10000);

    // Assert
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('destroy() on an unstarted timer is safe', () => {
    // Arrange
    const timer = buildTimer();

    // Assert
    expect(() => timer.destroy()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// initial state
// ---------------------------------------------------------------------------

describe('GameTimer — initial state', () => {
  it('timeLeft signal starts at 0 before start() is called', () => {
    // Arrange / Act
    const timer = buildTimer();

    // Assert
    expect(timer.timeLeft()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// [suspected bug] — setInterval drift under background-tab throttling
// ---------------------------------------------------------------------------

describe('GameTimer — drift under background-tab throttling', () => {
  it('expire callback fires based on wall-clock deadline, not interval tick count — setInterval drifts under background-tab throttling', () => {
    // FIXME(tdd-rollout): game-timer.ts uses setInterval(1000) as its expiry
    // mechanism. Production callers (solo.ts → submitTimeout, blitz.ts →
    // finishSession) use the expire callback to drive authoritative game-flow
    // actions. Under background-tab throttling (Chrome, Safari) setInterval
    // cadence can drift significantly, meaning the timer may expire later than
    // intended — or, if the OS suspends the tab entirely, far later. Fix:
    // record a wall-clock start timestamp and anchor the expiry check to
    // `Date.now() - startedAt >= durationMs` instead of counting ticks.
    // See tdd-rollout-inventory.md §game-timer.ts [suspected bug].

    vi.useFakeTimers();

    // Simulate a tab that receives one tick every ~3000ms (heavily throttled)
    // instead of every 1000ms. With wall-clock anchoring the expire callback
    // should still fire after the correct wall-clock deadline.
    const timer = buildTimer();
    const onExpire = vi.fn();

    timer.start(5, onExpire);

    // Advance system clock by 5000ms but in 3000ms chunks (throttled cadence).
    // A wall-clock-anchored timer must fire; a tick-counting timer fires at
    // the wrong time (or only after 5 ticks × 3000ms = 15000ms of elapsed time).
    vi.advanceTimersByTime(3000); // tick 1: left = 4 (3s elapsed)
    vi.advanceTimersByTime(2000); // tick 2: 5s total elapsed — should expire

    expect(onExpire).toHaveBeenCalledTimes(1); // currently fails: fires at 5 ticks × 1000ms = 5000ms of fake time regardless of real drift

    vi.useRealTimers();
  });
});
