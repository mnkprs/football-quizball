import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NewsFetcherService } from './news-fetcher.service';
import { NewsQuestionGenerator } from './news-question.generator';
import { NewsService } from './news.service';
import { NewsController } from './news.controller';
import { LlmModule } from '../llm/llm.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { QuestionsModule } from '../questions/questions.module';
import { AuthModule } from '../auth/auth.module';
import { XpModule } from '../xp/xp.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    ConfigModule,
    LlmModule,
    SupabaseModule,
    QuestionsModule,
    AuthModule,
    XpModule,
    NotificationsModule,
  ],
  providers: [NewsFetcherService, NewsQuestionGenerator, NewsService],
  controllers: [NewsController],
  exports: [NewsService],
})
export class NewsModule {}
