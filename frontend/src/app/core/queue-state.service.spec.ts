/**
 * QueueStateService — characterization specs (Step 3, queue widget).
 *
 * Covers:
 *  - Initial state
 *  - startQueue → 'searching' transition
 *  - Poll sees 'reserved' → transition + countdownSeconds clamp
 *  - Poll sees 'active' → clearAll + navigate
 *  - Poll sees 'abandoned' while reserved → match-expired toast
 *  - displayState route-aware hide rule
 *  - elapsedSeconds ticker + LONELY_HINT_AFTER_S = 60 fires once only
 *  - countdownSeconds clamped to [0, 10]
 *  - iAccepted toggle via acceptMatch
 *  - leaveQueue → clearAll, stops polling
 *  - startQueue 429 error → rethrows, clears state, calls applyDuelQueueBlockFromError, no toast
 *  - Poll cadence (W2-B): ±20% jitter bounds, quiet-tick backoff toward the
 *    6s cap, instant reset on transitions, fixed fast reserved cadence, and
 *    the slim (omit_deck) poll contract
 *
 * Timing note: buildService pins Math.random to 0.5, which makes
 * jitteredDelay return the exact base — so every pre-jitter advance
 * (2001ms per tick, etc.) in the older specs stays valid. Jitter-bound
 * tests override the pin per-tick.
 */

import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { signal, computed } from '@angular/core';

import { QueueStateService } from './queue-state.service';
import { DuelApiService } from '../features/duel/duel-api.service';
import { AuthService } from './auth.service';
import { ProService } from './pro.service';
import { DuelQuotaService } from './duel-quota.service';
import { ToastService } from './toast.service';
import type { DuelPublicView } from '../features/duel/duel-api.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const GAME_ID = 'game-abc';

function makeGame(partial: Partial<DuelPublicView> = {}): DuelPublicView {
  return {
    id: GAME_ID,
    status: 'waiting',
    inviteCode: null,
    myRole: 'host',
    myUserId: 'u1',
    hostUsername: 'me',
    guestUsername: null,
    scores: { host: 0, guest: 0 },
    currentQuestion: null,
    currentQuestionIndex: 0,
    questionResults: [],
    hostReady: false,
    guestReady: false,
    gameType: 'logo',
    questionStartedAt: null,
    questionTimeMs: 30000,
    serverNow: new Date().toISOString(),
    reservation: undefined,
    ...partial,
  };
}

function makeReservedGame(secondsRemaining: number): DuelPublicView {
  return makeGame({
    status: 'reserved',
    guestUsername: 'opponent_x',
    reservation: {
      reservedAt: new Date().toISOString(),
      secondsRemaining,
      hostAccepted: false,
      guestAccepted: false,
    },
  });
}

// ---------------------------------------------------------------------------
// Service setup
// ---------------------------------------------------------------------------

interface SetupResult {
  svc: QueueStateService;
  toastSpy: ReturnType<typeof vi.spyOn>;
  apiJoinQueue: ReturnType<typeof vi.fn>;
  apiGetGame: ReturnType<typeof vi.fn>;
  apiAcceptGame: ReturnType<typeof vi.fn>;
  apiAbandonGame: ReturnType<typeof vi.fn>;
  routerEvents$: Subject<unknown>;
  routerNavigate: ReturnType<typeof vi.fn>;
  applyDuelQueueBlockFromError: ReturnType<typeof vi.fn>;
}

interface Mocks {
  routerEvents$: Subject<unknown>;
  routerNavigate: ReturnType<typeof vi.fn>;
  apiJoinQueue: ReturnType<typeof vi.fn>;
  apiGetGame: ReturnType<typeof vi.fn>;
  apiAcceptGame: ReturnType<typeof vi.fn>;
  apiAbandonGame: ReturnType<typeof vi.fn>;
  applyDuelQueueBlockFromError: ReturnType<typeof vi.fn>;
}

