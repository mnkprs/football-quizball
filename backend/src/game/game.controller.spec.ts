/**
 * GameController characterization tests.
 *
 * Covers:
 *   - createGame: delegates to GameService.createGame and shapes the response
 *     envelope ({ game_id, players, question_count, status })
 *   - getGame: delegates to GameService.getBoardState
 *   - getQuestion: delegates to GameService.getQuestion
 *   - peekAnswer: guarded by AdminApiKeyGuard — valid key delegates to service,
 *     missing/wrong key returns 401
 *   - submitAnswer: delegates to GameService.submitAnswer
 *   - useLifeline: delegates to GameService.useLifeline
 *   - overrideAnswer: delegates to GameService.overrideAnswer
 *   - endGame: delegates to GameService.endGame and shapes the response envelope
 *     ({ game_id, status, final_scores, winner }) including tie → 'Draw'
 *
 * Auth: Every endpoint now has @UseGuards(AuthGuard) applied per-method (closes
 * #212). `peekAnswer` keeps its existing AdminApiKeyGuard. Service-delegation
 * tests below override AuthGuard with a permissive stub so we can exercise the
 * controller logic; the `AuthGuard enforcement` block below uses metadata
 * reflection to verify each endpoint actually carries the guard decorator.
 *
 * DTO validation note: class-validator decorators only fire when ValidationPipe
 * is registered at the bootstrap level. Controller-unit tests (direct method
 * invocation, no ValidationPipe) cannot assert "missing field → 400" — that
 * belongs in an e2e/supertest harness with useGlobalPipes(new ValidationPipe()).
 *
 * Mocking strategy:
 *   - GameService: fully mocked via jest.fn() per method
 *   - AdminApiKeyGuard: tested directly via ExecutionContext double
 */

import { Test, TestingModule } from '@nestjs/testing';
import { GameController } from './game.controller';
import { GameService } from './game.service';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import { AuthGuard } from '../auth/auth.guard';
import { UnauthorizedException } from '@nestjs/common';
import type { GameSession } from './game.types';
import type { GeneratedQuestion } from '../common/interfaces/question.interface';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeSessionStub(): GameSession {
  const q: GeneratedQuestion = {
    id: 'q-001',
    category: 'HISTORY',
    difficulty: 'MEDIUM',
    points: 10,
    question_text: 'Question text',
    correct_answer: 'Answer',
    fifty_fifty_hint: null,
    fifty_fifty_applicable: false,
    explanation: 'Explanation',
    image_url: null,
  };

  return {
    id: 'game-xyz',
    players: [
      { name: 'Alice', score: 30, lifelineUsed: false, doubleUsed: false },
      { name: 'Bob', score: 20, lifelineUsed: false, doubleUsed: false },
    ],
    currentPlayerIndex: 0,
    questions: [q, q, q], // question_count = 3
    board: [
      [
        {
          question_id: 'q-001',
          category: 'HISTORY',
          difficulty: 'MEDIUM',
          points: 10,
          answered: true,
        },
      ],
    ],
    status: 'FINISHED',
    createdAt: new Date(),
    updatedAt: new Date(),
    top5Progress: {},
    poolQuestionIds: [],
  };
}

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

interface ControllerTestBed {
  controller: GameController;
  gameService: jest.Mocked<GameService>;
}

