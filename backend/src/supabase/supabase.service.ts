import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { RedisService } from '../redis/redis.service';
import { createInstrumentedFetch } from '../common/observability/instrumented-fetch';
import type {
  Profile,
  ProStatus,
  SetProParams,
} from '../common/interfaces/profile.interface';
import { XP_VALUES } from '../xp/xp.constants';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';
import type {
  PointsMutationResult,
  PointsLedgerEntry,
} from '../common/interfaces/points.interface';
import type {
  SoloLeaderboardEntry,
  SoloLeaderboardEntryWithRank,
  SoloWeeklyLeaderboardEntry,
  SoloWeeklyLeaderboardEntryWithRank,
  LogoQuizLeaderboardEntry,
  LogoQuizLeaderboardEntryWithRank,
  LogoQuizHardcoreLeaderboardEntry,
  LogoQuizHardcoreLeaderboardEntryWithRank,
  DuelLeaderboardEntry,
  DuelLeaderboardEntryWithRank,
  MayhemLeaderboardEntry,
} from '../common/interfaces/leaderboard.interface';
import type {
  BlitzLeaderboardEntry,
  BlitzLeaderboardEntryWithRank,
} from '../common/interfaces/blitz.interface';
import type {
  EloHistoryEntry,
  CommitSoloAnswerParams,
} from '../common/interfaces/elo.interface';
import type {
  MatchResult,
  MatchHistoryEntry,
} from '../common/interfaces/match.interface';
import type { Achievement } from '../common/interfaces/achievement.interface';
import type {
  MayhemStats,
  UpsertMayhemStatsParams,
  BlitzStats,
} from '../common/interfaces/stats.interface';

const RANK_TTL = 60; // 60s — stale rank is fine
const LEADERBOARD_TTL = 60; // 60s — leaderboard refreshes every minute
// Stale-while-error tier: every successful board query is also written under a
// long-lived last-known-good key, so refresh failures and lost refresh races
// can serve yesterday's board instead of hammering the DB (PR #365 finding 2).
const LEADERBOARD_LKG_TTL = 24 * 60 * 60; // 24h
// Single-flight refresh lock: on a fresh-key miss only the lock winner runs
// the query; concurrent losers serve the last-known-good value.
const LEADERBOARD_REFRESH_LOCK_TTL = 10; // seconds
// Failure backoff: after a query error, misses within this window serve the
// last-known-good value (or rethrow the remembered failure) without touching
// the DB — a persistently failing query must not become a retry storm.
const LEADERBOARD_FAIL_TTL = 15; // seconds

@Injectable()
export class SupabaseService {
  readonly client: SupabaseClient;
  private readonly logger = new Logger(SupabaseService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
  ) {
    const url = this.configService.get<string>('SUPABASE_URL')!;
    const key = this.configService.get<string>('SUPABASE_SERVICE_ROLE_KEY')!;
    this.client = createClient(url, key, {
      auth: { persistSession: false },
      // W1.1 — every PostgREST/Storage round trip goes through the
      // instrumented fetch, so per-request call/byte/latency counters land
      // on the request context and /api/metrics.
      global: { fetch: createInstrumentedFetch() },
    });
  }

  /** Returns the service-role Supabase client. Bypasses RLS — use for trusted server-side operations. */
  getServiceClient(): SupabaseClient {
    return this.client;
  }

  async getProfile(userId: string): Promise<Profile | null> {
    const { data: profile } = await this.client
      .from('profiles')
      .select(
        'id, username, elo, logo_quiz_elo, logo_quiz_hardcore_elo, logo_quiz_games_played, logo_quiz_hardcore_games_played, games_played, questions_answered, correct_answers, country_code, max_correct_streak, logo_quiz_correct, duel_wins, logo_duel_wins, br_wins, last_active_date, current_daily_streak, total_questions_all_modes, modes_played, xp, level, logo_bonus_count, stepovr_points',
      )
      .eq('id', userId)
      .maybeSingle();
    if (profile) return profile as Profile;
    const { data: dummy } = await this.client
      .from('dummy_users')
      .select(
        'id, username, elo, games_played, questions_answered, correct_answers',
      )
      .eq('id', userId)
      .maybeSingle();
    if (!dummy) return null;
    const d = dummy as {
      id: string;
      username: string;
      elo: number;
      games_played: number;
      questions_answered: number;
      correct_answers: number;
    };
    return {
      ...d,
      logo_quiz_elo: 1000,
      logo_quiz_hardcore_elo: 1000,
      logo_quiz_games_played: 0,
      logo_quiz_hardcore_games_played: 0,
      country_code: null,
      max_correct_streak: 0,
      logo_quiz_correct: 0,
      duel_wins: 0,
      logo_duel_wins: 0,
      br_wins: 0,
      last_active_date: null,
      current_daily_streak: 0,
      total_questions_all_modes: 0,
      modes_played: [],
      xp: 0,
      level: 1,
      bio: null,
      logo_bonus_count: 0,
      stepovr_points: 0,
    };
  }

  /**
   * Returns the keys of every themed quiz this user has unlocked with Stepover
   * Points (e.g. ['ucl2026']). Folded into the solo-profile payload so the
   * frontend knows which quiz cards are owned. Best-effort: a read error yields
   * an empty list (treat as "nothing unlocked") rather than failing the profile.
   *
   * Refund-and-keep guard (migration 20260711000000, advisory §7): an unlock
   * marked `suspended` by refund_iap_consumption counts as owned only while
   * the Points balance is non-negative — the suspension lifts by itself the
   * moment the balance is restored, with no un-suspend write anywhere.
   */
  async getUnlockedQuizKeys(userId: string): Promise<string[]> {
    const { data, error } = await this.client
      .from('user_quiz_unlocks')
      .select('quiz_key, suspended')
      .eq('user_id', userId);
    if (error || !data) return [];
    const rows = data as Array<{
      quiz_key: string;
      suspended: boolean | null;
    }>;
    if (!rows.some((r) => r.suspended === true)) {
      return rows.map((r) => r.quiz_key);
    }
    const { data: profile, error: profileError } = await this.client
      .from('profiles')
      .select('stepovr_points')
      .eq('id', userId)
      .maybeSingle();
    // FAIL CLOSED: an unreadable balance must not unlock refund-frozen rows —
    // treat it as negative until the read succeeds.
    const negative =
      profileError || !profile
        ? true
        : ((profile as { stepovr_points?: number }).stepovr_points ?? 0) < 0;
    return rows
      .filter((r) => !(r.suspended === true && negative))
      .map((r) => r.quiz_key);
  }

  /**
   * Whether the user can claim their daily streak Stepover Points right now, and
   * whether they've already claimed today. Folded into the solo-profile payload
   * so the streak sheet renders the right CTA. Best-effort: a read error (e.g. the
   * migration hasn't run yet) degrades to "not claimable" rather than breaking the
   * profile — so this is deliberately NOT part of getProfile's core column list.
   */
  async getStreakClaimState(
    userId: string,
  ): Promise<{ claimable: boolean; claimed_today: boolean }> {
    const today = new Date().toISOString().slice(0, 10);
    const { data, error } = await this.client
      .from('profiles')
      .select('last_active_date, last_streak_claim_date')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return { claimable: false, claimed_today: false };
    const row = data as {
      last_active_date: string | null;
      last_streak_claim_date: string | null;
    };
    const playedToday = row.last_active_date === today;
    const claimedToday = row.last_streak_claim_date === today;
    return {
      claimable: playedToday && !claimedToday,
      claimed_today: claimedToday,
    };
  }

  /**
   * Atomically grant the daily streak reward (Stepover Points). The whole
   * play-today + once-per-day check-and-grant lives in claim_daily_streak_reward
   * (FOR UPDATE), so this just forwards and returns the RPC's JSONB verdict.
   */
  async claimDailyStreakReward(
    userId: string,
    points: number,
  ): Promise<{
    claimed: boolean;
    error?: string;
    points_awarded?: number;
    /** Pro's +50% credited as its own 'pro_bonus' row (0 for free users). */
    pro_bonus?: number;
    remaining_points?: number;
  }> {
    const { data, error } = await this.client.rpc('claim_daily_streak_reward', {
      p_user_id: userId,
      p_points: points,
    });
    if (error) {
      this.logger.warn(`[claimDailyStreakReward] RPC failed: ${error.message}`);
      return { claimed: false, error: 'rpc_failed' };
    }
    return (data ?? { claimed: false, error: 'unknown' }) as {
      claimed: boolean;
      error?: string;
      points_awarded?: number;
      pro_bonus?: number;
      remaining_points?: number;
    };
  }

  /**
   * Store-refund clawback of a Pro welcome grant (revoke_pro_welcome RPC):
   * revokes exactly the original 'pro_welcome:{user}:{tier}' delta as a
   * negative ledger row, idempotent per (user, tier). 'not_found' means the
   * user never received one (grandfathered Pro) — nothing moves. Driven by
   * store notifications / the voided-purchases poller only, never a client.
   */
  async revokeProWelcome(
    userId: string,
    tier: 'monthly' | 'yearly' | 'lifetime',
  ): Promise<{
    success: boolean;
    idempotent?: boolean;
    revoked?: number;
    remaining_points?: number;
    error?: string;
  }> {
    const { data, error } = await this.client.rpc('revoke_pro_welcome', {
      p_user_id: userId,
      p_tier: tier,
    });
    if (error) {
      this.logger.error(`revokeProWelcome RPC failed: ${error.message}`);
      return { success: false, error: 'rpc_failed' };
    }
    return (data ?? { success: false, error: 'unknown' }) as {
      success: boolean;
      idempotent?: boolean;
      revoked?: number;
      remaining_points?: number;
      error?: string;
    };
  }

  /**
   * Atomically credit Stepover Points through the points ledger (grant_points
   * RPC). Idempotent on `idempotencyKey`: a replayed key reports the original
   * grant and moves nothing. Value-minting → RPC is service_role-only.
   */
  async grantPoints(
    userId: string,
    amount: number,
    reason: string,
    idempotencyKey: string,
    refId?: string,
  ): Promise<PointsMutationResult> {
    const { data, error } = await this.client.rpc('grant_points', {
      p_user_id: userId,
      p_amount: amount,
      p_reason: reason,
      p_idempotency_key: idempotencyKey,
      p_ref_id: refId ?? null,
    });
    if (error) {
      this.logger.warn(`[grantPoints] RPC failed: ${error.message}`);
      return { success: false, error: 'rpc_failed' };
    }
    return (data ?? { success: false, error: 'unknown' }) as PointsMutationResult;
  }

