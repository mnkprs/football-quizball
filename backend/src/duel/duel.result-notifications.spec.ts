import { Test, TestingModule } from '@nestjs/testing';
import { DuelService } from './duel.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { LogoQuizService } from '../logo-quiz/logo-quiz.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { RedisService } from '../redis/redis.service';
import { PowersService } from '../powers/powers.service';
import { FeatureFlagsService } from '../config/feature-flags.service';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { makeChainable } from '../../test/helpers/supabase-chain.mock';

/**
 * Focused tests for DuelService.sendDuelResultNotifications (private).
 *
 * The fan-out logic lives entirely in DuelService — it calls
 * notificationsService.create() once per player with per-player payloads.
 * These tests verify that BOTH players receive a notification and that the
 * payload fields (title, won/draw flags, myScore/theirScore, opponentName,
 * skipPush) are correct and oriented per player.
 *
 * Part of the gameplay surface split — see duel.create-game.spec.ts,
 * duel.join-by-code.spec.ts, duel.mark-ready.spec.ts,
 * duel.submit-answer.spec.ts, duel.timeout-question.spec.ts for other methods.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DuelResultRow {
  host_id: string;
  guest_id: string | null;
  game_type: string;
}

// ---------------------------------------------------------------------------
// Module setup
// ---------------------------------------------------------------------------

async function buildModule(supabase: any, notificationsCreate: jest.Mock) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: supabase },
      {
        provide: QuestionPoolService,
        useValue: {
          drawForDuel: jest.fn(),
          recordBoardHistory: jest.fn(),
          returnUnansweredToPool: jest.fn(),
        },
      },
      { provide: AnswerValidator, useValue: { validateAsync: jest.fn() } },
      {
        provide: LogoQuizService,
        useValue: {
          getFreePoolCutoff: jest.fn(),
          drawLogosForTeamMode: jest.fn(),
          fuzzyMatch: jest.fn(),
        },
      },
      { provide: AchievementsService, useValue: {} },
      {
        provide: NotificationsService,
        useValue: { create: notificationsCreate },
      },
      { provide: XpService, useValue: { awardForAnswer: jest.fn() } },
      {
        provide: RedisService,
        useValue: {
          acquireLock: jest.fn().mockResolvedValue(true),
          releaseLock: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: PowersService,
        useValue: {
          consumeForDuel: jest.fn().mockResolvedValue(2),
          refundCharge: jest.fn().mockResolvedValue(3),
          takeAnswerPowers: jest.fn().mockResolvedValue(null),
          markAnswerPower: jest.fn().mockResolvedValue(undefined),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: FeatureFlagsService,
        // Duel powers ship dark; specs that exercise them flip this.
        useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
      },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
      },
    ],
  }).compile();
  return module.get<DuelService>(DuelService);
}

function buildSupabase() {
  const defaultChain = makeChainable({ data: null, error: null });
  return {
    client: defaultChain,
    getProfile: jest
      .fn()
      .mockImplementation((userId: string) =>
        Promise.resolve(
          userId === 'host-user'
            ? { id: 'host-user', username: 'HostPlayer', elo: 1200 }
            : { id: 'guest-user', username: 'GuestPlayer', elo: 1100 },
        ),
      ),
    getSeenQuestionIds: jest.fn().mockResolvedValue([]),
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    consumeDuelTrial: jest.fn().mockResolvedValue(0),
    updateElo: jest.fn().mockResolvedValue(undefined),
    insertEloHistory: jest.fn().mockResolvedValue(undefined),
    recordDuelNoShow: jest.fn().mockResolvedValue(null),
    getDuelWinCount: jest.fn().mockResolvedValue(5),
  };
}

// ---------------------------------------------------------------------------
// sendDuelResultNotifications
// ---------------------------------------------------------------------------

describe('sendDuelResultNotifications', () => {
  let service: DuelService;
  let notificationsCreate: jest.Mock;
  let supabase: ReturnType<typeof buildSupabase>;

  const standardRow: DuelResultRow = {
    host_id: 'host-user',
    guest_id: 'guest-user',
    game_type: 'standard',
  };

  const logoRow: DuelResultRow = {
    host_id: 'host-user',
    guest_id: 'guest-user',
    game_type: 'logo',
  };

  beforeEach(async () => {
    notificationsCreate = jest.fn().mockResolvedValue(undefined);
    supabase = buildSupabase();
    service = await buildModule(supabase, notificationsCreate);
  });

  // ── Fan-out: both players always notified ──────────────────────────────────

  it('calls notificationsService.create exactly twice — once per player', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user', // host wins
    );

    expect(notificationsCreate).toHaveBeenCalledTimes(2);
  });

  it('notifies host (userId=host_id) and guest (userId=guest_id) in separate calls', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    const calledUserIds = notificationsCreate.mock.calls.map(
      ([dto]: [{ userId: string }]) => dto.userId,
    );
    expect(calledUserIds).toContain('host-user');
    expect(calledUserIds).toContain('guest-user');
  });

  it('returns early without calling create when guest_id is null (solo / abandoned)', async () => {
    const noGuestRow: DuelResultRow = {
      host_id: 'host-user',
      guest_id: null,
      game_type: 'standard',
    };

    await (service as any).sendDuelResultNotifications(
      noGuestRow,
      { host: 3, guest: 0 },
      'host-user',
    );

    expect(notificationsCreate).not.toHaveBeenCalled();
  });

  // ── Winner payload ─────────────────────────────────────────────────────────

  it('winner notification has won=true in metadata', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user', // host wins
    );

    const hostCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'host-user',
    )?.[0];
    expect(hostCall.metadata.won).toBe(true);
    expect(hostCall.metadata.draw).toBe(false);
  });

  it('loser notification has won=false in metadata', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user', // host wins → guest loses
    );

    const guestCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'guest-user',
    )?.[0];
    expect(guestCall.metadata.won).toBe(false);
    expect(guestCall.metadata.draw).toBe(false);
  });

  it('winner title contains "You beat" and opponent name', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    const hostCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'host-user',
    )?.[0];
    expect(hostCall.title).toContain('You beat');
    expect(hostCall.title).toContain('GuestPlayer');
  });

  it('loser title contains "You lost" and opponent name', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    const guestCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'guest-user',
    )?.[0];
    expect(guestCall.title).toContain('You lost');
    expect(guestCall.title).toContain('HostPlayer');
  });

  // ── Score orientation per player ──────────────────────────────────────────

  it('host notification: myScore=host score, theirScore=guest score', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 7, guest: 4 },
      'host-user',
    );

    const hostCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'host-user',
    )?.[0];
    expect(hostCall.metadata.myScore).toBe(7);
    expect(hostCall.metadata.theirScore).toBe(4);
  });

  it('guest notification: myScore=guest score, theirScore=host score', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 7, guest: 4 },
      'host-user',
    );

    const guestCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'guest-user',
    )?.[0];
    expect(guestCall.metadata.myScore).toBe(4);
    expect(guestCall.metadata.theirScore).toBe(7);
  });

  // ── Opponent name orientation ─────────────────────────────────────────────

  it('host opponentName is the guest username', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    const hostCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'host-user',
    )?.[0];
    expect(hostCall.metadata.opponentName).toBe('GuestPlayer');
  });

  it('guest opponentName is the host username', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    const guestCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'guest-user',
    )?.[0];
    expect(guestCall.metadata.opponentName).toBe('HostPlayer');
  });

  // ── Draw branch ───────────────────────────────────────────────────────────

  it('draw: both players get draw=true in metadata', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 4, guest: 4 },
      null, // null winnerId = draw
    );

    const calls = notificationsCreate.mock.calls.map(
      ([dto]: [any]) => dto.metadata,
    );
    for (const meta of calls) {
      expect(meta.draw).toBe(true);
      expect(meta.won).toBe(false);
    }
  });

  it('draw: both player titles start with "Draw"', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 4, guest: 4 },
      null,
    );

    const titles = notificationsCreate.mock.calls.map(
      ([dto]: [any]) => dto.title,
    );
    for (const title of titles) {
      expect(title).toMatch(/^Draw/);
    }
  });

  // ── Notification shape invariants ─────────────────────────────────────────

  it('all notifications have type="duel_result"', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    for (const [dto] of notificationsCreate.mock.calls) {
      expect(dto.type).toBe('duel_result');
    }
  });

  it('all notifications have skipPush=true (result screen is in-app only)', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    for (const [dto] of notificationsCreate.mock.calls) {
      expect(dto.skipPush).toBe(true);
    }
  });

  it('standard game_type uses route="/duel"', async () => {
    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    for (const [dto] of notificationsCreate.mock.calls) {
      expect(dto.route).toBe('/duel');
    }
  });

  it('logo game_type uses route="/duel?mode=logo"', async () => {
    await (service as any).sendDuelResultNotifications(
      logoRow,
      { host: 5, guest: 3 },
      'host-user',
    );

    for (const [dto] of notificationsCreate.mock.calls) {
      expect(dto.route).toBe('/duel?mode=logo');
    }
  });

  // ── Profile fallback when getProfile returns null ─────────────────────────

  it('falls back to "Player 1" / "Player 2" when profiles cannot be fetched', async () => {
    supabase.getProfile.mockResolvedValue(null);

    await (service as any).sendDuelResultNotifications(
      standardRow,
      { host: 3, guest: 1 },
      'host-user',
    );

    const hostCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'host-user',
    )?.[0];
    // Opponent (guest) fell back to 'Player 2'
    expect(hostCall.metadata.opponentName).toBe('Player 2');

    const guestCall = notificationsCreate.mock.calls.find(
      ([dto]: [{ userId: string }]) => dto.userId === 'guest-user',
    )?.[0];
    // Opponent (host) fell back to 'Player 1'
    expect(guestCall.metadata.opponentName).toBe('Player 1');
  });
});
