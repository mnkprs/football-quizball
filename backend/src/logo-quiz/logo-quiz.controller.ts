import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Post,
  Body,
  Req,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { LogoQuizService } from './logo-quiz.service';
import type { Difficulty } from '../common/interfaces/question.interface';

interface AuthenticatedRequest extends Request {
  user: { id: string; email?: string };
}

/** Client-generated per-run id; anything else is treated as absent. */
function validSessionId(raw: unknown): string | undefined {
  const id = typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : undefined;
}

@Controller('api/logo-quiz')
export class LogoQuizController {
  constructor(private readonly logoQuizService: LogoQuizService) {}

  /**
   * GET /api/logo-quiz/question?difficulty=EASY
   * Returns a random logo question at the given difficulty.
   * If no difficulty specified, uses the user's logo quiz ELO.
   */
  @Get('question')
  @UseGuards(AuthGuard)
  // Keyed to 'default' — see solo.controller.ts; an unregistered throttler name
  // is silently ignored and the route ends up uncapped.
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  async getQuestion(
    @Req() req: AuthenticatedRequest,
    @Query('difficulty') difficulty?: string,
    @Query('hardcore') hardcore?: string,
    @Query('session_id') sessionId?: string,
  ) {
    const diff = ['EASY', 'HARD'].includes(difficulty?.toUpperCase() ?? '')
      ? (difficulty!.toUpperCase() as Difficulty)
      : undefined;
    return this.logoQuizService.getQuestion(
      req.user.id,
      diff,
      hardcore === 'true',
      validSessionId(sessionId),
    );
  }

  /**
   * POST /api/logo-quiz/answer
   * Body: { question_id, answer, timed_out?, hardcore?, session_id? }
   */
  @Post('answer')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async submitAnswer(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      question_id: string;
      answer: string;
      timed_out?: boolean;
      hardcore?: boolean;
      session_id?: string;
    },
  ) {
    return this.logoQuizService.submitAnswer(
      req.user.id,
      body.question_id,
      body.answer,
      body.timed_out ?? false,
      body.hardcore ?? false,
      validSessionId(body.session_id),
    );
  }

  /**
   * POST /api/logo-quiz/streak/save
   * Body: { session_id }. Buys back the streak the last wrong answer broke
   * (normal mode, once per run) for STREAK_SAVE_COST Points.
   * 409 { error: 'no_streak_to_save' | 'insufficient_points' }.
   */
  @Post('streak/save')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async saveStreak(
    @Req() req: AuthenticatedRequest,
    @Body() body: { session_id?: string },
  ) {
    const sessionId = validSessionId(body?.session_id);
    if (!sessionId) throw new BadRequestException('Invalid session_id');
    return this.logoQuizService.saveStreak(req.user.id, sessionId);
  }

  /**
   * POST /api/logo-quiz/check-achievements
   * Called when frontend ends a logo quiz session to check for newly unlocked achievements.
   */
  @Post('check-achievements')
  @UseGuards(AuthGuard)
  async checkAchievements(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      session_correct?: number;
      session_answered?: number;
      session_elo_delta?: number;
      /** Client-generated per-session id — enables the Points drip (Phase 4). */
      session_id?: string;
    },
  ) {
    const sessionCorrect = Math.max(
      0,
      Math.floor(Number(body.session_correct) || 0),
    );
    const sessionAnswered = Math.max(
      0,
      Math.floor(Number(body.session_answered) || 0),
    );
    const sessionEloDelta = Math.trunc(Number(body.session_elo_delta) || 0);
    // Quiz-completion Points drip: idempotent per session id, capped/day in
    // grant_quiz_drip, doubled if double_points is armed. ≥5 answered gates
    // 1-question farm sessions; old clients (no session_id) simply get none.
    const sessionId = validSessionId(body.session_id);
    if (sessionAnswered >= 5 && sessionId) {
      void this.logoQuizService
        .grantSessionDrip(req.user.id, sessionId)
        .catch(() => {});
    }
    return this.logoQuizService.checkAchievements(
      req.user.id,
      sessionCorrect,
      sessionAnswered,
      sessionEloDelta,
      sessionId,
    );
  }

  /**
   * GET /api/logo-quiz/anon-pool
   * Public endpoint — returns the 300 free-tier logos (with answers + image
   * URLs) so signed-out users can play solo entirely client-side. No ELO,
   * leaderboard, or achievements are tracked for anon sessions, so exposing
   * the answer set carries no game-integrity risk.
   */
  @Get('anon-pool')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async getAnonPool() {
    return this.logoQuizService.getAnonPool();
  }

  /**
   * GET /api/logo-quiz/teams
   * Returns all team names for the searchable select field.
   * Public endpoint — no auth required (names are not sensitive).
   */
  @Get('teams')
  async getTeamNames() {
    return this.logoQuizService.getTeamNames();
  }

  /**
   * GET /api/logo-quiz/team-logos
   * Returns [{ name, image_url }] for every LOGO_QUIZ team, using the
   * un-obscured crest. Used by other surfaces (e.g. the GUESS_SCORE match
   * card) that want to render a team's crest from its name without
   * re-querying the pool. Public — same sensitivity profile as /teams.
   */
  @Get('team-logos')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async getTeamLogos() {
    return this.logoQuizService.getTeamLogos();
  }
}