function buildProviders(initialUrl: string, mocks: Mocks) {
  return [
    QueueStateService,
    {
      provide: DuelApiService,
      useValue: {
        joinQueue: mocks.apiJoinQueue,
        getGame: mocks.apiGetGame,
        acceptGame: mocks.apiAcceptGame,
        abandonGame: mocks.apiAbandonGame,
        listMyGames: () => of([]),
      },
    },
    {
      provide: AuthService,
      useValue: {
        user: signal({ id: 'u1' }),
        isLoggedIn: () => true,
        sessionReady: Promise.resolve(),
        accessToken: computed(() => 'token'),
      },
    },
    {
      provide: Router,
      useValue: {
        url: initialUrl,
        events: mocks.routerEvents$.asObservable(),
        navigate: mocks.routerNavigate,
      },
    },
    { provide: ToastService, useValue: { show: vi.fn() } },
    {
      provide: ProService,
      useValue: {
        ensureLoaded: () => Promise.resolve(),
        resetLoaded: vi.fn(),
        loadStatus: vi.fn().mockResolvedValue(undefined),
      },
    },
    {
      provide: DuelQuotaService,
      useValue: {
        isDuelQueueBlocked: signal(false),
        duelQueueRetryLabel: computed(() => null),
        applyDuelQueueBlockFromError: mocks.applyDuelQueueBlockFromError,
      },
    },
  ];
}

function buildService(initialUrl = '/'): SetupResult {
  // Deterministic poll jitter: random=0.5 → jitteredDelay(base) === base.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const mocks: Mocks = {
    routerEvents$: new Subject<unknown>(),
    routerNavigate: vi.fn().mockResolvedValue(true),
    apiJoinQueue: vi.fn(),
    apiGetGame: vi.fn(),
    apiAcceptGame: vi.fn(),
    apiAbandonGame: vi.fn(),
    applyDuelQueueBlockFromError: vi.fn().mockReturnValue(false),
  };

  TestBed.configureTestingModule({ providers: buildProviders(initialUrl, mocks) });

  const svc = TestBed.inject(QueueStateService);
  const toast = TestBed.inject(ToastService);
  const toastSpy = vi.spyOn(toast, 'show');

  return { svc, toastSpy, ...mocks };
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('QueueStateService — initial state', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('activeQueue() starts as null', () => {
    const { svc } = buildService();
    expect(svc.activeQueue()).toBeNull();
  });

  it('widgetState() starts as "hidden"', () => {
    const { svc } = buildService();
    expect(svc.widgetState()).toBe('hidden');
  });

  it('displayState() starts as "hidden"', () => {
    const { svc } = buildService();
    expect(svc.displayState()).toBe('hidden');
  });

  it('iAccepted() starts as false', () => {
    const { svc } = buildService();
    expect(svc.iAccepted()).toBe(false);
  });

  it('elapsedSeconds() starts at 0', () => {
    const { svc } = buildService();
    expect(svc.elapsedSeconds()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// startQueue — transitions to 'searching'
// ---------------------------------------------------------------------------

describe('QueueStateService — startQueue()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('transitions widgetState to "searching" and populates activeQueue on success', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));

    await svc.startQueue('logo');

    expect(svc.widgetState()).toBe('searching');
    expect(svc.activeQueue()).toMatchObject({ gameId: GAME_ID, gameType: 'logo' });
  });

  it('keeps iAccepted false after entering searching state', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));

    await svc.startQueue('logo');

    expect(svc.iAccepted()).toBe(false);
  });

  it('rethrows on joinQueue failure, clears state to hidden', async () => {
    const { svc, apiJoinQueue } = buildService();
    const err = { status: 429, error: { message: 'duel queue cooldown active', retry_after: '2030-01-01T00:00:00.000Z' } };
    apiJoinQueue.mockReturnValue(throwError(() => err));

    await expect(svc.startQueue('logo')).rejects.toBeTruthy();

    expect(svc.widgetState()).toBe('hidden');
    expect(svc.activeQueue()).toBeNull();
  });

  it('calls applyDuelQueueBlockFromError with the error on 429', async () => {
    const { svc, apiJoinQueue, applyDuelQueueBlockFromError } = buildService();
    const err = { status: 429, error: { message: 'duel queue cooldown active', retry_after: '2030-01-01T00:00:00.000Z' } };
    apiJoinQueue.mockReturnValue(throwError(() => err));

    await expect(svc.startQueue('logo')).rejects.toBeTruthy();

    expect(applyDuelQueueBlockFromError).toHaveBeenCalledWith(err);
  });

  it('does NOT call ToastService.show on startQueue failure — caller handles it', async () => {
    const { svc, apiJoinQueue, toastSpy } = buildService();
    const err = { status: 429, error: { message: 'duel queue cooldown active', retry_after: '2030-01-01T00:00:00.000Z' } };
    apiJoinQueue.mockReturnValue(throwError(() => err));

    await expect(svc.startQueue('logo')).rejects.toBeTruthy();

    expect(toastSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Poll cycle — reserved transition
// ---------------------------------------------------------------------------

describe('QueueStateService — poll → reserved', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('poll seeing status="reserved" transitions widgetState to "reserved" and populates opponentUsername', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    // Start searching first
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // Now simulate poll returning reserved
    apiGetGame.mockReturnValue(of(makeReservedGame(8)));
    vi.advanceTimersByTime(2001); // trigger poll interval (2000ms)
    await Promise.resolve(); // flush microtasks

    expect(svc.widgetState()).toBe('reserved');
    expect(svc.opponentUsername()).toBe('opponent_x');
  });

  it('countdownSeconds set to server secondsRemaining (within [0, 10])', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiGetGame.mockReturnValue(of(makeReservedGame(7)));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(svc.countdownSeconds()).toBe(7);
  });

  it('countdownSeconds clamps to 10 when server sends value above 10', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiGetGame.mockReturnValue(of(makeReservedGame(99)));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(svc.countdownSeconds()).toBe(10);
  });

  it('countdownSeconds clamps to 0 when server sends negative value', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiGetGame.mockReturnValue(of(makeReservedGame(-5)));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(svc.countdownSeconds()).toBe(0);
  });

  it('uses hostUsername as opponent when myRole is guest', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    const guestRoleReservedGame = makeGame({
      status: 'reserved',
      myRole: 'guest',
      hostUsername: 'the_host',
      guestUsername: 'me',
      reservation: {
        reservedAt: new Date().toISOString(),
        secondsRemaining: 8,
        hostAccepted: false,
        guestAccepted: false,
      },
    });
    apiGetGame.mockReturnValue(of(guestRoleReservedGame));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(svc.opponentUsername()).toBe('the_host');
  });
});

