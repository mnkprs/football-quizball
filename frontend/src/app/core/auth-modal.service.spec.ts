/**
 * AuthModalService — characterization specs (Wave 3, Step 6).
 *
 * Pure signal service — no HTTP, no Capacitor. TestBed is minimal.
 * All public methods tested: open(), close().
 * All signals tested: isOpen, reason, context.
 */

import { TestBed } from '@angular/core/testing';
import { AuthModalService, type AuthOpenReason, type AuthOpenContext } from './auth-modal.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): AuthModalService {
  TestBed.configureTestingModule({ providers: [AuthModalService] });
  return TestBed.inject(AuthModalService);
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('AuthModalService — initial state', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('isOpen starts as false', () => {
    const svc = buildService();
    expect(svc.isOpen()).toBe(false);
  });

  it('reason starts as "default"', () => {
    const svc = buildService();
    expect(svc.reason()).toBe('default');
  });

  it('context starts as null', () => {
    const svc = buildService();
    expect(svc.context()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// open()
// ---------------------------------------------------------------------------

describe('AuthModalService — open()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets isOpen to true', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.open();

    // Assert
    expect(svc.isOpen()).toBe(true);
  });

  it('defaults reason to "default" when called with no arguments', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.open();

    // Assert
    expect(svc.reason()).toBe('default');
  });

  it('sets the provided reason', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.open('play-solo');

    // Assert
    expect(svc.reason()).toBe('play-solo');
  });

  it('sets context when provided', () => {
    // Arrange
    const svc = buildService();
    const ctx: AuthOpenContext = { score: 7, total: 10, verdict: 'well done' };

    // Act
    svc.open('save-score', ctx);

    // Assert
    expect(svc.context()).toEqual(ctx);
  });

  it('sets context to null when not provided', () => {
    // Arrange
    const svc = buildService();
    // Seed a context first
    svc.open('save-score', { score: 5, total: 10 });

    // Act — open again without context (should clear previous)
    svc.open('default');

    // Assert
    expect(svc.context()).toBeNull();
  });

  it('calling open() twice updates reason and context each time', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.open('play-online');
    svc.open('play-news', { score: 3, total: 5 });

    // Assert — latest values win
    expect(svc.reason()).toBe('play-news');
    expect(svc.context()?.score).toBe(3);
    expect(svc.isOpen()).toBe(true);
  });

  it('handles all valid AuthOpenReason values without throwing', () => {
    // Arrange
    const svc = buildService();
    const reasons: AuthOpenReason[] = [
      'default',
      'play-solo',
      'play-news',
      'play-online',
      'save-score',
      'session-expired',
    ];

    // Act + Assert
    for (const reason of reasons) {
      expect(() => svc.open(reason)).not.toThrow();
      expect(svc.reason()).toBe(reason);
    }
  });
});

// ---------------------------------------------------------------------------
// close()
// ---------------------------------------------------------------------------

describe('AuthModalService — close()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets isOpen to false', () => {
    // Arrange
    const svc = buildService();
    svc.open();
    expect(svc.isOpen()).toBe(true);

    // Act
    svc.close();

    // Assert
    expect(svc.isOpen()).toBe(false);
  });

  it('clears context on close', () => {
    // Arrange
    const svc = buildService();
    svc.open('save-score', { score: 8, total: 10 });
    expect(svc.context()).not.toBeNull();

    // Act
    svc.close();

    // Assert
    expect(svc.context()).toBeNull();
  });

  it('does NOT reset reason on close — reason persists for next open', () => {
    // Arrange
    const svc = buildService();
    svc.open('session-expired');

    // Act
    svc.close();

    // Assert — reason is NOT cleared by close(); only context is
    expect(svc.reason()).toBe('session-expired');
  });

  it('close() when already closed is safe — no throw', () => {
    // Arrange
    const svc = buildService();

    // Act + Assert
    expect(() => svc.close()).not.toThrow();
    expect(svc.isOpen()).toBe(false);
  });

  it('open → close → open cycle works correctly', () => {
    // Arrange
    const svc = buildService();

    // Act
    svc.open('play-solo', { score: 1, total: 5 });
    svc.close();
    svc.open('play-online');

    // Assert — fresh state from second open
    expect(svc.isOpen()).toBe(true);
    expect(svc.reason()).toBe('play-online');
    expect(svc.context()).toBeNull();
  });
});
