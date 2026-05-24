/**
 * MayhemController — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. AuthGuard is applied to session endpoints, /mode/questions, /mode/answer,
 *      and leaderboard/me.
 *   2. CRITICAL: POST /ingest and POST /expire have NO guard — anyone can call them.
 *   3. GET /leaderboard is publicly accessible.
 *   4. NotFoundException is thrown by /mode/answer when service returns null.
 *   5. Success envelope shapes.
 */

import 'reflect-metadata';
import { NotFoundException, ValidationPipe, BadRequestException } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import { MayhemController } from './mayhem.controller';
import { CheckAnswerDto } from './dto/check-answer.dto';
import { SubmitSessionAnswerDto } from './dto/submit-session-answer.dto';

// ─── Guard metadata helpers ───────────────────────────────────────────────────

function getMethodGuards(
  proto: object,
  methodName: string,
): unknown[] | undefined {
  const method = (proto as Record<string, unknown>)[methodName];
  return Reflect.getMetadata('__guards__', method) as unknown[] | undefined;
}

// ─── Mock factories ───────────────────────────────────────────────────────────

function makeMayhemService() {
  return {
    ingestMayhem: jest.fn().mockResolvedValue({ added: 4, skipped: 1 }),
    expireOldMayhem: jest.fn().mockResolvedValue(2),
    getMayhemQuestions: jest
      .fn()
      .mockResolvedValue([
        { id: 'q1', question_text: 'Who won?', options: ['A', 'B', 'C', 'D'] },
      ]),
    checkMayhemAnswer: jest.fn().mockResolvedValue({
      correct: true,
      correct_answer: 'Brazil',
      explanation: 'Brazil won.',
    }),
  };
}

function makeMayhemSessionService() {
  return {
    startSession: jest
      .fn()
      .mockResolvedValue({ session_id: 'sess-1', user_elo: 1200 }),
    submitAnswer: jest.fn().mockResolvedValue({
      correct: true,
      timed_out: false,
      correct_answer: 'Brazil',
      explanation: 'Brazil won.',
      elo_before: 1200,
      elo_after: 1216,
      elo_change: 16,
      questions_answered: 1,
      correct_answers: 1,
      current_elo: 1216,
    }),
    endSession: jest.fn().mockResolvedValue({
      questions_answered: 5,
      correct_answers: 3,
      elo_start: 1200,
      elo_end: 1240,
      elo_delta: 40,
      newly_unlocked: [],
    }),
    getLeaderboard: jest
      .fn()
      .mockResolvedValue([
        {
          user_id: 'u1',
          username: 'Alice',
          current_elo: 1500,
          max_elo: 1600,
          games_played: 10,
        },
      ]),
    getMyEntry: jest.fn().mockResolvedValue({
      user_id: 'u1',
      username: 'Alice',
      current_elo: 1500,
      max_elo: 1600,
      games_played: 10,
      rank: 1,
      best_session_score: 8,
    }),
  };
}

// ─── Guard presence tests ─────────────────────────────────────────────────────

describe('MayhemController — guard metadata', () => {
  it('applies AuthGuard to GET /mode/questions', () => {
    const guards = getMethodGuards(
      MayhemController.prototype,
      'getMayhemQuestions',
    );
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /mode/answer', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'checkAnswer');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /session (startSession)', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'startSession');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /session/:id/answer (submitAnswer)', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'submitAnswer');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /session/:id/end (endSession)', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'endSession');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to GET /leaderboard/me', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'getMyEntry');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('does NOT apply AuthGuard to GET /leaderboard (public endpoint)', () => {
    const guards = getMethodGuards(
      MayhemController.prototype,
      'getLeaderboard',
    );
    const hasAuthGuard = (guards ?? []).includes(AuthGuard);
    expect(hasAuthGuard).toBe(false);
  });
});

// Post-fix (tdd-wave3): POST /ingest and POST /expire are now protected by
// AdminApiKeyGuard. Lifts the prior .skip / broken-behavior locks.
describe('MayhemController — admin endpoints guarded by AdminApiKeyGuard', () => {
  it('POST /ingest applies AdminApiKeyGuard', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'ingest');
    expect(guards).toBeDefined();
    expect(guards).toContain(AdminApiKeyGuard);
  });

  it('POST /expire applies AdminApiKeyGuard', () => {
    const guards = getMethodGuards(MayhemController.prototype, 'expire');
    expect(guards).toBeDefined();
    expect(guards).toContain(AdminApiKeyGuard);
  });
});

// ─── Success envelope shapes ──────────────────────────────────────────────────

