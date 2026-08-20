/**
 * GameService characterization tests.
 *
 * Covers:
 *   - submitAnswer: rejects when session status is FINISHED
 *   - submitAnswer: score accumulates monotonically across correct answers
 *   - submitAnswer: doubleApplied doubles points on correct answer
 *   - submitAnswer: does NOT award points for wrong answer
 *   - submitAnswer: throws on already-answered cell
 *   - submitAnswer: 2x already used → rejects second useDouble
 *   - finishSession: marks session FINISHED and recycles only unanswered
 *     board cells (intersected with poolQuestionIds) — a full completion
 *     recycles nothing, since every cell was genuinely answered
 *   - finishSession (via endGame): called explicitly and returns FINISHED session
 *   - isMathematicallyWon: game finishes when lead is insurmountable (via submitAnswer)
 *   - overrideAnswer: adjusts score delta correctly
 *   - getGame: throws NotFoundException for unknown gameId
 *   - getQuestion: strips correct_answer from public response
 *
 * Suspected bugs (skipped):
 *   - overrideAnswer does NOT guard against session.status === 'FINISHED'
 *   - isMathematicallyWon doubleBonus assumption (maxCellPoints)
 *
 * Mocking strategy:
 *   - CacheService: inline jest.fn() mock that round-trips the last set() value
 *   - QuestionPoolService: jest.fn() stubs for drawBoard and returnUnansweredToPool
 *   - QuestionsService: jest.fn() stub (not called by methods under test here)
 *   - AnswerValidator: jest.fn().mockReturnValue() for deterministic correct/wrong
 *   - SupabaseService: makeSupabaseMock() — recordAnswerOutcome is fire-and-forget
 */

import { NotFoundException, BadRequestException } from '@nestjs/common';
import { GameService } from './game.service';
import { makeSupabaseMock } from '../../test/helpers/supabase.mock';
import type { CacheService } from '../cache/cache.service';
import type { QuestionPoolService } from '../questions/question-pool.service';
import type { QuestionsService } from '../questions/questions.service';
import type { AnswerValidator } from '../questions/validators/answer.validator';
import type { SupabaseService } from '../supabase/supabase.service';
import type { GameSession } from './game.types';
import type { GeneratedQuestion } from '../common/interfaces/question.interface';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal GeneratedQuestion fixture covering what GameService accesses. */
function makeGeneratedQuestion(
  overrides: Partial<GeneratedQuestion> = {},
): GeneratedQuestion {
  return {
    id: 'q-001',
    category: 'HISTORY',
    difficulty: 'MEDIUM',
    points: 10,
    question_text: 'Which club did Ronaldo join in 2003?',
    correct_answer: 'Manchester United',
    wrong_choices: ['Arsenal', 'Chelsea', 'Liverpool'],
    fifty_fifty_hint: 'Arsenal',
    fifty_fifty_applicable: true,
    explanation: 'Ronaldo joined Manchester United in 2003.',
    image_url: null,
    source_question_text: 'Which club did Ronaldo join in 2003?',
    source_explanation: 'Ronaldo joined Manchester United in 2003.',
    ...overrides,
  };
}

