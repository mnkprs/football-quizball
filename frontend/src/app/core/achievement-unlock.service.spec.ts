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

import { effect } from '@angular/core';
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

  it('rapid back-to-back show() calls with identical contents are deduped (single emission)', () => {
    // Dedup acceptance gate (#228): show() must guard against re-emitting
    // the same achievement set so the overlay does not restart its modal
    // animation. Counted via an Angular effect over achievements().
    const svc = buildService();
    let emissions = 0;

    TestBed.runInInjectionContext(() => {
      effect(() => {
        svc.achievements(); // track
        emissions++;
      });
    });

    // Flush the initial effect run so the baseline excludes it.
    TestBed.flushEffects();
    const baseline = emissions;

    const ach = [makeAchievement('dup-a'), makeAchievement('dup-b')];
    svc.show(ach);
    TestBed.flushEffects();
    // Second call with a NEW array reference but identical contents.
    svc.show([makeAchievement('dup-a'), makeAchievement('dup-b')]);
    TestBed.flushEffects();

    expect(emissions - baseline).toBe(1);
    expect(svc.achievements()).toHaveLength(2);
  });

  it('show() after dismiss() with same content still emits (dedup only against current state)', () => {
    // Sanity check: dedup compares against the CURRENT signal value. After
    // dismiss(), the signal is empty, so a fresh show() must emit again.
    const svc = buildService();
    const ach = [makeAchievement('again')];

    svc.show(ach);
    expect(svc.showModal()).toBe(true);

    svc.dismiss();
    expect(svc.showModal()).toBe(false);

    svc.show([makeAchievement('again')]);
    expect(svc.showModal()).toBe(true);
    expect(svc.achievements()[0].id).toBe('again');
  });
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
