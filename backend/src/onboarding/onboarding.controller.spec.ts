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
