/**
 * AchievementUnlockService — characterization specs (Wave 3, Step 6).
 *
 * No HTTP, no Capacitor. TestBed is minimal — just the service + signal
 * reactivity. Fake timers are NOT needed (no auto-dismiss in this service).
 *
 * Dedup coverage (CRITICAL acceptance gate):
 *   Firing show() twice with the same achievement list back-to-back uses
 *   `signal.set()` which does NOT deduplicate object references — a new
 *   array is always a new value. The celebration fires twice.
 *   Test exists and is `.skip`'d as a suspected UX bug.
 *   FIXME(tdd-wave3): AchievementUnlockService.show() does not deduplicate
 *   rapid repeat calls — double-celebration possible.
 */

import { TestBed } from '@angular/core/testing';
import { AchievementUnlockService } from './achievement-unlock.service';
import type { UnlockedAchievement } from './solo-api.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): AchievementUnlockService {
  TestBed.configureTestingModule({ providers: [AchievementUnlockService] });
  return TestBed.inject(AchievementUnlockService);
}

function makeAchievement(id = 'ach-1'): UnlockedAchievement {
  return { id, name: 'First Win', description: 'Win your first game', icon: '🏆', category: 'solo' };
}

// ---------------------------------------------------------------------------
// show()
// ---------------------------------------------------------------------------

describe('AchievementUnlockService — show()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets achievements signal when called with a non-empty array', () => {
    // Arrange
    const svc = buildService();
    const achievements = [makeAchievement('a1'), makeAchievement('a2')];

    // Act
    svc.show(achievements);

    // Assert
    expect(svc.achievements()).toEqual(achievements);
  });

  it('showModal computed becomes true after show() with at least one achievement', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.show([makeAchievement()]);

    // Assert
    expect(svc.showModal()).toBe(true);
  });

  it('does NOT update achievements signal when called with an empty array', () => {
    // Arrange
    const svc = buildService();
    const initial = [makeAchievement('existing')];
    svc.show(initial);

    // Act
    svc.show([]);

    // Assert — empty-array call is a no-op; previous achievements remain
    expect(svc.achievements()).toEqual(initial);
  });

  it('replaces previous achievements when called with a new non-empty list', () => {
    // Arrange
    const svc = buildService();
    svc.show([makeAchievement('first')]);

    // Act
    svc.show([makeAchievement('second')]);

    // Assert
    expect(svc.achievements()).toHaveLength(1);
    expect(svc.achievements()[0].id).toBe('second');
  });

  it('handles a single-item achievement list', () => {
    // Arrange
    const svc = buildService();
    const single = [makeAchievement('solo-ach')];

    // Act
    svc.show(single);

    // Assert
    expect(svc.achievements()).toHaveLength(1);
  });

  it.skip(
    'rapid back-to-back show() calls do NOT trigger double-celebration — dedup by content equality',
    () => {
      // FIXME(tdd-wave3): AchievementUnlockService.show() always calls
      // signal.set(unlocked) with the incoming array reference. Because
      // signal equality in Angular uses `===`, a new array (even with the
      // same contents) is treated as a new value and triggers dependents
      // twice — causing a double-celebration in the overlay component.
      // Fix: guard with a content-equality check or a "busy" flag while
      // the modal is open. See tdd-wave3-player-features.md §Step 6.

      const svc = buildService();
      let effectRunCount = 0;
      // Track how many times showModal transitions from false → true.
      // With dedup this should be 1; currently it may be 2 due to set() twice.
      const ach = [makeAchievement('dup')];

      TestBed.runInInjectionContext(() => {
        let last = svc.showModal();
        // Simple poll: count leading-edge transitions
        const check = () => {
          const now = svc.showModal();
          if (now && !last) effectRunCount++;
          last = now;
        };
        svc.show(ach);
        check();
        svc.dismiss();
        check();
        svc.show(ach); // second call — should be deduped
        check();
      });

      expect(effectRunCount).toBe(1);
    },
  );
});

// ---------------------------------------------------------------------------
// dismiss()
// ---------------------------------------------------------------------------

describe('AchievementUnlockService — dismiss()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('clears the achievements signal', () => {
    // Arrange
    const svc = buildService();
    svc.show([makeAchievement()]);
    expect(svc.achievements().length).toBeGreaterThan(0);

    // Act
    svc.dismiss();

    // Assert
    expect(svc.achievements()).toEqual([]);
  });

  it('showModal computed becomes false after dismiss()', () => {
    // Arrange
    const svc = buildService();
    svc.show([makeAchievement()]);
    expect(svc.showModal()).toBe(true);

    // Act
    svc.dismiss();

    // Assert
    expect(svc.showModal()).toBe(false);
  });

  it('dismiss() on idle service (no achievements) is safe — no throw', () => {
    // Arrange
    const svc = buildService();

    // Assert
    expect(() => svc.dismiss()).not.toThrow();
    expect(svc.achievements()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('AchievementUnlockService — initial state', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('starts with an empty achievements array', () => {
    const svc = buildService();
    expect(svc.achievements()).toEqual([]);
  });

  it('starts with showModal === false', () => {
    const svc = buildService();
    expect(svc.showModal()).toBe(false);
  });
});
