import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  UseGuards,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { SoloService } from './solo.service';
import { SupabaseService } from '../supabase/supabase.service';
import { SubmitAnswerDto } from '../common/dto/submit-answer.dto';
import { StartSoloSessionDto } from '../common/dto/start-solo-session.dto';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';

@Controller('api/solo')
export class SoloController {
  constructor(
    private readonly soloService: SoloService,
    private readonly supabaseService: SupabaseService,
  ) {}

  @Post('session')
  @UseGuards(AuthGuard)
  async startSession(
    @Req() req: AuthenticatedRequest,
    @Body() body: StartSoloSessionDto,
  ) {
    return this.soloService.startSession(req.user.id, body?.mode ?? 'hardcore');
  }

  @Get('session/:id/next')
  @UseGuards(AuthGuard)
  // Keyed to 'default' — the only registered throttler (app.module.ts). A key
  // naming an unregistered throttler is silently ignored, leaving the route
  // with no per-route cap at all.
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  getNextQuestion(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.soloService.getNextQuestion(id, req.user.id);
  }

  @Post('session/:id/answer')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  submitAnswer(
    @Param('id') id: string,
    @Body() body: SubmitAnswerDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.soloService.submitAnswer(
      id,
      req.user.id,
      body.answer,
      body.question_id,
    );
  }

  @Post('session/:id/end')
  @UseGuards(AuthGuard)
  endSession(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.soloService.endSession(id, req.user.id);
  }

  @Get('leaderboard/me')
  @UseGuards(AuthGuard)
  getMyLeaderboardEntry(@Req() req: AuthenticatedRequest) {
    return this.supabaseService.getLeaderboardEntryForUser(req.user.id);
  }

  @Get('leaderboard')
  getLeaderboard() {
    return this.supabaseService.getLeaderboard(5);
  }

  /** Current-week normal-mode Score ladder (Monetization v3 Phase 1). */
  @Get('score/leaderboard')
  getWeeklyScoreLeaderboard() {
    return this.supabaseService.getSoloWeeklyLeaderboard(10);
  }

  /** Caller's current-week Score + rank. */
  @Get('score/me')
  @UseGuards(AuthGuard)
  getMyWeeklyScore(@Req() req: AuthenticatedRequest) {
    return this.supabaseService.getSoloWeeklyScoreForUser(req.user.id);
  }

  @Get('profile/:userId')
  @UseGuards(AuthGuard)
  async getProfile(@Param('userId') userId: string) {
    // Fetch the profile ONCE up front; pass it into every dependent method
    // so they skip their own getProfile re-fetch. Previously this endpoint
    // ran 5 separate `profiles` reads (getProfile + getSoloRank + getMaxElo
    // + getDuelLeaderboardEntryForUser + getLogoDuelLeaderboardEntryForUser).
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) {
      return {
        profile: null,
        blitz_stats: { bestScore: 0, totalGames: 0, rank: null },
        mayhem_stats: null,
        duel_stats: { wins: 0, losses: 0, rank: null },
        logo_duel_stats: { wins: 0, losses: 0, rank: null },
        history: [],
        session_elo_delta: 0,
        correct_streak: 0,
        unlocked_quiz_keys: [],
        streak_reward_claimable: false,
        streak_reward_claimed_today: false,
      };
    }
    const results = await Promise.allSettled([
      this.supabaseService.getSoloRank(userId, profile.elo),
      this.supabaseService.getMaxElo(userId, profile),
      this.supabaseService.getBlitzStatsForUser(userId),
      this.supabaseService.getMayhemStats(userId),
      this.supabaseService.getSessionEloDelta(userId),
      this.supabaseService.getCorrectStreak(userId),
      this.supabaseService.getDuelLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getLogoDuelLeaderboardEntryForUser(userId, profile),
      this.supabaseService.getEloHistory(userId, 20),
      this.supabaseService.getUnlockedQuizKeys(userId),
      this.supabaseService.getStreakClaimState(userId),
    ]);
    const val = <T>(r: PromiseSettledResult<T>, fallback: T) =>
      r.status === 'fulfilled' ? r.value : fallback;
    const rank = val(results[0], null);
    const maxElo = val(results[1], null);
    const blitzStats = val(results[2], null);
    const mayhemStats = val(results[3], null);
    const sessionDelta = val(results[4], 0);
    const correctStreak = val(results[5], 0);
    const duelStats = val(results[6], null);
    const logoDuelStats = val(results[7], null);
    const history = val(results[8], [] as any[]);
    const unlockedQuizKeys = val(results[9], [] as string[]);
    const claimState = val(results[10], {
      claimable: false,
      claimed_today: false,
    });
    return {
      profile: { ...profile, rank, max_elo: maxElo ?? profile.elo },
      blitz_stats: blitzStats ?? { bestScore: 0, totalGames: 0, rank: null },
      mayhem_stats: mayhemStats ?? null,
      duel_stats: duelStats
        ? {
            wins: duelStats.wins,
            losses: duelStats.losses,
            rank: duelStats.rank,
          }
        : { wins: 0, losses: 0, rank: null },
      logo_duel_stats: logoDuelStats
        ? {
            wins: logoDuelStats.wins,
            losses: logoDuelStats.losses,
            rank: logoDuelStats.rank,
          }
        : { wins: 0, losses: 0, rank: null },
      history,
      session_elo_delta: sessionDelta,
      correct_streak: correctStreak,
      unlocked_quiz_keys: unlockedQuizKeys,
      streak_reward_claimable: claimState.claimable,
      streak_reward_claimed_today: claimState.claimed_today,
    };
  }
}
