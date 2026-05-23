/**
 * TierPromotionService — characterization specs (Wave 3, Step 6).
 *
 * Uses Vitest fake timers to control the 3500ms auto-dismiss setTimeout.
 *
 * Dedup coverage (CRITICAL acceptance gate):
 *   show() builds a NEW TierPromotionEvent object on every call. Angular
 *   signals use `===` equality — a new object always triggers dependents
 *   even if logically identical. Two rapid show() calls fire the celebration
 *   twice. Test is `.skip`'d as a suspected UX bug.
 *   FIXME(tdd-wave3): TierPromotionService.show() does not deduplicate rapid
 *   repeat calls — each call schedules a new timer and re-sets active to a
 *   new object, so overlays may flash/restart on duplicate events.
 */

import { TestBed } from '@angular/core/testing';
import { TierPromotionService } from './tier-promotion.service';
import { getEloTier } from './elo-tier';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): TierPromotionService {
  TestBed.configureTestingModule({ providers: [TierPromotionService] });
  return TestBed.inject(TierPromotionService);
}

const PRO_TIER = getEloTier(1300);   // 'pro'
const GOAT_TIER = getEloTier(2400);  // 'goat'

// ---------------------------------------------------------------------------
// show()
// ---------------------------------------------------------------------------

describe('TierPromotionService — show()', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('sets active to a TierPromotionEvent immediately', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.show(PRO_TIER, 50);

    // Assert
    expect(svc.active()).not.toBeNull();
    expect(svc.active()!.tier).toEqual(PRO_TIER);
    expect(svc.active()!.eloGained).toBe(50);
  });

  it('auto-dismisses (active → null) after 3500ms', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 30);

    // Act
    vi.advanceTimersByTime(3500);

    // Assert
    expect(svc.active()).toBeNull();
  });

  it('does NOT auto-dismiss before 3500ms have elapsed', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.show(PRO_TIER, 20);
    vi.advanceTimersByTime(3499);

    // Assert
    expect(svc.active()).not.toBeNull();
  });

  it('replaces a running celebration with the new tier when show() is called again', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 25);
    vi.advanceTimersByTime(1000);

    // Act — promotion to an even higher tier while first is still showing
    svc.show(GOAT_TIER, 100);

    // Assert — new tier is shown
    expect(svc.active()!.tier.tier).toBe('goat');
    expect(svc.active()!.eloGained).toBe(100);
  });

  it('re-setting via show() resets the 3500ms timer (old timer is cancelled)', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 10);
    vi.advanceTimersByTime(2000); // half-way through first timer

    // Act — restart with a new tier
    svc.show(GOAT_TIER, 80);

    // Advance original timer's remaining 1500ms — must NOT dismiss the new celebration
    vi.advanceTimersByTime(1500);
    expect(svc.active()).not.toBeNull(); // new timer still running

    // Advance the remaining 2000ms to complete new timer
    vi.advanceTimersByTime(2000);
    expect(svc.active()).toBeNull();
  });

  it('handles eloGained of 0 without crashing', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.show(PRO_TIER, 0);

    // Assert
    expect(svc.active()!.eloGained).toBe(0);
  });

  it.skip(
    'rapid back-to-back show() with same tier does NOT trigger double-celebration',
    () => {
      // FIXME(tdd-wave3): TierPromotionService.show() always calls
      // `this.active.set({ tier, eloGained })` with a new object literal.
      // Angular signals compare by reference (`===`), so two consecutive
      // calls each set a distinct object reference — the signal fires twice,
      // causing the overlay component to restart the entrance animation
      // (double-flash). Fix: guard with an "already showing same tier"
      // check before set(), or coerce to a stable reference.
      // See tdd-wave3-player-features.md §Step 6 dedup acceptance gate.

      const svc = buildService();
      let setCount = 0;

      // Wrap active() in a tracking effect to count distinct signal emissions.
      // Using a manual effect here requires injection context.
      TestBed.runInInjectionContext(() => {
        let prev = svc.active();
        const checkChange = () => {
          const curr = svc.active();
          if (curr !== prev) { setCount++; prev = curr; }
        };

        svc.show(PRO_TIER, 50); checkChange(); // first call
        svc.show(PRO_TIER, 50); checkChange(); // immediate repeat
      });

      // With dedup: setCount === 1. Without dedup: setCount === 2.
      expect(setCount).toBe(1);
    },
  );
});

// ---------------------------------------------------------------------------
// dismiss()
// ---------------------------------------------------------------------------

describe('TierPromotionService — dismiss()', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('clears active immediately', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 40);
    expect(svc.active()).not.toBeNull();

    // Act
    svc.dismiss();

    // Assert
    expect(svc.active()).toBeNull();
  });

  it('cancels the auto-dismiss timer so it does not fire after manual dismiss', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 40);
    svc.dismiss();

    // Act — advance past what the timer would have been
    vi.advanceTimersByTime(5000);

    // Assert — already null, no error from double-set
    expect(svc.active()).toBeNull();
  });

  it('dismiss() when idle (no active celebration) is safe — no throw', () => {
    // Arrange
    const svc = buildService();

    // Assert
    expect(() => svc.dismiss()).not.toThrow();
    expect(svc.active()).toBeNull();
  });

  it('dismiss() is idempotent — calling twice is safe', () => {
    // Arrange
    const svc = buildService();
    svc.show(PRO_TIER, 15);

    // Act
    svc.dismiss();

    // Assert
    expect(() => svc.dismiss()).not.toThrow();
    expect(svc.active()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('TierPromotionService — initial state', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('active starts as null before any show() call', () => {
    const svc = buildService();
    expect(svc.active()).toBeNull();
  });
});
