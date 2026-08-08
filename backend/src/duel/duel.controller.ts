import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Param,
  Body,
  UseGuards,
  Request,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { DuelProGuard } from '../auth/duel-pro.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import { SupabaseService } from '../supabase/supabase.service';
import { DuelService } from './duel.service';
import { CreateDuelDto, JoinDuelByCodeDto, JoinQueueDto, DuelAnswerDto, DuelTimeoutDto, DuelPowerDto } from './duel.types';
import { POWER_CATALOG, PowerKey } from '../powers/powers.constants';
import type { DuelGameType } from './duel.types';

type DuelRequest = { user: { id: string }; proStatus?: { is_pro: boolean; dailyDuelCount: number } };

@Controller('api/duel')
export class DuelController {
  constructor(
    private readonly service: DuelService,
    private readonly supabaseService: SupabaseService,
  ) {}

  /** POST /api/duel — Create a new duel (host), generates invite code */
  @UseGuards(AuthGuard, DuelProGuard)
  @Post()
  async createGame(
    @Request() req: DuelRequest,
    @Body() dto: CreateDuelDto,
  ) {
    // Quota check happens in DuelProGuard; trial consumed when match starts.
    return this.service.createGame(req.user.id, dto);
  }

  /** GET /api/duel?gameType=standard|logo — List active duels for the current user, filtered by game type */
  @UseGuards(AuthGuard)
  @Get()
  listMyGames(
    @Request() req: { user: { id: string } },
    @Query('gameType') gameType?: DuelGameType,
  ) {
    return this.service.listMyGames(req.user.id, gameType);
  }

  /**
   * POST /api/duel/bonus/purchase — Spend Stepover Points for +1 duel today
   * (Monetization v2 Phase 3; complements the SSV rewarded path). The
   * purchase_duel_bonus RPC is once-per-day idempotent (calendar-day key) and
   * refuses to charge when today's bonus is already active. 409 = normal
   * buy-flow states (insufficient_points / bonus_already_active).
   */
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Post('bonus/purchase')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async purchaseBonus(@Request() req: DuelRequest) {
    return this.service.purchaseDuelBonus(req.user.id);
  }

  /** POST /api/duel/queue — Join random matchmaking queue */
  @UseGuards(AuthGuard, DuelProGuard)
  @Post('queue')
  async joinQueue(
    @Request() req: DuelRequest,
    @Body() dto: JoinQueueDto,
  ) {
    // Quota + cooldown checks happen in DuelProGuard; trial consumed when match starts.
    return this.service.joinQueue(req.user.id, dto);
  }

  /** POST /api/duel/join — Join a duel by invite code */
  @UseGuards(AuthGuard, DuelProGuard)
  @Post('join')
  async joinByCode(
    @Request() req: DuelRequest,
    @Body() dto: JoinDuelByCodeDto,
  ) {
    // Quota check happens in DuelProGuard; trial consumed when match starts.
    return this.service.joinByCode(req.user.id, dto);
  }

  /**
   * GET /api/duel/:id — Get full duel view for the current user.
   * `?omit_deck=1` (W2-B slim polling, strictly opt-in) drops the immutable
   * question payload so poll ticks don't re-ship it; without the param the
   * payload is byte-identical to the legacy one — native clients in the wild
   * depend on that.
   */
  @UseGuards(AuthGuard)
  @Get(':id')
  getGame(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
    @Query('omit_deck') omitDeck?: string,
  ) {
    return this.service.getGame(req.user.id, id, omitDeck === '1');
  }

  /** POST /api/duel/:id/ready — Mark self as ready to start */
  @UseGuards(AuthGuard)
  @Post(':id/ready')
  markReady(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
  ) {
    return this.service.markReady(req.user.id, id);
  }

  /**
   * POST /api/duel/:id/accept — Accept a match-found reservation (10s window).
   * Plan decisions: 1A (per-player accept tracking), OV2 (symmetric — both must tap).
   * Idempotent for the calling user. Throttled to prevent rapid double-tap from
   * generating two writes (the second is a no-op anyway, but throttle saves the round-trip).
   */
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 3, ttl: 1000 } })
  @Post(':id/accept')
  acceptGame(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
  ) {
    return this.service.acceptGame(req.user.id, id);
  }

  /**
   * POST /api/duel/:id/answer — Submit a free-form answer
   * Rate-limited to 2 req/s per user to prevent spam submissions.
   */
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 2, ttl: 1000 } })
  @Post(':id/answer')
  submitAnswer(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
    @Body() dto: DuelAnswerDto,
  ) {
    return this.service.submitAnswer(req.user.id, id, dto);
  }

  /** POST /api/duel/:id/timeout — Skip current question when client timer expires */
  @UseGuards(AuthGuard)
  @Post(':id/timeout')
  timeoutQuestion(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
    @Body() dto: DuelTimeoutDto,
  ) {
    return this.service.timeoutQuestion(req.user.id, id, dto.questionIndex);
  }

  /**
   * POST /api/duel/:id/power — spend a charge on a power inside a live duel
   * (Monetization v3 Phase 2). Flag-gated SERVER-side on powers.duel; the
   * per-duel caps, the skip CAS arbitration and every refund live in the
   * service. UserIdMatchGuard because this moves charge value.
   */
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Post(':id/power')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  usePower(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
    @Body() dto: DuelPowerDto,
  ) {
    const power = dto.power as PowerKey;
    if (!(power in POWER_CATALOG)) {
      throw new BadRequestException('unknown_power');
    }
    return this.service.usePower(req.user.id, id, power, dto.questionIndex);
  }

  /** POST /api/duel/:id/abandon — Forfeit the duel */
  @UseGuards(AuthGuard)
  @Post(':id/abandon')
  abandonGame(
    @Request() req: { user: { id: string } },
    @Param('id') id: string,
  ) {
    return this.service.abandonGame(req.user.id, id);
  }
}
