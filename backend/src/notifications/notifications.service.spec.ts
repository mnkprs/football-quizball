import { NotificationsService, NotificationRow } from './notifications.service';
import { CreateNotificationDto } from './dto/create-notification.dto';

function buildChain(overrides: Record<string, jest.Mock> = {}) {
  const chain: Record<string, jest.Mock> = {
    insert: jest.fn(),
    select: jest.fn(),
    update: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    range: jest.fn(),
    ...overrides,
  };

  // Make all chain methods return `chain` so calls can be chained fluently,
  // except the terminal call which is set per-test.
  Object.keys(chain).forEach((key) => {
    chain[key].mockReturnValue(chain);
  });

  return chain;
}

function buildMockSupabase(chain: ReturnType<typeof buildChain>) {
  return {
    client: {
      from: jest.fn().mockReturnValue(chain),
    },
  };
}

const MOCK_NOTIFICATIONS: NotificationRow[] = [
  {
    id: 'notif-1',
    user_id: 'user-1',
    type: 'challenge_received',
    title: 'You were challenged!',
    body: 'Standard Duel — tap to accept',
    icon: '⚔️',
    route: '/duel',
    metadata: { challengerId: 'user-2' },
    read: false,
    created_at: '2026-04-11T10:00:00Z',
  },
];