// ---------------------------------------------------------------------------
// Poll cycle — active transition (navigate away + clearAll)
// ---------------------------------------------------------------------------

describe('QueueStateService — poll → active', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('poll seeing status="active" calls router.navigate to /duel/:id and clears state', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, routerNavigate } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiGetGame.mockReturnValue(of(makeGame({ status: 'active' })));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(routerNavigate).toHaveBeenCalledWith(['/duel', GAME_ID]);
    expect(svc.widgetState()).toBe('hidden');
    expect(svc.activeQueue()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Poll cycle — abandoned while reserved → match-expired toast
// ---------------------------------------------------------------------------

describe('QueueStateService — poll → abandoned from reserved', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('fires match-expired toast when poll sees abandoned while widgetState is reserved', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, toastSpy } = buildService();

    // Get into reserved state directly by having joinQueue return reserved
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    expect(svc.widgetState()).toBe('reserved');

    // Poll returns abandoned
    apiGetGame.mockReturnValue(of(makeGame({ status: 'abandoned' })));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('Match expired'),
      'error',
      8000,
    );
    expect(svc.widgetState()).toBe('hidden');
  });

  it('does NOT fire match-expired toast when poll sees abandoned while widgetState is searching', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    expect(svc.widgetState()).toBe('searching');

    apiGetGame.mockReturnValue(of(makeGame({ status: 'abandoned' })));
    vi.advanceTimersByTime(2001);
    await Promise.resolve();

    expect(toastSpy).not.toHaveBeenCalled();
    expect(svc.widgetState()).toBe('hidden');
  });
});

// ---------------------------------------------------------------------------
// displayState — route-aware hide rule
// ---------------------------------------------------------------------------

describe('QueueStateService — displayState()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('returns the widgetState value when on a non-duel route', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService('/');
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    expect(svc.displayState()).toBe('searching');
  });

  it('returns "hidden" when current URL matches /duel/<activeGameId>', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, routerEvents$ } = buildService('/');
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    expect(svc.widgetState()).toBe('searching');

    // Simulate navigation to the duel route
    const navEnd = new NavigationEnd(1, `/duel/${GAME_ID}`, `/duel/${GAME_ID}`);
    routerEvents$.next(navEnd);

    expect(svc.displayState()).toBe('hidden');
  });

  it('returns widgetState again when navigating away from the duel route', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, routerEvents$ } = buildService('/');
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // Navigate to the duel page → hidden
    routerEvents$.next(new NavigationEnd(1, `/duel/${GAME_ID}`, `/duel/${GAME_ID}`));
    expect(svc.displayState()).toBe('hidden');

    // Navigate away → visible again
    routerEvents$.next(new NavigationEnd(2, '/', '/'));
    expect(svc.displayState()).toBe('searching');
  });

  it('stripQuery ignores query strings in the URL comparison', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, routerEvents$ } = buildService('/');
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // URL with query string — should still match /duel/<id>
    routerEvents$.next(new NavigationEnd(1, `/duel/${GAME_ID}?tab=results`, `/duel/${GAME_ID}?tab=results`));
    expect(svc.displayState()).toBe('hidden');
  });
});

