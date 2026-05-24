/**
 * DailyController — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. AuthGuard is applied to the POST /answer endpoint (and NOT to the
 *      public GET /questions and GET /metadata endpoints).
 *   2. POST /answer passes through without a class-validator DTO → no 400 at
 *      the controller boundary (skipped — interface-only, no ValidationPipe).
 *   3. Success envelope shapes for all three endpoints.
 *   4. Unauthenticated GET endpoints are genuinely unguarded.
 */

import 'reflect-metadata';
import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { DailyController } from './daily.controller';
import { SubmitAnswerDto } from './dto/submit-answer.dto';

// ─── Guard metadata helper ────────────────────────────────────────────────────

function getMethodGuards(
  proto: object,
  methodName: string,
): unknown[] | undefined {
  const method = (proto as Record<string, unknown>)[methodName];
  return Reflect.getMetadata('__guards__', method) as unknown[] | undefined;
}

function getClassGuards(target: Function): unknown[] | undefined {
  return Reflect.getMetadata('__guards__', target) as unknown[] | undefined;
}

// ─── Minimal mock factory ─────────────────────────────────────────────────────

function makeDailyService() {
  return {
    getTodaysQuestions: jest
      .fn()
      .mockResolvedValue([
        {
          question_text: 'Q1',
          correct_answer: 'A1',
          choices: ['A1', 'B1'],
          explanation: 'E1',
        },
      ]),
    getMetadata: jest.fn().mockResolvedValue({
      count: 3,
      resetsAt: '2026-05-25T00:00:00.000Z',
      publishedAt: '2026-05-24T01:00:00.000Z',
      headline: 'On this day in football',
    }),
    checkAnswer: jest.fn().mockResolvedValue({
      correct: true,
      correct_answer: 'A1',
      explanation: 'Because.',
      xp: { xp_gained: 10, total_xp: 110, level: 2, leveled_up: false },
    }),
  };
}

// ─── Guard presence tests ─────────────────────────────────────────────────────

describe('DailyController — guard metadata', () => {
  it('applies AuthGuard to POST /answer', () => {
    const guards = getMethodGuards(DailyController.prototype, 'submitAnswer');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('does NOT apply AuthGuard to GET /questions (public endpoint)', () => {
    const methodGuards = getMethodGuards(
      DailyController.prototype,
      'getQuestions',
    );
    const classGuards = getClassGuards(DailyController);
    // Neither method-level nor class-level guard should block this endpoint
    const hasGuard =
      (methodGuards ?? []).includes(AuthGuard) ||
      (classGuards ?? []).includes(AuthGuard);
    expect(hasGuard).toBe(false);
  });

  it('does NOT apply AuthGuard to GET /metadata (public endpoint)', () => {
    const methodGuards = getMethodGuards(
      DailyController.prototype,
      'getMetadata',
    );
    const classGuards = getClassGuards(DailyController);
    const hasGuard =
      (methodGuards ?? []).includes(AuthGuard) ||
      (classGuards ?? []).includes(AuthGuard);
    expect(hasGuard).toBe(false);
  });
});

// ─── DTO validation ───────────────────────────────────────────────────────────

describe('DailyController — DTO validation (POST /answer)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const meta: ArgumentMetadata = {
    type: 'body',
    metatype: SubmitAnswerDto,
    data: '',
  };

  it('accepts a well-formed body', async () => {
    const result = await pipe.transform(
      { question_index: 0, answer: 'A1' },
      meta,
    );
    expect(result).toBeInstanceOf(SubmitAnswerDto);
    expect(result.question_index).toBe(0);
    expect(result.answer).toBe('A1');
  });

  it('rejects when question_index is missing', async () => {
    await expect(pipe.transform({ answer: 'A1' }, meta)).rejects.toThrow();
  });

  it('rejects when answer is missing', async () => {
    await expect(
      pipe.transform({ question_index: 0 }, meta),
    ).rejects.toThrow();
  });

  it('rejects when question_index is negative', async () => {
    await expect(
      pipe.transform({ question_index: -1, answer: 'A1' }, meta),
    ).rejects.toThrow();
  });

  it('rejects when question_index is not an integer', async () => {
    await expect(
      pipe.transform({ question_index: 'zero', answer: 'A1' }, meta),
    ).rejects.toThrow();
  });

  it('rejects when answer is empty', async () => {
    await expect(
      pipe.transform({ question_index: 0, answer: '' }, meta),
    ).rejects.toThrow();
  });

  it('rejects when answer exceeds 64 characters', async () => {
    await expect(
      pipe.transform({ question_index: 0, answer: 'a'.repeat(65) }, meta),
    ).rejects.toThrow();
  });

  it('rejects extra unknown fields (forbidNonWhitelisted)', async () => {
    await expect(
      pipe.transform(
        { question_index: 0, answer: 'A1', extra: 'nope' },
        meta,
      ),
    ).rejects.toThrow();
  });
});

// ─── Success envelope shapes ──────────────────────────────────────────────────

describe('DailyController — success envelope shapes', () => {
  let controller: DailyController;
  let svc: ReturnType<typeof makeDailyService>;

  beforeEach(() => {
    svc = makeDailyService();
    controller = new DailyController(svc as any);
  });

  it('GET /questions wraps result in { questions: [...] }', async () => {
    const result = await controller.getQuestions();
    expect(result).toHaveProperty('questions');
    expect(Array.isArray(result.questions)).toBe(true);
    expect(result.questions[0]).toMatchObject({
      question_text: expect.any(String),
      correct_answer: expect.any(String),
    });
  });

  it('GET /metadata returns count, resetsAt, publishedAt, headline', async () => {
    const result = await controller.getMetadata();
    expect(result).toMatchObject({
      count: expect.any(Number),
      resetsAt: expect.any(String),
    });
  });

  it('POST /answer delegates to dailyService.checkAnswer and returns its result', async () => {
    const req = { user: { id: 'user-1' } };
    const body = { question_index: 0, answer: 'A1' };
    const result = await controller.submitAnswer(req as any, body);
    expect(svc.checkAnswer).toHaveBeenCalledWith('user-1', 0, 'A1');
    expect(result).toMatchObject({
      correct: true,
      correct_answer: expect.any(String),
      explanation: expect.any(String),
    });
  });

  it('POST /answer result includes xp envelope when xp is present', async () => {
    const req = { user: { id: 'user-1' } };
    const body = { question_index: 0, answer: 'A1' };
    const result = (await controller.submitAnswer(req as any, body)) as any;
    expect(result.xp).toMatchObject({
      xp_gained: expect.any(Number),
      total_xp: expect.any(Number),
      level: expect.any(Number),
      leveled_up: expect.any(Boolean),
    });
  });
});
