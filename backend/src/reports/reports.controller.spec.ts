/**
 * ReportsController characterization tests (Wave 3 Step 4).
 *
 * SECURITY TRIAGE 2026-05-25: anonymous POST /problem is INTENTIONAL —
 * reason: the endpoint replaced an email-based "report a problem" flow that
 * was also anonymous. Guest players (no account) must be able to file reports
 * during gameplay. The DTO schema was deliberately designed without a reporter
 * identity field. Abuse-resistance relies on: (a) class-validator MaxLength
 * bounds on every free-text field, (b) ValidationPipe whitelist/forbidNonWhitelisted
 * globally, and (c) IP-based rate limiting — closed by wave3 #217 /
 * post-245-followup #4 via IpThrottlerGuard + @Throttle({ default: { limit: 5,
 * ttl: 60_000 } }) on POST /api/reports/problem.
 *
 * Method: lock CURRENT behavior — only the rate-limit gap was closed; the
 * anonymous-by-design contract is preserved.
 *
 * Endpoints:
 *   POST /api/reports/problem — NO AuthGuard (INTENTIONAL),
 *                               IpThrottlerGuard + @Throttle 5/min/IP.
 *
 * Remaining anomalies:
 *   1. (resolved) IP-based rate limiting now wired — see Throttle enforcement
 *      and IpThrottlerGuard wiring describes below.
 *   2. No reporter identity is attached to the DTO or persisted to the DB —
 *      deduplication by (reporter, target) is structurally impossible. This
 *      is by design (anonymous endpoint) and out of scope for #217.
 */

import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Test, TestingModule } from '@nestjs/testing';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { ReportProblemDto } from './dto/report-problem.dto';
import { AuthGuard } from '../auth/auth.guard';
import { IpThrottlerGuard } from '../common/throttler/ip-throttler.guard';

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

  // IpThrottlerGuard is referenced by @UseGuards on POST /problem. The real
  // implementation needs the ThrottlerModule's DI tokens (options, storage,
  // reflector) which we don't wire in this unit test — substitute a no-op
  // guard that always allows the request through. Guard metadata reflection
  // tests below still target the REAL class (Reflect.getMetadata is unaffected
  // by overrideGuard).
  const module: TestingModule = await Test.createTestingModule({
    controllers: [ReportsController],
    providers: [{ provide: ReportsService, useValue: mockService }],
  })
    .overrideGuard(IpThrottlerGuard)
    .useValue({ canActivate: () => true })
    .compile();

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
        (ReportsController.prototype as unknown as Record<string, unknown>)[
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
  // @nestjs/throttler v6 stores @Throttle config as flat metadata keys per
  // throttler name (e.g. THROTTLER:LIMITdefault, THROTTLER:TTLdefault).
  // Verifying the metadata is present + sane is the standard way to assert
  // decorator wiring without spinning up the full ThrottlerGuard storage stack.

  function methodTarget(): object {
    return (ReportsController.prototype as unknown as Record<string, unknown>)[
      'reportProblem'
    ] as object;
  }

  it('reportProblem carries @Throttle decorator (IP-keyed abuse-resistance leg)', () => {
    // wave3 #217 / post-245-followup #4: anonymous POST /problem requires an
    // IP-based rate limit. This test asserts the decorator wiring exists.
    const keys = Reflect.getMetadataKeys(methodTarget()) as string[];
    const limitKey = keys.find(
      (k) => typeof k === 'string' && k.startsWith('THROTTLER:LIMIT'),
    );
    expect(limitKey).toBeDefined();
  });

  it('reportProblem Throttle limit is 5 requests per 60 seconds (per-IP)', () => {
    // The chosen budget: 5 reports/minute/IP. Generous for any legitimate
    // user, tight enough that automated spam is expensive. A regression that
    // loosens this without explicit review should turn this test red.
    const target = methodTarget();
    const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', target);
    const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', target);
    expect(limit).toBe(5);
    expect(ttl).toBe(60_000);
  });
});

