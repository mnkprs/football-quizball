/**
 * NewsController — characterization tests (TDD Wave 3, Step 3).
 *
 * What this spec proves:
 *   1. AuthGuard is applied to /ingest, /expire, /mode/questions, /mode/answer.
 *   2. GET /metadata is publicly accessible (no guard).
 *   3. CRITICAL: /ingest and /expire are documented as "Admin only" but use
 *      only AuthGuard — any logged-in user can trigger them. Flagged as FIXME.
 *   4. Success envelope shapes for metadata, questions, answer paths.
 *   5. POST /mode/answer throws NotFoundException when service returns null.
 */

import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { NewsController } from './news.controller';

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
  it('applies AuthGuard to POST /ingest', () => {
    const guards = getMethodGuards(NewsController.prototype, 'ingest');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('applies AuthGuard to POST /expire', () => {
    const guards = getMethodGuards(NewsController.prototype, 'expire');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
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

// FIXME(tdd-wave3): /ingest and /expire are commented "Admin only" but only
// have AuthGuard — any authenticated user can trigger news ingestion/expiry.
// Should be protected by AdminApiKeyGuard or a role check.
describe.skip('NewsController — admin-only guard enforcement (CRITICAL)', () => {
  it('/ingest should require admin-level guard, not just AuthGuard', () => {
    // Currently any logged-in user can POST /ingest and trigger generation
  });

  it('/expire should require admin-level guard, not just AuthGuard', () => {
    // Currently any logged-in user can POST /expire and delete content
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
    const body = { questionId: 'q1', answer: 'Messi' };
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
    const body = { questionId: 'expired-q', answer: 'anything' };
    await expect(controller.checkAnswer(req as any, body)).rejects.toThrow(
      NotFoundException,
    );
  });
});

// ─── DTO validation ───────────────────────────────────────────────────────────

// FIXME(tdd-wave3): POST /mode/answer body is a plain TypeScript interface
// { questionId: string; answer: string } — no class-validator DTO + ValidationPipe.
// Missing fields are passed as undefined to the service rather than rejected with 400.
describe.skip('NewsController — DTO validation', () => {
  it('returns 400 when questionId is missing from POST /mode/answer', () => {});
  it('returns 400 when answer is missing from POST /mode/answer', () => {});
});