  /**
   * Atomically debit Stepover Points through the points ledger (spend_points
   * RPC). Fails loud on insufficient balance (never clamps); idempotent on
   * `idempotencyKey` like grantPoints.
   */
  async spendPoints(
    userId: string,
    amount: number,
    reason: string,
    idempotencyKey: string,
    refId?: string,
  ): Promise<PointsMutationResult> {
    const { data, error } = await this.client.rpc('spend_points', {
      p_user_id: userId,
      p_amount: amount,
      p_reason: reason,
      p_idempotency_key: idempotencyKey,
      p_ref_id: refId ?? null,
    });
    if (error) {
      this.logger.warn(`[spendPoints] RPC failed: ${error.message}`);
      return { success: false, error: 'rpc_failed' };
    }
    return (data ?? { success: false, error: 'unknown' }) as PointsMutationResult;
  }

  /**
   * Credit a consumable Points pack exactly once per store transaction
   * (record_iap_consumption: unique txn row + ledger grant in one tx).
   * Throws on RPC error so validate-receipt can 5xx and the client retries
   * without finishing the store transaction (no lost credits).
   */
  async recordIapConsumption(
    userId: string,
    platform: 'ios' | 'android',
    transactionId: string,
    productId: string,
    points: number,
  ): Promise<{
    success: boolean;
    idempotent?: boolean;
    points_granted?: number;
    remaining_points?: number;
    error?: string;
  }> {
    const { data, error } = await this.client.rpc('record_iap_consumption', {
      p_user_id: userId,
      p_platform: platform,
      p_transaction_id: transactionId,
      p_product_id: productId,
      p_points: points,
    });
    if (error) {
      this.logger.error(`recordIapConsumption RPC failed: ${error.message}`);
      throw new Error(`record_iap_consumption failed: ${error.message}`);
    }
    return (data ?? { success: false, error: 'unknown' }) as {
      success: boolean;
      idempotent?: boolean;
      points_granted?: number;
      remaining_points?: number;
      error?: string;
    };
  }

  /**
   * Refund a consumable pack: marks the consumption refunded and writes the
   * negative ledger row (balance may go below zero — deliberate). Driven by
   * store notifications only; idempotent per transaction.
   */
  async refundIapConsumption(transactionId: string): Promise<{
    success: boolean;
    idempotent?: boolean;
    user_id?: string;
    error?: string;
  }> {
    const { data, error } = await this.client.rpc('refund_iap_consumption', {
      p_transaction_id: transactionId,
    });
    if (error) {
      this.logger.error(`refundIapConsumption RPC failed: ${error.message}`);
      return { success: false, error: 'rpc_failed' };
    }
    return (data ?? { success: false, error: 'unknown' }) as {
      success: boolean;
      idempotent?: boolean;
      user_id?: string;
      error?: string;
    };
  }

