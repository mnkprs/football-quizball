/**
 * ReportsService characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * CRITICAL structural anomalies (cannot be tested without source changes):
 *
 *   1. No rate limiting: the service performs a raw insert with no
 *      ThrottlerGuard / Redis counter guard. Rapid repeated calls succeed
 *      without restriction.
 *
 *   2. No deduplication: the DTO has no reporterId field. The controller
 *      passes no req.user — reporter identity is never captured. The
 *      problem_reports table insert does not include a reporter_id column.
 *      Dedup on (reporter, target) is structurally impossible in the current
 *      implementation; the .skip tests below document this gap.
 *
 *   3. Error envelope: InternalServerErrorException('Failed to save report')
 *      is thrown on DB error. The message is static — no PII leak.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ReportsService } from './reports.service';
import { SupabaseService } from '../supabase/supabase.service';
import { InternalServerErrorException } from '@nestjs/common';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeValidDto() {
  return {
    questionId: 'q-001',
    category: 'HISTORY',
    difficulty: 'easy',
    points: 10,
    questionText: 'Who scored the winning goal?',
    fiftyFiftyApplicable: false,
    gameId: undefined as string | undefined,
    imageUrl: undefined as string | undefined,
    meta: undefined as Record<string, unknown> | undefined,
  };
}

/** Build a minimal supabase client mock that simulates the .from().insert() chain. */
function buildMockClient(insertResult: { error: any } = { error: null }) {
  const insertMock = jest.fn().mockResolvedValue(insertResult);
  const fromMock = jest.fn().mockReturnValue({ insert: insertMock });
  return { client: { from: fromMock }, insertMock, fromMock };
}

async function buildService(clientOverride?: { client: any }) {
  const { client, insertMock, fromMock } = clientOverride ?? buildMockClient();

  const mockSupabase = { client };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      ReportsService,
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  }).compile();

  const service = module.get<ReportsService>(ReportsService);
  return { service, insertMock, fromMock };
}

// ---------------------------------------------------------------------------
// reportProblem — happy path
// ---------------------------------------------------------------------------

describe('ReportsService — reportProblem (happy path)', () => {
  it('inserts a row into problem_reports via supabase client', async () => {
    const { service, fromMock } = await buildService();
    await service.reportProblem(makeValidDto() as any);
    expect(fromMock).toHaveBeenCalledWith('problem_reports');
  });

  it('maps DTO fields to DB columns correctly', async () => {
    const { service, insertMock } = await buildService();
    const dto = {
      ...makeValidDto(),
      questionId: 'q-123',
      gameId: 'game-456',
      category: 'TRANSFERS',
      difficulty: 'medium',
      points: 20,
      questionText: 'Which club did Messi join?',
      fiftyFiftyApplicable: true,
      imageUrl: 'https://cdn.example.com/img.png',
      meta: { lang: 'en' },
    };
    await service.reportProblem(dto as any);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        question_id: 'q-123',
        game_id: 'game-456',
        category: 'TRANSFERS',
        difficulty: 'medium',
        points: 20,
        question_text: 'Which club did Messi join?',
        fifty_fifty_applicable: true,
        image_url: 'https://cdn.example.com/img.png',
        meta: { lang: 'en' },
      }),
    );
  });

  it('defaults game_id to null when gameId is not provided', async () => {
    const { service, insertMock } = await buildService();
    const dto = { ...makeValidDto(), gameId: undefined };
    await service.reportProblem(dto as any);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ game_id: null }),
    );
  });

  it('defaults fifty_fifty_applicable to false when not provided', async () => {
    const { service, insertMock } = await buildService();
    const dto = { ...makeValidDto(), fiftyFiftyApplicable: undefined };
    await service.reportProblem(dto as any);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ fifty_fifty_applicable: false }),
    );
  });

  it('defaults image_url to null when imageUrl is not provided', async () => {
    const { service, insertMock } = await buildService();
    const dto = { ...makeValidDto(), imageUrl: undefined };
    await service.reportProblem(dto as any);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ image_url: null }),
    );
  });

  it('defaults meta to null when not provided', async () => {
    const { service, insertMock } = await buildService();
    const dto = { ...makeValidDto(), meta: undefined };
    await service.reportProblem(dto as any);
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ meta: null }),
    );
  });
});

