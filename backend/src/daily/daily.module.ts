import { Module } from '@nestjs/common';
import { TodayGenerator } from './today.generator';
import { DailyService } from './daily.service';
import { DailyController } from './daily.controller';
import { LlmModule } from '../llm/llm.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { XpModule } from '../xp/xp.module';
import { AuthModule } from '../auth/auth.module';
import { QuestionsModule } from '../questions/questions.module';

@Module({
  imports: [LlmModule, SupabaseModule, XpModule, AuthModule, QuestionsModule],
  providers: [TodayGenerator, DailyService],
  controllers: [DailyController],
  exports: [DailyService],
})
export class DailyModule {}
