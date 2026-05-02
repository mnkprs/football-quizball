import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { DailyService } from './daily.service';

interface SubmitAnswerBody {
  question_index: number;
  answer: string;
}

interface AuthedRequest {
  user: { id: string };
}

@Controller('api/daily')
export class DailyController {
  constructor(private readonly dailyService: DailyService) {}

  /**
   * Returns today's "On this day in football" questions.
   * Same set for all users — no auth required.
   */
  @Get('questions')
  async getQuestions() {
    const questions = await this.dailyService.getTodaysQuestions();
    return { questions };
  }

  /**
   * Returns metadata for today's daily (question count, reset time).
   * Lightweight — does not trigger generation.
   */
  @Get('metadata')
  async getMetadata() {
    return this.dailyService.getMetadata();
  }

  /**
   * Validates one answer against today's saved questions and awards XP on the
   * first claim per (user, question_index). Subsequent submissions for the same
   * question return the verdict without awarding XP again.
   */
  @Post('answer')
  @UseGuards(AuthGuard)
  async submitAnswer(
    @Req() req: AuthedRequest,
    @Body() body: SubmitAnswerBody,
  ) {
    return this.dailyService.checkAnswer(
      req.user.id,
      body.question_index,
      body.answer,
    );
  }
}