describe('NotificationsService', () => {
  describe('create', () => {
    it('inserts notification row with correct shape', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      const dto: CreateNotificationDto = {
        userId: 'user-1',
        type: 'challenge_received',
        title: 'Title',
        body: 'Body',
        icon: '⚔️',
        route: '/duel',
        metadata: { key: 'value' },
      };

      await service.create(dto);

      expect(chain.insert).toHaveBeenCalledWith({
        user_id: 'user-1',
        type: 'challenge_received',
        title: 'Title',
        body: 'Body',
        icon: '⚔️',
        route: '/duel',
        metadata: { key: 'value' },
      });
    });

    it('defaults icon and route to null when not provided', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      await service.create({ userId: 'u1', type: 't', title: 'T', body: 'B' });

      expect(chain.insert).toHaveBeenCalledWith(
        expect.objectContaining({ icon: null, route: null, metadata: {} }),
      );
    });

    it('defaults metadata to empty object when not provided', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      await service.create({ userId: 'u1', type: 't', title: 'T', body: 'B' });

      expect(chain.insert).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: {} }),
      );
    });

    it('logs error when insert fails', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: { message: 'DB error' } });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      await service.create({ userId: 'u1', type: 't', title: 'T', body: 'B' });

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('DB error'));
    });

    it('dispatches push by default', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: null });
      const pushService = { sendPush: jest.fn() };
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        pushService as any,
      );

      await service.create({ userId: 'u1', type: 't', title: 'T', body: 'B' });

      expect(pushService.sendPush).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({ title: 'T', body: 'B' }),
      );
    });

    it('skips push delivery but still writes the row when skipPush=true', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: null });
      const pushService = { sendPush: jest.fn() };
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        pushService as any,
      );

      await service.create({
        userId: 'u1',
        type: 'achievement_unlocked',
        title: 'T',
        body: 'B',
        skipPush: true,
      });

      expect(chain.insert).toHaveBeenCalled();
      expect(pushService.sendPush).not.toHaveBeenCalled();
    });

    it('does not dispatch push when DB insert fails (even without skipPush)', async () => {
      const chain = buildChain();
      chain.insert.mockResolvedValueOnce({ error: { message: 'DB error' } });
      const pushService = { sendPush: jest.fn() };
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        pushService as any,
      );
      jest.spyOn((service as any).logger, 'error').mockImplementation(() => {});

      await service.create({ userId: 'u1', type: 't', title: 'T', body: 'B' });

      expect(pushService.sendPush).not.toHaveBeenCalled();
    });
  });

  describe('broadcastToAllUsers', () => {
    function buildBroadcastSupabase(
      opts: {
        users?: { id: string }[];
        profilesError?: { message: string } | null;
        insertError?: { message: string } | null;
      } = {},
    ) {
      const profilesChain = {
        select: jest.fn().mockResolvedValue({
          data: opts.users ?? [],
          error: opts.profilesError ?? null,
        }),
      };
      const notificationsChain = {
        insert: jest.fn().mockResolvedValue({
          error: opts.insertError ?? null,
        }),
      };
      return {
        client: {
          from: jest.fn().mockImplementation((table: string) => {
            if (table === 'profiles') return profilesChain;
            if (table === 'notifications') return notificationsChain;
            return { select: jest.fn(), insert: jest.fn() };
          }),
        },
        profilesChain,
        notificationsChain,
      };
    }

    const payload = {
      type: 'news_round',
      title: "Play today's news round",
      body: '10 new questions are waiting',
      icon: '📰',
      route: '/news',
      metadata: { roundId: 'r1', questionCount: 10 },
    };

    it('fans DB rows + push to every profile and returns counts', async () => {
      const mock = buildBroadcastSupabase({
        users: [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }],
      });
      const sendPush = jest.fn().mockResolvedValue(undefined);
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 3, pushBatches: 1 });
      expect(mock.notificationsChain.insert).toHaveBeenCalledTimes(1);
      expect(mock.notificationsChain.insert).toHaveBeenCalledWith([
        expect.objectContaining({
          user_id: 'u1',
          type: 'news_round',
          title: payload.title,
        }),
        expect.objectContaining({
          user_id: 'u2',
          type: 'news_round',
          title: payload.title,
        }),
        expect.objectContaining({
          user_id: 'u3',
          type: 'news_round',
          title: payload.title,
        }),
      ]);
      expect(sendPush).toHaveBeenCalledTimes(3);
      expect(sendPush).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({ title: payload.title }),
      );
      expect(sendPush).toHaveBeenCalledWith(
        'u2',
        expect.objectContaining({ title: payload.title }),
      );
      expect(sendPush).toHaveBeenCalledWith(
        'u3',
        expect.objectContaining({ title: payload.title }),
      );
    });

    it('chunks push fan-out into batches of 50', async () => {
      const users = Array.from({ length: 125 }, (_, i) => ({ id: `u${i}` }));
      const mock = buildBroadcastSupabase({ users });
      const sendPush = jest.fn().mockResolvedValue(undefined);
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 125, pushBatches: 3 });
      expect(sendPush).toHaveBeenCalledTimes(125);
    });

    it('returns zeros and logs warn when no users exist', async () => {
      const mock = buildBroadcastSupabase({ users: [] });
      const sendPush = jest.fn();
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );
      const warnSpy = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => {});

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 0, pushBatches: 0 });
      expect(mock.notificationsChain.insert).not.toHaveBeenCalled();
      expect(sendPush).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no users'));
    });

    it('returns zeros and logs error when profiles query fails', async () => {
      const mock = buildBroadcastSupabase({
        profilesError: { message: 'profiles down' },
      });
      const sendPush = jest.fn();
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );
      const errSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 0, pushBatches: 0 });
      expect(sendPush).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('profiles down'),
      );
    });

    it('continues fan-out when a push throws (Promise.allSettled tolerance)', async () => {
      const users = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
      const mock = buildBroadcastSupabase({ users });
      const sendPush = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('apns blip'))
        .mockResolvedValueOnce(undefined);
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 3, pushBatches: 1 });
      expect(sendPush).toHaveBeenCalledTimes(3);
    });

    it('continues fan-out when a DB insert batch errors', async () => {
      const mock = buildBroadcastSupabase({
        users: [{ id: 'u1' }, { id: 'u2' }],
        insertError: { message: 'unique constraint' },
      });
      const sendPush = jest.fn().mockResolvedValue(undefined);
      const service = new NotificationsService(
        mock as any,
        { sendPush } as any,
      );
      const warnSpy = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => {});

      const result = await service.broadcastToAllUsers(payload);

      expect(result).toEqual({ usersTargeted: 2, pushBatches: 1 });
      expect(sendPush).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('unique constraint'),
      );
    });
  });

  describe('getForUser', () => {
    it('returns notifications for a user', async () => {
      const chain = buildChain();
      chain.range.mockResolvedValueOnce({
        data: MOCK_NOTIFICATIONS,
        error: null,
      });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      const result = await service.getForUser('user-1');

      expect(result).toEqual(MOCK_NOTIFICATIONS);
      expect(chain.eq).toHaveBeenCalledWith('user_id', 'user-1');
      expect(chain.order).toHaveBeenCalledWith('created_at', {
        ascending: false,
      });
    });

    it('applies default limit=50 and offset=0 as range(0, 49)', async () => {
      const chain = buildChain();
      chain.range.mockResolvedValueOnce({ data: [], error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      await service.getForUser('user-1');

      expect(chain.range).toHaveBeenCalledWith(0, 49);
    });

    it('applies custom limit and offset', async () => {
      const chain = buildChain();
      chain.range.mockResolvedValueOnce({ data: [], error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      await service.getForUser('user-1', 10, 20);

      expect(chain.range).toHaveBeenCalledWith(20, 29);
    });

    it('returns empty array when data is null', async () => {
      const chain = buildChain();
      chain.range.mockResolvedValueOnce({ data: null, error: null });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );

      const result = await service.getForUser('user-1');

      expect(result).toEqual([]);
    });

    it('returns empty array and logs error on DB failure', async () => {
      const chain = buildChain();
      chain.range.mockResolvedValueOnce({
        data: null,
        error: { message: 'fetch error' },
      });
      const service = new NotificationsService(
        buildMockSupabase(chain) as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      const result = await service.getForUser('user-1');

      expect(result).toEqual([]);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('fetch error'),
      );
    });
  });

  describe('markAsRead', () => {
    it('updates read=true for the given notificationId and userId', async () => {
      const chain = buildChain();
      // eq is called twice (id + user_id), last eq resolves
      chain.eq.mockReturnValue(chain);
      chain.eq
        .mockReturnValueOnce(chain)
        .mockResolvedValueOnce({ error: null });

      // Simpler: make the second eq call resolve
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest.fn().mockResolvedValueOnce({ error: null }),
      });

      const updateChain = { eq: eqMock };
      const fromChain = { update: jest.fn().mockReturnValue(updateChain) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      await service.markAsRead('user-1', 'notif-1');

      expect(fromChain.update).toHaveBeenCalledWith({ read: true });
      expect(eqMock).toHaveBeenCalledWith('id', 'notif-1');
    });

    it('logs error when update fails', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest
          .fn()
          .mockResolvedValueOnce({ error: { message: 'update fail' } }),
      });

      const fromChain = { update: jest.fn().mockReturnValue({ eq: eqMock }) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      await service.markAsRead('user-1', 'notif-1');

      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('update fail'),
      );
    });
  });

  describe('markAllAsRead', () => {
    it('updates read=true for all unread notifications of user', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest.fn().mockResolvedValueOnce({ error: null }),
      });

      const fromChain = { update: jest.fn().mockReturnValue({ eq: eqMock }) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      await service.markAllAsRead('user-1');

      expect(fromChain.update).toHaveBeenCalledWith({ read: true });
      expect(eqMock).toHaveBeenCalledWith('user_id', 'user-1');
    });

    it('logs error when update fails', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest
          .fn()
          .mockResolvedValueOnce({ error: { message: 'bulk fail' } }),
      });

      const fromChain = { update: jest.fn().mockReturnValue({ eq: eqMock }) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      await service.markAllAsRead('user-1');

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('bulk fail'));
    });
  });

  describe('claimJobRun', () => {
    it('returns true when the insert succeeds (this replica won the claim)', async () => {
      const insertMock = jest.fn().mockResolvedValueOnce({ error: null });
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue({ insert: insertMock }) },
      };
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      const result = await service.claimJobRun('daily_challenge', '2026-04-14');

      expect(result).toBe(true);
      expect(insertMock).toHaveBeenCalledWith({
        job_key: 'daily_challenge',
        day_key: '2026-04-14',
      });
    });

    it('returns false on unique_violation (another replica already claimed)', async () => {
      const insertMock = jest.fn().mockResolvedValueOnce({
        error: { code: '23505', message: 'duplicate key' },
      });
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue({ insert: insertMock }) },
      };
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      const result = await service.claimJobRun('daily_challenge', '2026-04-14');

      expect(result).toBe(false);
    });

    it('fails closed (returns false) on unexpected DB error', async () => {
      const insertMock = jest.fn().mockResolvedValueOnce({
        error: { code: '08000', message: 'connection lost' },
      });
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue({ insert: insertMock }) },
      };
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      const result = await service.claimJobRun('daily_challenge', '2026-04-14');

      expect(result).toBe(false);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('connection lost'),
      );
    });

    it('simulates 3 concurrent replicas — only one wins', async () => {
      // First insert succeeds, subsequent two hit PK conflict.
      const insertMock = jest
        .fn()
        .mockResolvedValueOnce({ error: null })
        .mockResolvedValueOnce({ error: { code: '23505', message: 'dup' } })
        .mockResolvedValueOnce({ error: { code: '23505', message: 'dup' } });
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue({ insert: insertMock }) },
      };
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      const results = await Promise.all([
        service.claimJobRun('daily_challenge', '2026-04-14'),
        service.claimJobRun('daily_challenge', '2026-04-14'),
        service.claimJobRun('daily_challenge', '2026-04-14'),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });

  describe('broadcastToUsers', () => {
    it('writes a DB row + push for each id in the targeted list only', async () => {
      const notificationsChain = {
        insert: jest.fn().mockResolvedValue({ error: null }),
      };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(notificationsChain) },
      };
      const sendPush = jest.fn().mockResolvedValue(undefined);
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush } as any,
      );

      const result = await service.broadcastToUsers(['u1', 'u2'], {
        type: 'streak_reminder',
        title: 'Keep your streak alive 🔥',
        body: 'Your daily streak resets soon',
        icon: '🔥',
        route: '/today',
      });

      expect(result).toEqual({ usersTargeted: 2, pushBatches: 1 });
      expect(notificationsChain.insert).toHaveBeenCalledWith([
        expect.objectContaining({ user_id: 'u1', type: 'streak_reminder' }),
        expect.objectContaining({ user_id: 'u2', type: 'streak_reminder' }),
      ]);
      expect(sendPush).toHaveBeenCalledTimes(2);
    });

    it('returns zeros and skips writes for an empty id list', async () => {
      const mockSupabase = { client: { from: jest.fn() } };
      const sendPush = jest.fn();
      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush } as any,
      );
      jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});

      const result = await service.broadcastToUsers([], {
        type: 'streak_reminder',
        title: 'T',
        body: 'B',
      });

      expect(result).toEqual({ usersTargeted: 0, pushBatches: 0 });
      expect(mockSupabase.client.from).not.toHaveBeenCalled();
      expect(sendPush).not.toHaveBeenCalled();
    });
  });

  describe('sendStreakReminders', () => {
    // Builds a profiles query mock: from('profiles').select('id').eq().gte().limit()
    function buildProfilesSupabase(
      data: { id: string }[] | null,
      error: { message: string } | null = null,
    ) {
      const limit = jest.fn().mockResolvedValue({ data, error });
      const gte = jest.fn().mockReturnValue({ limit });
      const eq = jest.fn().mockReturnValue({ gte });
      const select = jest.fn().mockReturnValue({ eq });
      const from = jest.fn().mockReturnValue({ select });
      return { mock: { client: { from } }, select, eq, gte, limit, from };
    }

    function yesterdayUtc(): string {
      return new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    }

    it('claims the run, targets yesterday + live streak, and broadcasts a streak_reminder', async () => {
      const sb = buildProfilesSupabase([{ id: 'u1' }, { id: 'u2' }]);
      const service = new NotificationsService(
        sb.mock as any,
        { sendPush: jest.fn() } as any,
      );
      jest.spyOn(service, 'claimJobRun').mockResolvedValue(true);
      const broadcastSpy = jest
        .spyOn(service, 'broadcastToUsers')
        .mockResolvedValue({ usersTargeted: 2, pushBatches: 1 });

      await service.sendStreakReminders();

      // Correctness guard: must target last_active_date = yesterday (NOT < today),
      // because current_daily_streak is stale until the user next plays.
      expect(sb.eq).toHaveBeenCalledWith('last_active_date', yesterdayUtc());
      expect(sb.gte).toHaveBeenCalledWith('current_daily_streak', 1);
      expect(broadcastSpy).toHaveBeenCalledWith(
        ['u1', 'u2'],
        expect.objectContaining({ type: 'streak_reminder', route: '/today' }),
      );
    });

    it('skips entirely when another replica already claimed the run', async () => {
      const sb = buildProfilesSupabase([{ id: 'u1' }]);
      const service = new NotificationsService(
        sb.mock as any,
        { sendPush: jest.fn() } as any,
      );
      jest.spyOn(service, 'claimJobRun').mockResolvedValue(false);
      const broadcastSpy = jest.spyOn(service, 'broadcastToUsers');
      jest.spyOn((service as any).logger, 'log').mockImplementation(() => {});

      await service.sendStreakReminders();

      expect(broadcastSpy).not.toHaveBeenCalled();
      expect(sb.from).not.toHaveBeenCalled(); // never queried profiles
    });

    it('sends nothing when no streak is at risk', async () => {
      const sb = buildProfilesSupabase([]);
      const service = new NotificationsService(
        sb.mock as any,
        { sendPush: jest.fn() } as any,
      );
      jest.spyOn(service, 'claimJobRun').mockResolvedValue(true);
      const broadcastSpy = jest.spyOn(service, 'broadcastToUsers');
      const logSpy = jest
        .spyOn((service as any).logger, 'log')
        .mockImplementation(() => {});

      await service.sendStreakReminders();

      expect(broadcastSpy).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('no at-risk'),
      );
    });

    it('aborts without broadcasting when the profiles query fails', async () => {
      const sb = buildProfilesSupabase(null, { message: 'profiles down' });
      const service = new NotificationsService(
        sb.mock as any,
        { sendPush: jest.fn() } as any,
      );
      jest.spyOn(service, 'claimJobRun').mockResolvedValue(true);
      const broadcastSpy = jest.spyOn(service, 'broadcastToUsers');
      const errSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      await service.sendStreakReminders();

      expect(broadcastSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('profiles down'),
      );
    });
  });

  describe('getUnreadCount', () => {
    it('returns the unread count for a user', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest.fn().mockResolvedValueOnce({ count: 7, error: null }),
      });

      const fromChain = {
        select: jest.fn().mockReturnValue({ eq: eqMock }),
      };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      const result = await service.getUnreadCount('user-1');

      expect(result).toBe(7);
      expect(fromChain.select).toHaveBeenCalledWith('*', {
        count: 'exact',
        head: true,
      });
    });

    it('returns 0 when count is null', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest.fn().mockResolvedValueOnce({ count: null, error: null }),
      });

      const fromChain = { select: jest.fn().mockReturnValue({ eq: eqMock }) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );

      expect(await service.getUnreadCount('user-1')).toBe(0);
    });

    it('returns 0 and logs error on DB failure', async () => {
      const eqMock = jest.fn();
      eqMock.mockReturnValueOnce({
        eq: jest.fn().mockResolvedValueOnce({
          count: null,
          error: { message: 'count fail' },
        }),
      });

      const fromChain = { select: jest.fn().mockReturnValue({ eq: eqMock }) };
      const mockSupabase = {
        client: { from: jest.fn().mockReturnValue(fromChain) },
      };

      const service = new NotificationsService(
        mockSupabase as any,
        { sendPush: jest.fn() } as any,
      );
      const logSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => {});

      const result = await service.getUnreadCount('user-1');

      expect(result).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('count fail'),
      );
    });
  });
});
