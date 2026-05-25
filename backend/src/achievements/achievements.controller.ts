import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { AchievementsService } from './achievements.service';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';

@Controller('api/achievements')
export class AchievementsController {
  constructor(private readonly achievementsService: AchievementsService) {}

  @Get('me')
  @UseGuards(AuthGuard)
  async getForMe(@Req() request: AuthenticatedRequest) {
    return this.achievementsService.getForUserWithProgress(request.user.id);
  }
}
