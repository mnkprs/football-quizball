import { Module } from '@nestjs/common';
import { DuelController } from './duel.controller';
import { DuelService } from './duel.service';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { QuestionsModule } from '../questions/questions.module';
import { LogoQuizModule } from '../logo-quiz/logo-quiz.module';
import { AchievementsModule } from '../achievements/achievements.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { XpModule } from '../xp/xp.module';
import { PowersModule } from '../powers/powers.module';
import { AppConfigModule } from '../config/config.module';
import { AntiCheatModule } from '../common/anti-cheat/anti-cheat.module';

@Module({
  imports: [AuthModule, SupabaseModule, QuestionsModule, LogoQuizModule, AchievementsModule, NotificationsModule, XpModule, PowersModule, AppConfigModule, AntiCheatModule],
  controllers: [DuelController],
  providers: [DuelService],
  exports: [DuelService],
})
export class DuelModule {}
