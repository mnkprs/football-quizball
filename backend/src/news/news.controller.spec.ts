/**
 * NewsController — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves (post-fix):
 *   1. AdminApiKeyGuard is applied to /ingest and /expire (admin-only enforcement).
 *   2. AuthGuard is applied to /mode/questions and /mode/answer.
 *   3. GET /metadata is publicly accessible (no guard).
 *   4. POST /mode/answer body uses CheckNewsAnswerDto and is rejected by
 *      ValidationPipe when questionId or answer is missing.
 *   5. Success envelope shapes for metadata, questions, answer paths.
 *   6. POST /mode/answer throws NotFoundException when service returns null.
 */

import 'reflect-metadata';
import { NotFoundException, ValidationPipe, BadRequestException } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import { NewsController } from './news.controller';
import { CheckNewsAnswerDto } from './dto/check-news-answer.dto';

// ─── Guard metadata helpers ───────────────────────────────────────────────────

function getMethodGuards(
  proto: object,
  methodName: string,
): unknown[] | undefined {
  const method = (proto as Record<string, unknown>)[methodName];
  return Reflect.getMetadata('__guards__', method) as unknown[] | undefined;
}

// ─── Mock factories ───────────────────────────────────────────────────────────

function makeNewsService() {
  return {
    ingestNews: jest
      .fn()
      .mockResolvedValue({ added: 5, skipped: 1, roundId: 'round-1' }),
    expireOldNews: jest.fn().mockResolvedValue(3),
    getMetadata: jest.fn().mockResolvedValue({
      round_id: 'round-1',
      questions_total: 10,
      questions_remaining: 7,
      expires_at: '2026-05-24T23:59:59.999Z',
      round_created_at: '2026-05-24T00:00:00.000Z',
      streak: 2,
      max_streak: 5,
    }),
    getNewsQuestions: jest
      .fn()
      .mockResolvedValue([
        {
          id: 'q1',
          question_text: 'Who scored?',
          fifty_fifty_hint: null,
          wrong_choices: ['A', 'B'],
          source_url: null,
        },
      ]),
    checkNewsAnswer: jest.fn().mockResolvedValue({
      correct: true,
      correct_answer: 'Messi',
      explanation: 'He scored.',
      xp: { xp_gained: 15, total_xp: 200, level: 3, leveled_up: false },
    }),
  };
}

function makeAuthService() {
  return {
    validateToken: jest.fn().mockResolvedValue({ id: 'user-1' }),
  };
}

// ─── Guard presence tests ─────────────────────────────────────────────────────

