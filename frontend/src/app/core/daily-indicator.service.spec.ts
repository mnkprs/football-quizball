/**
 * DailyIndicatorService — characterization specs (Wave 3, Step 6).
 *
 * The service combines two async metadata sources (DailyApiService,
 * NewsApiService) and a localStorage completion marker into a single
 * `hasPending` computed signal.
 *
 * Both API services are stubbed with Observables so we can control
 * their response without HTTP. localStorage is cleared in beforeEach
 * to guarantee test isolation.
 *
 * AuthService is stubbed with a writable signal so we can toggle
 * the logged-in state without real Supabase.
 */

import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { DailyIndicatorService } from './daily-indicator.service';
import { AuthService } from './auth.service';
import { DailyApiService, type DailyMetadata } from './daily-api.service';
import { NewsApiService, type NewsMetadata } from './news-api.service';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

function makeAuthStub(loggedIn = true) {
  const loggedInSignal = signal(loggedIn);
  return {
    isLoggedIn: vi.fn(() => loggedInSignal()),
    _loggedInSignal: loggedInSignal,
    user: signal(loggedIn ? { id: 'user-1' } : null),
    session: signal(null),
    sessionReady: Promise.resolve(),
    accessToken: signal<string | null>(null),
  };
}

function makeDailyApiStub(meta: DailyMetadata | null = null) {
  return {
    getMetadata: vi.fn().mockReturnValue(meta ? of(meta) : throwError(() => new Error('no data'))),
  };
}

function makeNewsApiStub(meta: NewsMetadata | null = null) {
  return {
    getMetadata: vi.fn().mockReturnValue(meta ? of(meta) : throwError(() => new Error('no data'))),
  };
}

const DEFAULT_DAILY_META: DailyMetadata = {
  count: 5,
  resetsAt: new Date(Date.now() + 86400000).toISOString(),
  publishedAt: new Date().toISOString(),
  headline: 'Today in Football',
};

const DEFAULT_NEWS_META: NewsMetadata = {
  round_id: 'round-1',
  questions_total: 5,
  questions_remaining: 3,
  expires_at: null,
  round_created_at: null,
  streak: 0,
  max_streak: 0,
};

// ---------------------------------------------------------------------------
// TestBed builder
// ---------------------------------------------------------------------------

function buildTestBed(opts?: {
  loggedIn?: boolean;
  dailyMeta?: DailyMetadata | null;
  newsMeta?: NewsMetadata | null;
}) {
  const authStub = makeAuthStub(opts?.loggedIn ?? true);
  const dailyStub = makeDailyApiStub(
    opts?.dailyMeta !== undefined ? opts.dailyMeta : DEFAULT_DAILY_META,
  );
  const newsStub = makeNewsApiStub(
    opts?.newsMeta !== undefined ? opts.newsMeta : DEFAULT_NEWS_META,
  );

  TestBed.configureTestingModule({
    providers: [
      DailyIndicatorService,
      { provide: AuthService, useValue: authStub },
      { provide: DailyApiService, useValue: dailyStub },
      { provide: NewsApiService, useValue: newsStub },
    ],
  });

  return {
    svc: TestBed.inject(DailyIndicatorService),
    authStub,
    dailyStub,
    newsStub,
  };
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  TestBed.resetTestingModule();
});

// ---------------------------------------------------------------------------
// hasPending computed — logged-out guard
// ---------------------------------------------------------------------------

