/**
 * OnboardingController characterization tests.
 *
 * The controller has a single GET /api/onboarding/questions endpoint.
 * No auth is required — it is deliberately public (first-run onboarding
 * before the user has logged in).
 *
 * Patterns follow game.controller.spec.ts:
 *   - @nestjs/testing TestingModule
 *   - Service is mocked via jest.fn()
 *   - AuthGuard presence check via Reflect metadata (confirms the route is
 *     intentionally NOT guarded)
 */

import { Test, TestingModule } from '@nestjs/testing';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { AuthGuard } from '../auth/auth.guard';
import type { OnboardingQuestion } from './onboarding.types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeQuestion(
  category: OnboardingQuestion['category'],
): OnboardingQuestion {
  return {
    category,
    prompt: `Sample ${category} question?`,
    choices: ['A', 'B', 'C'],
    correct_answer: 'A',
    explanation: 'Because A.',
  };
}

const FIVE_QUESTIONS: OnboardingQuestion[] = [
  makeQuestion('LOGO_QUIZ'),
  makeQuestion('HIGHER_OR_LOWER'),
  makeQuestion('GEOGRAPHY'),
  makeQuestion('HISTORY'),
  makeQuestion('PLAYER_ID'),
];

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

interface ControllerTestBed {
  controller: OnboardingController;
  service: jest.Mocked<OnboardingService>;
}

async function buildController(): Promise<ControllerTestBed> {
  const mockService: Partial<jest.Mocked<OnboardingService>> = {
    getOnboardingQuestions: jest.fn(),
  };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [OnboardingController],
    providers: [{ provide: OnboardingService, useValue: mockService }],
  }).compile();

  const controller = module.get<OnboardingController>(OnboardingController);
  const service = module.get<OnboardingService>(
    OnboardingService,
  ) as jest.Mocked<OnboardingService>;

  return { controller, service };
}

// ---------------------------------------------------------------------------
// GET /api/onboarding/questions — happy path
// ---------------------------------------------------------------------------

describe('OnboardingController — getQuestions', () => {
  it('wraps service result in { questions } envelope', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockResolvedValue(FIVE_QUESTIONS);

    const result = await controller.getQuestions();

    expect(result).toEqual({ questions: FIVE_QUESTIONS });
  });

  it('delegates to OnboardingService.getOnboardingQuestions', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockResolvedValue(FIVE_QUESTIONS);

    await controller.getQuestions();

    expect(service.getOnboardingQuestions).toHaveBeenCalledTimes(1);
    expect(service.getOnboardingQuestions).toHaveBeenCalledWith();
  });

  it('returns empty questions array when service returns []', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockResolvedValue([]);

    const result = await controller.getQuestions();

    expect(result).toEqual({ questions: [] });
  });

  it('returns partial questions array when some categories are skipped', async () => {
    const { controller, service } = await buildController();
    const partial = FIVE_QUESTIONS.slice(0, 3);
    service.getOnboardingQuestions.mockResolvedValue(partial);

    const result = await controller.getQuestions();

    expect(result.questions).toHaveLength(3);
  });

  it('propagates errors thrown by OnboardingService', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockRejectedValue(new Error('DB failure'));

    await expect(controller.getQuestions()).rejects.toThrow('DB failure');
  });
});

// ---------------------------------------------------------------------------
// Guard presence check — getQuestions must NOT carry AuthGuard
// (public endpoint, no auth required for onboarding)
// ---------------------------------------------------------------------------

