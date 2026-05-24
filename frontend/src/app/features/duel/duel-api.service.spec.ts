/**
 * DuelApiService — wire-format specs.
 *
 * Verifies URL, HTTP method, request body, and Authorization header for every
 * endpoint. Uses HttpClientTestingModule + HttpTestingController so no real
 * HTTP requests are made.
 *
 * Test runner: Vitest (globals: true).
 */

import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { DuelApiService } from './duel-api.service';
import { AuthService } from '../../core/auth.service';
import { environment } from '../../../environments/environment';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BASE = `${environment.apiUrl}/api/duel`;
const GAME_ID = 'game-abc';
const TOKEN = 'test-jwt-token';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build an AuthService mock whose accessToken() returns the given value. */
function makeAuthMock(token: string | null = TOKEN) {
  return {
    accessToken: vi.fn().mockReturnValue(token),
  };
}

/** Minimal DuelPublicView stub for flush responses. */
function stubView(id = GAME_ID) {
  return {
    id,
    status: 'active',
    inviteCode: null,
    myRole: 'host',
    myUserId: 'user-1',
    hostUsername: 'alice',
    guestUsername: 'bob',
    scores: { host: 0, guest: 0 },
    currentQuestion: null,
    currentQuestionIndex: 0,
    questionResults: [],
    hostReady: false,
    guestReady: false,
    gameType: 'standard',
    questionStartedAt: null,
    questionTimeMs: 30000,
    serverNow: new Date().toISOString(),
  };
}

/** Configure TestBed, inject service + mock controller, return them. */
function buildService(authMock = makeAuthMock()) {
  TestBed.configureTestingModule({
    imports: [HttpClientTestingModule],
    providers: [
      DuelApiService,
      { provide: AuthService, useValue: authMock },
    ],
  });
  return {
    service: TestBed.inject(DuelApiService),
    httpMock: TestBed.inject(HttpTestingController),
  };
}

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

describe('DuelApiService — createGame()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel with body { gameType } and returns view', () => {
    // Arrange
    let response: unknown;

    // Act
    service.createGame('standard').subscribe(v => (response = v));

    // Assert request
    const req = httpMock.expectOne(BASE);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ gameType: 'standard' });
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);

    // Flush response
    req.flush(stubView());
    expect((response as { id: string }).id).toBe(GAME_ID);
  });

  it('POSTs with gameType=undefined when no gameType supplied', () => {
    // Act
    service.createGame().subscribe();

    // Assert
    const req = httpMock.expectOne(BASE);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ gameType: undefined });
    req.flush(stubView());
  });
});

// ---------------------------------------------------------------------------
// listMyGames
// ---------------------------------------------------------------------------

describe('DuelApiService — listMyGames()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('GETs /api/duel without params when no gameType supplied', () => {
    // Act
    service.listMyGames().subscribe();

    // Assert
    const req = httpMock.expectOne(req => req.url === BASE && req.method === 'GET');
    expect(req.request.params.keys().length).toBe(0);
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush([]);
  });

  it('GETs /api/duel with gameType param when supplied', () => {
    // Act
    service.listMyGames('logo').subscribe();

    // Assert — param is in the HttpParams, not necessarily in the URL string
    const req = httpMock.expectOne(
      r => r.url === BASE && r.method === 'GET' && r.params.get('gameType') === 'logo',
    );
    req.flush([]);
  });
});

// ---------------------------------------------------------------------------
// joinQueue
// ---------------------------------------------------------------------------

describe('DuelApiService — joinQueue()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/queue with body { gameType } and Authorization header', () => {
    // Act
    service.joinQueue('standard').subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/queue`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ gameType: 'standard' });
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(stubView());
  });

  it('POSTs without gameType when omitted', () => {
    // Act
    service.joinQueue().subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/queue`);
    expect(req.request.body).toEqual({ gameType: undefined });
    req.flush(stubView());
  });
});

// ---------------------------------------------------------------------------
// joinByCode
// ---------------------------------------------------------------------------