// ---------------------------------------------------------------------------
// reportProblem — error path
// ---------------------------------------------------------------------------

describe('ReportsService — reportProblem (error path)', () => {
  it('throws InternalServerErrorException when supabase insert returns an error', async () => {
    const { client } = buildMockClient({
      error: { message: 'DB write failed' },
    });
    const { service } = await buildService({ client });
    await expect(service.reportProblem(makeValidDto() as any)).rejects.toThrow(
      InternalServerErrorException,
    );
  });

  it('error message on DB failure is static "Failed to save report" — no PII leak', async () => {
    const { client } = buildMockClient({
      error: { message: 'connection refused' },
    });
    const { service } = await buildService({ client });
    try {
      await service.reportProblem(makeValidDto() as any);
      fail('Expected InternalServerErrorException');
    } catch (err: any) {
      // The thrown message must not echo the supabase error detail or the DTO content
      const msg: string = err?.message ?? '';
      expect(msg).toContain('Failed to save report');
      expect(msg).not.toContain('connection refused');
      expect(msg).not.toContain('q-001'); // no question_id echo
    }
  });
});

// ---------------------------------------------------------------------------
// Rate limiting — SKIPPED: not implemented
// ---------------------------------------------------------------------------

describe('ReportsService — rate limiting', () => {
  // FIXME(tdd-wave3): No rate limiting is implemented in reportProblem.
  // The service does a direct insert on every call. A single client can
  // submit thousands of reports per second. A Redis counter window or
  // NestJS ThrottlerGuard should be added before this endpoint goes
  // to production at scale.
  it.skip('throws ThrottlerException after N reports within the time window — NOT IMPLEMENTED', async () => {
    // FIXME(tdd-wave3): rate limiting absent. Skipped.
  });

  it('currently accepts unlimited sequential calls without throttling (characterization)', async () => {
    const { service } = await buildService();
    // 5 rapid calls — all succeed (no rate limit)
    for (let i = 0; i < 5; i++) {
      await expect(
        service.reportProblem(makeValidDto() as any),
      ).resolves.toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Deduplication — SKIPPED: structurally impossible without source changes
// ---------------------------------------------------------------------------

describe('ReportsService — deduplication', () => {
  // FIXME(tdd-wave3): CRITICAL structural gap — deduplication of reports from
  // the same reporter against the same target is IMPOSSIBLE in the current
  // implementation because:
  //   a) ReportProblemDto has no reporterId field.
  //   b) ReportsController.reportProblem does not accept req.user — reporter
  //      identity is never passed to the service.
  //   c) The problem_reports INSERT does not include a reporter_id column.
  // Without source changes (add AuthGuard to controller, add reporterId to DTO,
  // add reporter_id to DB insert), dedup logic cannot be tested here.
  it.skip('second report from the same (reporter, target) pair is a no-op or returns cached result — NOT IMPLEMENTED', () => {
    // FIXME(tdd-wave3): no reporter identity in service layer. Cannot dedup.
    // Requires: AuthGuard on controller, reporterId in DTO, reporter_id in DB.
  });

  it.skip('third report from the same (reporter, target) within the window is rejected — NOT IMPLEMENTED', () => {
    // FIXME(tdd-wave3): same structural gap as above.
  });

  it('currently inserts a duplicate row without error when called twice with the same DTO (characterization)', async () => {
    const { service, insertMock } = await buildService();
    const dto = makeValidDto();
    await service.reportProblem(dto as any);
    await service.reportProblem(dto as any);
    // Both calls go through — no dedup guard
    expect(insertMock).toHaveBeenCalledTimes(2);
  });
});
