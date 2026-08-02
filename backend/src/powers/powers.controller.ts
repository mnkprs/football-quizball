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
import { PowersService, PowerMode } from './powers.service';
import { PowerBundlesService } from './power-bundles.service';
import { POWER_CATALOG, PowerKey } from './powers.constants';

const POWER_KEYS = Object.keys(POWER_CATALOG) as PowerKey[];
const MODES: PowerMode[] = [
  'solo',
  'solo_hardcore',
  'logo_quiz',
  'logo_quiz_hardcore',
];

/**
 * Powers endpoints (Monetization v2 Phase 4). All charge/Points movement is
 * server-side; the client only sees inventory, the catalog, and the applied
 * effect of a use (removed options / revealed letters / 2x armed).
 */
@Controller('api/powers')
export class PowersController {
  constructor(
    private readonly powers: PowersService,
    private readonly bundles: PowerBundlesService,
  ) {}

  /** GET /api/powers — charge inventory + catalog (seeds starter grant). */
  @Get()
  @UseGuards(AuthGuard)
  getInventory(@Req() req: AuthenticatedRequest) {
    return this.powers.getInventory(req.user.id);
  }

  /** GET /api/powers/bundles — bundle catalog (duel bundles flag-filtered). */
  @Get('bundles')
  @UseGuards(AuthGuard)
  getBundles() {
    return this.bundles.getBundles();
  }

  /** POST /api/powers/bundles/purchase — one Points spend, several charge lines. */
  @Post('bundles/purchase')
  // Money path (Points spend) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  purchaseBundle(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: { userId?: string; bundleId?: string; requestId?: string },
  ) {
    const bundleId = (body?.bundleId ?? '').trim();
    if (!bundleId) {
      throw new BadRequestException('bundleId required');
    }
    const requestId = (body?.requestId ?? '').trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      throw new BadRequestException('requestId must be 8-64 url-safe chars');
    }
    return this.bundles.purchase(req.user.id, bundleId, requestId);
  }

  /** POST /api/powers/recharge — spend Points for a charge bundle. */
  @Post('recharge')
  // Money path (Points spend) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  recharge(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: { power?: string; bundle?: number; requestId?: string },
  ) {
    const power = body?.power as PowerKey;
    if (!POWER_KEYS.includes(power)) {
      throw new BadRequestException('unknown_power');
    }
    const bundle = Number(body?.bundle);
    if (![1, 5, 15].includes(bundle)) {
      throw new BadRequestException('invalid_bundle');
    }
    const requestId = (body?.requestId ?? '').trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) {
      throw new BadRequestException('requestId must be 8-64 url-safe chars');
    }
    return this.powers.recharge(
      req.user.id,
      power,
      bundle as 1 | 5 | 15,
      requestId,
    );
  }

  /** POST /api/powers/use — consume a charge and apply the effect. */
  @Post('use')
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  use(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: { power?: string; mode?: string; questionId?: string },
  ) {
    const power = body?.power as PowerKey;
    if (!POWER_KEYS.includes(power)) {
      throw new BadRequestException('unknown_power');
    }
    const mode = body?.mode as PowerMode;
    if (!MODES.includes(mode)) {
      throw new BadRequestException('unknown_mode');
    }
    const questionId = body?.questionId?.trim() || undefined;
    return this.powers.usePower(req.user.id, power, mode, questionId);
  }
}
