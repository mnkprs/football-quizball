import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SupabaseService } from '../supabase/supabase.service';
import { PushService } from '../push/push.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

export interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  icon: string | null;
  route: string | null;
  metadata: Record<string, unknown>;
  read: boolean;
  created_at: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly pushService: PushService,
  ) {}

  async create(dto: CreateNotificationDto): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('notifications')
      .insert({
        user_id: dto.userId,
        type: dto.type,
        title: dto.title,
        body: dto.body,
        icon: dto.icon ?? null,
        route: dto.route ?? null,
        metadata: dto.metadata ?? {},
      });

    if (error) {
      this.logger.error(`Failed to create notification: ${error.message}`);
      // Don't dispatch push if the DB write itself failed — keeps the two
      // delivery layers in sync (in-app feed + push device).
      return;
    }

    // Skip push for events that fire while the user is actively in the app
    // (e.g., achievement unlocks mid-game, duel results on the result screen).
    // The in-app notification row above is still written so the bell badge
    // and notifications feed reflect the event.
    if (dto.skipPush) return;

    // Fire-and-forget push delivery. PushService is fail-open: if FCM isn't
    // configured (FIREBASE_SERVICE_ACCOUNT_JSON missing), this is a silent
    // no-op and the in-app notification still works.
    void this.pushService.sendPush(dto.userId, {
      title: dto.title,
      body: dto.body,
      route: dto.route,
      metadata: dto.metadata as
        | Record<string, string | number | boolean>
        | undefined,
    });
  }

  /**
   * Fan-out a single notification payload to every profile.
   *
   * Audience: every row in `profiles`. Used for product-wide announcements
   * (e.g. new daily news round) where every user should see the bell badge
   * + receive a system push.
   *
   * Strategy:
   *  - One bulk `select id` to enumerate the audience.
   *  - DB rows inserted in batches of 500 (one query per batch; sequential
   *    so a quota blip doesn't fan out into 50 parallel slow queries).
   *  - FCM pushes fanned out in chunks of 50 via `Promise.allSettled`
   *    so a few stale/invalid tokens don't stall the whole broadcast.
   *  - Per-batch errors are logged at warn level and the run continues —
   *    bell-badge rows that did make it through still light up for users.
   *
   * Returns counts so the caller can log/audit. Errors are intentionally
   * NOT thrown; the broadcast is best-effort and a partial fan-out is
   * acceptable.
   */
  async broadcastToAllUsers(payload: {
    type: string;
    title: string;
    body: string;
    icon?: string;
    route?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ usersTargeted: number; pushBatches: number }> {
    const { data: users, error } = await this.supabaseService.client
      .from('profiles')
      .select('id');

    if (error || !users) {
      this.logger.error(
        `[broadcastToAllUsers] failed to load profiles: ${error?.message ?? 'no data'}`,
      );
      return { usersTargeted: 0, pushBatches: 0 };
    }

    const userIds = (users as { id: string }[]).map((u) => u.id);
    return this.broadcastToUsers(userIds, payload);
  }

  /**
   * Fan-out a single notification payload to a SPECIFIC list of user ids.
   *
   * Same delivery guarantees as broadcastToAllUsers — a DB row per user so the
   * bell badge / in-app feed lights up even if FCM is degraded, plus a
   * best-effort chunked FCM push — but for a targeted audience (e.g. the
   * daily streak-reminder cron). Extracted so the all-users and targeted
   * paths share one batching/chunking implementation; broadcastToAllUsers
   * now just enumerates every profile and delegates here.
   *
   * Best-effort: partial fan-out is acceptable, errors are logged not thrown.
   */
  async broadcastToUsers(
    userIds: string[],
    payload: {
      type: string;
      title: string;
      body: string;
      icon?: string;
      route?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<{ usersTargeted: number; pushBatches: number }> {
    const userCount = userIds.length;

    if (userCount === 0) {
      this.logger.warn('[broadcastToUsers] no users to broadcast to');
      return { usersTargeted: 0, pushBatches: 0 };
    }

    // Bulk-insert DB rows so the bell badge / in-app feed updates even if
    // FCM later fails. Mirrors the daily-challenge fan-out pattern.
    const DB_BATCH = 500;
    const dbRows = userIds.map((uid) => ({
      user_id: uid,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      icon: payload.icon ?? null,
      route: payload.route ?? null,
      metadata: payload.metadata ?? {},
    }));

    for (let i = 0; i < dbRows.length; i += DB_BATCH) {
      const batch = dbRows.slice(i, i + DB_BATCH);
      const { error: insertError } = await this.supabaseService.client
        .from('notifications')
        .insert(batch);
      if (insertError) {
        this.logger.warn(
          `[broadcastToUsers] DB insert batch ${Math.floor(i / DB_BATCH) + 1} failed: ${insertError.message} — continuing`,
        );
      }
    }

    // Push fan-out in chunks. Promise.allSettled means one bad token per
    // chunk doesn't tank the rest of the chunk; an unexpected throw
    // (network blip on the whole Promise.allSettled call) is caught and
    // logged so subsequent chunks still fire.
    const PUSH_BATCH = 50;
    let pushBatches = 0;
    for (let i = 0; i < userIds.length; i += PUSH_BATCH) {
      const chunk = userIds.slice(i, i + PUSH_BATCH);
      pushBatches += 1;
      try {
        await Promise.allSettled(
          chunk.map((uid) =>
            this.pushService.sendPush(uid, {
              title: payload.title,
              body: payload.body,
              route: payload.route,
              metadata: payload.metadata as
                | Record<string, string | number | boolean>
                | undefined,
            }),
          ),
        );
      } catch (err) {
        this.logger.warn(
          `[broadcastToUsers] push batch ${pushBatches} unexpected error: ${(err as Error).message} — continuing`,
        );
      }
    }

    this.logger.log(
      `[broadcastToUsers] type=${payload.type} usersTargeted=${userCount} pushBatches=${pushBatches}`,
    );

    return { usersTargeted: userCount, pushBatches };
  }

  async getForUser(
    userId: string,
    limit = 50,
    offset = 0,
  ): Promise<NotificationRow[]> {
    const { data, error } = await this.supabaseService.client
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      this.logger.error(`Failed to fetch notifications: ${error.message}`);
      return [];
    }

    return (data ?? []) as NotificationRow[];
  }

  async markAsRead(userId: string, notificationId: string): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('notifications')
      .update({ read: true })
      .eq('id', notificationId)
      .eq('user_id', userId);

    if (error) {
      this.logger.error(
        `Failed to mark notification as read: ${error.message}`,
      );
    }
  }

  async markAllAsRead(userId: string): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('notifications')
      .update({ read: true })
      .eq('user_id', userId)
      .eq('read', false);

    if (error) {
      this.logger.error(`Failed to mark all as read: ${error.message}`);
    }
  }

  private static readonly CHALLENGE_TEMPLATES = [
    {
      title: 'Daily Challenge',
      body: 'Win 3 Solo games today',
      icon: '🎮',
      route: '/solo',
    },
    {
      title: 'Daily Challenge',
      body: 'Answer 10 questions correctly in Solo',
      icon: '🎮',
      route: '/solo',
    },
    {
      title: 'Daily Challenge',
      body: 'Play a Duel and win',
      icon: '⚔️',
      route: '/duel',
    },
    {
      title: 'Daily Challenge',
      body: 'Complete a Logo Quiz session',
      icon: '🏟️',
      route: '/logo-quiz',
    },
    {
      title: 'Daily Challenge',
      body: 'Reach a new ELO high in Solo',
      icon: '📈',
      route: '/solo',
    },
    {
      title: 'Daily Challenge',
      body: 'Play 3 different game modes today',
      icon: '🌟',
      route: '/',
    },
    {
      title: 'Daily Challenge',
      body: 'Win a Logo Duel',
      icon: '⚔️',
      route: '/duel?mode=logo',
    },
  ];

  @Cron('0 3 * * *') // 3am UTC daily — also handles retention cleanup
  async cleanupOldNotifications(): Promise<void> {
    try {
      // Same at-most-once-per-day claim as the two fan-out crons below —
      // @Cron fires in every worker/replica, and N concurrent DELETEs of the
      // same rows just contend for locks. Missing a day (claimer crashed) is
      // harmless: tomorrow's run deletes the same >30d backlog.
      const dayKey = new Date().toISOString().slice(0, 10);
      const claimed = await this.claimJobRun('notifications_cleanup', dayKey);
      if (!claimed) return;

      const { error } = await this.supabaseService.client
        .from('notifications')
        .delete()
        .lt('created_at', new Date(Date.now() - 30 * 86400000).toISOString());

      if (error) {
        this.logger.error(
          `[cleanup] Failed to delete old notifications: ${error.message}`,
        );
      } else {
        this.logger.log('[cleanup] Old notifications cleaned up');
      }
    } catch (err) {
      this.logger.error(
        `[cleanup] Unexpected error: ${(err as Error)?.message}`,
      );
    }
  }

  /**
   * Atomically claim a scheduled-job slot. Only the caller that inserts
   * the (jobKey, dayKey) row wins; all other concurrent callers (other
   * Railway replicas, retries after crashes) see a PK conflict and get
   * `false`. Fail-closed: returns `false` on any DB error so we never
   * double-fan-out on ambiguous state.
   */
  async claimJobRun(jobKey: string, dayKey: string): Promise<boolean> {
    const { error } = await this.supabaseService.client
      .from('scheduled_job_runs')
      .insert({ job_key: jobKey, day_key: dayKey });

    if (!error) return true;

    // 23505 = unique_violation → another replica already claimed today.
    if ((error as { code?: string }).code === '23505') return false;

    this.logger.error(
      `[claimJobRun] Unexpected error claiming ${jobKey}/${dayKey}: ${error.message}`,
    );
    return false;
  }

  @Cron('0 0 * * *') // midnight UTC daily
  async generateDailyChallenges(): Promise<void> {
    this.logger.log(
      '[generateDailyChallenges] Starting daily challenge generation',
    );

    try {
      const dayKey = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
      const dayOfYear = Math.floor(
        (Date.now() - new Date(new Date().getUTCFullYear(), 0, 0).getTime()) /
          86400000,
      );

      const claimed = await this.claimJobRun('daily_challenge', dayKey);
      if (!claimed) {
        this.logger.log(
          `[generateDailyChallenges] ${dayKey} already claimed by another replica, skipping`,
        );
        return;
      }

      // Get users active in the last 7 days (limit 5000 to avoid OOM)
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
      const { data: activeUsers, error } = await this.supabaseService.client
        .from('profiles')
        .select('id')
        .gte('last_active_date', sevenDaysAgo.split('T')[0])
        .limit(5000);

      if (error || !activeUsers) {
        this.logger.error(
          `[generateDailyChallenges] Failed to fetch active users: ${error?.message}`,
        );
        return;
      }

      const template =
        NotificationsService.CHALLENGE_TEMPLATES[
          dayOfYear % NotificationsService.CHALLENGE_TEMPLATES.length
        ];

      this.logger.log(
        `[generateDailyChallenges] Sending "${template.body}" to ${activeUsers.length} users`,
      );

      const rows = activeUsers.map((u: { id: string }) => ({
        user_id: u.id,
        type: 'challenge_system',
        title: template.title,
        body: template.body,
        icon: template.icon,
        route: template.route,
        metadata: { dayOfYear },
      }));

      // Insert in batches of 100
      for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100);
        const { error: insertError } = await this.supabaseService.client
          .from('notifications')
          .insert(batch);

        if (insertError) {
          this.logger.error(
            `[generateDailyChallenges] Batch insert failed: ${insertError.message}`,
          );
        }
      }

      this.logger.log(
        `[generateDailyChallenges] Done — ${activeUsers.length} notifications created`,
      );
    } catch (err) {
      this.logger.error(
        `[generateDailyChallenges] Unexpected error: ${(err as Error)?.message}`,
      );
    }
  }

  /**
   * Daily streak-reminder push. The login streak (profiles.current_daily_streak)
   * rolls over at UTC midnight — last_active_date is a UTC YYYY-MM-DD compared
   * against `new Date().toISOString().slice(0,10)` (see SupabaseService.updateDailyStreak).
   * We fire ~3h before that rollover (21:00 UTC) to nudge at-risk users to play
   * (any mode credits the streak + auto-claims the daily +10 Stepover Points).
   *
   * Targeting (the critical part): we push to users whose last_active_date is
   * EXACTLY yesterday AND who still hold a live streak (>= 1). We deliberately
   * do NOT target `last_active_date < today`: current_daily_streak is only
   * recomputed on the user's NEXT play, so someone who lapsed days ago still
   * carries a stale streak value — telling them "keep your N-day streak" would
   * be a lie (it's already dead and resets to 1 when they return). Only the
   * `= yesterday` cohort genuinely loses their streak at tonight's rollover.
   *
   * Copy is timezone-neutral on purpose: the deadline is UTC midnight, not the
   * user's local midnight, so "resets soon" is accurate everywhere whereas
   * "at midnight" would be wrong for anyone outside UTC.
   *
   * Multi-replica safe via claimJobRun (PK conflict → only one Railway replica
   * fans out). Best-effort: a fan-out failure is logged, never thrown.
   */
  @Cron('0 21 * * *') // 21:00 UTC — ~3h before the UTC-midnight streak rollover
  async sendStreakReminders(): Promise<void> {
    try {
      const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

      const claimed = await this.claimJobRun('streak_reminder', today);
      if (!claimed) {
        this.logger.log(
          `[sendStreakReminders] ${today} already claimed by another replica, skipping`,
        );
        return;
      }

      const yesterday = new Date(Date.now() - 86400000)
        .toISOString()
        .slice(0, 10);

      const { data: users, error } = await this.supabaseService.client
        .from('profiles')
        .select('id')
        .eq('last_active_date', yesterday)
        .gte('current_daily_streak', 1)
        .limit(5000);

      if (error) {
        this.logger.error(
          `[sendStreakReminders] failed to load at-risk users: ${error.message}`,
        );
        return;
      }

      const userIds = (users ?? []).map((u: { id: string }) => u.id);
      if (userIds.length === 0) {
        this.logger.log('[sendStreakReminders] no at-risk streaks today');
        return;
      }

      this.logger.log(
        `[sendStreakReminders] nudging ${userIds.length} at-risk streaks`,
      );

      await this.broadcastToUsers(userIds, {
        type: 'streak_reminder',
        title: 'Keep your streak alive 🔥',
        body: `Your daily streak resets soon — play today to keep it and earn ${POINTS_VALUES.DAILY_LOGIN} Stepover Points.`,
        icon: '🔥',
        route: '/today',
        metadata: { kind: 'streak_reminder' },
      });
    } catch (err) {
      this.logger.error(
        `[sendStreakReminders] unexpected error: ${(err as Error)?.message}`,
      );
    }
  }

  async getUnreadCount(userId: string): Promise<number> {
    const { count, error } = await this.supabaseService.client
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('read', false);

    if (error) {
      this.logger.error(`Failed to get unread count: ${error.message}`);
      return 0;
    }

    return count ?? 0;
  }
}
