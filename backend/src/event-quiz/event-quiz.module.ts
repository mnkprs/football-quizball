import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { EventQuizController } from './event-quiz.controller';
import { EventQuizService } from './event-quiz.service';

/**
 * Temporary event-quiz modes (UCL 2026, Mundial 2026, …). Read-only feed of the
 * curated themed question set from question_pool for the dedicated frontend mode.
 * The questions are seeded into the pool via scripts/gen-event-pool-migration.ts,
 * so general modes (solo/duel/blitz) draw them too.
 */
@Module({
  imports: [AuthModule, SupabaseModule],
  controllers: [EventQuizController],
  providers: [EventQuizService],
})
export class EventQuizModule {}