describe('DailyIndicatorService — hasPending when logged out', () => {
  it('hasPending is false when user is not logged in', async () => {
    // Arrange
    const { svc } = buildTestBed({ loggedIn: false });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasPending — daily source
// ---------------------------------------------------------------------------

describe('DailyIndicatorService — hasPending (daily source)', () => {
  it('hasPending is true when daily count > 0 and no localStorage completion key', async () => {
    // Arrange
    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 3 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(true);
  });

  it('hasPending is false when daily count > 0 but localStorage completion key exists for today', async () => {
    // Arrange — set the completion key for today
    const todayKey = 'daily:completed:user-1:' + new Date().toISOString().slice(0, 10);
    localStorage.setItem(todayKey, '1');

    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 5 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    // Act
    await svc.refresh();

    // Assert — completed today → not pending
    expect(svc.hasPending()).toBe(false);
  });

  it('hasPending is false when daily count is 0', async () => {
    // Arrange
    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 0 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(false);
  });

  it('hasPending is false when dailyApi fails and news has no remaining', async () => {
    // Arrange — daily API throws
    const { svc } = buildTestBed({
      dailyMeta: null, // stub will throw
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    // Act — error is caught, dailyMeta → null
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasPending — news source
// ---------------------------------------------------------------------------

describe('DailyIndicatorService — hasPending (news source)', () => {
  it('hasPending is true when news questions_remaining > 0', async () => {
    // Arrange
    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 0 }, // daily not pending
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 2 },
    });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(true);
  });

  it('hasPending is false when news questions_remaining is 0', async () => {
    // Arrange
    const todayKey = 'daily:completed:user-1:' + new Date().toISOString().slice(0, 10);
    localStorage.setItem(todayKey, '1');

    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 5 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(false);
  });

  it('hasPending is false when newsApi fails', async () => {
    // Arrange
    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 0 },
      newsMeta: null, // stub will throw
    });

    // Act
    await svc.refresh();

    // Assert
    expect(svc.hasPending()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// refresh()
// ---------------------------------------------------------------------------

describe('DailyIndicatorService — refresh()', () => {
  it('calls both dailyApi.getMetadata() and newsApi.getMetadata()', async () => {
    // Arrange
    const { svc, dailyStub, newsStub } = buildTestBed();

    // Act
    await svc.refresh();

    // Assert
    expect(dailyStub.getMetadata).toHaveBeenCalledTimes(1);
    expect(newsStub.getMetadata).toHaveBeenCalledTimes(1);
  });

  it('sets both metadata to null and returns early when logged out', async () => {
    // Arrange
    const { svc, dailyStub, newsStub } = buildTestBed({ loggedIn: false });

    // Act
    await svc.refresh();

    // Assert — no API calls made when logged out
    expect(dailyStub.getMetadata).not.toHaveBeenCalled();
    expect(newsStub.getMetadata).not.toHaveBeenCalled();
    expect(svc.hasPending()).toBe(false);
  });

  it('hasPending reflects combined state from both sources', async () => {
    // Arrange — daily done, news still has remaining
    const todayKey = 'daily:completed:user-1:' + new Date().toISOString().slice(0, 10);
    localStorage.setItem(todayKey, '1');

    const { svc } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 5 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 1 },
    });

    // Act
    await svc.refresh();

    // Assert — news drives hasPending even though daily is done
    expect(svc.hasPending()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// notifyLocalCompletionChanged()
// ---------------------------------------------------------------------------

describe('DailyIndicatorService — notifyLocalCompletionChanged()', () => {
  it('causes hasPending to re-read localStorage without a network round-trip', async () => {
    // Arrange
    const { svc, dailyStub } = buildTestBed({
      dailyMeta: { ...DEFAULT_DAILY_META, count: 3 },
      newsMeta: { ...DEFAULT_NEWS_META, questions_remaining: 0 },
    });

    await svc.refresh();
    expect(svc.hasPending()).toBe(true); // daily not completed yet

    // Simulate DailyComponent writing the completion key
    const todayKey = 'daily:completed:user-1:' + new Date().toISOString().slice(0, 10);
    localStorage.setItem(todayKey, '1');

    const callsBefore = dailyStub.getMetadata.mock.calls.length;

    // Act — notify without a refresh()
    svc.notifyLocalCompletionChanged();

    // Assert — hasPending dropped without another API call
    expect(svc.hasPending()).toBe(false);
    expect(dailyStub.getMetadata).toHaveBeenCalledTimes(callsBefore); // no new call
  });
});
