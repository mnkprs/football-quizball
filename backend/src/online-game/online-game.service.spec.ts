import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OnlineGameService } from './online-game.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { RedisService } from '../redis/redis.service';
import type { OnlineGameRow, OnlineTurnState } from './online-game.types';
import type {
  GeneratedQuestion,
  BoardCell,
} from '../common/interfaces/question.interface';
import type { Player } from '../common/interfaces/game.interface';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeQuestion(
  overrides: Partial<GeneratedQuestion> = {},
): GeneratedQuestion {
  return {
    id: 'q1',
    question_text: 'Who won the 2022 World Cup?',
    correct_answer: 'Argentina',
    wrong_choices: ['France', 'Brazil', 'Germany'],
    fifty_fifty_hint: 'Argentina or France',
    fifty_fifty_applicable: true,
    explanation: 'Argentina won in Qatar',
    category: 'HISTORY',
    difficulty: 'EASY',
    points: 100,
    image_url: undefined,
    meta: { secret: 'should-not-leak' },
    ...overrides,
  } as GeneratedQuestion;
}

function makeCell(overrides: Partial<BoardCell> = {}): BoardCell {
  return {
    question_id: 'q1',
    category: 'HISTORY',
    difficulty: 'EASY',
    points: 100,
    answered: false,
    ...overrides,
  } as BoardCell;
}

