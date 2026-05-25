/**
 * NotificationsController characterization tests.
 *
 * Endpoints:
 *   GET    /api/notifications              → getNotifications (AuthGuard)
 *   PATCH  /api/notifications/:id/read    → markAsRead (AuthGuard)
 *   PATCH  /api/notifications/read-all    → markAllAsRead (AuthGuard)
 *   GET    /api/notifications/unread-count → getUnreadCount (AuthGuard)
 *   POST   /api/notifications/challenge   → sendChallenge (AuthGuard)
 *
 * Key acceptance criteria (Wave 3 Step 5):
 *   1. AuthGuard presence on every endpoint (metadata reflection check).
 *   2. Delegation — controller calls the right service method.
 *   3. Response shape — { success: true } for mutation endpoints.
 *   4. Self-challenge guard — targetUserId === caller → { success: false }.
 *   5. Unknown target user → { success: false, error: 'User not found' }.
 *   6. limit/offset clamping — verifies the 1-100 clamp logic in getNotifications.
 *
 * Pattern follows game.controller.spec.ts:
 *   - @nestjs/testing TestingModule
 *   - AuthGuard overridden with permissive stub for delegation tests
 *   - Metadata reflection for guard-presence assertions
 */

import { Test, TestingModule } from '@nestjs/testing';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import type { NotificationRow } from './notifications.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeUser(id = 'user-abc'): AuthenticatedRequest['user'] {
  return { id, email: 'player@example.com' } as AuthenticatedRequest['user'];
}

function makeReq(userId = 'user-abc'): AuthenticatedRequest {
  return { user: makeUser(userId) } as AuthenticatedRequest;
}

const MOCK_NOTIF: NotificationRow = {
  id: 'notif-1',
  user_id: 'user-abc',
  type: 'challenge_received',
  title: 'Challenge!',
  body: 'Tap to accept.',
  icon: '⚔️',
  route: '/duel',
  metadata: {},
  read: false,
  created_at: '2026-05-20T00:00:00Z',
};

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

interface Bed {
  controller: NotificationsController;
  notifService: jest.Mocked<NotificationsService>;
  supabase: jest.Mocked<SupabaseService>;
}

async function buildController(): Promise<Bed> {
  const mockNotifService: Partial<jest.Mocked<NotificationsService>> = {
    getForUser: jest.fn(),
    markAsRead: jest.fn(),
    markAllAsRead: jest.fn(),
    getUnreadCount: jest.fn(),
    create: jest.fn(),
  };

  const mockSupabase: Partial<jest.Mocked<SupabaseService>> = {
    getProfile: jest.fn(),
  };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [NotificationsController],
    providers: [
      { provide: NotificationsService, useValue: mockNotifService },
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return {
    controller: module.get(NotificationsController),
    notifService: module.get(
      NotificationsService,
    ) as jest.Mocked<NotificationsService>,
    supabase: module.get(SupabaseService) as jest.Mocked<SupabaseService>,
  };
}

// ---------------------------------------------------------------------------
// getNotifications
// ---------------------------------------------------------------------------

describe('NotificationsController — getNotifications', () => {
  it('delegates to NotificationsService.getForUser with userId', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([MOCK_NOTIF]);

    const result = await controller.getNotifications(makeReq());

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 50, 0);
    expect(result).toEqual([MOCK_NOTIF]);
  });

  it('clamps limit to max 100', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '9999');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 100, 0);
  });

  it('clamps limit=0 to min 1 (treats 0 as valid input, not falsy)', async () => {
    // Bug #229 fix: parseInt('0') || 50 used to swallow 0 as falsy and return
    // 50. The corrected logic uses Number.isFinite so 0 is recognized as a
    // valid parsed value and clamped to the min boundary (1).
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '0');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 1, 0);
  });

  it('clamps negative limit to min 1', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '-5');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 1, 0);
  });

  it('clamps limit=200 to max 100', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '200');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 100, 0);
  });

  it('falls back to default limit=50 when limit is non-numeric (NaN)', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), 'abc');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 50, 0);
  });

  it('uses default limit=50 when limit param is missing', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), undefined);

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 50, 0);
  });

  it('uses default offset=0 when offset param is missing', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '10', undefined);

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 10, 0);
  });

  it('clamps negative offset to 0', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '10', '-5');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 10, 0);
  });

  it('passes through valid offset', async () => {
    const { controller, notifService } = await buildController();
    notifService.getForUser.mockResolvedValue([]);

    await controller.getNotifications(makeReq(), '10', '20');

    expect(notifService.getForUser).toHaveBeenCalledWith('user-abc', 10, 20);
  });
});

// ---------------------------------------------------------------------------
// markAsRead
// ---------------------------------------------------------------------------

describe('NotificationsController — markAsRead', () => {
  it('delegates to NotificationsService.markAsRead', async () => {
    const { controller, notifService } = await buildController();
    notifService.markAsRead.mockResolvedValue(undefined);

    const result = await controller.markAsRead('notif-1', makeReq());

    expect(notifService.markAsRead).toHaveBeenCalledWith('user-abc', 'notif-1');
    expect(result).toEqual({ success: true });
  });
});

// ---------------------------------------------------------------------------
// markAllAsRead
// ---------------------------------------------------------------------------

