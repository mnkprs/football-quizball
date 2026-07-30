// jose is ESM-only and blows up Jest's CJS transform when pulled in via
// SubscriptionController → apple-jws-verifier; mock it like
// iap-validation.service.spec.ts does (we only inspect route metadata here).
jest.mock('jose', () => ({}));

import { AuthGuard } from './auth.guard';
import { UserIdMatchGuard } from './user-id-match.guard';
import { StreakController } from '../streak/streak.controller';
import { EventQuizController } from '../event-quiz/event-quiz.controller';
import { SubscriptionController } from '../subscription/subscription.controller';

/**
 * Monetization v2 Phase 2: the money-path endpoints must chain
 * AuthGuard → UserIdMatchGuard so a body user_id/userId (if ever added to a
 * DTO) can only be the authenticated caller. This spec pins the wiring —
 * the guard's own behavior is covered by user-id-match.guard.spec.ts.
 */
describe('UserIdMatchGuard application (money paths)', () => {
  const cases: Array<[string, object, string]> = [
    ['StreakController.claim', StreakController.prototype, 'claim'],
    ['EventQuizController.unlock', EventQuizController.prototype, 'unlock'],
    [
      'SubscriptionController.validateReceipt',
      SubscriptionController.prototype,
      'validateReceipt',
    ],
  ];

  it.each(cases)('%s chains AuthGuard then UserIdMatchGuard', (_name, proto, method) => {
    const handler = (proto as Record<string, unknown>)[method] as object;
    expect(handler).toBeDefined();
    const guards: unknown[] = Reflect.getMetadata('__guards__', handler) ?? [];
    const authIdx = guards.indexOf(AuthGuard);
    const matchIdx = guards.indexOf(UserIdMatchGuard);
    expect(authIdx).toBeGreaterThanOrEqual(0);
    expect(matchIdx).toBeGreaterThanOrEqual(0);
    // Ordering requirement from the guard's doc: always after AuthGuard.
    expect(matchIdx).toBeGreaterThan(authIdx);
  });
});
