import { Controller, Get, Param } from '@nestjs/common';
import { EventQuizService, EventQuizApiQuestion } from './event-quiz.service';

/**
 * Public, read-only question feed for the dedicated temporary event modes
 * (e.g. GET /api/event-quiz/ucl2026). Serves the curated themed set from
 * question_pool without consuming pool slots — see EventQuizService.
 */
@Controller('api/event-quiz')
export class EventQuizController {
  constructor(private readonly eventQuizService: EventQuizService) {}

  @Get(':key')
  getQuestions(@Param('key') key: string): Promise<EventQuizApiQuestion[]> {
    return this.eventQuizService.getQuestions(key);
  }
}