describe('NewsController — guard metadata', () => {
  it('applies AdminApiKeyGuard (NOT AuthGuard) to POST /ingest', () => {
    const guards = getMethodGuards(NewsController.prototype, 'ingest');
    expect(guards).toBeDefined();
    expect(guards).toContain(AdminApiKeyGuard);
    expect(guards).not.toContain(AuthGuard);
  });

  it('applies AdminApiKeyGuard (NOT AuthGuard) to POST /expire', () => {
    const guards = getMethodGuards(NewsController.prototype, 'expire');
    expect(guards).toBeDefined();
    expect(guards).toContain(AdminApiKeyGuard);
    expect(guards).not.toContain(AuthGuard);
  });

  it('applies AuthGuard to GET /mode/questions', () => {
    const guards = getMethodGuards(
      NewsController.prototype,
      'getNewsQuestions',
    );
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /mode/answer', () => {
    const guards = getMethodGuards(NewsController.prototype, 'checkAnswer');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('does NOT apply AuthGuard to GET /metadata (public endpoint)', () => {
    const guards = getMethodGuards(NewsController.prototype, 'getMetadata');
    const hasAuthGuard = (guards ?? []).includes(AuthGuard);
    expect(hasAuthGuard).toBe(false);
  });
});

// Closes #220 / #221: /ingest and /expire were documented "Admin only" but
// previously only had AuthGuard — any authenticated user could trigger them.
// Now protected by AdminApiKeyGuard.
describe('NewsController — admin-only guard enforcement (CRITICAL)', () => {
  it('/ingest requires admin-level guard, not just AuthGuard', () => {
    const guards = getMethodGuards(NewsController.prototype, 'ingest') ?? [];
    expect(guards).toContain(AdminApiKeyGuard);
    expect(guards).not.toContain(AuthGuard);
  });

  it('/expire requires admin-level guard, not just AuthGuard', () => {
    const guards = getMethodGuards(NewsController.prototype, 'expire') ?? [];
    expect(guards).toContain(AdminApiKeyGuard);
    expect(guards).not.toContain(AuthGuard);
  });
});

// ─── Success envelope shapes ──────────────────────────────────────────────────

describe('NewsController — success envelope shapes', () => {
  let controller: NewsController;
  let svc: ReturnType<typeof makeNewsService>;

  beforeEach(() => {
    svc = makeNewsService();
    controller = new NewsController(svc as any, makeAuthService() as any);
  });

  it('POST /ingest returns { added, skipped, roundId }', async () => {
    const result = await controller.ingest();
    expect(result).toMatchObject({
      added: expect.any(Number),
      skipped: expect.any(Number),
      roundId: expect.any(String),
    });
  });

  it('POST /expire returns { deleted: number }', async () => {
    const result = await controller.expire();
    expect(result).toMatchObject({ deleted: expect.any(Number) });
  });

  it('GET /metadata returns round metadata envelope', async () => {
    const req = { headers: {} };
    const result = await controller.getMetadata(req as any);
    expect(result).toMatchObject({
      round_id: expect.any(String),
      questions_total: expect.any(Number),
      questions_remaining: expect.any(Number),
      streak: expect.any(Number),
      max_streak: expect.any(Number),
    });
  });

  it('GET /metadata passes userId when Bearer token is valid', async () => {
    const authService = makeAuthService();
    controller = new NewsController(svc as any, authService as any);
    const req = { headers: { authorization: 'Bearer valid-token' } };
    await controller.getMetadata(req as any);
    expect(authService.validateToken).toHaveBeenCalledWith('valid-token');
  });

  it('GET /metadata proceeds without userId when no Authorization header', async () => {
    const req = { headers: {} };
    const result = await controller.getMetadata(req as any);
    expect(result).toMatchObject({ round_id: expect.any(String) });
    expect(svc.getMetadata).toHaveBeenCalledWith(undefined);
  });

  it('GET /mode/questions returns array of question objects', async () => {
    const req = { user: { id: 'user-1' } };
    const result = await controller.getNewsQuestions(req as any);
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]).toMatchObject({
      id: expect.any(String),
      question_text: expect.any(String),
    });
  });

  it('POST /mode/answer returns correct envelope on valid answer', async () => {
    const req = { user: { id: 'user-1' } };
    const body = { questionId: 'q1', answer: 'Messi' } as CheckNewsAnswerDto;
    const result = await controller.checkAnswer(req as any, body);
    expect(result).toMatchObject({
      correct: true,
      correct_answer: expect.any(String),
      explanation: expect.any(String),
    });
  });

  it('POST /mode/answer throws NotFoundException when service returns null', async () => {
    svc.checkNewsAnswer.mockResolvedValueOnce(null);
    const req = { user: { id: 'user-1' } };
    const body = { questionId: 'expired-q', answer: 'anything' } as CheckNewsAnswerDto;
    await expect(controller.checkAnswer(req as any, body)).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ─── DTO validation ───────────────────────────────────────────────────────────

// Closes #227 (news portion): POST /mode/answer body is now CheckNewsAnswerDto
// with class-validator decorators. Missing/empty fields are rejected via
// ValidationPipe before reaching the controller method.
describe('NewsController — DTO validation', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
  const metatype = { metatype: CheckNewsAnswerDto, type: 'body' as const, data: '' };

  it('accepts a valid CheckNewsAnswerDto payload', async () => {
    const valid = { questionId: 'q1', answer: 'Messi' };
    await expect(pipe.transform(valid, metatype)).resolves.toMatchObject(valid);
  });

  it('returns 400 when questionId is missing from POST /mode/answer', async () => {
    const invalid = { answer: 'Messi' };
    await expect(pipe.transform(invalid, metatype)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns 400 when answer is missing from POST /mode/answer', async () => {
    const invalid = { questionId: 'q1' };
    await expect(pipe.transform(invalid, metatype)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns 400 when questionId is empty string', async () => {
    const invalid = { questionId: '', answer: 'Messi' };
    await expect(pipe.transform(invalid, metatype)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns 400 when answer is empty string', async () => {
    const invalid = { questionId: 'q1', answer: '' };
    await expect(pipe.transform(invalid, metatype)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns 400 when both fields are missing', async () => {
    await expect(pipe.transform({}, metatype)).rejects.toThrow(
      BadRequestException,
    );
  });
});