describe('ReportsController — IpThrottlerGuard wiring', () => {
  const GUARDS_METADATA = '__guards__';

  it('reportProblem applies @UseGuards(IpThrottlerGuard) (anonymous-endpoint IP keying)', () => {
    const guards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (ReportsController.prototype as unknown as Record<string, unknown>)[
          'reportProblem'
        ] as object,
      ) as unknown[]) ?? [];
    expect(guards).toContain(IpThrottlerGuard);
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

// ---------------------------------------------------------------------------
// Abuse-resistance — DTO schema validation (INTENTIONAL anonymous endpoint)
//
// POST /problem is anonymous by design. These tests verify that the
// class-validator decorators on ReportProblemDto enforce the schema bounds
// that form the first line of defence against malformed or oversized payloads.
// The global ValidationPipe (whitelist:true, forbidNonWhitelisted:true,
// transform:true) enforces these constraints at the HTTP layer.
// ---------------------------------------------------------------------------

async function validateDto(plain: Record<string, unknown>) {
  const instance = plainToInstance(ReportProblemDto, plain);
  return validate(instance);
}

describe('ReportProblemDto — required field validation (abuse-resistance)', () => {
  it('passes for a fully valid payload', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
      questionText: 'Who scored the winning goal?',
    });
    expect(errors).toHaveLength(0);
  });

  it('rejects when questionId is missing', async () => {
    const errors = await validateDto({
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('questionId');
  });

  it('rejects when category is missing', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      difficulty: 'easy',
      points: 10,
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('category');
  });

  it('rejects when difficulty is missing', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      points: 10,
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('difficulty');
  });

  it('rejects when points is missing', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('points');
  });

  it('rejects when questionText is missing', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('questionText');
  });

  it('rejects when points is a non-numeric string that cannot be coerced', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 'not-a-number',
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('points');
  });

  it('accepts points as a numeric string (Transform coerces to number)', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: '10',
      questionText: 'Some question?',
    });
    expect(errors).toHaveLength(0);
  });
});

describe('ReportProblemDto — MaxLength bounds (oversized-payload / content injection resistance)', () => {
  it('rejects category exceeding 100 characters', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'A'.repeat(101),
      difficulty: 'easy',
      points: 10,
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('category');
  });

  it('accepts category at exactly 100 characters', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'A'.repeat(100),
      difficulty: 'easy',
      points: 10,
      questionText: 'Some question?',
    });
    expect(errors).toHaveLength(0);
  });

  it('rejects difficulty exceeding 20 characters', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'x'.repeat(21),
      points: 10,
      questionText: 'Some question?',
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('difficulty');
  });

  it('rejects questionText exceeding 2000 characters (blocks large script injection)', async () => {
    // A <script> tag repeated until > 2000 chars would be caught by this bound.
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
      questionText: '<script>alert(1)</script>'.repeat(100), // 2500 chars
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('questionText');
  });

  it('accepts questionText with HTML/script content within 2000 chars — sanitization responsibility is at render layer', async () => {
    // NOTE: The DTO does NOT strip HTML — it enforces length only.
    // Sanitization must happen at the admin dashboard / render layer when
    // displaying stored reports. This test documents that behavior.
    const xssPayload = '<script>alert(1)</script>';
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
      questionText: xssPayload,
    });
    // No validation error — render-layer sanitization is the contract.
    expect(errors).toHaveLength(0);
  });

  it('rejects imageUrl exceeding 2000 characters', async () => {
    const errors = await validateDto({
      questionId: 'q-001',
      category: 'HISTORY',
      difficulty: 'easy',
      points: 10,
      questionText: 'Some question?',
      imageUrl: 'https://cdn.example.com/' + 'x'.repeat(2000),
    });
    const fields = errors.map((e) => e.property);
    expect(fields).toContain('imageUrl');
  });
});

// ---------------------------------------------------------------------------
// IP-based rate limiting gap — documented TODO
// ---------------------------------------------------------------------------

describe('ReportsController — IP-based rate limiting (abuse-resistance)', () => {
  // Closed by wave3 #217 / post-245-followup #4. The anonymous POST /problem
  // endpoint now keys its rate-limit bucket off the client IP via
  // IpThrottlerGuard + @Throttle({ default: { limit: 5, ttl: 60_000 } }).
  // Detailed metadata + guard-wiring assertions live in the
  // "Throttle enforcement" and "IpThrottlerGuard wiring" describes above;
  // this block is retained as the canonical anchor for the abuse-resistance
  // requirement so future regressions are obvious in test output.

  it('has both IpThrottlerGuard and a per-IP @Throttle decorator wired on reportProblem', () => {
    const target = (ReportsController.prototype as unknown as Record<string, unknown>)[
      'reportProblem'
    ] as object;

    const guards = (Reflect.getMetadata('__guards__', target) as unknown[]) ?? [];
    expect(guards).toContain(IpThrottlerGuard);

    const keys = Reflect.getMetadataKeys(target) as string[];
    const throttleKey = keys.find(
      (k) => typeof k === 'string' && k.startsWith('THROTTLER:LIMIT'),
    );
    expect(throttleKey).toBeDefined();
  });
});