  /** A user's Points ledger, newest first (own history read for /api/points/ledger). */
  async getPointsLedger(
    userId: string,
    limit = 50,
  ): Promise<PointsLedgerEntry[]> {
    const { data, error } = await this.client
      .from('points_ledger')
      .select('id, delta, balance_after, reason, ref_id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 200));
    if (error) {
      this.logger.warn(`[getPointsLedger] query failed: ${error.message}`);
      return [];
    }
    return (data ?? []) as PointsLedgerEntry[];
  }

  /** Returns max ELO ever reached (current elo or peak from history).
   *  Pass `knownProfile` to skip the duplicate profiles fetch when the caller
   *  already has it (e.g. solo profile endpoint, leaderboard /me). */
  async getMaxElo(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<number | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;
    const { data } = await this.client
      .from('elo_history')
      .select('elo_after')
      .eq('user_id', userId)
      .order('elo_after', { ascending: false })
      .limit(1)
      .maybeSingle();
    const maxFromHistory = data?.elo_after ?? 0;
    return Math.max(profile.elo, maxFromHistory);
  }

  /** Returns 1-based rank by ELO (1 = highest). Cached 60s per user.
   *  Pass `knownElo` to skip the inner getProfile call. */
  async getSoloRank(userId: string, knownElo?: number): Promise<number | null> {
    const cacheKey = `rank:solo:${userId}`;
    const cached = await this.redisService.get<number>(cacheKey);
    if (cached !== undefined) return cached;

    let elo = knownElo;
    if (elo === undefined) {
      const profile = await this.getProfile(userId);
      if (!profile) return null;
      elo = profile.elo;
    }
    // Rank parity: count only consent-visible players (the board population)
    // and break ELO ties the same way the board does (id ASC).
    const { count } = await this.client
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .not('leaderboard_consent_at', 'is', null)
      .or(`elo.gt.${elo},and(elo.eq.${elo},id.lt.${userId})`);
    const rank = (count ?? 0) + 1;
    await this.redisService.set(cacheKey, rank, RANK_TTL);
    return rank;
  }

  /**
   * Returns 1-based rank by logo_quiz_elo (1 = highest). Cached 60s per user.
   * Returns null for players who have not played a logo quiz yet
   * (logo_quiz_games_played = 0) — they are excluded from the leaderboard.
   */
  async getLogoQuizRank(
    userId: string,
    known?: { logoQuizElo: number; logoQuizGamesPlayed: number },
  ): Promise<number | null> {
    const cacheKey = `rank:logo:${userId}`;
    const cached = await this.redisService.get<number>(cacheKey);
    if (cached !== undefined) return cached;

    let row: { logo_quiz_elo: number; logo_quiz_games_played: number } | null;
    if (known) {
      row = {
        logo_quiz_elo: known.logoQuizElo,
        logo_quiz_games_played: known.logoQuizGamesPlayed,
      };
    } else {
      const { data } = await this.client
        .from('profiles')
        .select('logo_quiz_elo, logo_quiz_games_played')
        .eq('id', userId)
        .maybeSingle();
      row = data as {
        logo_quiz_elo: number;
        logo_quiz_games_played: number;
      } | null;
    }
    if (!row || row.logo_quiz_games_played === 0) return null;

    // Rank parity: consent-visible population + board tie-break (id ASC).
    const { count } = await this.client
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .gt('logo_quiz_games_played', 0)
      .not('leaderboard_consent_at', 'is', null)
      .or(
        `logo_quiz_elo.gt.${row.logo_quiz_elo},and(logo_quiz_elo.eq.${row.logo_quiz_elo},id.lt.${userId})`,
      );
    const rank = (count ?? 0) + 1;
    await this.redisService.set(cacheKey, rank, RANK_TTL);
    return rank;
  }

  async updateElo(userId: string, newElo: number): Promise<void> {
    await this.client.from('profiles').update({ elo: newElo }).eq('id', userId);
    // Invalidate cached rank so next read is fresh
    await this.redisService.del(`rank:solo:${userId}`);
  }

  async insertEloHistory(entry: EloHistoryEntry): Promise<void> {
    await this.client.from('elo_history').insert(entry);
  }

  /**
   * Append a row to solo_session_summaries — the source of truth for the
   * Daily Records matview (records_current). Called on session end for the
   * solo and logo_solo modes. Skip when nothing was answered to avoid
   * polluting accuracy aggregates with zero-sample rows.
   */
  async insertSoloSessionSummary(entry: {
    user_id: string;
    mode: 'solo' | 'logo_solo';
    questions_answered: number;
    correct_count: number;
    max_streak: number;
    elo_delta: number;
  }): Promise<void> {
    if (entry.questions_answered <= 0) return;
    await this.client.from('solo_session_summaries').insert(entry);
  }

  /**
   * Shared cache wrapper for the public board getters — stale-while-error +
   * request coalescing (PR #365 finding 2, second half).
   *
   * Key scheme, derived from `boardKey` (e.g. `solo:${limit}`):
   *   leaderboard:<boardKey>          fresh tier   (LEADERBOARD_TTL, unchanged)
   *   leaderboard:lkg:<boardKey>      last-known-good tier (LEADERBOARD_LKG_TTL)
   *   leaderboard:refresh:<boardKey>  single-flight refresh lock
   *   leaderboard:fail:<boardKey>     failure-backoff marker (stores the message)
   *
   * Flow on a fresh-key miss:
   *   1. Failure marker present → serve LKG without touching the DB; with no
   *      LKG, rethrow the remembered failure (never cache an empty board).
   *   2. Otherwise race for the refresh lock. The winner queries and writes
   *      BOTH tiers; a loser serves LKG. A loser with no LKG (true cold
   *      start) falls through and queries anyway — correctness beats
   *      coalescing on a cold cache.
   *   3. A query error sets the failure marker (first writer logs — the NX
   *      write is the log dedupe) and rethrows. Nothing is cached as fresh:
   *      `data ?? []` would publish a bogus empty board for LEADERBOARD_TTL
   *      and hide the real cause (see the never-cache-an-error comments in
   *      each getter).
   */
  private async getCachedLeaderboard<T>(
    boardKey: string,
    query: () => Promise<T>,
  ): Promise<T> {
    const freshKey = `leaderboard:${boardKey}`;
    const lkgKey = `leaderboard:lkg:${boardKey}`;
    const lockKey = `leaderboard:refresh:${boardKey}`;
    const failKey = `leaderboard:fail:${boardKey}`;

    const cached = await this.redisService.get<T>(freshKey);
    if (cached) return cached;

    // Backoff window after a query failure: don't touch the DB at all.
    const rememberedFailure = await this.redisService.get<string>(failKey);
    if (rememberedFailure !== undefined) {
      const lkg = await this.redisService.get<T>(lkgKey);
      if (lkg) return lkg;
      throw new Error(rememberedFailure);
    }

    // Single-flight: only the lock winner refreshes; losers serve LKG.
    const lockToken = await this.redisService.acquireLockToken(
      lockKey,
      LEADERBOARD_REFRESH_LOCK_TTL,
    );
    if (lockToken === null) {
      const lkg = await this.redisService.get<T>(lkgKey);
      if (lkg) return lkg;
      // No LKG to serve — query anyway rather than fail a cold cache.
    }

    try {
      const result = await query();
      await this.redisService.set(freshKey, result, LEADERBOARD_TTL);
      await this.redisService.set(lkgKey, result, LEADERBOARD_LKG_TTL);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // First-writer-wins marker doubles as the log dedupe: exactly one
      // error-level log per failure occurrence, not one per blocked caller.
      const firstFailure = await this.redisService.setNX(
        failKey,
        message,
        LEADERBOARD_FAIL_TTL,
      );
      if (firstFailure) {
        this.logger.error(`leaderboard query failed (${freshKey}): ${message}`);
      }
      throw err;
    } finally {
      if (lockToken !== null) {
        await this.redisService.releaseLockToken(lockKey, lockToken);
      }
    }
  }

  async getLeaderboard(limit: number): Promise<SoloLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`solo:${limit}`, async () => {
      const cols =
        'id, username, elo, games_played, questions_answered, correct_answers';
      // Guideline 5.1.2: only profiles that explicitly consented are published.
      const { data, error } = await this.client
        .from('profiles')
        .select(cols)
        .not('leaderboard_consent_at', 'is', null)
        .order('elo', { ascending: false })
        .order('id', { ascending: true })
        .limit(limit);

      // Never swallow the error into an empty list: `data ?? []` would cache a
      // bogus empty leaderboard for LEADERBOARD_TTL and hide the real cause.
      // A missing `leaderboard_consent_at` column (migration 20260712000000 not
      // applied) makes PostgREST 400 here — that shipped to prod silently once.
      if (error) {
        throw new Error(`getLeaderboard failed: ${error.message}`);
      }

      return (data ?? []) as SoloLeaderboardEntry[];
    });
  }

  /** Returns current user's solo leaderboard entry with rank, for display below top 5.
   *  Pass `knownProfile` to skip the duplicate profile fetch. */
  async getLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<SoloLeaderboardEntryWithRank | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;
    const rank = await this.getSoloRank(userId, profile.elo);
    return { ...profile, rank: rank ?? 0 };
  }

  async getLogoQuizLeaderboard(
    limit: number,
  ): Promise<LogoQuizLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`logo-quiz:${limit}`, async () => {
      const cols = 'id, username, logo_quiz_elo, logo_quiz_games_played';
      // Guideline 5.1.2: only profiles that explicitly consented are published.
      const { data, error } = await this.client
        .from('profiles')
        .select(cols)
        .gt('logo_quiz_games_played', 0)
        .not('leaderboard_consent_at', 'is', null)
        .order('logo_quiz_elo', { ascending: false })
        .order('id', { ascending: true })
        .limit(limit);

      // See getLeaderboard — do not cache an error as an empty leaderboard.
      if (error) {
        throw new Error(`getLogoQuizLeaderboard failed: ${error.message}`);
      }

      return (data ?? []) as LogoQuizLeaderboardEntry[];
    });
  }

  async getLogoQuizLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<LogoQuizLeaderboardEntryWithRank | null> {
    let profile: LogoQuizLeaderboardEntry | null;
    if (knownProfile !== undefined) {
      profile = knownProfile
        ? {
            id: knownProfile.id,
            username: knownProfile.username,
            logo_quiz_elo: knownProfile.logo_quiz_elo,
            logo_quiz_games_played: knownProfile.logo_quiz_games_played,
          }
        : null;
    } else {
      const { data: p } = await this.client
        .from('profiles')
        .select('id, username, logo_quiz_elo, logo_quiz_games_played')
        .eq('id', userId)
        .maybeSingle();
      profile = p as LogoQuizLeaderboardEntry | null;
    }
    if (!profile) return null;
    if (profile.logo_quiz_games_played === 0) return null;

    const rank = await this.getLogoQuizRank(userId, {
      logoQuizElo: profile.logo_quiz_elo,
      logoQuizGamesPlayed: profile.logo_quiz_games_played,
    });
    return { ...profile, rank: rank ?? 0 };
  }

  async getLogoQuizHardcoreLeaderboard(
    limit: number,
  ): Promise<LogoQuizHardcoreLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`logo-quiz-hardcore:${limit}`, async () => {
      const cols =
        'id, username, logo_quiz_hardcore_elo, logo_quiz_hardcore_games_played';
      // Guideline 5.1.2: only profiles that explicitly consented are published.
      const { data, error } = await this.client
        .from('profiles')
        .select(cols)
        .gt('logo_quiz_hardcore_games_played', 0)
        .not('leaderboard_consent_at', 'is', null)
        .order('logo_quiz_hardcore_elo', { ascending: false })
        .order('id', { ascending: true })
        .limit(limit);

      // See getLeaderboard — do not cache an error as an empty leaderboard.
      if (error) {
        throw new Error(
          `getLogoQuizHardcoreLeaderboard failed: ${error.message}`,
        );
      }

      return (data ?? []) as LogoQuizHardcoreLeaderboardEntry[];
    });
  }

  async getLogoQuizHardcoreLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<LogoQuizHardcoreLeaderboardEntryWithRank | null> {
    let profile: LogoQuizHardcoreLeaderboardEntry | null;
    if (knownProfile !== undefined) {
      profile = knownProfile
        ? {
            id: knownProfile.id,
            username: knownProfile.username,
            logo_quiz_hardcore_elo: knownProfile.logo_quiz_hardcore_elo,
            logo_quiz_hardcore_games_played:
              knownProfile.logo_quiz_hardcore_games_played,
          }
        : null;
    } else {
      const { data: p } = await this.client
        .from('profiles')
        .select(
          'id, username, logo_quiz_hardcore_elo, logo_quiz_hardcore_games_played',
        )
        .eq('id', userId)
        .maybeSingle();
      profile = p as LogoQuizHardcoreLeaderboardEntry | null;
    }
    if (!profile) return null;
    if (profile.logo_quiz_hardcore_games_played === 0) return null;

    // Rank parity: consent-visible population + board tie-break (id ASC).
    const { count } = await this.client
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .gt('logo_quiz_hardcore_games_played', 0)
      .not('leaderboard_consent_at', 'is', null)
      .or(
        `logo_quiz_hardcore_elo.gt.${profile.logo_quiz_hardcore_elo},and(logo_quiz_hardcore_elo.eq.${profile.logo_quiz_hardcore_elo},id.lt.${userId})`,
      );

    return { ...profile, rank: (count ?? 0) + 1 };
  }

  async getEloHistory(userId: string, limit: number): Promise<any[]> {
    const { data } = await this.client
      .from('elo_history')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    return data ?? [];
  }

  async getSessionEloDelta(userId: string): Promise<number> {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const { data } = await this.client
      .from('elo_history')
      .select('elo_change')
      .eq('user_id', userId)
      .eq('mode', 'solo')
      .gte('created_at', today.toISOString());
    if (!data || data.length === 0) return 0;
    return data.reduce((sum, row) => sum + (row.elo_change ?? 0), 0);
  }

  async getCorrectStreak(userId: string): Promise<number> {
    const { data } = await this.client
      .from('elo_history')
      .select('correct, timed_out')
      .eq('user_id', userId)
      .eq('mode', 'solo')
      .order('created_at', { ascending: false })
      .limit(50);
    if (!data) return 0;
    let streak = 0;
    for (const row of data) {
      if (row.correct && !row.timed_out) {
        streak++;
      } else {
        break;
      }
    }
    return streak;
  }

  async countBlitzPool(): Promise<number> {
    const { count } = await this.client
      .from('question_pool')
      .select('*', { count: 'exact', head: true })
      .in('category', ['HISTORY', 'GEOGRAPHY', 'GOSSIP', 'PLAYER_ID'])
      .not('question->wrong_choices', 'is', null);
    return count ?? 0;
  }

  async countUserSeenBlitz(userId: string): Promise<number> {
    const { count } = await this.client
      .from('blitz_user_seen_questions')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);
    return count ?? 0;
  }

  /** Update profile max_blitz_score only if this session is a new high score.
   *  Uses a conditional UPDATE to avoid a read-before-write race condition. */
  async upsertMaxBlitzScore(
    userId: string,
    score: number,
    totalAnswered: number,
  ): Promise<void> {
    await this.client
      .from('profiles')
      .update({
        max_blitz_score: score,
        max_blitz_total_answered: totalAnswered,
      })
      .eq('id', userId)
      .or(`max_blitz_score.is.null,max_blitz_score.lt.${score}`);
  }

  async getBlitzLeaderboard(limit: number): Promise<BlitzLeaderboardEntry[]> {
    const { data } = await this.client.rpc('get_blitz_leaderboard', {
      p_limit: limit,
    });
    return data ?? [];
  }

  /** Returns current user's best blitz entry with rank, for display below top 5.
   *  Pass `knownProfile` to skip the duplicate profile fetch. */
  async getBlitzLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<BlitzLeaderboardEntryWithRank | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;
    const { data: p } = await this.client
      .from('profiles')
      .select('max_blitz_score, max_blitz_total_answered')
      .eq('id', userId)
      .maybeSingle();
    const row = p as {
      max_blitz_score?: number;
      max_blitz_total_answered?: number;
    } | null;
    const score = row?.max_blitz_score ?? 0;
    if (score === 0) return null;
    const { data: rank } = await this.client.rpc('get_blitz_rank', {
      p_user_id: userId,
    });
    return {
      user_id: userId,
      username: profile.username,
      score,
      total_answered: row?.max_blitz_total_answered ?? 0,
      rank: (rank as number) ?? 0,
    };
  }

  // --- Duel Leaderboard ---

  async getDuelLeaderboard(limit: number): Promise<DuelLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`duel:${limit}`, async () => {
      const { data, error } = await this.client.rpc('get_duel_leaderboard', {
        p_limit: limit,
      });
      // See getLeaderboard — do not cache an error as an empty leaderboard.
      // (Previously the RPC error was silently swallowed into `data ?? []`.)
      if (error) {
        throw new Error(`getDuelLeaderboard failed: ${error.message}`);
      }
      return (data ?? []) as DuelLeaderboardEntry[];
    });
  }

  async getDuelLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<DuelLeaderboardEntryWithRank | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;

    const { data: stats } = await this.client.rpc('get_duel_user_stats', {
      p_user_id: userId,
    });
    const row = (
      stats as Array<{
        wins: number;
        losses: number;
        games_played: number;
      }> | null
    )?.[0];
    // Null only when the user has literally never played a duel. A player with
    // 0 wins / 5 losses still returns their record — callers that want to
    // hide unranked users should check `rank === 0`, not short-circuit
    // here (which would hide losses on the profile Ratings card).
    if (!row || row.games_played === 0) return null;

    const { data: rank } = await this.client.rpc('get_duel_rank', {
      p_user_id: userId,
    });
    return {
      user_id: userId,
      username: profile.username,
      wins: row.wins,
      losses: row.losses,
      games_played: row.games_played,
      // Win%-ladder: the RPC returns NULL for ineligible players (fewer than
      // the minimum 3 games) — 0 is the "unranked" sentinel.
      rank: (rank as number | null) ?? 0,
    };
  }

  async getLogoDuelLeaderboard(limit: number): Promise<DuelLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`logo_duel:${limit}`, async () => {
      const { data, error } = await this.client.rpc(
        'get_logo_duel_leaderboard',
        { p_limit: limit },
      );
      // See getLeaderboard — do not cache an error as an empty leaderboard.
      // (Previously the RPC error was silently swallowed into `data ?? []`.)
      if (error) {
        throw new Error(`getLogoDuelLeaderboard failed: ${error.message}`);
      }
      return (data ?? []) as DuelLeaderboardEntry[];
    });
  }

  async getLogoDuelLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<DuelLeaderboardEntryWithRank | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;
    const { data: stats } = await this.client.rpc('get_logo_duel_user_stats', {
      p_user_id: userId,
    });
    const row = (
      stats as Array<{
        wins: number;
        losses: number;
        games_played: number;
      }> | null
    )?.[0];
    // See comment on getDuelLeaderboardEntryForUser — null only when never played.
    if (!row || row.games_played === 0) return null;
    const { data: rank } = await this.client.rpc('get_logo_duel_rank', {
      p_user_id: userId,
    });
    return {
      user_id: userId,
      username: profile.username,
      wins: row.wins,
      losses: row.losses,
      games_played: row.games_played,
      // Win%-ladder: NULL rank = ineligible (< 3 games); 0 = unranked sentinel.
      rank: (rank as number | null) ?? 0,
    };
  }

  async getBlitzStatsForUser(userId: string): Promise<BlitzStats | null> {
    const { data: p } = await this.client
      .from('profiles')
      .select('max_blitz_score')
      .eq('id', userId)
      .maybeSingle();
    const score =
      (p as { max_blitz_score?: number } | null)?.max_blitz_score ?? 0;
    if (score === 0) return null;
    const { data: rank } = await this.client.rpc('get_blitz_rank', {
      p_user_id: userId,
    });
    return {
      bestScore: score,
      totalGames: 0,
      rank: rank != null ? (rank as number) : null,
    };
  }

  /** Atomically increments games_played, questions_answered, correct_answers via DB function.
   *  Requires the Supabase SQL function:
   *    CREATE OR REPLACE FUNCTION increment_stats(p_user_id uuid, p_questions int, p_correct int)
   *    RETURNS void LANGUAGE sql AS $$
   *      UPDATE profiles SET
   *        games_played = games_played + 1,
   *        questions_answered = questions_answered + p_questions,
   *        correct_answers = correct_answers + p_correct
   *      WHERE id = p_user_id;
   *    $$;
   */
  async getProStatus(userId: string): Promise<ProStatus | null> {
    const { data } = await this.client
      .from('profiles')
      .select(
        'is_pro, trial_battle_royale_used, purchase_type, pro_lifetime_owned, subscription_expires_at, daily_duels_played, daily_duels_reset_at',
      )
      .eq('id', userId)
      .maybeSingle();
    return data ?? null;
  }

  async setProStatus(userId: string, params: SetProParams): Promise<void> {
    const update: Record<string, unknown> = { is_pro: params.isPro };

    // proSource may be null to explicitly clear purchase_type (admin revoke).
    // null !== undefined, so the assignment below writes SQL NULL as intended.
    if (params.proSource !== undefined) {
      update['purchase_type'] = params.proSource;
    }
    if (params.proExpiresAt !== undefined) {
      update['subscription_expires_at'] = params.proExpiresAt;
    }
    if (params.iapPlatform !== undefined) {
      update['iap_platform'] = params.iapPlatform;
    }
    if (params.iapOriginalTransactionId !== undefined) {
      update['iap_original_transaction_id'] = params.iapOriginalTransactionId;
    }

    // Lifetime-wins rule: if setting proLifetimeOwned to true, always set purchase_type to 'lifetime'
    if (params.proLifetimeOwned === true) {
      update['pro_lifetime_owned'] = true;
      update['purchase_type'] = 'lifetime';
      update['is_pro'] = true; // Lifetime always means pro
      update['pro_purchased_at'] = new Date().toISOString();
    } else if (params.proLifetimeOwned === false) {
      update['pro_lifetime_owned'] = false;
    }

    const { error } = await this.client
      .from('profiles')
      .update(update)
      .eq('id', userId);
    if (error) {
      // 23505 = unique_violation on uq_profiles_iap_original_transaction_id:
      // another profile already owns this store transaction. Callers map this
      // to TRANSACTION_ALREADY_CLAIMED — never grant on it.
      if (error.code === '23505') {
        throw Object.assign(
          new Error('IAP transaction already claimed by another profile'),
          { iapClaimConflict: true },
        );
      }
      // A silent failure here means "user paid, no entitlement" — throw so
      // the caller returns an error and the store retries the transaction.
      throw new Error(`setProStatus failed for ${userId}: ${error.message}`);
    }
  }

  /**
   * Atomically increments the daily duel counter (auto-resets at midnight UTC).
   * Returns the new count after increment.
   * @deprecated Trial economy now consumes on match-start (consume_duel_trial)
   *             rather than on queue-join. Kept for backwards compatibility.
   */
  async incrementDailyDuel(userId: string): Promise<number> {
    const { data, error } = await this.client.rpc('increment_daily_duel', {
      p_user_id: userId,
    });
    if (error) {
      this.logger.error(`incrementDailyDuel RPC failed: ${error.message}`);
      // Fallback: return a high number to be safe (deny rather than allow on error)
      return 999;
    }
    return data as number;
  }

  /**
   * Read-only quota probe. Returns remaining duels for today + the active
   * queue cooldown (NULL if not blocked). Auto-resets the daily counter when
   * the stored reset date is stale.
   */
  async checkDuelQuota(
    userId: string,
  ): Promise<{ remaining: number; blockedUntil: string | null }> {
    const { data, error } = await this.client.rpc('check_duel_quota', {
      p_user_id: userId,
    });
    if (error) {
      this.logger.error(`checkDuelQuota RPC failed: ${error.message}`);
      // Fail closed: report no remaining quota so the guard denies entry.
      return { remaining: 0, blockedUntil: null };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      remaining: (row?.remaining as number | undefined) ?? 0,
      blockedUntil: (row?.blocked_until as string | null | undefined) ?? null,
    };
  }

  /**
   * Authoritative consume — called when a duel transitions to 'active'. Also
   * resets consecutive_no_show_duels (the user showed up). Returns -1 if the
   * user was already at their daily limit (fire-and-forget caller logs it).
   */
  async consumeDuelTrial(userId: string): Promise<number> {
    const { data, error } = await this.client.rpc('consume_duel_trial', {
      p_user_id: userId,
    });
    if (error) {
      this.logger.error(`consumeDuelTrial RPC failed: ${error.message}`);
      return -1;
    }
    return data as number;
  }

  /**
   * Apply a rewarded-ad duel bonus (+1 for today) keyed by the AdMob
   * transaction_id for idempotency. Returns true when a credit was applied,
   * false when this transaction was already processed (duplicate SSV callback).
   * Throws on RPC error so the caller can return non-2xx and let AdMob retry a
   * transient failure. Invoked ONLY from the signature-verified SSV callback —
   * there is deliberately no client-facing path to this grant.
   */
  async grantDuelBonusFromAd(
    userId: string,
    transactionId: string,
  ): Promise<boolean> {
    const { data, error } = await this.client.rpc('grant_duel_bonus_from_ad', {
      p_user_id: userId,
      p_transaction_id: transactionId,
    });
    if (error) {
      this.logger.error(`grantDuelBonusFromAd RPC failed: ${error.message}`);
      throw new Error(`grant_duel_bonus_from_ad failed: ${error.message}`);
    }
    return data === true;
  }

  /**
   * Credit the rewarded-ad Points faucet (+AD_REWARD via the ledger), deduped
   * on the AdMob transaction_id and capped at AD_REWARD_DAILY_CAP/day inside
   * grant_points_from_ad. Throws on RPC error (→ SSV 500 → AdMob retries);
   * duplicates and cap hits come back as non-granted verdicts, not errors.
   * Invoked ONLY from the signature-verified SSV callback.
   */
  async grantPointsFromAd(
    userId: string,
    transactionId: string,
  ): Promise<{
    granted: boolean;
    duplicate?: boolean;
    cap_reached?: boolean;
    amount?: number;
    /** Pro's +50% credited as its own 'pro_bonus' row (0 for free users). */
    pro_bonus?: number;
    remaining_points?: number;
    error?: string;
  }> {
    const { data, error } = await this.client.rpc('grant_points_from_ad', {
      p_user_id: userId,
      p_transaction_id: transactionId,
      p_amount: POINTS_VALUES.AD_REWARD,
      p_daily_cap: POINTS_VALUES.AD_REWARD_DAILY_CAP,
    });
    if (error) {
      this.logger.error(`grantPointsFromAd RPC failed: ${error.message}`);
      throw new Error(`grant_points_from_ad failed: ${error.message}`);
    }
    return (data ?? { granted: false, error: 'unknown' }) as {
      granted: boolean;
      duplicate?: boolean;
      cap_reached?: boolean;
      amount?: number;
      pro_bonus?: number;
      remaining_points?: number;
      error?: string;
    };
  }

  /**
   * Record a reservation no-show. Returns the blocked-until timestamp when
   * the third strike trips the 24h cooldown, NULL otherwise.
   */
  async recordDuelNoShow(userId: string): Promise<string | null> {
    const { data, error } = await this.client.rpc('record_duel_no_show', {
      p_user_id: userId,
    });
    if (error) {
      this.logger.error(`recordDuelNoShow RPC failed: ${error.message}`);
      return null;
    }
    return (data as string | null) ?? null;
  }

  /**
   * Returns the active duel-queue cooldown timestamp (NULL if not blocked or
   * already elapsed). Surfaced via /api/subscription/status so the Find Duel
   * button can render its retry-in countdown.
   */
  async getDuelQueueBlockedUntil(userId: string): Promise<string | null> {
    const { data } = await this.client
      .from('profiles')
      .select('duel_queue_blocked_until')
      .eq('id', userId)
      .maybeSingle();
    const value = (data?.duel_queue_blocked_until as string | null) ?? null;
    if (!value) return null;
    return new Date(value).getTime() > Date.now() ? value : null;
  }

  /**
   * Returns how many daily duels the user has remaining (out of 3).
   * Auto-resets if the stored reset date is before today.
   */
  async getDailyDuelsRemaining(userId: string): Promise<number> {
    const { data } = await this.client
      .from('profiles')
      .select(
        'daily_duels_played, daily_duels_reset_at, is_pro, daily_duel_bonus',
      )
      .eq('id', userId)
      .maybeSingle();

    if (!data) return 1;
    if (data.is_pro) return -1; // -1 signals unlimited for pro users

    const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    const resetAt = data.daily_duels_reset_at as string | null;

    // New day → base quota restored and the ad bonus reset (bonus is today-only).
    if (!resetAt || resetAt < today) return 1;

    // Effective cap = 1 base + today's rewarded-ad bonus.
    const bonus = (data.daily_duel_bonus as number | null) ?? 0;
    return Math.max(0, 1 + bonus - (data.daily_duels_played ?? 0));
  }

  async incrementBattleRoyaleTrial(userId: string): Promise<void> {
    await this.client.rpc('increment_trial_battle_royale', {
      p_user_id: userId,
    });
  }

  // incrementTrialGames removed — Solo is now free
  // incrementDuelTrial removed — replaced by daily rate limit (incrementDailyDuel)

  async incrementGamesPlayed(
    userId: string,
    questionsAnswered: number,
    correctAnswers: number,
  ): Promise<void> {
    const { error } = await this.client.rpc('increment_stats', {
      p_user_id: userId,
      p_questions: questionsAnswered,
      p_correct: correctAnswers,
    });
    if (error) {
      // Fallback to read-modify-write if RPC not yet created
      const { data: profile } = await this.client
        .from('profiles')
        .select('games_played, questions_answered, correct_answers')
        .eq('id', userId)
        .single();
      if (!profile) return;
      await this.client
        .from('profiles')
        .update({
          games_played: profile.games_played + 1,
          questions_answered: profile.questions_answered + questionsAnswered,
          correct_answers: profile.correct_answers + correctAnswers,
        })
        .eq('id', userId);
    }
  }

  /**
   * Increment only questions_answered and correct_answers on the profile (no games_played bump).
   * Used by modes that track questions individually (logo quiz, duel, battle royale, etc.).
   */
  async incrementQuestionStats(
    userId: string,
    correctAnswers: number,
    questionsAnswered = 1,
  ): Promise<void> {
    const { error } = await this.client.rpc('increment_question_stats', {
      p_user_id: userId,
      p_questions: questionsAnswered,
      p_correct: correctAnswers,
    });
    if (error) {
      const { data: profile } = await this.client
        .from('profiles')
        .select('questions_answered, correct_answers')
        .eq('id', userId)
        .single();
      if (!profile) return;
      await this.client
        .from('profiles')
        .update({
          questions_answered: profile.questions_answered + questionsAnswered,
          correct_answers: profile.correct_answers + correctAnswers,
        })
        .eq('id', userId);
    }
  }

  /**
   * Fire-and-forget per-answer outcome recorder. Bumps
   * times_correct/times_timed_out/times_wrong/total_response_ms on question_pool.
   * Never throws — failure is logged so the caller's gameplay flow is unaffected.
   *
   * `questionId` must be the question_pool row id (the uuid returned by every
   * draw RPC as `id`), not the inner jsonb `question.id` (which differs for
   * LOGO_QUIZ rows).
   */
  async recordAnswerOutcome(
    questionId: string | null | undefined,
    correct: boolean,
    timedOut = false,
    responseMs: number | null = null,
  ): Promise<void> {
    if (!questionId) return;
    const { error } = await this.client.rpc('record_answer_outcome', {
      p_question_id: questionId,
      p_correct: correct,
      p_timed_out: timedOut,
      p_response_ms: responseMs,
    });
    if (error) {
      this.logger.warn(
        `[recordAnswerOutcome] ${questionId} failed: ${error.message}`,
      );
    }
  }

  /**
   * Fire-and-forget question-side ELO write-back. Invokes the atomic
   * `update_question_elo` RPC (SELECT FOR UPDATE; symmetric, question-side K
   * decay; no timeout penalty on the question side). Never throws — a failure is
   * logged at debug level so the caller's gameplay flow is unaffected.
   *
   * `engagedTimeout` marks a timeout where an answer WAS submitted, just past
   * the deadline (solo only) — the RPC scores it as a weighted question win
   * (0.5) instead of discarding it; AFK/no-answer timeouts stay excluded by
   * the RPC's guard. Duel never passes it: a duel timeout means neither
   * player answered and is excluded upstream.
   *
   * Gated upstream by the ENABLE_QUESTION_ELO_LOOP env flag; only solo + duel
   * write back. `questionId` must be the question_pool row id.
   */
  async updateQuestionElo(
    questionId: string,
    playerElo: number,
    correct: boolean,
    timedOut: boolean,
    engagedTimeout = false,
  ): Promise<void> {
    try {
      const { error } = await this.client.rpc('update_question_elo', {
        p_question_id: questionId,
        p_player_elo: Math.round(playerElo),
        p_correct: correct,
        p_timed_out: timedOut,
        p_engaged_timeout: engagedTimeout,
      });
      if (error) this.logger.debug(`[updateQuestionElo] ${error.message}`);
    } catch {
      // fire-and-forget
    }
  }

  // --- Mayhem Mode Stats ---

  async getMayhemStats(userId: string): Promise<MayhemStats | null> {
    const { data } = await this.client
      .from('user_mode_stats')
      .select(
        'current_elo, max_elo, best_session_score, games_played, questions_answered, correct_answers',
      )
      .eq('user_id', userId)
      .eq('mode', 'mayhem')
      .maybeSingle();
    return data ?? null;
  }

  async upsertMayhemStats(
    userId: string,
    stats: UpsertMayhemStatsParams,
  ): Promise<void> {
    // Read current stats first to compute cumulative values
    const current = await this.getMayhemStats(userId);
    const newRow = {
      user_id: userId,
      mode: 'mayhem',
      current_elo: stats.current_elo,
      max_elo: Math.max(stats.max_elo, current?.max_elo ?? 0),
      best_session_score: Math.max(
        stats.best_session_score,
        current?.best_session_score ?? 0,
      ),
      games_played: (current?.games_played ?? 0) + stats.games_played_increment,
      questions_answered:
        (current?.questions_answered ?? 0) + stats.questions_increment,
      correct_answers:
        (current?.correct_answers ?? 0) + stats.correct_increment,
      updated_at: new Date().toISOString(),
    };
    await this.client
      .from('user_mode_stats')
      .upsert(newRow, { onConflict: 'user_id,mode' });
  }

  async getMayhemLeaderboard(limit: number): Promise<MayhemLeaderboardEntry[]> {
    const { data } = await this.client.rpc('get_mayhem_leaderboard', {
      p_limit: limit,
    });
    return data ?? [];
  }

  async getMayhemRank(userId: string): Promise<number> {
    const { data } = await this.client.rpc('get_mayhem_rank', {
      p_user_id: userId,
    });
    return (data as number) ?? 1;
  }

  // --- Achievements ---

  async getAchievements(userId: string): Promise<Achievement[]> {
    const [allRes, earnedRes] = await Promise.all([
      this.client
        .from('achievements')
        .select('id, name, description, icon, category, condition_value'),
      this.client
        .from('user_achievements')
        .select('achievement_id, earned_at')
        .eq('user_id', userId),
    ]);
    const earned = new Map(
      (earnedRes.data ?? []).map(
        (e: { achievement_id: string; earned_at: string }) => [
          e.achievement_id,
          e.earned_at,
        ],
      ),
    );
    return (allRes.data ?? []).map(
      (a: {
        id: string;
        name: string;
        description: string;
        icon: string;
        category: string;
        condition_value: { min?: number } | null;
      }) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        icon: a.icon,
        category: a.category,
        earned_at: earned.get(a.id) ?? null,
        current: 0,
        target: a.condition_value?.min ?? 1,
      }),
    );
  }

  async awardAchievement(
    userId: string,
    achievementId: string,
  ): Promise<boolean> {
    const { error } = await this.client
      .from('user_achievements')
      .insert({ user_id: userId, achievement_id: achievementId })
      .select();
    // Duplicate key = already earned, that's fine
    return !error;
  }

  async getUserAchievementIds(userId: string): Promise<Set<string>> {
    const { data } = await this.client
      .from('user_achievements')
      .select('achievement_id')
      .eq('user_id', userId);
    return new Set(
      (data ?? []).map((r: { achievement_id: string }) => r.achievement_id),
    );
  }

  async getDuelWinCount(
    userId: string,
    gameType?: 'standard' | 'logo',
  ): Promise<number> {
    let query = this.client
      .from('duel_games')
      .select('id, host_id, guest_id, scores')
      .eq('status', 'finished')
      .or(`host_id.eq.${userId},guest_id.eq.${userId}`);
    if (gameType) query = query.eq('game_type', gameType);
    const { data } = await query;
    if (!data) return 0;
    return data.filter(
      (g: {
        host_id: string;
        guest_id: string;
        scores: { host: number; guest: number };
      }) => {
        const isHost = g.host_id === userId;
        return isHost
          ? g.scores.host > g.scores.guest
          : g.scores.guest > g.scores.host;
      },
    ).length;
  }

  async getDuelGameCount(
    userId: string,
    gameType?: 'standard' | 'logo',
  ): Promise<number> {
    let query = this.client
      .from('duel_games')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'finished')
      .or(`host_id.eq.${userId},guest_id.eq.${userId}`);
    if (gameType) query = query.eq('game_type', gameType);
    const { count } = await query;
    return count ?? 0;
  }

  async getBrGameCount(userId: string): Promise<number> {
    const { count } = await this.client
      .from('match_history')
      .select('*', { count: 'exact', head: true })
      .eq('player1_id', userId)
      .in('match_mode', ['battle_royale', 'team_logo_battle']);
    return count ?? 0;
  }

  /** Determines which modes a user has played. Pass `knownProfile` to skip
   *  the duplicate profiles fetch (the profile already contains the columns
   *  we need: games_played, logo_quiz_games_played) — caller must also pass
   *  `maxBlitzScore` since that column isn't on the standard Profile shape. */
  async getModesPlayed(
    userId: string,
    knownProfile?: Profile | null,
    knownMaxBlitzScore?: number,
  ): Promise<string[]> {
    const modes: string[] = [];

    let profileGames: {
      games_played: number;
      logo_quiz_games_played: number;
      max_blitz_score: number;
    } | null;
    if (knownProfile && knownMaxBlitzScore !== undefined) {
      profileGames = {
        games_played: knownProfile.games_played,
        logo_quiz_games_played: knownProfile.logo_quiz_games_played,
        max_blitz_score: knownMaxBlitzScore,
      };
    } else {
      const { data } = await this.client
        .from('profiles')
        .select('games_played, logo_quiz_games_played, max_blitz_score')
        .eq('id', userId)
        .maybeSingle();
      profileGames = data as typeof profileGames;
    }
    if ((profileGames?.games_played ?? 0) > 0) modes.push('solo');
    if ((profileGames?.logo_quiz_games_played ?? 0) > 0)
      modes.push('logo_quiz');
    if ((profileGames?.max_blitz_score ?? 0) > 0) modes.push('blitz');

    // Parallelize the remaining count queries — they are independent.
    const [mayhemRes, duelRes, brRes] = await Promise.all([
      this.client
        .from('user_mode_stats')
        .select('games_played')
        .eq('user_id', userId)
        .maybeSingle(),
      this.client
        .from('duel_games')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'finished')
        .or(`host_id.eq.${userId},guest_id.eq.${userId}`),
      this.client
        .from('match_history')
        .select('id', { count: 'exact', head: true })
        .eq('player1_id', userId)
        .in('match_mode', ['battle_royale', 'team_logo_battle']),
    ]);

    if ((mayhemRes.data?.games_played ?? 0) > 0) modes.push('mayhem');
    if ((duelRes.count ?? 0) > 0) modes.push('duel');
    if ((brRes.count ?? 0) > 0) modes.push('battle_royale');

    return modes;
  }

  async updateDailyStreak(
    userId: string,
  ): Promise<{ current_daily_streak: number; awarded_today: boolean }> {
    const today = new Date().toISOString().slice(0, 10);
    const { data: profile } = await this.client
      .from('profiles')
      .select('last_active_date, current_daily_streak')
      .eq('id', userId)
      .maybeSingle();

    if (!profile) return { current_daily_streak: 0, awarded_today: false };

    const lastActive = profile.last_active_date;
    let newStreak = 1;

    if (lastActive === today) {
      // Already counted today — idempotent no-op. Callers should not award XP.
      return {
        current_daily_streak: profile.current_daily_streak,
        awarded_today: false,
      };
    }

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);
    const twoDaysAgo = new Date();
    twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
    const twoDaysAgoStr = twoDaysAgo.toISOString().slice(0, 10);

    if (lastActive === yesterdayStr) {
      newStreak = profile.current_daily_streak + 1;
    } else if (lastActive === twoDaysAgoStr) {
      // EXACTLY one missed day (yesterday) — this is the spot the streak used
      // to reset. A banked Streak Freeze (Monetization v3 Phase 5) covers it:
      // consume_streak_freeze atomically decrements the bank, idempotent per
      // missed date, so two racing game-end paths burn ONE freeze and both
      // preserve the streak. A 2+ day gap never reaches this branch — it
      // always resets. Fail-closed: an RPC error consumes nothing and resets.
      const consumed = await this.consumeStreakFreeze(userId, yesterdayStr);
      if (consumed) {
        newStreak = profile.current_daily_streak + 1;
      }
    }

    // Advance the streak / mark today active. The read-based early-return above
    // (lastActive === today) already covers the common same-day no-op.
    //
    // This used to be a conditional update guarded by a PostgREST
    // `.or('last_active_date.is.null,last_active_date.neq.<date>')` filter (to stop
    // a concurrency double-fire). That filter matched zero rows AND the call only
    // destructured `data`, not `error` — so the failure was swallowed and
    // last_active_date never advanced for ANY user, dead-locking the whole streak
    // system. Points are now CLAIMED separately (not granted here), so the only
    // residual concurrency risk is a rare duplicate daily_streak XP award —
    // acceptable and pre-existing — hence a plain, reliable update with explicit
    // error handling.
    const { error: updateError } = await this.client
      .from('profiles')
      .update({ last_active_date: today, current_daily_streak: newStreak })
      .eq('id', userId);

    if (updateError) {
      this.logger.warn(
        `[updateDailyStreak] streak update failed: ${updateError.message}`,
      );
      return {
        current_daily_streak: profile.current_daily_streak,
        awarded_today: false,
      };
    }

    // Award daily streak XP once per day, centrally (any mode can trigger this).
    // XP is non-critical — log and continue so a transient RPC failure doesn't break
    // callers like match-history view or end-of-game flows.
    try {
      const { error } = await this.client.rpc('award_xp', {
        p_user_id: userId,
        p_amount: XP_VALUES.DAILY_STREAK,
        p_source: 'daily_streak',
        p_metadata: { streak: newStreak },
      });
      if (error) {
        this.logger.warn(
          `[updateDailyStreak] daily_streak XP award failed: ${error.message}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `[updateDailyStreak] daily_streak XP award threw: ${(err as Error)?.message}`,
      );
    }

    // Auto-claim the daily Stepover Points (no manual tap). We just set
    // last_active_date = today above, so claim_daily_streak_reward's play-today gate
    // passes; the RPC is atomic + once-per-day (last_streak_claim_date), so
    // concurrent plays can't double-grant, and it sets the claimed date so the
    // streak sheet shows "claimed" and the manual claim button stays hidden. The
    // POST /api/streak/claim endpoint remains as a fallback if this ever fails.
    // Non-critical — log and continue on failure.
    try {
      const { error } = await this.client.rpc('claim_daily_streak_reward', {
        p_user_id: userId,
        p_points: POINTS_VALUES.DAILY_LOGIN,
      });
      if (error) {
        this.logger.warn(
          `[updateDailyStreak] auto-claim points failed: ${error.message}`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `[updateDailyStreak] auto-claim points threw: ${(err as Error)?.message}`,
      );
    }

    return { current_daily_streak: newStreak, awarded_today: true };
  }

  /**
   * Burn one banked Streak Freeze to cover a single missed day. The whole
   * decision (bank > 0, not already used for this missed date, decrement) is
   * one atomic UPDATE inside the consume_streak_freeze RPC; the idempotent
   * replay ALSO reports consumed:true so a racing double-fire preserves the
   * streak on both paths while decrementing the bank exactly once.
   */
  private async consumeStreakFreeze(
    userId: string,
    missedDate: string,
  ): Promise<boolean> {
    try {
      const { data, error } = await this.client.rpc('consume_streak_freeze', {
        p_user_id: userId,
        p_missed_date: missedDate,
      });
      if (error) {
        this.logger.warn(
          `[updateDailyStreak] consume_streak_freeze failed: ${error.message}`,
        );
        return false;
      }
      return (data as { consumed?: boolean } | null)?.consumed === true;
    } catch (err) {
      this.logger.warn(
        `[updateDailyStreak] consume_streak_freeze threw: ${(err as Error)?.message}`,
      );
      return false;
    }
  }

  async updateMaxCorrectStreak(
    userId: string,
    currentStreak: number,
  ): Promise<void> {
    await this.client
      .from('profiles')
      .update({ max_correct_streak: currentStreak })
      .eq('id', userId)
      .lt('max_correct_streak', currentStreak);
  }

  /**
   * C10: atomic increment via RPC. Replaces a JS read-modify-write that lost
   * increments under concurrent submits (two correct answers in flight both
   * read N, both write N+1, losing one). RPC runs a single
   * `UPDATE ... = col + 1 RETURNING col`. Falls back to the old read-modify-
   * write only if the RPC genuinely errors (e.g. RPC missing during a partial
   * deploy) — this is the same defensive pattern as incrementQuestionStats.
   */
  async incrementLogoQuizCorrect(userId: string): Promise<number> {
    const { data, error } = await this.client.rpc(
      'increment_logo_quiz_correct',
      {
        p_user_id: userId,
      },
    );
    if (!error && typeof data === 'number') return data;

    // Fallback path — only hit if the RPC is missing or threw. Logged so we
    // notice if every call is going through the slow racy path.
    if (error) {
      this.logger.warn(
        `increment_logo_quiz_correct RPC failed (${error.message}) — falling back to read-modify-write`,
      );
    }
    const { data: profile } = await this.client
      .from('profiles')
      .select('logo_quiz_correct')
      .eq('id', userId)
      .maybeSingle();
    const current = (profile?.logo_quiz_correct ?? 0) + 1;
    await this.client
      .from('profiles')
      .update({ logo_quiz_correct: current })
      .eq('id', userId);
    return current;
  }

  async incrementTotalQuestions(
    userId: string,
    count: number,
  ): Promise<number> {
    const { data: profile } = await this.client
      .from('profiles')
      .select('total_questions_all_modes')
      .eq('id', userId)
      .maybeSingle();
    const newTotal = (profile?.total_questions_all_modes ?? 0) + count;
    await this.client
      .from('profiles')
      .update({ total_questions_all_modes: newTotal })
      .eq('id', userId);
    return newTotal;
  }

  async incrementDuelWins(
    userId: string,
    gameType: 'standard' | 'logo' = 'standard',
  ): Promise<number> {
    // Atomic UPDATE via RPC. Earlier read-modify-write was vulnerable to a
    // lost-update race when two duels for the same user finalized concurrently.
    // See migration 20260424140000_atomic_increment_duel_wins.sql.
    const { data, error } = await this.client.rpc('increment_duel_wins', {
      p_user_id: userId,
      p_game_type: gameType,
    });
    if (error) throw error;
    return (data as number) ?? 0;
  }

  async incrementBrWins(userId: string): Promise<number> {
    const { data: profile } = await this.client
      .from('profiles')
      .select('br_wins')
      .eq('id', userId)
      .maybeSingle();
    const newCount = (profile?.br_wins ?? 0) + 1;
    await this.client
      .from('profiles')
      .update({ br_wins: newCount })
      .eq('id', userId);
    return newCount;
  }

  async addModePlayed(userId: string, mode: string): Promise<string[]> {
    const { data: profile } = await this.client
      .from('profiles')
      .select('modes_played')
      .eq('id', userId)
      .maybeSingle();
    const current: string[] = profile?.modes_played ?? [];
    if (current.includes(mode)) return current;
    const updated = [...current, mode];
    await this.client
      .from('profiles')
      .update({ modes_played: updated })
      .eq('id', userId);
    return updated;
  }

  // --- Match History ---

  async saveMatchResult(match: MatchResult): Promise<boolean> {
    const { error } = await this.client.from('match_history').insert(match);
    if (error)
      this.logger.error(`[saveMatchResult] Insert failed: ${error.message}`);
    return !error;
  }

  /** Returns true if the given UUID belongs to a dummy_user (bot) rather than a real profile. */
  async isDummyUser(userId: string): Promise<boolean> {
    const { data } = await this.client
      .from('dummy_users')
      .select('id')
      .eq('id', userId)
      .maybeSingle();
    return !!data;
  }

  /** Increment stats on a dummy_user (bot) after a game. */
  async updateDummyUserStats(
    botId: string,
    questionsAnswered: number,
    correctAnswers: number,
  ): Promise<void> {
    const { error } = await this.client.rpc('increment_dummy_user_stats', {
      p_id: botId,
      p_questions: questionsAnswered,
      p_correct: correctAnswers,
    });
    if (error) this.logger.warn(`[updateDummyUserStats] ${error.message}`);
  }

  async getMatchWinCount(userId: string): Promise<number> {
    const { count, error } = await this.client
      .from('match_history')
      .select('*', { count: 'exact', head: true })
      .eq('winner_id', userId);
    if (error) this.logger.error(`[getMatchWinCount] ${error.message}`);
    return count ?? 0;
  }

  async updateUsername(userId: string, username: string): Promise<void> {
    const { error } = await this.client
      .from('profiles')
      .update({ username, username_set: true })
      .eq('id', userId);
    if (error) throw error;
  }

  async updateCountryCode(userId: string, countryCode: string | null): Promise<void> {
    const { error } = await this.client
      .from('profiles')
      .update({ country_code: countryCode })
      .eq('id', userId);
    if (error) throw error;
  }

  async updateProfileSetup(
    userId: string,
    input: {
      username: string;
      country_code: string | null;
      bio: string | null;
      leaderboard_consent?: boolean;
    },
  ): Promise<void> {
    const update: Record<string, unknown> = {
      username: input.username,
      username_set: true,
      country_code: input.country_code,
      bio: input.bio,
    };
    // Guideline 5.1.2: stamp the consent that authorises publishing this
    // profile on the public leaderboard. Only ever set — never cleared here,
    // so a later profile edit can't silently revoke an existing consent.
    if (input.leaderboard_consent) {
      update['leaderboard_consent_at'] = new Date().toISOString();
    }
    const { error } = await this.client
      .from('profiles')
      .update(update)
      .eq('id', userId);
    if (error) throw error;
  }

  private static readonly UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async getMatchHistory(
    userId: string,
    limit = 20,
  ): Promise<MatchHistoryEntry[]> {
    if (!SupabaseService.UUID_RE.test(userId)) return [];
    const sel =
      'id, player1_id, player2_id, player1_username, player2_username, winner_id, player1_score, player2_score, match_mode, played_at, game_ref_id, game_ref_type';
    const { data } = await this.client
      .from('match_history')
      .select(sel)
      .or(`player1_id.eq.${userId},player2_id.eq.${userId}`)
      .order('played_at', { ascending: false })
      .limit(limit);
    return data ?? [];
  }

  async getMatchById(matchId: string): Promise<MatchHistoryEntry | null> {
    if (!SupabaseService.UUID_RE.test(matchId)) return null;
    // .maybeSingle() returns HTTP 200 + data:null for 0 rows; .single() fires HTTP 406 PGRST116.
    const { data } = await this.client
      .from('match_history')
      .select(
        'id, player1_id, player2_id, player1_username, player2_username, winner_id, player1_score, player2_score, match_mode, played_at, game_ref_id, game_ref_type, detail_snapshot',
      )
      .eq('id', matchId)
      .maybeSingle();
    return data;
  }

  /**
   * WARNING: the `questions` JSONB array contains `original_image_url` per logo
   * question — this is the UNOBSCURED cheat-reveal image and must NEVER be
   * exposed to clients, even post-match. Callers that forward `game.questions`
   * downstream must hand-pick only `image_url` (the obscured, in-game image).
   * See `MatchHistoryService.getMatchDetail` for the canonical safe pattern.
   */
  async getDuelGameById(gameId: string) {
    const { data } = await this.client
      .from('duel_games')
      .select(
        'id, scores, question_results, questions, game_type, host_id, guest_id',
      )
      .eq('id', gameId)
      .maybeSingle();
    return data;
  }

  async getOnlineGameById(gameId: string) {
    const { data } = await this.client
      .from('online_games')
      .select('id, board, players, host_id, guest_id')
      .eq('id', gameId)
      .maybeSingle();
    return data;
  }

  async getBRRoomWithPlayers(roomId: string) {
    const [roomRes, playersRes] = await Promise.all([
      this.client
        .from('battle_royale_rooms')
        .select('id, mode, questions')
        .eq('id', roomId)
        .maybeSingle(),
      this.client
        .from('battle_royale_players')
        .select('user_id, username, score, team_id, player_answers')
        .eq('room_id', roomId)
        .order('score', { ascending: false }),
    ]);
    return { room: roomRes.data, players: playersRes.data ?? [] };
  }

  /**
   * Atomically updates ELO and inserts history in a single DB transaction.
   *
   * C8: pre-20260617000002 the underlying RPC silently swallowed CAS losses
   * (concurrent solo writes for the same user) — the UPDATE affected 0 rows
   * but the INSERT into elo_history still ran, leaving orphan history rows
   * claiming an ELO change that never happened. The migration now raises on
   * CAS conflict; this layer logs structured WARN with the conflict details
   * so we have observability + bubbles the error so the controller returns
   * an actionable 5xx instead of pretending everything was fine.
   */
  async commitSoloAnswer(params: CommitSoloAnswerParams): Promise<void> {
    const { error } = await this.client.rpc('commit_solo_answer', {
      p_user_id: params.user_id,
      p_elo_before: params.elo_before,
      p_elo_after: params.elo_after,
      p_elo_change: params.elo_change,
      p_difficulty: params.difficulty,
      p_correct: params.correct,
      p_timed_out: params.timed_out,
      p_question_id: params.question_id ?? null,
      p_mode: 'solo',
      p_power_used: params.power_used ?? null,
    });
    if (error) {
      const isCasConflict = /ELO conflict/i.test(error.message ?? '');
      if (isCasConflict) {
        this.logger.warn(
          JSON.stringify({
            event: 'solo_cas_conflict',
            user_id: params.user_id,
            elo_before: params.elo_before,
            elo_after: params.elo_after,
            difficulty: params.difficulty,
            correct: params.correct,
          }),
        );
      }
      throw new Error(`commitSoloAnswer RPC failed: ${error.message}`);
    }
  }

  /** UTC ISO-week Monday (yyyy-mm-dd) — matches commit_solo_normal_session's
   *  date_trunc('week', now() AT TIME ZONE 'utc'). */
  private currentIsoWeekStartUtc(): string {
    const now = new Date();
    const monday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    return monday.toISOString().slice(0, 10);
  }

  /**
   * Commits one finished solo-normal session and accumulates its Score onto
   * the weekly ladder (idempotent per session id — Monetization v3 Phase 1).
   * Score is a non-spendable gameplay number; this RPC never touches
   * points_ledger.
   */
  async commitSoloNormalSession(params: {
    user_id: string;
    session_id: string;
    score: number;
    questions_answered: number;
    correct_answers: number;
    max_streak: number;
    answers: unknown[];
  }): Promise<{ week_score: number; duplicate?: boolean }> {
    const { data, error } = await this.client.rpc(
      'commit_solo_normal_session',
      {
        p_user_id: params.user_id,
        p_session_id: params.session_id,
        p_score: params.score,
        p_questions: params.questions_answered,
        p_correct: params.correct_answers,
        p_max_streak: params.max_streak,
        p_answers: params.answers,
      },
    );
    if (error) {
      throw new Error(`commitSoloNormalSession RPC failed: ${error.message}`);
    }
    const result = (data ?? {}) as {
      success?: boolean;
      week_score?: number;
      duplicate?: boolean;
    };
    if (!result.success) {
      throw new Error('commitSoloNormalSession RPC returned failure');
    }
    return {
      week_score: result.week_score ?? params.score,
      duplicate: result.duplicate === true,
    };
  }

  /** Current-week solo-normal Score ladder (top N + profile display fields). */
  async getSoloWeeklyLeaderboard(
    limit: number,
  ): Promise<SoloWeeklyLeaderboardEntry[]> {
    return this.getCachedLeaderboard(`solo-weekly:${limit}`, async () => {
      // Guideline 5.1.2: only profiles that explicitly consented are published.
      // The !inner join makes the consent filter drop the ladder row entirely.
      const { data, error } = await this.client
        .from('solo_weekly_scores')
        .select(
          'user_id, score, sessions, best_session, profiles!inner(username, country_code, leaderboard_consent_at)',
        )
        .eq('week_start', this.currentIsoWeekStartUtc())
        .not('profiles.leaderboard_consent_at', 'is', null)
        .order('score', { ascending: false })
        .order('user_id', { ascending: true })
        .limit(limit);
      // Throw instead of returning [] — an empty list here would be cached for
      // LEADERBOARD_TTL and hide the real cause (same failure mode as
      // getLeaderboard when the consent migration is missing).
      if (error) {
        throw new Error(`getSoloWeeklyLeaderboard failed: ${error.message}`);
      }
      return (data ?? []).map(
        (row: any): SoloWeeklyLeaderboardEntry => ({
          id: row.user_id,
          username: row.profiles?.username ?? null,
          country_code: row.profiles?.country_code ?? null,
          score: row.score ?? 0,
          sessions: row.sessions ?? 0,
          best_session: row.best_session ?? 0,
        }),
      );
    });
  }

  /** UTC instant the current solo-weekly ladder rolls over (next ISO Monday). */
  soloWeeklyResetsAtUtc(): string {
    const monday = new Date(`${this.currentIsoWeekStartUtc()}T00:00:00.000Z`);
    monday.setUTCDate(monday.getUTCDate() + 7);
    return monday.toISOString();
  }

  /**
   * Caller's current-week ladder entry in leaderboard-row shape, or null when
   * they have no ladder row this week (rank is also null on a failed rank
   * count — the board then simply omits the personal row rather than lying).
   */
  async getSoloWeeklyLeaderboardEntryForUser(
    userId: string,
    knownProfile?: Profile | null,
  ): Promise<SoloWeeklyLeaderboardEntryWithRank | null> {
    const profile =
      knownProfile !== undefined ? knownProfile : await this.getProfile(userId);
    if (!profile) return null;
    const me = await this.getSoloWeeklyScoreForUser(userId);
    if (me.rank === null) return null;
    return {
      id: userId,
      username: profile.username,
      country_code: profile.country_code ?? null,
      score: me.week_score,
      sessions: me.sessions,
      best_session: me.best_session,
      rank: me.rank,
    };
  }

  /** Caller's current-week Score row + dense rank (null score row → rank null). */
  async getSoloWeeklyScoreForUser(userId: string): Promise<{
    week_score: number;
    sessions: number;
    best_session: number;
    rank: number | null;
  }> {
    const week = this.currentIsoWeekStartUtc();
    const { data, error } = await this.client
      .from('solo_weekly_scores')
      .select('score, sessions, best_session')
      .eq('week_start', week)
      .eq('user_id', userId)
      .maybeSingle();
    if (error || !data) {
      return { week_score: 0, sessions: 0, best_session: 0, rank: null };
    }
    // A failed count returns count:null, which would silently render as rank
    // #1 — the most flattering possible lie. Report an unknown rank instead
    // (the client already renders null as "—").
    // Rank parity: count only consent-visible ladder rows (the population the
    // public board shows) and break score ties the board's way (user_id ASC).
    const myScore = data.score ?? 0;
    const { count, error: rankError } = await this.client
      .from('solo_weekly_scores')
      .select('user_id, profiles!inner(leaderboard_consent_at)', {
        count: 'exact',
        head: true,
      })
      .eq('week_start', week)
      .not('profiles.leaderboard_consent_at', 'is', null)
      .or(`score.gt.${myScore},and(score.eq.${myScore},user_id.lt.${userId})`);
    if (rankError) {
      this.logger.error(
        `getSoloWeeklyScoreForUser rank failed: ${rankError.message}`,
      );
    }
    return {
      week_score: data.score ?? 0,
      sessions: data.sessions ?? 0,
      best_session: data.best_session ?? 0,
      rank: rankError ? null : (count ?? 0) + 1,
    };
  }

  /** Atomically claims the current online turn via DB-level WHERE guard. Returns false if turn was stolen. */
  async claimOnlineTurn(params: {
    game_id: string;
    user_id: string;
    board_state: unknown;
    player_scores: [number, number];
    player_meta: unknown;
    new_player_id: string | null;
    new_status: string;
    turn_deadline: string | null;
    last_result: unknown;
  }): Promise<boolean> {
    const { data, error } = await this.client.rpc('claim_online_turn', {
      p_game_id: params.game_id,
      p_user_id: params.user_id,
      p_board_state: params.board_state,
      p_player_scores: params.player_scores,
      p_player_meta: params.player_meta,
      p_new_player_id: params.new_player_id,
      p_new_status: params.new_status,
      p_turn_deadline: params.turn_deadline,
      p_last_result: params.last_result,
    });
    if (error) throw new Error(`claimOnlineTurn RPC failed: ${error.message}`);
    return data as boolean;
  }

  /** Returns question IDs the user has seen (60-day window maintained by cleanup cron). */
  async getSeenQuestionIds(userId: string): Promise<string[]> {
    const { data } = await this.client
      .from('user_question_history')
      .select('question_id')
      .eq('user_id', userId);
    return (data ?? []).map((r: { question_id: string }) => r.question_id);
  }

  /** Records that a user has seen a question (fire-and-forget safe). */
  async recordSeenQuestion(userId: string, questionId: string): Promise<void> {
    await this.client.from('user_question_history').upsert(
      {
        user_id: userId,
        question_id: questionId,
        seen_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,question_id' },
    );
  }

  async deleteUser(userId: string): Promise<void> {
    // Delete avatar from storage if any files exist under the user's prefix
    const { data: avatarFiles } = await this.client.storage
      .from('avatars')
      .list(userId);
    if (avatarFiles?.length) {
      await this.client.storage
        .from('avatars')
        .remove(avatarFiles.map((f) => `${userId}/${f.name}`));
    }

    // Delete the auth user — cascades to profiles and all FK-linked tables
    const { error } = await this.client.auth.admin.deleteUser(userId);
    if (error) throw new Error(`Failed to delete user: ${error.message}`);
  }

  async exportUserData(userId: string): Promise<Record<string, unknown>> {
    // Cap heavy history tables to avoid 100MB+ payloads on prolific accounts.
    // Recent activity is what users actually want; older rows still live in DB
    // and can be served via a paginated endpoint if/when that need arises.
    const HISTORY_LIMIT = 1000;
    const [
      profile,
      eloHistory,
      achievements,
      matchHistory,
      modeStats,
      blitzStats,
    ] = await Promise.all([
      this.client.from('profiles').select('*').eq('id', userId).single(),
      this.client
        .from('elo_history')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(HISTORY_LIMIT),
      this.client.from('user_achievements').select('*').eq('user_id', userId),
      this.client
        .from('match_history')
        .select('*')
        .or(`player1_id.eq.${userId},player2_id.eq.${userId}`)
        .order('played_at', { ascending: false })
        .limit(HISTORY_LIMIT),
      this.client.from('user_mode_stats').select('*').eq('user_id', userId),
      this.client
        .from('blitz_scores')
        .select('*')
        .eq('user_id', userId)
        .limit(HISTORY_LIMIT),
    ]);

    return {
      exported_at: new Date().toISOString(),
      profile: profile.data,
      elo_history: eloHistory.data ?? [],
      achievements: achievements.data ?? [],
      match_history: matchHistory.data ?? [],
      mode_stats: modeStats.data ?? [],
      blitz_scores: blitzStats.data ?? [],
      truncated: {
        elo_history: (eloHistory.data?.length ?? 0) >= HISTORY_LIMIT,
        match_history: (matchHistory.data?.length ?? 0) >= HISTORY_LIMIT,
        blitz_scores: (blitzStats.data?.length ?? 0) >= HISTORY_LIMIT,
        limit: HISTORY_LIMIT,
      },
    };
  }

  // ── App Settings ────────────────────────────────────────────────────────────

  async getSetting(key: string): Promise<string | null> {
    const { data } = await this.client
      .from('app_settings')
      .select('value')
      .eq('key', key)
      .maybeSingle();
    return data?.value ?? null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.client
      .from('app_settings')
      .upsert(
        { key, value, updated_at: new Date().toISOString() },
        { onConflict: 'key' },
      );
    // Invalidate the cache populated by ConfigController.getCachedSetting so
    // admin-driven changes (kill switches, ad config, version pinning) take
    // effect immediately rather than after the 5-min TTL expires.
    await this.redisService.del(`config:${key}`);
  }

  // ── Analytics Helpers ────────────────────────────────────────────────────────

  async getEloHistoryRaw(
    userId: string,
    mode: string,
  ): Promise<Array<{ created_at: string; elo_after: number }>> {
    const { data, error } = await this.client
      .from('elo_history')
      .select('created_at, elo_after')
      .eq('user_id', userId)
      .eq('mode', mode)
      .order('created_at', { ascending: true })
      .limit(2000);
    if (error) throw error;
    return data ?? [];
  }

  // Canonical type lives in analytics/analytics.types.ts (RawQuestionEvent).
  // Inlined here to avoid a circular import: analytics.service → supabase.service → analytics.types.
  //
  // Null-taxonomy rows: elo_history.question_id can be NULL. This happens for
  // LLM-fallback solo questions (SoloQuestionGenerator returns synthetic ids
  // prefixed `solo-` which are not persisted to question_pool; the solo
  // service writes NULL to elo_history.question_id to avoid FK violations —
  // see solo.service.ts:214). The join below returns no taxonomy fields for
  // those rows; category/era/competition_type/league_tier are undefined here
  // and bucketed as 'unknown' in AnalyticsService, which strips that bucket
  // before the widget layer. This is expected behavior, not a data bug.
  async getQuestionEventsRaw(
    userId: string,
    mode: string,
  ): Promise<
    Array<{
      created_at: string;
      correct: boolean;
      difficulty: string;
      category?: string;
      era?: string;
      competition_type?: string;
      league_tier?: number;
    }>
  > {
    const { data, error } = await this.client
      .from('elo_history')
      .select(
        `
        created_at,
        correct,
        question_difficulty,
        question_pool:question_id (
          category,
          era,
          competition_type,
          league_tier
        )
      `,
      )
      .eq('user_id', userId)
      .eq('mode', mode)
      .order('created_at', { ascending: true })
      .limit(5000);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      created_at: r.created_at,
      correct: r.correct,
      difficulty: r.question_difficulty,
      category: r.question_pool?.category ?? undefined,
      era: r.question_pool?.era ?? undefined,
      competition_type: r.question_pool?.competition_type ?? undefined,
      league_tier: r.question_pool?.league_tier ?? undefined,
    }));
  }

  async getCurrentEloByMode(userId: string, mode: string): Promise<number> {
    const col =
      mode === 'logo_quiz'
        ? 'logo_quiz_elo'
        : mode === 'logo_quiz_hardcore'
          ? 'logo_quiz_hardcore_elo'
          : 'elo';
    const { data, error } = await this.client
      .from('profiles')
      .select(col)
      .eq('id', userId)
      .maybeSingle();
    if (error) throw error;
    return (data as any)?.[col] ?? 1000;
  }
}
