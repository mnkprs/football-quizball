import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import { AdsSsvService } from './ads-ssv.service';
import { AdsPowerService } from './ads-power.service';

@Controller('api/ads')
export class AdsController {
  constructor(
    private readonly ssv: AdsSsvService,
    private readonly power: AdsPowerService,
  ) {}

  /**
   * GET /api/ads/ssv/duel — AdMob rewarded Server-Side Verification callback
   * for the "+1 duel" reward.
   *
   * PUBLIC by design: AdMob calls it server-to-server with no auth header, so
   * there is no AuthGuard. Trust derives ENTIRELY from the ECDSA signature
   * verified in AdsSsvService — never from the caller. The global
   * UserThrottlerGuard still applies (keyed by IP for unauth'd routes).
   *
   * Configure this URL in AdMob console → the duel rewarded ad unit (iOS and
   * Android) → Server-side verification:
   *   https://<api-host>/api/ads/ssv/duel
   *
   * We read req.originalUrl (not parsed query params) because the signature is
   * computed over the exact received query string; re-serializing would change
   * the bytes and break verification.
   */
  @Get('ssv/duel')
  async duelSsv(@Req() req: Request, @Res() res: Response): Promise<void> {
    const rawUrl = req.originalUrl || req.url || '';
    const result = await this.ssv.handleDuelCallback(rawUrl);
    res.status(result.status).send(result.body);
  }

  /**
   * GET /api/ads/ssv/points — SSV callback for the generic rewarded→Points
   * faucet (Monetization v2 Phase 3). Same public-by-design trust model as
   * ssv/duel: the ECDSA signature is the auth. Configure this URL on the
   * Points rewarded ad unit(s) → Server-side verification.
   */
  @Get('ssv/points')
  async pointsSsv(@Req() req: Request, @Res() res: Response): Promise<void> {
    const rawUrl = req.originalUrl || req.url || '';
    const result = await this.ssv.handlePointsCallback(rawUrl);
    res.status(result.status).send(result.body);
  }

  /**
   * GET /api/ads/ssv/power — SSV callback for the watch-ad-for-a-power-charge
   * rescue (Monetization v3 Phase 3). Same public-by-design trust model as
   * ssv/points: the ECDSA signature is the auth; custom_data may carry only
   * the opaque ad-intent id. Configure this URL on the power rewarded ad
   * unit(s) → Server-side verification, and set ADMOB_POWER_AD_UNITS.
   */
  @Get('ssv/power')
  async powerSsv(@Req() req: Request, @Res() res: Response): Promise<void> {
    const rawUrl = req.originalUrl || req.url || '';
    const result = await this.ssv.handlePowerCallback(rawUrl);
    res.status(result.status).send(result.body);
  }

  /**
   * POST /api/ads/power-intent — register a watch-ad-for-a-charge INTENT
   * (user, power, 10-min expiry) before the ad is shown. Grants NOTHING: the
   * +1 charge moves only in the SSV callback above. 409 when today's
   * allowance (2 charge-grants inside the shared 5-rewarded-ads pool) is gone,
   * so the user is never sent into an ad that can't pay out.
   */
  @Post('power-intent')
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async createPowerIntent(
    @Req() req: AuthenticatedRequest,
    @Body() body: { power?: string },
  ): Promise<{ intent_id: string; remaining_today: number }> {
    const power = (body?.power ?? '').trim();
    if (!this.power.isAdFundable(power)) {
      throw new BadRequestException('power_not_ad_fundable');
    }
    const intent = await this.power.createIntent(req.user.id, power);
    if (!intent) {
      throw new ConflictException({ error: 'cap_reached' });
    }
    return intent;
  }

  /**
   * GET /api/ads/power-intent/remaining — how many charge-grant ads the caller
   * may still redeem today. Read-only (no intent is created, nothing is
   * granted); lets the 0-charge sheet render the "(N left today)" row lazily.
   */
  @Get('power-intent/remaining')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async powerIntentRemaining(
    @Req() req: AuthenticatedRequest,
  ): Promise<{ remaining_today: number }> {
    return { remaining_today: await this.power.remainingToday(req.user.id) };
  }
}
