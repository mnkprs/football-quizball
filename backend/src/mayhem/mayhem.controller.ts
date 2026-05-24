import { Controller, Post, Get, Body, Param, NotFoundException, Query, UseGuards, Request } from '@nestjs/common';
import { MayhemService } from './mayhem.service';
import { MayhemSessionService } from './mayhem-session.service';
import { AuthGuard } from '../auth/auth.guard';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard';
import { CheckAnswerDto } from './dto/check-answer.dto';
import { SubmitSessionAnswerDto } from './dto/submit-session-answer.dto';

@Controller('api/mayhem')
export class MayhemController {
  constructor(
    private readonly mayhemService: MayhemService,
    private readonly mayhemSessionService: MayhemSessionService,
  ) {}

  @Post('ingest')
  @UseGuards(AdminApiKeyGuard)
  async ingest() {
    return this.mayhemService.ingestMayhem();
  }

  @Post('expire')
  @UseGuards(AdminApiKeyGuard)
  async expire() {
    const deleted = await this.mayhemService.expireOldMayhem();
    return { deleted };
  }

  @Get('mode/questions')
  @UseGuards(AuthGuard)
  async getMayhemQuestions(@Query('excludeIds') excludeIds?: string) {
    const ids = excludeIds ? excludeIds.split(',').filter(Boolean) : [];
    return this.mayhemService.getMayhemQuestions(ids);
  }

  @Post('mode/answer')
  @UseGuards(AuthGuard)
  async checkAnswer(@Body() body: CheckAnswerDto) {
    const result = await this.mayhemService.checkMayhemAnswer(body.questionId, body.selectedAnswer);
    if (!result) throw new NotFoundException('Question not found or expired');
    return result;
  }

  // --- Session-based ELO endpoints ---

  @Post('session')
  @UseGuards(AuthGuard)
  async startSession(
    @Request() req: { user: { id: string } },
  ) {
    return this.mayhemSessionService.startSession(req.user.id);
  }

  @Post('session/:id/answer')
  @UseGuards(AuthGuard)
  async submitAnswer(
    @Request() req: { user: { id: string } },
    @Param('id') sessionId: string,
    @Body() body: SubmitSessionAnswerDto,
  ) {
    return this.mayhemSessionService.submitAnswer(
      sessionId, req.user.id, body.questionId, body.selectedAnswer,
    );
  }

  @Post('session/:id/end')
  @UseGuards(AuthGuard)
  async endSession(
    @Request() req: { user: { id: string } },
    @Param('id') sessionId: string,
  ) {
    return this.mayhemSessionService.endSession(sessionId, req.user.id);
  }

  @Get('leaderboard')
  async getLeaderboard() {
    return this.mayhemSessionService.getLeaderboard();
  }

  @Get('leaderboard/me')
  @UseGuards(AuthGuard)
  async getMyEntry(@Request() req: { user: { id: string } }) {
    return this.mayhemSessionService.getMyEntry(req.user.id);
  }
}
