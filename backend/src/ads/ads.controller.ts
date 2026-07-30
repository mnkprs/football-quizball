import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdsSsvService } from './ads-ssv.service';

@Controller('api/ads')
export class AdsController {
  constructor(private readonly ssv: AdsSsvService) {}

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
}
