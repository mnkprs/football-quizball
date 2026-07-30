import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { AchievementsModule } from '../achievements/achievements.module';
import { LogoQuizController } from './logo-quiz.controller';
import { LogoQuizService } from './logo-quiz.service';
import { EloService } from '../solo/elo.service';
import { XpModule } from '../xp/xp.module';
import { PowersModule } from '../powers/powers.module';

@Module({
  imports: [AuthModule, SupabaseModule, AchievementsModule, XpModule, PowersModule],
  controllers: [LogoQuizController],
  providers: [LogoQuizService, EloService],
  exports: [LogoQuizService],
})
export class LogoQuizModule {}
