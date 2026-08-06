import { Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import {
  EventQuizService,
  EventQuizApiQuestion,
  EventQuizUnlockResult,
} from './event-quiz.service';

/**
 * Question feed + unlock endpoint for the dedicated temporary event modes
 * (e.g. /api/event-quiz/ucl2026). The GET feed is public and read-only (serves
 * the curated themed set from question_pool without consuming pool slots — see
 * EventQuizService). The unlock POST spends Stepover Points and is auth-gated.
 */
@Controller('api/event-quiz')
export class EventQuizController {
  constructor(private readonly eventQuizService: EventQuizService) {}

  @Get(':key')
  getQuestions(@Param('key') key: string): Promise<EventQuizApiQuestion[]> {
    return this.eventQuizService.getQuestions(key);
  }

  /**
   * POST /api/event-quiz/:key/unlock
   * Spends the quiz's Stepover Points cost (server-authoritative) to permanently
   * unlock it for the caller. Idempotent — already-owned is a success no-op.
   * Auth + light rate-limit; the spend itself is atomic in the DB.
   */
  @Post(':key/unlock')
  // Money path (Points spend) — see UserIdMatchGuard doc for the contract.
  @UseGuards(AuthGuard, UserIdMatchGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  unlock(
    @Param('key') key: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<EventQuizUnlockResult> {
    return this.eventQuizService.unlockQuiz(req.user.id, key);
  }
}
