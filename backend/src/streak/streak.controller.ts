import {
  BadRequestException,
  Body,
  Controller,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import {
  StreakService,
  ClaimResult,
  FreezePurchaseResult,
} from './streak.service';

/**
 * POST /api/streak/claim — collect the daily streak Stepover Points reward.
 * POST /api/streak/freeze/purchase — bank a Streak Freeze (150 pts, cap 2).
 * Auth + light rate-limit; the once/day + play-gated grant and the freeze
 * purchase are atomic in the DB.
 */
@Controller('api/streak')
export class StreakController {
  constructor(private readonly streakService: StreakService) {}

  @Post('claim')
  // Money path (Points grant) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  claim(@Req() req: AuthenticatedRequest): Promise<ClaimResult> {
    return this.streakService.claimDaily(req.user.id);
  }

  @Post('freeze/purchase')
  // Money path (Points spend) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  purchaseFreeze(
    @Req() req: AuthenticatedRequest,
    @Body() body: { requestId?: string },
  ): Promise<FreezePurchaseResult> {
    const requestId = (body?.requestId ?? '').trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      throw new BadRequestException('requestId must be 8-64 url-safe chars');
    }
    return this.streakService.purchaseFreeze(req.user.id, requestId);
  }
}