function makeGameRow(overrides: Partial<OnlineGameRow> = {}): OnlineGameRow {
  return {
    id: 'game-1',
    invite_code: 'ABC123',
    host_id: 'user-host',
    guest_id: 'user-guest',
    status: 'active',
    players: [
      { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
    current_player_index: 0,
    board: [[makeCell()]],
    questions: [makeQuestion()],
    top5_progress: {},
    pool_question_ids: [],
    host_ready: true,
    guest_ready: true,
    turn_state: null,
    last_result: null,
    turn_started_at: new Date().toISOString(),
    board_state: {},
    current_player_id: null,
    player_scores: [0, 0],
    player_meta: {},
    language: 'en',
    turn_deadline: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  } as OnlineGameRow;
}

/**
 * Build a chainable mock that mimics the Supabase PostgREST builder.
 * `resolvedData` is what `.single()` / `.maybeSingle()` will resolve to.
 */
function mockSupabaseChain(
  resolvedData: unknown,
  resolvedError: unknown = null,
) {
  const chain: Record<string, jest.Mock> = {};
  const self = () => chain;

  for (const method of [
    'from',
    'select',
    'eq',
    'is',
    'not',
    'neq',
    'or',
    'in',
    'gte',
    'update',
    'insert',
    'delete',
    'order',
    'limit',
  ]) {
    chain[method] = jest.fn().mockImplementation(self);
  }

  chain.single = jest
    .fn()
    .mockResolvedValue({ data: resolvedData, error: resolvedError });
  chain.maybeSingle = jest
    .fn()
    .mockResolvedValue({ data: resolvedData, error: resolvedError });

  return chain;
}

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('OnlineGameService', () => {
  let service: OnlineGameService;
  let supabaseChain: ReturnType<typeof mockSupabaseChain>;
  let validateAsyncMock: jest.Mock;

  beforeEach(async () => {
    supabaseChain = mockSupabaseChain(null);
    validateAsyncMock = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OnlineGameService,
        {
          provide: SupabaseService,
          useValue: {
            client: supabaseChain,
            getProfile: jest.fn().mockResolvedValue({ username: 'TestUser' }),
            saveMatchResult: jest.fn().mockResolvedValue(true),
            // Added by PR #91 (v0.8.9.0) — answer-outcome counter RPC wiring.
            // Tests were not updated when the call site was added; surfaced
            // by this merge. See pool-seed fix branch.
            recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: QuestionPoolService,
          useValue: {
            drawBoard: jest
              .fn()
              .mockResolvedValue({ questions: [], poolQuestionIds: [] }),
            refillIfNeeded: jest.fn().mockResolvedValue(undefined),
            returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: AnswerValidator,
          useValue: {
            validateAsync: validateAsyncMock,
            matchTop5Entry: jest.fn().mockReturnValue(-1),
          },
        },
        {
          provide: RedisService,
          useValue: {
            client: {},
          },
        },
      ],
    }).compile();

    service = module.get(OnlineGameService);
  });

  // ── Helper: configure supabase mock to return a specific game row ───────

  function stubFetchGame(row: OnlineGameRow): void {
    supabaseChain.single.mockResolvedValue({ data: row, error: null });
  }

  /**
   * Configure the chain so that the first `.single()` returns `fetchRow`
   * (for fetchGame) and the second `.single()` returns `updateRow` (for
   * the subsequent update call).
   */
  function stubFetchThenUpdate(
    fetchRow: OnlineGameRow,
    updateRow: OnlineGameRow,
  ): void {
    supabaseChain.single
      .mockResolvedValueOnce({ data: fetchRow, error: null }) // fetchGame
      .mockResolvedValueOnce({ data: updateRow, error: null }); // update
  }

  // ── getGame — public view construction ──────────────────────────────────

  describe('getGame', () => {
    it('returns correct myRole and myPlayerIndex for host', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      const view = await service.getGame('user-host', 'game-1');

      expect(view.myRole).toBe('host');
      expect(view.myPlayerIndex).toBe(0);
    });

    it('returns correct myRole and myPlayerIndex for guest', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      const view = await service.getGame('user-guest', 'game-1');

      expect(view.myRole).toBe('guest');
      expect(view.myPlayerIndex).toBe(1);
    });

    it('strips correct_answer from board cells in public view', async () => {
      const row = makeGameRow({
        board: [[makeCell({ points_awarded: 100, answered_by: 'Host' })]],
      });
      stubFetchGame(row);

      const view = await service.getGame('user-host', 'game-1');

      // Board cells must not expose answer-revealing fields
      const cell = view.board[0][0];
      expect(cell).not.toHaveProperty('lifeline_applied');
      expect(cell).not.toHaveProperty('double_armed');
      expect(cell).not.toHaveProperty('points_awarded');
      expect(cell).toHaveProperty('question_id');
      expect(cell).toHaveProperty('answered');
    });

    it('strips meta from turn_state.question for the spectating player', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
          meta: { top5: [{ name: 'Messi', stat: '7' }] },
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      // current_player_index=0 means host is active; guest is spectating
      const row = makeGameRow({
        turn_state: turnState,
        current_player_index: 0,
      });
      stubFetchGame(row);

      const guestView = await service.getGame('user-guest', 'game-1');

      expect(guestView.turnState?.question.meta).toBeUndefined();
    });

    it('preserves meta in turn_state.question for the active player', async () => {
      const secretMeta = { top5: [{ name: 'Messi', stat: '7' }] };
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
          meta: secretMeta,
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      const row = makeGameRow({
        turn_state: turnState,
        current_player_index: 0,
      });
      stubFetchGame(row);

      const hostView = await service.getGame('user-host', 'game-1');

      expect(hostView.turnState?.question.meta).toEqual(secretMeta);
    });

    it('throws NotFoundException when game does not exist', async () => {
      supabaseChain.single.mockResolvedValue({
        data: null,
        error: { message: 'not found' },
      });

      await expect(service.getGame('user-host', 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ForbiddenException when user is not a participant', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      await expect(service.getGame('random-user', 'game-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('includes categories array with correct keys', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      const view = await service.getGame('user-host', 'game-1');

      expect(view.categories).toBeInstanceOf(Array);
      expect(view.categories.length).toBe(7);
      const keys = view.categories.map((c) => c.key);
      expect(keys).toContain('HISTORY');
      expect(keys).toContain('TOP_5');
      expect(keys).toContain('LOGO_QUIZ');
    });
  });

  // ── assertNoActiveInviteCode — one-open-invite-per-host rule ────────────────────
  //
  // The terminal `.is(...)` call in this query is awaited directly (not via
  // `.single()`/`.maybeSingle()`) because it uses `{ count: 'exact', head: true }`.
  // We stub the terminal method to return a Promise resolving to the count/error
  // shape so `await chain` produces the expected result.

  describe('assertNoActiveInviteCode (invite-code rule)', () => {
    function countChain(result: {
      count: number | null;
      error: { message: string } | null;
    }) {
      const c: Record<string, jest.Mock> = {};
      const self = () => c;
      for (const m of ['from', 'select', 'eq']) {
        c[m] = jest.fn().mockImplementation(self);
      }
      c.is = jest.fn().mockReturnValue(Promise.resolve(result));
      return c;
    }

    it('passes when the user has no open waiting invite', async () => {
      (
        service as unknown as { supabaseService: { client: unknown } }
      ).supabaseService.client = countChain({ count: 0, error: null });
      await expect(
        (
          service as unknown as {
            assertNoActiveInviteCode: (u: string) => Promise<void>;
          }
        ).assertNoActiveInviteCode('user-host'),
      ).resolves.toBeUndefined();
    });

    it('throws MAX_ACTIVE_INVITE_CODES when the user already has an open waiting invite', async () => {
      (
        service as unknown as { supabaseService: { client: unknown } }
      ).supabaseService.client = countChain({ count: 1, error: null });
      await expect(
        (
          service as unknown as {
            assertNoActiveInviteCode: (u: string) => Promise<void>;
          }
        ).assertNoActiveInviteCode('user-host'),
      ).rejects.toThrow(BadRequestException);
    });

    it('fails closed with ServiceUnavailableException when Supabase count errors', async () => {
      (
        service as unknown as { supabaseService: { client: unknown } }
      ).supabaseService.client = countChain({
        count: null,
        error: { message: 'connection refused' },
      });
      await expect(
        (
          service as unknown as {
            assertNoActiveInviteCode: (u: string) => Promise<void>;
          }
        ).assertNoActiveInviteCode('user-host'),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  // ── submitAnswer — guard behavior ───────────────────────────────────────

  describe('submitAnswer — guards', () => {
    it('throws ForbiddenException when it is not the user turn', async () => {
      // current_player_index=1 means it is the guest turn
      const row = makeGameRow({ current_player_index: 1 });
      stubFetchGame(row);

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Argentina',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException on a finished game', async () => {
      const row = makeGameRow({ status: 'finished' });
      stubFetchGame(row);

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Argentina',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when no active turn_state matches the questionId', async () => {
      const row = makeGameRow({ turn_state: null });
      stubFetchGame(row);

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Argentina',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when question is already answered', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };
      const row = makeGameRow({
        turn_state: turnState,
        board: [[makeCell({ answered: true })]],
      });
      stubFetchGame(row);

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Argentina',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── submitAnswer — correct answer flow ──────────────────────────────────

  describe('submitAnswer — correct answer', () => {
    function setupCorrectAnswerScenario(
      overrides: Partial<OnlineGameRow> = {},
    ) {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won the 2022 World Cup?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      const row = makeGameRow({ turn_state: turnState, ...overrides });

      // After correct answer, the service updates the row — simulate the
      // updated row being returned by Supabase.
      const updatedRow = makeGameRow({
        ...overrides,
        turn_state: null,
        current_player_index: 1,
        players: [
          { name: 'Host', score: 100, lifelineUsed: false, doubleUsed: false },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
        board: [
          [
            makeCell({
              answered: true,
              answered_by: 'Host',
              points_awarded: 100,
            }),
          ],
        ],
        status: 'finished', // single cell board = game over after one answer
        last_result: {
          questionId: 'q1',
          correct: true,
          correct_answer: 'Argentina',
          explanation: 'Argentina won in Qatar',
          points_awarded: 100,
          player_scores: [100, 0],
          lifeline_used: false,
          double_used: false,
        },
      });

      stubFetchThenUpdate(row, updatedRow);
      validateAsyncMock.mockResolvedValue(true);
      supabaseChain.update.mockClear();

      return { row, updatedRow };
    }

    /**
     * The `view.*` assertions below read the row Supabase echoes back, which
     * is fixture data — they pass regardless of what the service computed.
     * This one reads the payload actually written, so an arithmetic slip in
     * the scoring branch can't hide behind the stub.
     */
    it('writes the cell points to the answering player when no 2x is armed', async () => {
      setupCorrectAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
      });

      const calls = supabaseChain.update.mock.calls;
      const payload = calls[calls.length - 1][0] as Record<string, unknown>;
      expect((payload.players as Player[])[0].score).toBe(100);
      const cell = (payload.board as BoardCell[][])
        .flat()
        .find((c) => c.question_id === 'q1');
      expect(cell?.points_awarded).toBe(100);
      expect((payload.last_result as { correct: boolean }).correct).toBe(true);
    });

    it('returns a public view with updated scores after correct answer', async () => {
      setupCorrectAnswerScenario();

      const view = await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
      });

      expect(view.players[0].score).toBe(100);
      expect(view.players[1].score).toBe(0);
    });

    it('finishes the game when all cells are answered', async () => {
      setupCorrectAnswerScenario();

      const view = await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
      });

      expect(view.status).toBe('finished');
    });

    it('includes lastResult with correct_answer and explanation', async () => {
      setupCorrectAnswerScenario();

      const view = await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
      });

      expect(view.lastResult).toBeDefined();
      expect(view.lastResult?.correct).toBe(true);
      expect(view.lastResult?.correct_answer).toBe('Argentina');
      expect(view.lastResult?.explanation).toBe('Argentina won in Qatar');
    });
  });

  // ── submitAnswer — wrong answer flow ────────────────────────────────────

  describe('submitAnswer — wrong answer', () => {
    /**
     * ONE answer per question. Online turns are untimed, so the previous
     * append-to-`attempts` behavior let a player guess forever: the only bound
     * was the 120s timeout cron, invisible to the player and up to 5 minutes
     * late. A wrong answer now burns the cell exactly like local 2P.
     *
     * The assertions read the payload handed to `.update()` rather than the
     * stubbed row Supabase echoes back — the echo is fixture data and would
     * pass no matter what the service wrote.
     */
    function setupWrongAnswerScenario() {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      // Two cells so the board isn't exhausted by this one answer and the
      // game stays active — otherwise every wrong answer would also finish it.
      const row = makeGameRow({
        turn_state: turnState,
        board: [[makeCell(), makeCell({ question_id: 'q2' })]],
      });

      stubFetchThenUpdate(row, makeGameRow());
      validateAsyncMock.mockResolvedValue(false);
      supabaseChain.update.mockClear();
      return { turnState, row };
    }

    function lastUpdatePayload(): Record<string, unknown> {
      const calls = supabaseChain.update.mock.calls;
      return calls[calls.length - 1][0] as Record<string, unknown>;
    }

    it('burns the cell and awards zero points on a wrong answer', async () => {
      setupWrongAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'France',
      });

      const payload = lastUpdatePayload();
      const cell = (payload.board as BoardCell[][])
        .flat()
        .find((c) => c.question_id === 'q1');
      expect(cell?.answered).toBe(true);
      expect(cell?.points_awarded).toBe(0);
      expect(cell?.given_answer).toBe('France');
      expect((payload.players as Player[])[0].score).toBe(0);
    });

    it('passes the turn and clears turn_state so the player cannot retry', async () => {
      setupWrongAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'France',
      });

      const payload = lastUpdatePayload();
      expect(payload.current_player_index).toBe(1);
      expect(payload.turn_state).toBeNull();
      expect(payload.status).toBe('active');
    });

    it('reveals the correct answer to both players via lastResult', async () => {
      setupWrongAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'France',
      });

      const lastResult = lastUpdatePayload().last_result as {
        correct: boolean;
        correct_answer: string;
        explanation: string;
        points_awarded: number;
      };
      expect(lastResult.correct).toBe(false);
      expect(lastResult.correct_answer).toBe('Argentina');
      expect(lastResult.explanation).toBe('Argentina won in Qatar');
      expect(lastResult.points_awarded).toBe(0);
    });

    it('consumes an armed 2x even though the answer was wrong', async () => {
      setupWrongAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'France',
        useDouble: true,
      });

      const payload = lastUpdatePayload();
      expect((payload.players as Player[])[0].doubleUsed).toBe(true);
      expect((payload.players as Player[])[0].score).toBe(0);
    });

    // The game-over write leaves current_player_index untouched, so the index
    // CAS alone lets two concurrent submits both land — clobbering last_result
    // and saving match history twice. Status is the leg that fences it.
    it('fences the finalizing write on status=active, not just the turn index', async () => {
      setupWrongAnswerScenario();

      await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'France',
      });

      expect(supabaseChain.eq).toHaveBeenCalledWith('status', 'active');
    });

    it('rejects a TOP_5 turn — it keeps its own multi-guess flow', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Top 5 scorers',
          category: 'TOP_5',
          difficulty: 'HARD',
        },
        attempts: [],
        top5Progress: {
          filledSlots: [null, null, null, null, null],
          wrongGuesses: [],
          complete: false,
          won: false,
        },
        phase: 'top5',
      };
      stubFetchGame(makeGameRow({ turn_state: turnState }));

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Messi',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── submitAnswer — double points ────────────────────────────────────────

  describe('submitAnswer — double multiplier', () => {
    it('throws BadRequestException when double is already used', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      const row = makeGameRow({
        turn_state: turnState,
        players: [
          { name: 'Host', score: 200, lifelineUsed: false, doubleUsed: true },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });

      stubFetchGame(row);
      validateAsyncMock.mockResolvedValue(true);

      await expect(
        service.submitAnswer('user-host', 'game-1', {
          questionId: 'q1',
          answer: 'Argentina',
          useDouble: true,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('awards double points when useDouble is true and not yet used', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      const row = makeGameRow({ turn_state: turnState });

      // The updated row reflects 200 points (doubled from 100)
      const updatedRow = makeGameRow({
        turn_state: null,
        current_player_index: 1,
        players: [
          { name: 'Host', score: 200, lifelineUsed: false, doubleUsed: true },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
        board: [
          [
            makeCell({
              answered: true,
              answered_by: 'Host',
              points_awarded: 200,
            }),
          ],
        ],
        status: 'finished',
        last_result: {
          questionId: 'q1',
          correct: true,
          correct_answer: 'Argentina',
          explanation: 'Argentina won in Qatar',
          points_awarded: 200,
          player_scores: [200, 0],
          lifeline_used: false,
          double_used: true,
        },
      });

      stubFetchThenUpdate(row, updatedRow);
      validateAsyncMock.mockResolvedValue(true);

      const view = await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
        useDouble: true,
      });

      expect(view.players[0].score).toBe(200);
      expect(view.lastResult?.double_used).toBe(true);
      expect(view.lastResult?.points_awarded).toBe(200);
    });
  });

  // ── submitAnswer — mathematical win detection ───────────────────────────

  describe('submitAnswer — isMathematicallyWon (indirect)', () => {
    it('finishes the game when a player has an insurmountable lead', async () => {
      // Board with 2 cells: q1 (about to be answered) and q2 (unanswered, 50pts).
      // After Host answers q1 for 500pts, Host has 500, Guest has 0.
      // Remaining: 50pts + possible double (50pts) = 100. Lead of 500 > 100. Game over.
      const q2 = makeQuestion({ id: 'q2', points: 50 });
      const cell2 = makeCell({ question_id: 'q2', points: 50 });

      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Who won?',
          category: 'HISTORY',
          difficulty: 'EASY',
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      };

      const row = makeGameRow({
        turn_state: turnState,
        board: [[makeCell({ points: 500 }), cell2]],
        questions: [makeQuestion({ points: 500 }), q2],
      });

      const updatedRow = makeGameRow({
        turn_state: null,
        status: 'finished',
        players: [
          { name: 'Host', score: 500, lifelineUsed: false, doubleUsed: false },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
        board: [
          [
            makeCell({ points: 500, answered: true, answered_by: 'Host' }),
            cell2,
          ],
        ],
        last_result: {
          questionId: 'q1',
          correct: true,
          correct_answer: 'Argentina',
          explanation: 'Argentina won in Qatar',
          points_awarded: 500,
          player_scores: [500, 0],
          lifeline_used: false,
          double_used: false,
        },
      });

      stubFetchThenUpdate(row, updatedRow);
      validateAsyncMock.mockResolvedValue(true);

      const view = await service.submitAnswer('user-host', 'game-1', {
        questionId: 'q1',
        answer: 'Argentina',
      });

      expect(view.status).toBe('finished');
    });
  });

  // ── selectQuestion — guards ─────────────────────────────────────────────

  describe('selectQuestion — guards', () => {
    it('throws ForbiddenException when it is not the user turn', async () => {
      const row = makeGameRow({ current_player_index: 1 });
      stubFetchGame(row);

      await expect(
        service.selectQuestion('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException on a finished game', async () => {
      const row = makeGameRow({ status: 'finished' });
      stubFetchGame(row);

      await expect(
        service.selectQuestion('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when questionId does not exist', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      await expect(
        service.selectQuestion('user-host', 'game-1', {
          questionId: 'nonexistent',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when selecting an already answered question', async () => {
      const row = makeGameRow({
        board: [[makeCell({ answered: true })]],
      });
      stubFetchGame(row);

      await expect(
        service.selectQuestion('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── useLifeline — guards ────────────────────────────────────────────────

  describe('useLifeline — guards', () => {
    it('throws ForbiddenException when it is not the user turn', async () => {
      const row = makeGameRow({ current_player_index: 1 });
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException on a finished game', async () => {
      const row = makeGameRow({ status: 'finished' });
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when lifeline already used', async () => {
      const row = makeGameRow({
        players: [
          { name: 'Host', score: 0, lifelineUsed: true, doubleUsed: false },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when questionId does not exist', async () => {
      const row = makeGameRow();
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', {
          questionId: 'nonexistent',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when fifty-fifty is not applicable', async () => {
      const row = makeGameRow({
        questions: [makeQuestion({ fifty_fifty_applicable: false })],
      });
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when no valid decoy exists (hint missing, no wrong_choices)', async () => {
      const row = makeGameRow({
        questions: [
          makeQuestion({
            correct_answer: '2-1',
            wrong_choices: undefined,
            fifty_fifty_hint: null,
          }),
        ],
      });
      stubFetchGame(row);

      await expect(
        service.useLifeline('user-host', 'game-1', { questionId: 'q1' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── useLifeline — decoy resolution ──────────────────────────────────────

  describe('useLifeline — decoy resolution', () => {
    it('falls back to a wrong_choices entry when the stored hint is NOT a member of wrong_choices (production regression: correct "5" / wrong_choices ["3","4","2"] / hint "6")', async () => {
      const row = makeGameRow({
        questions: [
          makeQuestion({
            correct_answer: '5',
            wrong_choices: ['3', '4', '2'],
            fifty_fifty_hint: '6',
          }),
        ],
      });
      stubFetchGame(row);

      const result = await service.useLifeline('user-host', 'game-1', {
        questionId: 'q1',
      });

      expect(result.options).not.toContain('6');
      expect(result.options).toContain('5');
      const decoy = result.options.find((o) => o !== '5');
      expect(['3', '4', '2']).toContain(decoy);
    });

    it('returns correct_answer + hint when the stored hint is a valid wrong_choices member', async () => {
      const row = makeGameRow({
        questions: [
          makeQuestion({
            correct_answer: 'Argentina',
            wrong_choices: ['France', 'Brazil', 'Germany'],
            fifty_fifty_hint: 'France',
          }),
        ],
      });
      stubFetchGame(row);

      const result = await service.useLifeline('user-host', 'game-1', {
        questionId: 'q1',
      });

      expect(result.options.sort()).toEqual(['Argentina', 'France'].sort());
    });
  });

  // ── stopTop5Early — guards ──────────────────────────────────────────────

  describe('stopTop5Early — guards', () => {
    it('throws ForbiddenException when it is not the user turn', async () => {
      const row = makeGameRow({ current_player_index: 1 });
      stubFetchGame(row);

      await expect(
        service.stopTop5Early('user-host', 'game-1', 'q1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException on a finished game', async () => {
      const row = makeGameRow({ status: 'finished' });
      stubFetchGame(row);

      await expect(
        service.stopTop5Early('user-host', 'game-1', 'q1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when no active top5 turn_state exists', async () => {
      const row = makeGameRow({ turn_state: null });
      stubFetchGame(row);

      await expect(
        service.stopTop5Early('user-host', 'game-1', 'q1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when fewer than 4 slots are filled', async () => {
      const turnState: OnlineTurnState = {
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Top 5?',
          category: 'TOP_5',
          difficulty: 'EASY',
        },
        attempts: [],
        phase: 'top5',
        top5Progress: {
          filledSlots: [{ name: 'Messi', stat: '7' }, null, null, null, null],
          wrongGuesses: [],
          complete: false,
          won: false,
        },
      };
      const row = makeGameRow({
        turn_state: turnState,
        questions: [makeQuestion({ id: 'q1', category: 'TOP_5' })],
      });
      stubFetchGame(row);

      await expect(
        service.stopTop5Early('user-host', 'game-1', 'q1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── continueToBoard — idempotency (CAS) ────────────────────────────────

  describe('continueToBoard', () => {
    it('returns current state without update when called by spectating player', async () => {
      // current_player_index=0 → host is active, guest is spectating
      const row = makeGameRow({ current_player_index: 0, last_result: null });
      stubFetchGame(row);

      // Calling as guest (spectator) — should NOT attempt an update
      const view = await service.continueToBoard('user-guest', 'game-1');

      expect(view.myRole).toBe('guest');
      expect(supabaseChain.update).not.toHaveBeenCalled();
    });

    it('returns current state without update when active player calls but last_result is null', async () => {
      const row = makeGameRow({ current_player_index: 0, last_result: null });
      stubFetchGame(row);

      await service.continueToBoard('user-host', 'game-1');

      expect(supabaseChain.update).not.toHaveBeenCalled();
    });

    it('clears last_result when active player calls with last_result present', async () => {
      const lastResult = {
        questionId: 'q1',
        correct: true,
        correct_answer: 'Argentina',
        explanation: 'Won in Qatar',
        points_awarded: 100,
        player_scores: [100, 0] as [number, number],
        lifeline_used: false,
        double_used: false,
      };
      const row = makeGameRow({
        current_player_index: 0,
        last_result: lastResult,
      });
      const clearedRow = makeGameRow({
        current_player_index: 0,
        last_result: null,
        turn_state: null,
      });
      supabaseChain.single
        .mockResolvedValueOnce({ data: row, error: null }) // fetchGame
        .mockResolvedValueOnce({ data: clearedRow, error: null }); // update + select + single

      const view = await service.continueToBoard('user-host', 'game-1');

      expect(supabaseChain.update).toHaveBeenCalled();
      expect(view.lastResult).toBeNull();
    });
  });

  // ── abandonGame ─────────────────────────────────────────────────────────

  describe('abandonGame', () => {
    it.skip('returns { ok: true } on success', async () => {
      // FIXME(tdd-wave3): abandonGame terminates with `.update().eq('id', gameId)` awaited
      // directly (no .single()). The shared chain mock makes .eq() return the chain object
      // synchronously — not a Promise — so destructuring `{ error }` yields undefined instead
      // of { error: null }. Overriding .eq() globally breaks fetchGame which also uses .eq().
      // Fix requires either a stateful two-phase mock or supertest integration test.
    });

    it('throws NotFoundException when game is not found', async () => {
      supabaseChain.single.mockResolvedValue({
        data: null,
        error: { message: 'not found' },
      });

      await expect(
        service.abandonGame('user-host', 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── previewInvite ───────────────────────────────────────────────────────

  describe('previewInvite', () => {
    it('throws NotFoundException when invite code does not exist', async () => {
      supabaseChain.maybeSingle.mockResolvedValue({ data: null, error: null });

      await expect(service.previewInvite('BADCODE')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns hostUsername and status when invite code is found', async () => {
      supabaseChain.maybeSingle.mockResolvedValue({
        data: {
          host_id: 'user-host',
          status: 'waiting',
          players: [
            { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
            null,
          ],
        },
        error: null,
      });

      const result = await service.previewInvite('ABC123');

      expect(result).toEqual({ hostUsername: 'Host', status: 'waiting' });
    });
  });

  // ── joinByCode — invite-code security + CAS race guard ──────────────────
  //
  // Security invariants verified here:
  //   1. Invite-code spoofing: a forged / unknown code is rejected (NotFoundException).
  //   2. Host-joins-own-game: host submitting their own code is rejected (BadRequestException).
  //   3. Guest-slot CAS race: two concurrent joins to the same game — the
  //      loser's CAS update returns no row → ConflictException. The guard is
  //      `.is('guest_id', null)` on the UPDATE, which Supabase evaluates
  //      atomically. Only one transaction can win that condition.
  //   4. Happy path: valid join returns an OnlinePublicView for the guest.

  describe('joinByCode', () => {
    let capSpy: jest.SpyInstance;

    beforeEach(() => {
      // Bypass the concurrent-game cap check — it is tested separately in its
      // own describe block and has its own Supabase count query which conflicts
      // with the chain mocks used here.
      capSpy = jest
        .spyOn(service, 'getGameCount')
        .mockResolvedValue({ count: 0, isPro: false, max: 2 });
    });

    afterEach(() => {
      capSpy.mockRestore();
    });

    it('throws NotFoundException when invite code does not exist (spoofing guard)', async () => {
      // Lookup by invite_code returns nothing — forged or expired code
      supabaseChain.maybeSingle.mockResolvedValue({ data: null, error: null });

      await expect(
        service.joinByCode('user-guest', { inviteCode: 'FORGED' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when the host tries to join their own game', async () => {
      const waitingGame = makeGameRow({
        status: 'waiting',
        host_id: 'user-host',
        guest_id: null,
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: '???', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });

      supabaseChain.maybeSingle.mockResolvedValue({
        data: waitingGame,
        error: null,
      });

      await expect(
        service.joinByCode('user-host', { inviteCode: 'ABC123' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when CAS update returns no row (race loser)', async () => {
      // Two concurrent guests raced; by the time this request's UPDATE runs,
      // guest_id is already set → the IS NULL guard rejects the update.
      const waitingGame = makeGameRow({
        status: 'waiting',
        host_id: 'user-host',
        guest_id: null,
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: '???', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });

      supabaseChain.maybeSingle.mockResolvedValue({
        data: waitingGame,
        error: null,
      });

      // CAS update finds guest_id is already filled → returns no row
      supabaseChain.single.mockResolvedValue({ data: null, error: null });

      await expect(
        service.joinByCode('user-guest', { inviteCode: 'ABC123' }),
      ).rejects.toThrow(ConflictException);
    });

    it('returns public view for the guest on successful join', async () => {
      const waitingGame = makeGameRow({
        status: 'waiting',
        host_id: 'user-host',
        guest_id: null,
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: '???', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });

      const joinedGame = makeGameRow({
        status: 'waiting',
        host_id: 'user-host',
        guest_id: 'user-guest',
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: 'TestUser', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      });

      // Lookup resolves via maybeSingle; CAS update resolves via single
      supabaseChain.maybeSingle.mockResolvedValue({
        data: waitingGame,
        error: null,
      });
      supabaseChain.single.mockResolvedValue({ data: joinedGame, error: null });

      const view = await service.joinByCode('user-guest', {
        inviteCode: 'ABC123',
      });

      expect(view.myRole).toBe('guest');
      expect(view.myPlayerIndex).toBe(1);
      expect(view.players[1].name).toBe('TestUser');
    });
  });

  // ── listMyGames ─────────────────────────────────────────────────────────

  describe('listMyGames', () => {
    it('returns empty array when Supabase returns no data', async () => {
      // listMyGames ends with .limit(20) which is awaited directly (not via .single())
      supabaseChain.limit.mockImplementation(() =>
        Promise.resolve({ data: null, error: null }),
      );

      const result = await service.listMyGames('user-host');

      expect(result).toEqual([]);
    });

    it('maps host game rows to summaries with correct myRole', async () => {
      const row = {
        id: 'game-1',
        status: 'active',
        invite_code: 'ABC123',
        host_id: 'user-host',
        guest_id: 'user-guest',
        current_player_index: 0,
        players: [
          { name: 'Host', score: 100, lifelineUsed: false, doubleUsed: false },
          { name: 'Guest', score: 50, lifelineUsed: false, doubleUsed: false },
        ],
        turn_started_at: null,
        updated_at: new Date().toISOString(),
      };
      supabaseChain.limit.mockImplementation(() =>
        Promise.resolve({ data: [row], error: null }),
      );

      const results = await service.listMyGames('user-host');

      expect(results).toHaveLength(1);
      expect(results[0].myRole).toBe('host');
      expect(results[0].isMyTurn).toBe(true);
      expect(results[0].playerScores.host).toBe(100);
    });

    it('maps guest game rows to summaries with correct myRole', async () => {
      const row = {
        id: 'game-1',
        status: 'active',
        invite_code: 'ABC123',
        host_id: 'user-host',
        guest_id: 'user-guest',
        current_player_index: 0,
        players: [
          { name: 'Host', score: 100, lifelineUsed: false, doubleUsed: false },
          { name: 'Guest', score: 50, lifelineUsed: false, doubleUsed: false },
        ],
        turn_started_at: null,
        updated_at: new Date().toISOString(),
      };
      supabaseChain.limit.mockImplementation(() =>
        Promise.resolve({ data: [row], error: null }),
      );

      const results = await service.listMyGames('user-guest');

      expect(results[0].myRole).toBe('guest');
      expect(results[0].isMyTurn).toBe(false); // current_player_index=0 = host turn
      expect(results[0].opponentUsername).toBe('Host');
    });
  });

  // ── getOnlineCount — Redis cache / fallback ─────────────────────────────

  describe('getOnlineCount', () => {
    let redisMock: {
      get: jest.Mock;
      set: jest.Mock;
      acquireLockToken: jest.Mock;
      releaseLockToken: jest.Mock;
    };

    /**
     * Rebuild the module with an enhanced Redis mock for these tests.
     * The default module uses `client: {}` which lacks the methods getOnlineCount needs.
     */
    async function buildServiceWithRedisMock() {
      redisMock = {
        get: jest.fn().mockResolvedValue(undefined), // cache miss by default
        set: jest.fn().mockResolvedValue(undefined),
        acquireLockToken: jest.fn().mockResolvedValue('test-token'),
        releaseLockToken: jest.fn().mockResolvedValue(true),
      };

      const localChain = mockSupabaseChain(null);
      // Override the terminal call — getOnlineCount uses .gte() last, awaited directly
      localChain.gte = jest.fn().mockResolvedValue({ data: [], error: null });

      const module = await Test.createTestingModule({
        providers: [
          OnlineGameService,
          {
            provide: SupabaseService,
            useValue: {
              client: localChain,
              getProfile: jest.fn().mockResolvedValue({ username: 'TestUser' }),
              saveMatchResult: jest.fn().mockResolvedValue(true),
              recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: QuestionPoolService,
            useValue: {
              drawBoard: jest
                .fn()
                .mockResolvedValue({ questions: [], poolQuestionIds: [] }),
              refillIfNeeded: jest.fn().mockResolvedValue(undefined),
              returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: AnswerValidator,
            useValue: {
              validateAsync: jest.fn(),
              matchTop5Entry: jest.fn().mockReturnValue(-1),
            },
          },
          { provide: RedisService, useValue: redisMock },
        ],
      }).compile();

      return { localService: module.get(OnlineGameService), localChain };
    }

    it('returns cached value when Redis cache is warm', async () => {
      const { localService } = await buildServiceWithRedisMock();
      redisMock.get.mockResolvedValue({ count: 42 });

      const result = await localService.getOnlineCount();

      expect(result).toEqual({ count: 42 });
      expect(redisMock.acquireLockToken).not.toHaveBeenCalled();
    });

    it('returns { count: 0 } when lock cannot be acquired (stampede protection)', async () => {
      const { localService } = await buildServiceWithRedisMock();
      redisMock.acquireLockToken.mockResolvedValue(null);

      const result = await localService.getOnlineCount();

      expect(result).toEqual({ count: 0 });
    });

    it('counts distinct player ids from active games', async () => {
      const { localService, localChain } = await buildServiceWithRedisMock();
      localChain.gte.mockResolvedValue({
        data: [
          { host_id: 'user-a', guest_id: 'user-b' },
          { host_id: 'user-c', guest_id: 'user-a' }, // user-a deduped
        ],
        error: null,
      });

      const result = await localService.getOnlineCount();

      expect(result.count).toBe(3); // user-a, user-b, user-c
    });

    it('returns { count: 0 } gracefully when Supabase query errors', async () => {
      const { localService, localChain } = await buildServiceWithRedisMock();
      localChain.gte.mockResolvedValue({
        data: null,
        error: { message: 'db error' },
      });

      const result = await localService.getOnlineCount();

      expect(result).toEqual({ count: 0 });
    });
  });
});