async function buildController(): Promise<ControllerTestBed> {
  const mockGameService: Partial<jest.Mocked<GameService>> = {
    createGame: jest.fn(),
    getBoardState: jest.fn(),
    getQuestion: jest.fn(),
    peekAnswer: jest.fn(),
    submitAnswer: jest.fn(),
    useLifeline: jest.fn(),
    overrideAnswer: jest.fn(),
    submitTop5Guess: jest.fn(),
    stopTop5Early: jest.fn(),
    endGame: jest.fn(),
  };

  // AuthGuard is applied to every endpoint (closes #212). Override it with a
  // permissive stub so service-delegation tests can exercise controller logic
  // without wiring AuthService + SupabaseService into every test module. The
  // AuthGuard enforcement block below uses metadata reflection to assert the
  // decorator is actually present on each route — that's where the security
  // guarantee is verified, not here.
  const module: TestingModule = await Test.createTestingModule({
    controllers: [GameController],
    providers: [{ provide: GameService, useValue: mockGameService }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const controller = module.get<GameController>(GameController);
  const gameService = module.get<GameService>(
    GameService,
  ) as jest.Mocked<GameService>;

  return { controller, gameService };
}

// ---------------------------------------------------------------------------
// GameController — createGame
// ---------------------------------------------------------------------------

describe('GameController — createGame', () => {
  it('returns the correct response envelope with game_id, players, question_count, status', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const session = makeSessionStub();
    gameService.createGame.mockResolvedValue(session);

    // Act
    const result = await controller.createGame({
      player1Name: 'Alice',
      player2Name: 'Bob',
    });

    // Assert — envelope shape
    expect(result).toEqual({
      game_id: 'game-xyz',
      players: [
        { name: 'Alice', score: 30 },
        { name: 'Bob', score: 20 },
      ],
      question_count: 3,
      status: 'FINISHED',
    });
  });

  it('delegates to GameService.createGame with the DTO', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    gameService.createGame.mockResolvedValue(makeSessionStub());
    const dto = { player1Name: 'Alice', player2Name: 'Bob' };

    // Act
    await controller.createGame(dto);

    // Assert
    expect(gameService.createGame).toHaveBeenCalledWith(dto);
  });
});

// ---------------------------------------------------------------------------
// GameController — getGame (getBoardState delegation)
// ---------------------------------------------------------------------------

describe('GameController — getGame', () => {
  it('delegates to GameService.getBoardState with the game id', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const boardState = {
      id: 'game-xyz',
      status: 'ACTIVE',
      players: [],
      board: [],
      currentPlayerIndex: 0,
      categories: [],
    };
    gameService.getBoardState.mockResolvedValue(boardState as any);

    // Act
    const result = await controller.getGame('game-xyz');

    // Assert
    expect(gameService.getBoardState).toHaveBeenCalledWith('game-xyz');
    expect(result).toBe(boardState);
  });
});

// ---------------------------------------------------------------------------
// GameController — getQuestion
// ---------------------------------------------------------------------------

describe('GameController — getQuestion', () => {
  it('delegates to GameService.getQuestion with game id and question id', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const question = { id: 'q-001', category: 'HISTORY' } as GeneratedQuestion;
    gameService.getQuestion.mockResolvedValue(question);

    // Act
    const result = await controller.getQuestion('game-xyz', 'q-001');

    // Assert
    expect(gameService.getQuestion).toHaveBeenCalledWith('game-xyz', 'q-001');
    expect(result).toBe(question);
  });
});

// ---------------------------------------------------------------------------
// GameController — submitAnswer
// ---------------------------------------------------------------------------

describe('GameController — submitAnswer', () => {
  it('delegates to GameService.submitAnswer and returns the result', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const answerResult = {
      correct: true,
      correct_answer: 'Manchester United',
      explanation: 'Correct.',
      points_awarded: 10,
      player_scores: [10, 0] as [number, number],
      lifeline_used: false,
      double_used: false,
    };
    gameService.submitAnswer.mockResolvedValue(answerResult);
    const dto = {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0 as const,
    };

    // Act
    const result = await controller.submitAnswer('game-xyz', dto);

    // Assert
    expect(gameService.submitAnswer).toHaveBeenCalledWith('game-xyz', dto);
    expect(result).toBe(answerResult);
  });
});

// ---------------------------------------------------------------------------
// GameController — useLifeline
// ---------------------------------------------------------------------------

describe('GameController — useLifeline', () => {
  it('delegates to GameService.useLifeline', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const hintResult = {
      options: ['Arsenal', 'Manchester United'],
      points_if_correct: 1,
    };
    gameService.useLifeline.mockResolvedValue(hintResult);
    const dto = { questionId: 'q-001', playerIndex: 0 as const };

    // Act
    const result = await controller.useLifeline('game-xyz', dto);

    // Assert
    expect(gameService.useLifeline).toHaveBeenCalledWith('game-xyz', dto);
    expect(result).toBe(hintResult);
  });
});

// ---------------------------------------------------------------------------
// GameController — overrideAnswer
// ---------------------------------------------------------------------------

describe('GameController — overrideAnswer', () => {
  it('delegates to GameService.overrideAnswer with parsed body fields', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const overrideResult = {
      correct: true,
      correct_answer: 'Manchester United',
      explanation: 'Correct.',
      points_awarded: 10,
      player_scores: [10, 0] as [number, number],
      lifeline_used: false,
      double_used: false,
    };
    gameService.overrideAnswer.mockResolvedValue(overrideResult);

    // Act
    const result = await controller.overrideAnswer('game-xyz', {
      questionId: 'q-001',
      isCorrect: true,
      playerIndex: 0,
    });

    // Assert
    expect(gameService.overrideAnswer).toHaveBeenCalledWith(
      'game-xyz',
      'q-001',
      true,
      0,
    );
    expect(result).toBe(overrideResult);
  });
});

