import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventQuizService } from './event-quiz.service';
import { EVENT_QUIZZES } from './event-quiz.registry';

/**
 * unlockQuiz() maps the atomic spend_points_unlock_quiz RPC's JSONB result onto
 * HTTP semantics. These tests pin the security-relevant mapping: cost is taken
 * from the server registry (never the client), insufficient balance is a 409,
 * already-owned is an idempotent success (no error), and an unknown quiz 404s.
 */
describe('EventQuizService.unlockQuiz', () => {
  const USER = 'user-1';
  let rpc: jest.Mock;
  let service: EventQuizService;

  beforeEach(() => {
    rpc = jest.fn();
    const supabase = { client: { rpc } } as any;
    service = new EventQuizService(supabase);
  });

  it('reads the cost from the registry, not the caller', async () => {
    rpc.mockResolvedValue({
      data: { success: true, remaining_points: 0, points_spent: 50 },
      error: null,
    });
    await service.unlockQuiz(USER, 'ucl2026');
    expect(rpc).toHaveBeenCalledWith('spend_points_unlock_quiz', {
      p_user_id: USER,
      p_quiz_key: 'ucl2026',
      p_points_cost: EVENT_QUIZZES.ucl2026.pointsCost,
    });
  });

  it('returns the new balance on a first unlock', async () => {
    rpc.mockResolvedValue({
      data: { success: true, remaining_points: 12, points_spent: 50 },
      error: null,
    });
    const res = await service.unlockQuiz(USER, 'ucl2026');
    expect(res).toEqual({
      unlocked: true,
      already_unlocked: false,
      remaining_points: 12,
    });
  });

  it('is an idempotent no-op when already owned (no re-charge)', async () => {
    rpc.mockResolvedValue({
      data: { success: true, already_unlocked: true, remaining_points: 12 },
      error: null,
    });
    const res = await service.unlockQuiz(USER, 'ucl2026');
    expect(res).toEqual({
      unlocked: true,
      already_unlocked: true,
      remaining_points: 12,
    });
  });

  it('throws 409 Conflict on insufficient points', async () => {
    rpc.mockResolvedValue({
      data: {
        success: false,
        error: 'insufficient_points',
        available: 30,
        required: 50,
      },
      error: null,
    });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('throws 404 when the profile is missing', async () => {
    rpc.mockResolvedValue({
      data: { success: false, error: 'user_not_found' },
      error: null,
    });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws 404 for an unknown quiz key (never calls the RPC)', async () => {
    await expect(service.unlockQuiz(USER, 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it('throws 503 when the RPC itself errors', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(service.unlockQuiz(USER, 'ucl2026')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('event-quiz registry — unlock cost', () => {
  it('ucl2026 has a positive points cost (server-authoritative source of truth)', () => {
    expect(EVENT_QUIZZES.ucl2026.pointsCost).toBeGreaterThan(0);
  });
});
