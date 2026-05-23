/**
 * ReportsController characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * Endpoints:
 *   POST /api/reports/problem — NO AuthGuard, NO @Throttle decorator
 *
 * CRITICAL anomalies:
 *   1. POST /problem is a mutating endpoint with NO AuthGuard — anonymous
 *      callers can submit unlimited reports with no identity tracking.
 *   2. No @Throttle decorator on the controller or method — rate limiting
 *      is absent at the HTTP layer.
 *   3. No reporter identity is attached to the DTO or persisted to the DB —
 *      deduplication by (reporter, target) is structurally impossible.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockService() {
  return {
    reportProblem: jest.fn().mockResolvedValue(undefined),
  };
}

function makeValidDto() {
  return {
    questionId: 'q-001',
    category: 'HISTORY',
    difficulty: 'easy',
    points: 10,
    questionText: 'Who scored the winning goal?',
    fiftyFiftyApplicable: false,
  };
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockService>> = {},
) {
  const mockService = { ...buildMockService(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [ReportsController],
    providers: [{ provide: ReportsService, useValue: mockService }],
  }).compile();

  const controller = module.get<ReportsController>(ReportsController);
  return { controller, mockService };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('ReportsController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: string): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (ReportsController.prototype as Record<string, unknown>)[
          method
        ] as object,
      ) as unknown[]) ?? []
    );
  }

  // FIXME(tdd-wave3): CRITICAL — POST /api/reports/problem has NO AuthGuard.
  // This is a mutating endpoint that accepts anonymous submissions with no
  // identity tracking. Any bot can spam the problem_reports table without
  // authentication. AuthGuard should be applied and reporter identity stored.
  it.skip('reportProblem carries @UseGuards(AuthGuard) — MISSING, endpoint accepts anonymous writes', () => {
    // FIXME(tdd-wave3): CRITICAL — unguarded mutating endpoint.
    const guards = guardsFor('reportProblem');
    expect(guards).toContain(AuthGuard);
  });

  it('reportProblem currently has NO AuthGuard (characterization — locks current behavior)', () => {
    const guards = guardsFor('reportProblem');
    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// Throttle enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('ReportsController — Throttle enforcement', () => {
  const THROTTLE_METADATA = 'throttler:limit';

  // FIXME(tdd-wave3): POST /api/reports/problem has no @Throttle decorator.
  // Unlike profile/setUsername which has @Throttle({ default: { limit: 5, ttl: 3600000 } }),
  // the reports endpoint has zero rate-limit protection — a single unauthenticated
  // caller can flood the problem_reports table without restriction.
  it.skip('reportProblem carries @Throttle decorator — MISSING, no rate limit on report submission', () => {
    // FIXME(tdd-wave3): No @Throttle on POST /problem. Add throttling to prevent spam.
    const meta = Reflect.getMetadata(
      THROTTLE_METADATA,
      (ReportsController.prototype as Record<string, unknown>)[
        'reportProblem'
      ] as object,
    );
    expect(meta).toBeDefined();
  });

  it('reportProblem currently has NO Throttle metadata (characterization — locks current behavior)', () => {
    const meta = Reflect.getMetadata(
      THROTTLE_METADATA,
      (ReportsController.prototype as Record<string, unknown>)[
        'reportProblem'
      ] as object,
    );
    expect(meta).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// POST /api/reports/problem — delegation and envelope
// ---------------------------------------------------------------------------

describe('ReportsController — reportProblem', () => {
  it('delegates to reportsService.reportProblem with the full DTO', async () => {
    const { controller, mockService } = await buildController();
    const dto = makeValidDto();
    await controller.reportProblem(dto as any);
    expect(mockService.reportProblem).toHaveBeenCalledWith(dto);
  });

  it('returns undefined (HTTP 204 No Content) on success', async () => {
    const { controller } = await buildController();
    const result = await controller.reportProblem(makeValidDto() as any);
    expect(result).toBeUndefined();
  });

  it('propagates service errors', async () => {
    const { controller } = await buildController({
      reportProblem: jest.fn().mockRejectedValue(new Error('insert failed')),
    });
    await expect(
      controller.reportProblem(makeValidDto() as any),
    ).rejects.toThrow('insert failed');
  });

  it('passes optional gameId through to service when provided', async () => {
    const { controller, mockService } = await buildController();
    const dto = { ...makeValidDto(), gameId: 'game-xyz' };
    await controller.reportProblem(dto as any);
    expect(mockService.reportProblem).toHaveBeenCalledWith(
      expect.objectContaining({ gameId: 'game-xyz' }),
    );
  });

  it('passes optional imageUrl through to service when provided', async () => {
    const { controller, mockService } = await buildController();
    const dto = {
      ...makeValidDto(),
      imageUrl: 'https://cdn.example.com/img.png',
    };
    await controller.reportProblem(dto as any);
    expect(mockService.reportProblem).toHaveBeenCalledWith(
      expect.objectContaining({ imageUrl: 'https://cdn.example.com/img.png' }),
    );
  });

  it('passes optional meta through to service when provided', async () => {
    const { controller, mockService } = await buildController();
    const dto = {
      ...makeValidDto(),
      meta: { source: 'ios-app', version: '3.2.1' },
    };
    await controller.reportProblem(dto as any);
    expect(mockService.reportProblem).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: { source: 'ios-app', version: '3.2.1' },
      }),
    );
  });
});