describe('DuelApiService — joinByCode()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/join with { inviteCode, gameType }', () => {
    // Act
    service.joinByCode('XYZ999', 'logo').subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/join`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ inviteCode: 'XYZ999', gameType: 'logo' });
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(stubView());
  });

  it('POSTs without gameType when omitted', () => {
    // Act
    service.joinByCode('INVITE1').subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/join`);
    expect(req.request.body).toEqual({ inviteCode: 'INVITE1', gameType: undefined });
    req.flush(stubView());
  });
});

// ---------------------------------------------------------------------------
// getGame
// ---------------------------------------------------------------------------

describe('DuelApiService — getGame()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('GETs /api/duel/:gameId with Authorization header', () => {
    // Arrange
    let response: unknown;

    // Act
    service.getGame(GAME_ID).subscribe(v => (response = v));

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}`);
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(stubView());
    expect((response as { id: string }).id).toBe(GAME_ID);
  });
});

// ---------------------------------------------------------------------------
// markReady
// ---------------------------------------------------------------------------

describe('DuelApiService — markReady()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/:gameId/ready with empty body', () => {
    // Act
    service.markReady(GAME_ID).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}/ready`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(stubView());
  });
});

// ---------------------------------------------------------------------------
// acceptGame
// ---------------------------------------------------------------------------

describe('DuelApiService — acceptGame()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/:gameId/accept with empty body', () => {
    // Act
    service.acceptGame(GAME_ID).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}/accept`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(stubView());
  });
});

// ---------------------------------------------------------------------------
// submitAnswer
// ---------------------------------------------------------------------------

describe('DuelApiService — submitAnswer()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/:gameId/answer with { answer, questionIndex }', () => {
    // Arrange
    const answerResult = { correct: true, xp: { xp_gained: 20, total_xp: 120, level: 5, leveled_up: false } };

    // Act
    service.submitAnswer(GAME_ID, 'Barcelona', 2).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}/answer`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ answer: 'Barcelona', questionIndex: 2 });
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush(answerResult);
  });
});

// ---------------------------------------------------------------------------
// abandonGame
// ---------------------------------------------------------------------------

describe('DuelApiService — abandonGame()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/:gameId/abandon with empty body', () => {
    // Act
    service.abandonGame(GAME_ID).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}/abandon`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// timeoutQuestion
// ---------------------------------------------------------------------------

describe('DuelApiService — timeoutQuestion()', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    ({ service, httpMock } = buildService());
  });

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('POSTs to /api/duel/:gameId/timeout with { questionIndex }', () => {
    // Act
    service.timeoutQuestion(GAME_ID, 4).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}/timeout`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ questionIndex: 4 });
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    req.flush({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// Authorization header presence / absence
// ---------------------------------------------------------------------------

describe('DuelApiService — Authorization header', () => {
  let service: DuelApiService;
  let httpMock: HttpTestingController;

  afterEach(() => {
    httpMock.verify();
    TestBed.resetTestingModule();
  });

  it('sets Bearer token when accessToken() returns a value', () => {
    // Arrange — custom auth mock, so build inline
    ({ service, httpMock } = buildService(makeAuthMock('my-secret-token')));

    // Act
    service.getGame(GAME_ID).subscribe();

    // Assert
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer my-secret-token');
    req.flush(stubView());
  });

  it('omits Authorization header when accessToken() returns null', () => {
    // Arrange — custom auth mock, so build inline
    ({ service, httpMock } = buildService(makeAuthMock(null)));

    // Act
    service.getGame(GAME_ID).subscribe();

    // Assert — no Authorization header when token is absent
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}`);
    expect(req.request.headers.get('Authorization')).toBeNull();
    req.flush(stubView());
  });

  it('omits Authorization header when accessToken() returns empty string', () => {
    // Arrange — custom auth mock, so build inline
    ({ service, httpMock } = buildService(makeAuthMock('')));

    // Act
    service.getGame(GAME_ID).subscribe();

    // Assert — empty string is falsy, no header added
    const req = httpMock.expectOne(`${BASE}/${GAME_ID}`);
    expect(req.request.headers.get('Authorization')).toBeNull();
    req.flush(stubView());
  });
});
