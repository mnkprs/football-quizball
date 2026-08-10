import { Controller, Get, Header, UseGuards, Req } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { SupabaseService } from '../supabase/supabase.service';

const LIMIT = 10;

@Controller('api/leaderboard')
export class LeaderboardController {
  constructor(private readonly supabaseService: SupabaseService) {}

  @Get()
  // 60s public HTTP cache mirrors the backend Redis TTL — clients re-hit on
  // back/forward nav use the browser cache instead of slamming Supabase.
  @Header('Cache-Control', 'public, max-age=60, s-maxage=60')
  async getLeaderboard() {
    const [solo, soloWeekly, blitz, logoQuiz, logoQuizHardcore, duel, logoDuel] =
      await Promise.all([
        this.supabaseService.getLeaderboard(LIMIT),
        this.supabaseService.getSoloWeeklyLeaderboard(LIMIT),
        this.supabaseService.getBlitzLeaderboard(LIMIT),
        this.supabaseService.getLogoQuizLeaderboard(LIMIT),
        this.supabaseService.getLogoQuizHardcoreLeaderboard(LIMIT),
        this.supabaseService.getDuelLeaderboard(LIMIT),
        this.supabaseService.getLogoDuelLeaderboard(LIMIT),
      ]);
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
    };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async getMyLeaderboardEntries(@Req() req: any) {
    const userId = req.user.id;
    // Fetch the profile ONCE and pass it into every per-mode entry method.
    // Each method previously re-fetched profiles (some twice — getSoloRank
    // also called getProfile internally), which meant a single /me call
    // issued ~12 redundant profile reads. Now: 1 profile read + 6 rank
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
