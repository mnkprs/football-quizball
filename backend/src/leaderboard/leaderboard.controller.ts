import { Controller, Get, Logger, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { SupabaseService } from '../supabase/supabase.service';

const LIMIT = 10;

// Payload keys, in the same order as the fetcher array below.
const BOARD_NAMES = [
  'solo',
  'soloWeekly',
  'blitz',
  'logoQuiz',
  'logoQuizHardcore',
  'duel',
  'logoDuel',
] as const;

@Controller('api/leaderboard')
export class LeaderboardController {
  private readonly logger = new Logger(LeaderboardController.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  @Get()
  async getLeaderboard(@Res({ passthrough: true }) res: Response) {
    // One failing board must not blank the whole tab: settle each fetch
    // independently, ship the healthy boards, and name the failed ones so the
    // client can show a per-board error instead of a confident empty list.
    const settled = await Promise.allSettled([
      this.supabaseService.getLeaderboard(LIMIT),
      this.supabaseService.getSoloWeeklyLeaderboard(LIMIT),
      this.supabaseService.getBlitzLeaderboard(LIMIT),
      this.supabaseService.getLogoQuizLeaderboard(LIMIT),
      this.supabaseService.getLogoQuizHardcoreLeaderboard(LIMIT),
      this.supabaseService.getDuelLeaderboard(LIMIT),
      this.supabaseService.getLogoDuelLeaderboard(LIMIT),
    ]);

    const failedBoards: string[] = [];
    const [solo, soloWeekly, blitz, logoQuiz, logoQuizHardcore, duel, logoDuel] =
      settled.map((s, i) => {
        if (s.status === 'fulfilled') return s.value;
        failedBoards.push(BOARD_NAMES[i]);
        this.logger.error(
          `board "${BOARD_NAMES[i]}" failed: ${(s.reason as Error)?.message ?? s.reason}`,
        );
        return [];
      });

    // Healthy responses stay CDN/browser-cacheable for 60s (mirrors the Redis
    // TTL). A degraded payload must NOT be cached: an empty board would
    // outlive its transient failure.
    res.header(
      'Cache-Control',
      failedBoards.length ? 'no-store' : 'public, max-age=60, s-maxage=60',
    );

    return {
      solo,
      soloWeekly,
      blitz,
      logoQuiz,
      logoQuizHardcore,
      duel,
      logoDuel,
      // The client renders "resets in …" from this — the reset moment is a
      // server-side fact (UTC ISO week), not something the UI should re-derive.
      soloWeeklyResetsAt: this.supabaseService.soloWeeklyResetsAtUtc(),
      failedBoards,
    };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async getMyLeaderboardEntries(@Req() req: any) {
    const userId = req.user.id;
    // Fetch the profile ONCE and pass it into every per-mode entry method.
    // Each method previously re-fetched profiles (some twice — getSoloRank
    // also called getProfile internally), which meant a single /me call
    // issued ~12 redundant profile reads. Now: 1 profile read + 7 rank
    // reads in parallel.
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) {
      return {
        soloMe: null,
        soloWeeklyMe: null,
        blitzMe: null,
        logoQuizMe: null,
        logoQuizHardcoreMe: null,
        duelMe: null,
        logoDuelMe: null,
      };
    }
    const [
      soloMe,
      soloWeeklyMe,
      blitzMe,
      logoQuizMe,
      logoQuizHardcoreMe,
      duelMe,
      logoDuelMe,
    ] = await Promise.all([
      this.supabaseService.getLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getSoloWeeklyLeaderboardEntryForUser(
        userId,
        profile,
      ),
      this.supabaseService.getBlitzLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getLogoQuizLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getLogoQuizHardcoreLeaderboardEntryForUser(
        userId,
        profile,
      ),
      this.supabaseService.getDuelLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getLogoDuelLeaderboardEntryForUser(userId, profile),
    ]);
    return {
      soloMe,
      soloWeeklyMe,
      blitzMe,
      logoQuizMe,
      logoQuizHardcoreMe,
      duelMe,
      logoDuelMe,
    };
  }
}