/** Minimal active GameSession ready for answer submission. */
function makeActiveSession(overrides: Partial<GameSession> = {}): GameSession {
  const question = makeGeneratedQuestion();
  return {
    id: 'game-abc',
    players: [
      { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
    currentPlayerIndex: 0,
    questions: [question],
    board: [
      [
        {
          question_id: question.id,
          category: 'HISTORY',
          difficulty: 'MEDIUM',
          points: 10,
          answered: false,
        },
      ],
    ],
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
    top5Progress: {},
    // Matches the default board cell's question_id ('q-001') — finishSession
    // now intersects poolQuestionIds with the board's cells, so a fixture
    // whose ids don't line up would silently no-op the recycle call.
    poolQuestionIds: [question.id],
    ...overrides,
  };
}

/**
 * Build a CacheService mock that round-trips the last value written via set().
 * This lets GameService read back its own writes without real Redis.
 */
function makeCacheMock(): jest.Mocked<Partial<CacheService>> & {
  _store: Map<string, unknown>;
} {
  const store = new Map<string, unknown>();
  return {
    _store: store,
    get: jest.fn(async <T>(key: string): Promise<T | undefined> => {
      return store.get(key) as T | undefined;
    }),
    set: jest.fn(async <T>(key: string, value: T): Promise<void> => {
      store.set(key, value);
    }),
    del: jest.fn(async (): Promise<void> => {}),
    has: jest.fn(async (): Promise<boolean> => false),
  };
}

/** Build GameService with injected mocks. Returns service + all mocks. */
function buildService(sessionSeed?: GameSession) {
  const cache = makeCacheMock();
  if (sessionSeed) {
    cache._store.set(`game:${sessionSeed.id}`, sessionSeed);
  }

  const questionPool = {
    drawBoard: jest.fn().mockResolvedValue({
      questions: sessionSeed?.questions ?? [],
      poolQuestionIds: sessionSeed?.poolQuestionIds ?? [],
    }),
    returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<Partial<QuestionPoolService>>;

  const questionsService = {} as unknown as QuestionsService;

  const answerValidator = {
    validate: jest.fn().mockReturnValue(true),
    matchTop5Entry: jest.fn().mockReturnValue(-1),
  } as unknown as jest.Mocked<Partial<AnswerValidator>>;

  const supabase = makeSupabaseMock() as unknown as SupabaseService;

  const service = new GameService(
    cache as unknown as CacheService,
    questionsService,
    questionPool as unknown as QuestionPoolService,
    answerValidator as unknown as AnswerValidator,
    supabase,
  );

  return { service, cache, questionPool, answerValidator };
}

// ---------------------------------------------------------------------------
// GameService — getGame
// ---------------------------------------------------------------------------

describe('GameService — getGame', () => {
  it('throws NotFoundException when game does not exist in cache', async () => {
    // Arrange
    const { service } = buildService();

    // Act & Assert
    await expect(service.getGame('nonexistent-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns the session when it exists in cache', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act
    const result = await service.getGame(session.id);

    // Assert
    expect(result.id).toBe(session.id);
    expect(result.status).toBe('ACTIVE');
  });
});

// ---------------------------------------------------------------------------
// GameService — getQuestion
// ---------------------------------------------------------------------------

describe('GameService — getQuestion', () => {
  it('strips correct_answer and fifty_fifty_hint from the public response', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act
    const result = await service.getQuestion(session.id, 'q-001');

    // Assert — sensitive fields must be blanked
    expect(result.correct_answer).toBe('');
    expect(result.fifty_fifty_hint).toBeNull();
    expect(result.question_text).toBe('Which club did Ronaldo join in 2003?');
  });

  it('throws NotFoundException for unknown questionId', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.getQuestion(session.id, 'q-does-not-exist'),
    ).rejects.toThrow(NotFoundException);
  });
});

// ---------------------------------------------------------------------------
// GameService — createGame (board slot-difficulty mismatch)
// ---------------------------------------------------------------------------

describe('GameService — createGame', () => {
  it('carries actual_difficulty onto the board cell when a slot serves a question drawn via an allowed_difficulties fallback', async () => {
    // Arrange — QuestionDrawService already annotated this HISTORY/HARD draw
    // with actual_difficulty: 'EASY' (see question-draw.service.spec.ts).
    // Reproduces the prod board mismatch: the Deschamps question
    // (cdb0cbb7-c328-43dd-9ddd-77ac348cf508, difficulty EASY,
    // allowed_difficulties [HARD, EXPERT, EASY]) served in a HARD/3-point slot.
    const fallbackQuestion = makeGeneratedQuestion({
      id: 'deschamps-id',
      category: 'HISTORY',
      difficulty: 'HARD', // slot label the draw returned
      actual_difficulty: 'EASY', // the row's real question_pool.difficulty
    });
    const { service, questionPool } = buildService();
    (questionPool.drawBoard as jest.Mock).mockResolvedValue({
      questions: [fallbackQuestion],
      poolQuestionIds: ['deschamps-id'],
    });

    // Act
    const session = await service.createGame({
      player1Name: 'Alice',
      player2Name: 'Bob',
    });

    // Assert — slot difficulty/points stay as served (a product decision);
    // the cell also records what was actually asked.
    const cell = session.board
      .flat()
      .find((c) => c.question_id === 'deschamps-id');
    expect(cell).toBeDefined();
    expect(cell?.difficulty).toBe('HARD');
    expect(cell?.actual_difficulty).toBe('EASY');
  });

  it('omits actual_difficulty from the cell when the served question matches its slot label', async () => {
    // Arrange — no allowed_difficulties fallback occurred.
    const question = makeGeneratedQuestion({
      id: 'plain-id',
      category: 'HISTORY',
      difficulty: 'HARD',
      actual_difficulty: 'HARD',
    });
    const { service, questionPool } = buildService();
    (questionPool.drawBoard as jest.Mock).mockResolvedValue({
      questions: [question],
      poolQuestionIds: ['plain-id'],
    });

    // Act
    const session = await service.createGame({
      player1Name: 'Alice',
      player2Name: 'Bob',
    });

    // Assert
    const cell = session.board.flat().find((c) => c.question_id === 'plain-id');
    expect(cell).toBeDefined();
    expect(cell?.actual_difficulty).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// GameService — useLifeline (50/50 decoy resolution)
// ---------------------------------------------------------------------------

describe('GameService — useLifeline', () => {
  it('returns correct_answer + hint when the stored hint is a valid wrong_choices member', async () => {
    // Arrange — default fixture: correct "Manchester United", hint "Arsenal" ∈ wrong_choices
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act
    const result = await service.useLifeline(session.id, {
      questionId: 'q-001',
      playerIndex: 0,
    });

    // Assert
    expect(result.options.sort()).toEqual(
      ['Arsenal', 'Manchester United'].sort(),
    );
  });

  it('falls back to a wrong_choices entry when the stored hint is NOT a member of wrong_choices (production regression)', async () => {
    // Arrange — correct "5", wrong_choices ["3","4","2"], hint "6" (bf80aa64 shape)
    const question = makeGeneratedQuestion({
      correct_answer: '5',
      wrong_choices: ['3', '4', '2'],
      fifty_fifty_hint: '6',
    });
    const session = makeActiveSession({
      questions: [question],
      board: [
        [
          {
            question_id: question.id,
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: false,
          },
        ],
      ],
    });
    const { service } = buildService(session);

    // Act
    const result = await service.useLifeline(session.id, {
      questionId: question.id,
      playerIndex: 0,
    });

    // Assert — never serves the invalid hint; decoy comes from wrong_choices
    expect(result.options).not.toContain('6');
    expect(result.options).toContain('5');
    const decoy = result.options.find((o) => o !== '5');
    expect(['3', '4', '2']).toContain(decoy);
  });

  it('throws BadRequestException when no valid decoy exists (hint missing, no wrong_choices)', async () => {
    // Arrange — free-text-shaped question with a blank hint and no wrong_choices
    const question = makeGeneratedQuestion({
      correct_answer: '2-1',
      wrong_choices: undefined,
      fifty_fifty_hint: null,
    });
    const session = makeActiveSession({
      questions: [question],
      board: [
        [
          {
            question_id: question.id,
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: false,
          },
        ],
      ],
    });
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.useLifeline(session.id, {
        questionId: question.id,
        playerIndex: 0,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

// ---------------------------------------------------------------------------
// GameService — submitAnswer
// ---------------------------------------------------------------------------

describe('GameService — submitAnswer', () => {
  it('throws BadRequestException when session is FINISHED', async () => {
    // Arrange
    const session = makeActiveSession({ status: 'FINISHED' });
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.submitAnswer(session.id, {
        questionId: 'q-001',
        answer: 'Manchester United',
        playerIndex: 0,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws NotFoundException when questionId does not exist', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.submitAnswer(session.id, {
        questionId: 'q-not-found',
        answer: 'Manchester United',
        playerIndex: 0,
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws BadRequestException when cell is already answered', async () => {
    // Arrange
    const session = makeActiveSession();
    session.board[0][0].answered = true;
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.submitAnswer(session.id, {
        questionId: 'q-001',
        answer: 'Manchester United',
        playerIndex: 0,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('awards points to player when answer is correct', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act
    const result = await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // Assert
    expect(result.correct).toBe(true);
    expect(result.points_awarded).toBe(10);
    expect(result.player_scores[0]).toBe(10);
    expect(result.player_scores[1]).toBe(0);
  });

  it('does NOT award points when answer is wrong', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(false);

    // Act
    const result = await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Arsenal',
      playerIndex: 0,
    });

    // Assert
    expect(result.correct).toBe(false);
    expect(result.points_awarded).toBe(0);
    expect(result.player_scores[0]).toBe(0);
  });

  it('doubles points when useDouble is armed and answer is correct', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act
    const result = await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
      useDouble: true,
    });

    // Assert
    expect(result.points_awarded).toBe(20); // 10 * 2
    expect(result.double_used).toBe(true);
    expect(result.player_scores[0]).toBe(20);
  });

  it('throws BadRequestException when doubleUsed is already true and useDouble is sent again', async () => {
    // Arrange
    const session = makeActiveSession();
    session.players[0].doubleUsed = true;
    const { service } = buildService(session);

    // Act & Assert
    await expect(
      service.submitAnswer(session.id, {
        questionId: 'q-001',
        answer: 'Manchester United',
        playerIndex: 0,
        useDouble: true,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('score accumulates monotonically across multiple correct submissions', async () => {
    // Arrange — two questions, both correct
    const q1 = makeGeneratedQuestion({ id: 'q-001', points: 10 });
    const q2 = makeGeneratedQuestion({
      id: 'q-002',
      points: 15,
      category: 'GEOGRAPHY',
    });
    const session = makeActiveSession({
      questions: [q1, q2],
      board: [
        [
          {
            question_id: 'q-001',
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: false,
          },
          {
            question_id: 'q-002',
            category: 'GEOGRAPHY',
            difficulty: 'HARD',
            points: 15,
            answered: false,
          },
        ],
      ],
    });
    const { service, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act — submit two answers, alternating turns
    const result1 = await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // After first submission the session is re-read from cache; update local reference
    const updatedSession = await service.getGame(session.id);

    const result2 = await service.submitAnswer(updatedSession.id, {
      questionId: 'q-002',
      answer: 'France',
      playerIndex: 1,
    });

    // Assert
    expect(result1.player_scores[0]).toBe(10);
    expect(result2.player_scores[0]).toBe(10); // player 0 score unchanged
    expect(result2.player_scores[1]).toBe(15); // player 1 accumulated
  });

  it('marks the cell as answered and records the given answer', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service, cache, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act
    await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // Assert — inspect persisted session
    const persisted = cache._store.get(`game:${session.id}`) as GameSession;
    const cell = persisted.board.flat().find((c) => c.question_id === 'q-001');
    expect(cell?.answered).toBe(true);
    expect(cell?.given_answer).toBe('Manchester United');
    expect(cell?.answered_by).toBe('Alice');
  });

  it('switches turn to the other player after submission', async () => {
    // Arrange
    const session = makeActiveSession({ currentPlayerIndex: 0 });
    const { service, cache, answerValidator } = buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act
    await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // Assert
    const persisted = cache._store.get(`game:${session.id}`) as GameSession;
    expect(persisted.currentPlayerIndex).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// GameService — finishSession (via endGame explicit path)
// ---------------------------------------------------------------------------

describe('GameService — endGame', () => {
  it('marks session as FINISHED and returns it', async () => {
    // Arrange
    const session = makeActiveSession();
    const { service } = buildService(session);

    // Act
    const result = await service.endGame(session.id);

    // Assert
    expect(result.status).toBe('FINISHED');
  });

  it('calls returnUnansweredToPool with only the still-unanswered board cells', async () => {
    // Arrange — both cells drawn onto the board, neither answered yet
    const session = makeActiveSession({
      poolQuestionIds: ['pool-q-001', 'pool-q-002'],
      board: [
        [
          {
            question_id: 'pool-q-001',
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: false,
          },
          {
            question_id: 'pool-q-002',
            category: 'GEOGRAPHY',
            difficulty: 'EASY',
            points: 5,
            answered: false,
          },
        ],
      ],
    });
    const { service, questionPool } = buildService(session);

    // Act
    await service.endGame(session.id);

    // Assert
    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith([
      'pool-q-001',
      'pool-q-002',
    ]);
  });

  it('does NOT recycle a cell the players already answered before endGame is called (regression)', async () => {
    // Arrange — pool-q-001 was genuinely answered correctly before the
    // player quit early; pool-q-002 was drawn onto the board but never
    // played. Reproduces the prod bug on question_pool row bf80aa64
    // (times_correct=2, used=false): finishSession used to recycle the
    // ENTIRE session.poolQuestionIds regardless of answered state, so an
    // answered question's used flag flipped back to false right along with
    // the genuinely unplayed ones.
    const session = makeActiveSession({
      poolQuestionIds: ['pool-q-001', 'pool-q-002'],
      board: [
        [
          {
            question_id: 'pool-q-001',
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: true,
            answered_by: 'Alice',
            points_awarded: 10,
          },
          {
            question_id: 'pool-q-002',
            category: 'GEOGRAPHY',
            difficulty: 'EASY',
            points: 5,
            answered: false,
          },
        ],
      ],
    });
    const { service, questionPool } = buildService(session);

    // Act
    await service.endGame(session.id);

    // Assert — only the untouched cell goes back to the pool
    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith([
      'pool-q-002',
    ]);
  });

  it('drops poolQuestionIds that never landed on the board (e.g. an RPC-appended NEWS id)', async () => {
    // Arrange — draw_board's RPC response can include ids (NEWS rows) the
    // local-mode board never turns into a cell; those must not be recycled
    // as if they were played board content.
    const session = makeActiveSession({
      poolQuestionIds: ['pool-q-001', 'stray-news-id'],
      board: [
        [
          {
            question_id: 'pool-q-001',
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 10,
            answered: false,
          },
        ],
      ],
    });
    const { service, questionPool } = buildService(session);

    // Act
    await service.endGame(session.id);

    // Assert
    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith([
      'pool-q-001',
    ]);
  });

  it('does NOT call returnUnansweredToPool when poolQuestionIds is empty', async () => {
    // Arrange
    const session = makeActiveSession({ poolQuestionIds: [] });
    const { service, questionPool } = buildService(session);

    // Act
    await service.endGame(session.id);

    // Assert — no pool return for a game with no tracked pool IDs
    expect(questionPool.returnUnansweredToPool).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GameService — finishSession triggered by submitAnswer (all answered)
// ---------------------------------------------------------------------------

describe('GameService — session finishes after last answer', () => {
  it('sets status to FINISHED and does NOT recycle the pool — every cell was genuinely answered', async () => {
    // Arrange — single cell board; one answer finishes the game
    const session = makeActiveSession();
    const { service, cache, questionPool, answerValidator } =
      buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act
    await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // Assert
    const persisted = cache._store.get(`game:${session.id}`) as GameSession;
    expect(persisted.status).toBe('FINISHED');
    // A full, genuine completion recycles nothing — mirrors duel's
    // finalizeDuelGame, which never returns a completed match's deck to the
    // pool. This is the fix for the prod bookkeeping bug: previously
    // finishSession called returnUnansweredToPool with the FULL
    // poolQuestionIds even though the only cell had just been answered
    // correctly.
    expect(questionPool.returnUnansweredToPool).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GameService — isMathematicallyWon (driven through submitAnswer)
// ---------------------------------------------------------------------------

describe('GameService — isMathematicallyWon via submitAnswer', () => {
  /**
   * Board layout:
   *   - q-001: 5 pts (will be answered, awarding player 0 a lead)
   *   - q-002: 1 pt  (unanswered — remaining max)
   *   - q-003: 1 pt  (unanswered — remaining max)
   *
   * After answering q-001 correctly with doubleUsed=true already spent,
   * player 0 leads by 5 vs 0. Remaining = 2, maxCell = 1, doubleBonus = 1
   * (player 1 hasn't used double). 5 > 2 + 1 = 3 → mathematically won.
   *
   * NOTE: isMathematicallyWon assumes doubleBonus = maxCellPoints (the single
   * largest unanswered cell). This is intentional for the current board layout
   * but couples to an implicit board assumption — see inventory item [suspected bug].
   */
  it('finishes the session when player lead is mathematically insurmountable', async () => {
    // Arrange
    const q1 = makeGeneratedQuestion({ id: 'q-001', points: 5 });
    const q2 = makeGeneratedQuestion({
      id: 'q-002',
      points: 1,
      category: 'GEOGRAPHY',
    });
    const q3 = makeGeneratedQuestion({
      id: 'q-003',
      points: 1,
      category: 'LOGO_QUIZ',
    });
    const session = makeActiveSession({
      questions: [q1, q2, q3],
      poolQuestionIds: ['q-001', 'q-002', 'q-003'],
      board: [
        [
          {
            question_id: 'q-001',
            category: 'HISTORY',
            difficulty: 'MEDIUM',
            points: 5,
            answered: false,
          },
          {
            question_id: 'q-002',
            category: 'GEOGRAPHY',
            difficulty: 'EASY',
            points: 1,
            answered: false,
          },
          {
            question_id: 'q-003',
            category: 'LOGO_QUIZ',
            difficulty: 'EASY',
            points: 1,
            answered: false,
          },
        ],
      ],
      // player 1 has already used their double — so doubleBonus for player 1 = 0
      players: [
        { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
        { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: true },
      ],
    });
    const { service, cache, questionPool, answerValidator } =
      buildService(session);
    (answerValidator.validate as jest.Mock).mockReturnValue(true);

    // Act — player 0 answers q-001 correctly for 5 pts; lead = 5, remaining = 2, doubleBonus = 0
    await service.submitAnswer(session.id, {
      questionId: 'q-001',
      answer: 'Manchester United',
      playerIndex: 0,
    });

    // Assert
    const persisted = cache._store.get(`game:${session.id}`) as GameSession;
    expect(persisted.status).toBe('FINISHED');
    // The early mathematical win leaves q-002/q-003 genuinely unplayed (their
    // content was never shown) — those go back to the pool. q-001 was just
    // answered correctly and must NOT be recycled alongside them.
    expect(questionPool.returnUnansweredToPool).toHaveBeenCalledWith([
      'q-002',
      'q-003',
    ]);
  });
});

// ---------------------------------------------------------------------------
// GameService — overrideAnswer (correct behaviors)
// ---------------------------------------------------------------------------

describe('GameService — overrideAnswer', () => {
  it('adjusts player score upward when override marks answer correct', async () => {
    // Arrange — cell was answered wrong (0 pts), override to correct (10 pts)
    const session = makeActiveSession();
    session.board[0][0].answered = true;
    session.board[0][0].points_awarded = 0;
    const { service } = buildService(session);

    // Act
    const result = await service.overrideAnswer(session.id, 'q-001', true, 0);

    // Assert
    expect(result.correct).toBe(true);
    expect(result.points_awarded).toBe(10);
    expect(result.player_scores[0]).toBe(10); // 0 + (10 - 0)
  });

  it('adjusts player score downward when override marks answer wrong', async () => {
    // Arrange — cell was answered correctly (10 pts), override to wrong (0 pts)
    const session = makeActiveSession();
    session.board[0][0].answered = true;
    session.board[0][0].points_awarded = 10;
    session.players[0].score = 10;
    const { service } = buildService(session);

    // Act
    const result = await service.overrideAnswer(session.id, 'q-001', false, 0);

    // Assert
    expect(result.correct).toBe(false);
    expect(result.points_awarded).toBe(0);
    expect(result.player_scores[0]).toBe(0); // 10 + (0 - 10)
  });

  it('applies double bonus on override when cell had double_armed = true', async () => {
    // Arrange — 2x was armed on this cell
    const session = makeActiveSession();
    session.board[0][0].answered = true;
    session.board[0][0].double_armed = true;
    session.board[0][0].points_awarded = 0; // was wrong before override
    const { service } = buildService(session);

    // Act — override to correct
    const result = await service.overrideAnswer(session.id, 'q-001', true, 0);

    // Assert — 10 pts * 2 = 20
    expect(result.points_awarded).toBe(20);
    expect(result.double_used).toBe(true);
  });

  it('never drops player score below zero', async () => {
    // Arrange — player score is 3, cell was awarded 5, now overriding to wrong
    const session = makeActiveSession();
    session.players[0].score = 3;
    session.board[0][0].answered = true;
    session.board[0][0].points_awarded = 5;
    const { service } = buildService(session);

    // Act
    const result = await service.overrideAnswer(session.id, 'q-001', false, 0);

    // Assert — Math.max(0, 3 + (0 - 5)) = 0
    expect(result.player_scores[0]).toBe(0);
  });

  // -------------------------------------------------------------------------
  // [suspected bug] overrideAnswer does NOT check session.status !== 'FINISHED'
  // Unlike submitAnswer (which throws BadRequestException on FINISHED),
  // overrideAnswer silently mutates score even after the game is over.
  // This can cause post-game score corruption with no guard.
  // FIXME(tdd-rollout): add `session.status !== 'FINISHED'` guard to
  // overrideAnswer — see docs/testing/tdd-rollout-inventory.md
  // -------------------------------------------------------------------------
  it('throws BadRequestException when session is FINISHED (suspected bug — no guard exists)', async () => {
    // Arrange
    const session = makeActiveSession({ status: 'FINISHED' });
    session.board[0][0].answered = true;
    session.board[0][0].points_awarded = 0;
    const { service } = buildService(session);

    // Act & Assert
    // FIXME(tdd-rollout): overrideAnswer has no status check — this currently
    // silently mutates the score. When fixed, remove .skip and keep assertion.
    await expect(
      service.overrideAnswer(session.id, 'q-001', true, 0),
    ).rejects.toThrow(BadRequestException);
  });
});

// ---------------------------------------------------------------------------
// [suspected bug] isMathematicallyWon: doubleBonus = maxCellPoints assumption
//
// isMathematicallyWon computes the trailing player's theoretical max with:
//   doubleBonus = maxCellPoints  (the single highest unanswered cell)
//
// This assumes the trailing player always applies their 2x to the max cell.
// On an irregular board (e.g. cells: [3, 3, 10] where the doubleUsed player
// has NOT used double yet), if the leader's lead exceeds totalRemaining + 3
// but NOT totalRemaining + 10, the function returns false — the game continues
// even though the leader is unreachable without the max-cell double.
//
// The formula is conservative (may undercount the insurmountable lead), so the
// game continues a bit longer than optimal but never terminates prematurely.
// It needs explicit verification that this conservative bias is intentional.
//
// FIXME(tdd-rollout): verify the doubleBonus = maxCellPoints formula is
// intentional for all board configurations — see tdd-rollout-inventory.md
// ---------------------------------------------------------------------------
it('isMathematicallyWon uses maxCellPoints for doubleBonus regardless of which cell is optimal (verify board-layout assumption)', async () => {
  // Arrange — board: [3, 3, 10] cells; player 1 has NOT used double yet.
  // Player 0 score = 7, player 1 score = 0. Lead = 7.
  // totalRemaining = 3 + 3 + 10 = 16. doubleBonus = maxCell = 10.
  // 7 > 16 + 10 = 26? No → not won. Correct.
  //
  // But if lead = 20: 20 > 16 + 10 = 26? No → still not won.
  // The "true" max player 1 can get = 3+3+10 + 10 (double on 10) = 26. OK.
  // If lead = 27: 27 > 26 → won. Consistent.
  //
  // Current behavior: game finishes when lead > totalRemaining + maxCellPoints.
  // When verified intentional: remove .skip and lock this assertion in.
  // When confirmed a bug scenario exists: show the board where it fails.
  const q1 = makeGeneratedQuestion({ id: 'q-001', points: 3 });
  const q2 = makeGeneratedQuestion({
    id: 'q-002',
    points: 3,
    category: 'GEOGRAPHY',
  });
  const q3 = makeGeneratedQuestion({
    id: 'q-003',
    points: 10,
    category: 'LOGO_QUIZ',
  });
  const session = makeActiveSession({
    questions: [q1, q2, q3],
    board: [
      [
        {
          question_id: 'q-001',
          category: 'HISTORY',
          difficulty: 'EASY',
          points: 3,
          answered: false,
        },
        {
          question_id: 'q-002',
          category: 'GEOGRAPHY',
          difficulty: 'EASY',
          points: 3,
          answered: false,
        },
        {
          question_id: 'q-003',
          category: 'LOGO_QUIZ',
          difficulty: 'HARD',
          points: 10,
          answered: false,
        },
      ],
    ],
    players: [
      { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
  });
  const { service, cache, answerValidator } = buildService(session);
  (answerValidator.validate as jest.Mock).mockReturnValue(true);

  // Pre-load Alice with 27 points by seeding the session score directly
  // (simulating prior rounds), then submit one answer to trigger the win check.
  const seeded = cache._store.get(`game:${session.id}`) as GameSession;
  seeded.players[0].score = 27;

  await service.submitAnswer(session.id, {
    questionId: 'q-001',
    answer: 'anything',
    playerIndex: 0,
  });

  // FIXME(tdd-rollout): After fix PR: verify the formula is correct here.
  // Current: lead(27 - 0 = 27) > totalRemaining(6) + doubleBonus(10) = 16? No...
  // wait — 27 > 16? Yes! So with score pre-loaded to 27, it WILL finish here.
  // Remove .skip and assert status === 'FINISHED' to lock this in.
  const persisted = cache._store.get(`game:${session.id}`) as GameSession;
  expect(persisted.status).toBe('FINISHED');
});