describe('NotificationsController — markAllAsRead', () => {
  it('delegates to NotificationsService.markAllAsRead', async () => {
    const { controller, notifService } = await buildController();
    notifService.markAllAsRead.mockResolvedValue(undefined);

    const result = await controller.markAllAsRead(makeReq());

    expect(notifService.markAllAsRead).toHaveBeenCalledWith('user-abc');
    expect(result).toEqual({ success: true });
  });
});

// ---------------------------------------------------------------------------
// getUnreadCount
// ---------------------------------------------------------------------------

describe('NotificationsController — getUnreadCount', () => {
  it('returns { count } from NotificationsService.getUnreadCount', async () => {
    const { controller, notifService } = await buildController();
    notifService.getUnreadCount.mockResolvedValue(7);

    const result = await controller.getUnreadCount(makeReq());

    expect(notifService.getUnreadCount).toHaveBeenCalledWith('user-abc');
    expect(result).toEqual({ count: 7 });
  });

  it('returns { count: 0 } when no unread notifications', async () => {
    const { controller, notifService } = await buildController();
    notifService.getUnreadCount.mockResolvedValue(0);

    const result = await controller.getUnreadCount(makeReq());

    expect(result).toEqual({ count: 0 });
  });
});

// ---------------------------------------------------------------------------
// sendChallenge
// ---------------------------------------------------------------------------

describe('NotificationsController — sendChallenge', () => {
  it('returns { success: false, error } when targeting yourself', async () => {
    const { controller } = await buildController();
    const req = makeReq('user-abc');

    const result = await controller.sendChallenge(req, {
      targetUserId: 'user-abc',
      gameType: 'standard',
    });

    expect(result).toEqual({
      success: false,
      error: 'Cannot challenge yourself',
    });
  });

  it('returns { success: false, error } when target user not found', async () => {
    const { controller, supabase } = await buildController();
    supabase.getProfile.mockResolvedValue(null);

    const result = await controller.sendChallenge(makeReq('challenger-1'), {
      targetUserId: 'unknown-user',
      gameType: 'standard',
    });

    expect(result).toEqual({ success: false, error: 'User not found' });
  });

  it('creates notification and returns { success: true } for valid challenge', async () => {
    const { controller, notifService, supabase } = await buildController();
    supabase.getProfile
      .mockResolvedValueOnce({
        username: 'TargetPlayer',
        id: 'target-1',
      } as any) // target lookup
      .mockResolvedValueOnce({
        username: 'Challenger',
        id: 'challenger-1',
      } as any); // challenger lookup
    notifService.create.mockResolvedValue(undefined);

    const result = await controller.sendChallenge(makeReq('challenger-1'), {
      targetUserId: 'target-1',
      gameType: 'standard',
    });

    expect(notifService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'target-1',
        type: 'challenge_received',
      }),
    );
    expect(result).toEqual({ success: true });
  });

  it('uses challenger name "Someone" when challenger profile not found', async () => {
    const { controller, notifService, supabase } = await buildController();
    supabase.getProfile
      .mockResolvedValueOnce({
        username: 'TargetPlayer',
        id: 'target-1',
      } as any) // target found
      .mockResolvedValueOnce(null); // challenger not found
    notifService.create.mockResolvedValue(undefined);

    await controller.sendChallenge(makeReq('challenger-1'), {
      targetUserId: 'target-1',
      gameType: 'standard',
    });

    expect(notifService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('Someone'),
      }),
    );
  });

  it('uses "Logo Duel" label and /duel?mode=logo route for logo gameType', async () => {
    const { controller, notifService, supabase } = await buildController();
    supabase.getProfile
      .mockResolvedValueOnce({ username: 'Target', id: 'target-1' } as any)
      .mockResolvedValueOnce({
        username: 'Challenger',
        id: 'challenger-1',
      } as any);
    notifService.create.mockResolvedValue(undefined);

    await controller.sendChallenge(makeReq('challenger-1'), {
      targetUserId: 'target-1',
      gameType: 'logo',
    });

    expect(notifService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining('Logo Duel'),
        route: '/duel?mode=logo',
      }),
    );
  });

  it('uses "Standard Duel" label and /duel route for standard gameType', async () => {
    const { controller, notifService, supabase } = await buildController();
    supabase.getProfile
      .mockResolvedValueOnce({ username: 'Target', id: 'target-1' } as any)
      .mockResolvedValueOnce({
        username: 'Challenger',
        id: 'challenger-1',
      } as any);
    notifService.create.mockResolvedValue(undefined);

    await controller.sendChallenge(makeReq('challenger-1'), {
      targetUserId: 'target-1',
      gameType: 'standard',
    });

    expect(notifService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining('Standard Duel'),
        route: '/duel',
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// AuthGuard enforcement — every endpoint must carry @UseGuards(AuthGuard)
// ---------------------------------------------------------------------------

describe('NotificationsController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: keyof NotificationsController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        NotificationsController.prototype[method] as object,
      ) as unknown[]) ?? []
    );
  }

  const guardedRoutes: Array<keyof NotificationsController> = [
    'getNotifications',
    'markAsRead',
    'markAllAsRead',
    'getUnreadCount',
    'sendChallenge',
  ];

  it.each(guardedRoutes)('%s carries @UseGuards(AuthGuard)', (method) => {
    expect(guardsFor(method)).toContain(AuthGuard);
  });
});