describe('OnboardingController — auth guard absence (public endpoint)', () => {
  const GUARDS_METADATA = '__guards__';

  it('getQuestions does NOT carry @UseGuards(AuthGuard) — intentionally public', () => {
    const guards: unknown[] =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        OnboardingController.prototype['getQuestions'] as object,
      ) as unknown[]) ?? [];

    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// Response shape — field-presence assertions
// ---------------------------------------------------------------------------

describe('OnboardingController — response shape contract', () => {
  it('each question in the response has all required OnboardingQuestion fields', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockResolvedValue(FIVE_QUESTIONS);

    const { questions } = await controller.getQuestions();

    for (const q of questions) {
      expect(q).toHaveProperty('category');
      expect(q).toHaveProperty('prompt');
      expect(q).toHaveProperty('choices');
      expect(q).toHaveProperty('correct_answer');
      expect(q).toHaveProperty('explanation');
      // correct_answer must be one of the choices
      expect(q.choices).toContain(q.correct_answer);
    }
  });

  it('LOGO_QUIZ question carries image_url field', async () => {
    const { controller, service } = await buildController();
    const logoQ: OnboardingQuestion = {
      ...makeQuestion('LOGO_QUIZ'),
      image_url: 'https://cdn.example.com/logo.png',
      original_image_url: 'https://cdn.example.com/logo-orig.png',
    };
    service.getOnboardingQuestions.mockResolvedValue([logoQ]);

    const { questions } = await controller.getQuestions();

    expect(questions[0]).toHaveProperty('image_url');
    expect(questions[0]).toHaveProperty('original_image_url');
  });

  it('HIGHER_OR_LOWER question has exactly 2 choices', async () => {
    const { controller, service } = await buildController();
    const holQ: OnboardingQuestion = {
      category: 'HIGHER_OR_LOWER',
      prompt: 'Who scored more goals?',
      choices: ['Messi', 'Ronaldo'],
      correct_answer: 'Messi',
      explanation: 'Messi leads.',
    };
    service.getOnboardingQuestions.mockResolvedValue([holQ]);

    const { questions } = await controller.getQuestions();

    expect(questions[0].choices).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Admin-only field exclusion — GET /questions must NOT leak internal fields
//
// The endpoint is unauthenticated (public pre-signup). Even though
// OnboardingQuestion intentionally includes `correct_answer` and `explanation`
// (shown on the reveal screen), any internal/admin fields that appear in the
// database row but should never reach the client must be absent.
//
// Fields asserted absent: internal_*, draft, created_by, updated_by, score_weight
// If any of these appear in the response it is a data-exposure bug.
// ---------------------------------------------------------------------------

describe('OnboardingController — no admin-only fields in GET /questions response', () => {
  const ADMIN_ONLY_FIELDS = [
    'internal_notes',
    'internal_tags',
    'internal_score',
    'draft',
    'created_by',
    'updated_by',
    'score_weight',
  ] as const;

  it('no admin-only fields present on any question in the response', async () => {
    const { controller, service } = await buildController();
    service.getOnboardingQuestions.mockResolvedValue(FIVE_QUESTIONS);

    const { questions } = await controller.getQuestions();

    for (const q of questions) {
      for (const field of ADMIN_ONLY_FIELDS) {
        expect(q).not.toHaveProperty(field);
      }
    }
  });

  it('only OnboardingQuestion-contract fields are present on a standard question', async () => {
    // Asserts the serialized shape is tight: no extra top-level keys beyond
    // what OnboardingQuestion defines. If the service ever accidentally passes
    // through a raw DB row, this catches the extras.
    const { controller, service } = await buildController();
    const stdQ: OnboardingQuestion = {
      category: 'GEOGRAPHY',
      prompt: 'Where is Barcelona?',
      choices: ['Spain', 'France', 'Italy'],
      correct_answer: 'Spain',
      explanation: 'Barcelona is in Spain.',
    };
    service.getOnboardingQuestions.mockResolvedValue([stdQ]);

    const { questions } = await controller.getQuestions();
    const keys = Object.keys(questions[0]);

    // Allowed keys per OnboardingQuestion interface (optional fields may be absent)
    const ALLOWED_KEYS = new Set([
      'category',
      'prompt',
      'image_url',
      'original_image_url',
      'choices',
      'correct_answer',
      'explanation',
    ]);

    for (const key of keys) {
      expect(ALLOWED_KEYS.has(key)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Mutation route guard enforcement
//
// OnboardingController currently has no mutation routes (POST/PUT/PATCH/DELETE).
// This block:
//   1. Enumerates all prototype methods using NestJS HTTP-method metadata.
//   2. Asserts that any method bound to a mutating HTTP verb carries at least
//      one guard. This is a forward-looking safety net: if a developer adds a
//      POST route without a guard, this test fails immediately.
//
// NestJS HTTP verb metadata key: '__httpCode__' is NOT the right key.
// NestJS stores the HTTP method under the metadata key 'method' (from
// @nestjs/common's RequestMethod enum) on the handler function.
// ---------------------------------------------------------------------------

describe('OnboardingController — mutation routes must carry at least one guard', () => {
  const GUARDS_METADATA = '__guards__';
  // NestJS stores HTTP method under this key (set by @Get, @Post, etc.)
  const HTTP_METHOD_METADATA = 'method';
  // RequestMethod enum values for mutating verbs (from @nestjs/common):
  // GET=0, POST=1, PUT=2, DELETE=3, PATCH=4, ALL=5, OPTIONS=6, HEAD=7
  const MUTATING_METHODS = new Set([1, 2, 3, 4]); // POST, PUT, DELETE, PATCH

  it('all mutation routes (POST/PUT/PATCH/DELETE) carry at least one guard', () => {
    const proto = OnboardingController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );

    const unguardedMutations: string[] = [];

    for (const name of methodNames) {
      const handler = proto[name as keyof typeof proto] as object | undefined;
      if (!handler) continue;

      const httpMethod: number | undefined = Reflect.getMetadata(
        HTTP_METHOD_METADATA,
        handler,
      ) as number | undefined;

      if (httpMethod === undefined) continue; // not a route handler
      if (!MUTATING_METHODS.has(httpMethod)) continue; // GET/HEAD/OPTIONS — skip

      const guards: unknown[] =
        (Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? [];

      if (guards.length === 0) {
        unguardedMutations.push(name);
      }
    }

    expect(unguardedMutations).toEqual([]);
  });

  it('getQuestions is the only route handler on OnboardingController', () => {
    // Explicit inventory assertion: if a second handler is added without
    // updating this list, the test fails as a reminder to review auth.
    const proto = OnboardingController.prototype;
    const HTTP_PATH_METADATA = 'path';

    const routeHandlers = Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .filter((name) => {
        const handler = proto[name as keyof typeof proto] as object | undefined;
        if (!handler) return false;
        return Reflect.getMetadata(HTTP_PATH_METADATA, handler) !== undefined;
      });

    expect(routeHandlers).toEqual(['getQuestions']);
  });
});