describe('MayhemController — success envelope shapes', () => {
  let controller: MayhemController;
  let mayhemSvc: ReturnType<typeof makeMayhemService>;
  let sessionSvc: ReturnType<typeof makeMayhemSessionService>;

  beforeEach(() => {
    mayhemSvc = makeMayhemService();
    sessionSvc = makeMayhemSessionService();
    controller = new MayhemController(mayhemSvc as any, sessionSvc as any);
  });

  it('POST /ingest returns { added, skipped }', async () => {
    const result = await controller.ingest();
    expect(result).toMatchObject({
      added: expect.any(Number),
      skipped: expect.any(Number),
    });
  });

  it('POST /expire returns { deleted: number }', async () => {
    const result = await controller.expire();
    expect(result).toMatchObject({ deleted: expect.any(Number) });
  });

  it('GET /mode/questions returns array of question objects', async () => {
    const result = await controller.getMayhemQuestions(undefined);
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]).toMatchObject({
      id: expect.any(String),
      question_text: expect.any(String),
      options: expect.any(Array),
    });
  });

  it('GET /mode/questions filters by excludeIds query param', async () => {
    await controller.getMayhemQuestions('q1,q2');
    expect(mayhemSvc.getMayhemQuestions).toHaveBeenCalledWith(['q1', 'q2']);
  });

  it('GET /mode/questions with empty excludeIds passes empty array', async () => {
    await controller.getMayhemQuestions(undefined);
    expect(mayhemSvc.getMayhemQuestions).toHaveBeenCalledWith([]);
  });

  it('POST /mode/answer returns correct envelope', async () => {
    const body = { questionId: 'q1', selectedAnswer: 'Brazil' };
    const result = await controller.checkAnswer(body);
    expect(result).toMatchObject({
      correct: true,
      correct_answer: expect.any(String),
      explanation: expect.any(String),
    });
  });

  it('POST /mode/answer throws NotFoundException when service returns null', async () => {
    mayhemSvc.checkMayhemAnswer.mockResolvedValueOnce(null);
    const body = { questionId: 'expired', selectedAnswer: 'X' };
    await expect(controller.checkAnswer(body)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('POST /session returns session_id and user_elo', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.startSession(req as any);
    expect(result).toMatchObject({
      session_id: expect.any(String),
      user_elo: expect.any(Number),
    });
  });

  it('POST /session/:id/answer returns ELO change envelope', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.submitAnswer(req as any, 'sess-1', {
      questionId: 'q1',
      selectedAnswer: 'Brazil',
    });
    expect(result).toMatchObject({
      correct: expect.any(Boolean),
      elo_before: expect.any(Number),
      elo_after: expect.any(Number),
      elo_change: expect.any(Number),
    });
  });

  it('POST /session/:id/end returns session summary', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.endSession(req as any, 'sess-1');
    expect(result).toMatchObject({
      questions_answered: expect.any(Number),
      correct_answers: expect.any(Number),
      elo_start: expect.any(Number),
      elo_end: expect.any(Number),
      elo_delta: expect.any(Number),
      newly_unlocked: expect.any(Array),
    });
  });

  it('GET /leaderboard returns array of entries', async () => {
    const result = await controller.getLeaderboard();
    expect(Array.isArray(result)).toBe(true);
  });

  it('GET /leaderboard/me returns user entry', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.getMyEntry(req as any);
    expect(result).toMatchObject({
      user_id: expect.any(String),
      current_elo: expect.any(Number),
      rank: expect.any(Number),
    });
  });
});

// ─── DTO validation ───────────────────────────────────────────────────────────

// Post-fix (tdd-wave3): POST /mode/answer and POST /session/:id/answer now use
// class-validator DTOs. The global ValidationPipe (configured in main.ts) will
// reject missing or non-string fields with a BadRequestException (HTTP 400).
describe('MayhemController — DTO validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('returns 400 when questionId is missing from POST /mode/answer', async () => {
    await expect(
      pipe.transform(
        { selectedAnswer: 'Brazil' },
        { type: 'body', metatype: CheckAnswerDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns 400 when selectedAnswer is missing from POST /mode/answer', async () => {
    await expect(
      pipe.transform(
        { questionId: 'q1' },
        { type: 'body', metatype: CheckAnswerDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns 400 when questionId is missing from POST /session/:id/answer', async () => {
    await expect(
      pipe.transform(
        { selectedAnswer: 'Brazil' },
        { type: 'body', metatype: SubmitSessionAnswerDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns 400 when selectedAnswer is missing from POST /session/:id/answer', async () => {
    await expect(
      pipe.transform(
        { questionId: 'q1' },
        { type: 'body', metatype: SubmitSessionAnswerDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts a fully populated CheckAnswerDto', async () => {
    const out = await pipe.transform(
      { questionId: 'q1', selectedAnswer: 'Brazil' },
      { type: 'body', metatype: CheckAnswerDto },
    );
    expect(out).toBeInstanceOf(CheckAnswerDto);
  });

  it('accepts a fully populated SubmitSessionAnswerDto', async () => {
    const out = await pipe.transform(
      { questionId: 'q1', selectedAnswer: 'Brazil' },
      { type: 'body', metatype: SubmitSessionAnswerDto },
    );
    expect(out).toBeInstanceOf(SubmitSessionAnswerDto);
  });
});