// ---------------------------------------------------------------------------
// elapsedSeconds ticker + LONELY_HINT_AFTER_S = 60
// ---------------------------------------------------------------------------

describe('QueueStateService — elapsedSeconds and lonely-hours toast', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('elapsedSeconds advances by 1 per second once searching', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    vi.advanceTimersByTime(5000);
    expect(svc.elapsedSeconds()).toBe(5);
  });

  it('lonely-hours toast fires exactly once when elapsedSeconds reaches 60', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    vi.advanceTimersByTime(60_000);
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('Quiet hours'),
      'info',
      6000,
    );
  });

  it('lonely-hours toast does NOT re-fire at 61s, 62s, etc.', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    vi.advanceTimersByTime(65_000); // 60 + 5 more seconds
    expect(toastSpy).toHaveBeenCalledTimes(1); // still exactly once
  });

  it('lonely-hours toast does not fire while widgetState is "reserved"', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    expect(svc.widgetState()).toBe('reserved');

    vi.advanceTimersByTime(61_000);
    expect(toastSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// iAccepted via acceptMatch
// ---------------------------------------------------------------------------

describe('QueueStateService — acceptMatch() and iAccepted', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('iAccepted flips to true optimistically before API resolves', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAcceptGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    // Make acceptGame hang to observe the optimistic flip
    let resolveAccept!: (v: DuelPublicView) => void;
    apiAcceptGame.mockReturnValue(
      new Observable<DuelPublicView>(subscriber => {
        resolveAccept = v => { subscriber.next(v); subscriber.complete(); };
      }),
    );

    const acceptPromise = svc.acceptMatch();
    expect(svc.iAccepted()).toBe(true);

    // Resolve the API call
    resolveAccept(makeGame({ status: 'waiting' }));
    await acceptPromise;
  });

  it('iAccepted resets to false on acceptMatch API failure and fires match-expired toast', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAcceptGame, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    apiAcceptGame.mockReturnValue(throwError(() => new Error('accept failed')));
    await svc.acceptMatch();

    expect(svc.iAccepted()).toBe(false);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('Match expired'),
      'error',
      8000,
    );
  });

  it('acceptMatch is a no-op when activeQueue is null', async () => {
    const { svc, apiAcceptGame } = buildService();
    await svc.acceptMatch();
    expect(apiAcceptGame).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// leaveQueue — clearAll, stops polling
// ---------------------------------------------------------------------------

describe('QueueStateService — leaveQueue()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('clears activeQueue and transitions widgetState to "hidden"', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAbandonGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiAbandonGame.mockReturnValue(of({ ok: true }));
    await svc.leaveQueue();

    expect(svc.activeQueue()).toBeNull();
    expect(svc.widgetState()).toBe('hidden');
  });

  it('resets iAccepted, elapsedSeconds on leave', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAcceptGame, apiAbandonGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    // Accept returns a reserved game with hostAccepted=true so iAccepted stays true
    const reserved = makeReservedGame(6);
    const reservedWithHostAccepted: DuelPublicView = {
      ...reserved,
      reservation: { ...reserved.reservation!, hostAccepted: true },
    };
    apiAcceptGame.mockReturnValue(of(reservedWithHostAccepted));
    await svc.acceptMatch();
    expect(svc.iAccepted()).toBe(true);

    vi.advanceTimersByTime(5000);
    expect(svc.elapsedSeconds()).toBe(5);

    apiAbandonGame.mockReturnValue(of({ ok: true }));
    await svc.leaveQueue();

    expect(svc.iAccepted()).toBe(false);
    expect(svc.elapsedSeconds()).toBe(0);
  });

  it('stops polling after leave — no further getGame calls', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, apiAbandonGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiAbandonGame.mockReturnValue(of({ ok: true }));
    await svc.leaveQueue();

    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    vi.advanceTimersByTime(6000); // 3 poll intervals

    expect(apiGetGame).not.toHaveBeenCalled();
  });

  it('is a no-op when activeQueue is null', async () => {
    const { svc, apiAbandonGame } = buildService();
    await svc.leaveQueue();
    expect(apiAbandonGame).not.toHaveBeenCalled();
    expect(svc.widgetState()).toBe('hidden');
  });

  it('proceeds even if abandonGame API throws', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAbandonGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    apiAbandonGame.mockReturnValue(throwError(() => new Error('network error')));
    await svc.leaveQueue(); // should not throw

    expect(svc.widgetState()).toBe('hidden');
  });

  it('does NOT fire the match-expired toast on user-initiated leave from reserved', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiAbandonGame, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(8)));
    await svc.startQueue('logo');

    apiAbandonGame.mockReturnValue(of({ ok: true }));
    await svc.leaveQueue();

    expect(toastSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// countdownSeconds boundary values
// ---------------------------------------------------------------------------

describe('QueueStateService — countdownSeconds boundary clamping', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('accepts exactly 10 (boundary max)', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(10)));
    await svc.startQueue('logo');
    expect(svc.countdownSeconds()).toBe(10);
  });

  it('accepts exactly 0 (boundary min)', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue } = buildService();
    apiJoinQueue.mockReturnValue(of(makeReservedGame(0)));
    await svc.startQueue('logo');
    expect(svc.countdownSeconds()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Poll cadence — jitter, adaptive backoff, reserved fast-path (W2-B)
// ---------------------------------------------------------------------------

describe('QueueStateService — poll cadence (W2-B)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('jitters every tick within ±20% of the base', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));

    // random=0 → lower bound for tick 1: 2000 × 0.8 = 1600ms.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await svc.startQueue('logo');

    // The NEXT tick's delay is drawn when tick 1 reschedules — set the upper
    // bound now so tick 2 lands at base × 1.2.
    vi.spyOn(Math, 'random').mockReturnValue(1);

    await vi.advanceTimersByTimeAsync(1599);
    expect(apiGetGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(apiGetGame).toHaveBeenCalledTimes(1);

    // Tick 1 was quiet, so the base grew 2000 → 2500; random=1 → 3000ms.
    await vi.advanceTimersByTimeAsync(2999);
    expect(apiGetGame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(apiGetGame).toHaveBeenCalledTimes(2);
  });

  it('backs off quiet searching ticks ×1.25 toward the 6s cap and stays there', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // Deterministic (random=0.5 → jitter ×1.0) quiet-tick ladder:
    // 2000 → ×1.25 each tick → capped at 6000, then flat.
    for (const delay of [2000, 2500, 3125, 3906, 4883, 6000, 6000]) {
      const before = apiGetGame.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(apiGetGame.mock.calls.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(apiGetGame.mock.calls.length).toBe(before + 1);
    }
  });

  it('resets to the fast base on a transition and polls reserved at a fixed ~1.5s', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // Two quiet ticks grow the base: 2000 → 2500 → 3125.
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2500);
    expect(apiGetGame).toHaveBeenCalledTimes(2);

    // Third tick sees 'reserved' → transition resets the base and the loop
    // switches to the reserved fast cadence.
    apiGetGame.mockReturnValue(of(makeReservedGame(9)));
    await vi.advanceTimersByTimeAsync(3125);
    expect(apiGetGame).toHaveBeenCalledTimes(3);
    expect(svc.widgetState()).toBe('reserved');

    // Reserved: fixed 1500ms base, jittered but NEVER backed off — the 10s
    // tap-to-enter window is gameplay-critical.
    await vi.advanceTimersByTimeAsync(1500);
    expect(apiGetGame).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1500);
    expect(apiGetGame).toHaveBeenCalledTimes(5);
  });

  it('re-entering the queue restarts at the fast 2s base', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, apiAbandonGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // Grow the base with quiet ticks, then leave.
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2500);
    apiAbandonGame.mockReturnValue(of({ ok: true }));
    await svc.leaveQueue();
    apiGetGame.mockClear();

    // Fresh queue session — first tick back at the 2000ms base.
    await svc.startQueue('logo');
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiGetGame).toHaveBeenCalledTimes(1);
  });

  it('lonely-hours hint still fires at 60s elapsed despite the backed-off poll', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame, toastSpy } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    // The hint keys off wall-clock elapsed (1s ticker), not poll ticks — a
    // relaxed poll cadence must not delay it.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('Quiet hours'),
      'info',
      6000,
    );
  });

  it('polls slim (omit_deck) — the widget never consumes the question payload', async () => {
    vi.useFakeTimers({ now: 1767225600000 });
    const { svc, apiJoinQueue, apiGetGame } = buildService();
    apiJoinQueue.mockReturnValue(of(makeGame({ status: 'waiting' })));
    apiGetGame.mockReturnValue(of(makeGame({ status: 'waiting' })));
    await svc.startQueue('logo');

    await vi.advanceTimersByTimeAsync(2000);
    expect(apiGetGame).toHaveBeenCalledWith(GAME_ID, { omitDeck: true });
  });
});
