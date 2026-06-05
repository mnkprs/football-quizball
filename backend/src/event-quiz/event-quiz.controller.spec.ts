import 'reflect-metadata';
import { AuthGuard } from '../auth/auth.guard';
import { EventQuizController } from './event-quiz.controller';

/**
 * EventQuizController — pins the security wiring the service spec can't see:
 * the value-spending POST :key/unlock stays AuthGuard-gated, the public GET feed
 * stays open, and both delegate cleanly (req.user.id + :key) to the service.
 */
function getMethodGuards(
  proto: object,
  methodName: string,
): unknown[] | undefined {
  const method = (proto as Record<string, unknown>)[methodName];
  return Reflect.getMetadata('__guards__', method) as unknown[] | undefined;
}

describe('EventQuizController — guard wiring', () => {
  it('applies AuthGuard to POST :key/unlock (a points-spending endpoint must stay gated)', () => {
    const guards = getMethodGuards(EventQuizController.prototype, 'unlock');
    expect(guards).toBeDefined();
    expect(guards).toContain(AuthGuard);
  });

  it('leaves GET :key public (read-only question feed, no guard)', () => {
    const guards = getMethodGuards(
      EventQuizController.prototype,
      'getQuestions',
    );
    expect((guards ?? []).includes(AuthGuard)).toBe(false);
  });
});

describe('EventQuizController — delegation', () => {
  it('unlock passes req.user.id and the route key to the service', async () => {
    const unlockQuiz = jest
      .fn()
      .mockResolvedValue({
        unlocked: true,
        already_unlocked: false,
        remaining_points: 0,
      });
    const controller = new EventQuizController({ unlockQuiz } as any);
    await controller.unlock('ucl2026', { user: { id: 'user-1' } } as any);
    expect(unlockQuiz).toHaveBeenCalledWith('user-1', 'ucl2026');
  });

  it('getQuestions passes the key to the service', async () => {
    const getQuestions = jest.fn().mockResolvedValue([]);
    const controller = new EventQuizController({ getQuestions } as any);
    await controller.getQuestions('ucl2026');
    expect(getQuestions).toHaveBeenCalledWith('ucl2026');
  });
});