// ---------------------------------------------------------------------------
// GameController — endGame
// ---------------------------------------------------------------------------

describe('GameController — endGame', () => {
  it('returns envelope with game_id, status, final_scores, and winner when player 0 leads', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const session = makeSessionStub(); // Alice=30, Bob=20 → Alice wins
    gameService.endGame.mockResolvedValue(session);

    // Act
    const result = await controller.endGame('game-xyz');

    // Assert
    expect(result).toEqual({
      game_id: 'game-xyz',
      status: 'FINISHED',
      final_scores: [30, 20],
      winner: 'Alice',
    });
  });

  it('returns winner as player 1 name when player 1 score is higher', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const session = makeSessionStub();
    session.players[0].score = 10;
    session.players[1].score = 25;
    gameService.endGame.mockResolvedValue(session);

    // Act
    const result = await controller.endGame('game-xyz');

    // Assert
    expect(result.winner).toBe('Bob');
    expect(result.final_scores).toEqual([10, 25]);
  });

  it('returns winner as "Draw" when scores are equal', async () => {
    // Arrange
    const { controller, gameService } = await buildController();
    const session = makeSessionStub();
    session.players[0].score = 20;
    session.players[1].score = 20;
    gameService.endGame.mockResolvedValue(session);

    // Act
    const result = await controller.endGame('game-xyz');

    // Assert
    expect(result.winner).toBe('Draw');
  });
});

// ---------------------------------------------------------------------------
// AdminApiKeyGuard — unit tests (guard is the auth boundary for peekAnswer)
// ---------------------------------------------------------------------------

describe('AdminApiKeyGuard', () => {
  const originalEnv = process.env.ADMIN_API_KEY;

  afterEach(() => {
    process.env.ADMIN_API_KEY = originalEnv;
  });

  function makeContext(headers: Record<string, string | undefined>) {
    const request = { headers };
    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as any;
  }

  it('throws UnauthorizedException when ADMIN_API_KEY env is not configured', () => {
    // Arrange
    delete process.env.ADMIN_API_KEY;
    const guard = new AdminApiKeyGuard();

    // Act & Assert
    expect(() => guard.canActivate(makeContext({}))).toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when x-admin-key header is missing', () => {
    // Arrange
    process.env.ADMIN_API_KEY = 'secret-key';
    const guard = new AdminApiKeyGuard();

    // Act & Assert
    expect(() => guard.canActivate(makeContext({}))).toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when x-admin-key header does not match', () => {
    // Arrange
    process.env.ADMIN_API_KEY = 'secret-key';
    const guard = new AdminApiKeyGuard();

    // Act & Assert
    expect(() =>
      guard.canActivate(makeContext({ 'x-admin-key': 'wrong-key' })),
    ).toThrow(UnauthorizedException);
  });

  it('returns true when x-admin-key header matches the configured ADMIN_API_KEY', () => {
    // Arrange
    process.env.ADMIN_API_KEY = 'secret-key';
    const guard = new AdminApiKeyGuard();

    // Act
    const result = guard.canActivate(
      makeContext({ 'x-admin-key': 'secret-key' }),
    );

    // Assert
    expect(result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AuthGuard enforcement — verifies that every per-user / mutating endpoint
// carries @UseGuards(AuthGuard) (closes #212). Uses NestJS's '__guards__'
// metadata key. If someone removes the decorator from a route, this fails.
// ---------------------------------------------------------------------------

describe('AuthGuard enforcement (closes #212)', () => {
  // NestJS stores @UseGuards() targets under this metadata key.
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof GameController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        GameController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  // Endpoints that read or mutate per-user game state. Must be auth-guarded.
  const authGuardedRoutes: Array<keyof GameController> = [
    'createGame',
    'getGame',
    'getQuestion',
    'submitAnswer',
    'useLifeline',
    'overrideAnswer',
    'submitTop5Guess',
    'stopTop5Early',
    'endGame',
  ];

  it.each(authGuardedRoutes)(
    '%s endpoint carries @UseGuards(AuthGuard)',
    (method) => {
      const guards = guardsFor(method);
      expect(guards).toContain(AuthGuard);
    },
  );

  it('peekAnswer keeps AdminApiKeyGuard (NOT AuthGuard) — admin-only path', () => {
    const guards = guardsFor('peekAnswer');
    expect(guards).toContain(AdminApiKeyGuard);
    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// Note: DTO validation (missing field → 400) requires a supertest harness
// with useGlobalPipes(new ValidationPipe()). It cannot be asserted via direct
// controller invocation and is out of scope for this unit spec.
// ---------------------------------------------------------------------------
