import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import { PointsService } from './points.service';
import type { PointsLedgerEntry } from '../common/interfaces/points.interface';

/**
 * GET /api/points/ledger — the caller's own Points balance + history.
 * Read-only; all mutation happens server-side through PointsService in the
 * flows that earn/spend (streak claim, ad SSV, powers, IAP, …).
 */
@Controller('api/points')
export class PointsController {
  constructor(private readonly pointsService: PointsService) {}

  @Get('ledger')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  getLedger(
    @Req() req: AuthenticatedRequest,
    @Query('limit') limit?: string,
  ): Promise<{ balance: number; entries: PointsLedgerEntry[] }> {
    const parsed = Number.parseInt(limit ?? '', 10);
    return this.pointsService.getLedger(
      req.user.id,
      Number.isFinite(parsed) ? parsed : 50,
    );
  }
}
