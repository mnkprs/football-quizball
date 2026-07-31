import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import { CosmeticsService } from './cosmetics.service';

/**
 * Cosmetics endpoints (Monetization v3 Phase 5). The catalog with prices and
 * ELO gates is server-side; the client sends only ids + a per-tap requestId
 * (same idempotency contract as the powers recharge).
 */
@Controller('api/cosmetics')
export class CosmeticsController {
  constructor(private readonly cosmetics: CosmeticsService) {}

  /** GET /api/cosmetics — catalog + my owned/equipped (suspension-filtered). */
  @Get()
  @UseGuards(AuthGuard)
  getCosmetics(@Req() req: AuthenticatedRequest) {
    return this.cosmetics.getCosmetics(req.user.id);
  }

  /** POST /api/cosmetics/purchase — spend Points for a catalog cosmetic. */
  @Post('purchase')
  // Money path (Points spend) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  purchase(
    @Req() req: AuthenticatedRequest,
    @Body() body: { cosmeticId?: string; requestId?: string },
  ) {
    const cosmeticId = (body?.cosmeticId ?? '').trim();
    if (!cosmeticId) {
      throw new BadRequestException('cosmeticId required');
    }
    const requestId = (body?.requestId ?? '').trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      throw new BadRequestException('requestId must be 8-64 url-safe chars');
    }
    return this.cosmetics.purchase(req.user.id, cosmeticId, requestId);
  }

  /** POST /api/cosmetics/equip — equip an owned cosmetic (one per kind). */
  @Post('equip')
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  equip(
    @Req() req: AuthenticatedRequest,
    @Body() body: { cosmeticId?: string },
  ) {
    const cosmeticId = (body?.cosmeticId ?? '').trim();
    if (!cosmeticId) {
      throw new BadRequestException('cosmeticId required');
    }
    return this.cosmetics.equip(req.user.id, cosmeticId);
  }
}
