import { Controller, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import { StreakService, ClaimResult } from './streak.service';

/**
 * POST /api/streak/claim — collect the daily streak StepOvr Points reward.
 * Auth + light rate-limit; the once/day + play-gated grant is atomic in the DB.
 */
@Controller('api/streak')
export class StreakController {
  constructor(private readonly streakService: StreakService) {}

  @Post('claim')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  claim(@Req() req: AuthenticatedRequest): Promise<ClaimResult> {
    return this.streakService.claimDaily(req.user.id);
  }
}
