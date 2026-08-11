import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { SupabaseModule } from '../src/supabase/supabase.module';
import { RedisModule } from '../src/redis/redis.module';

/**
 * Minimal application context for the question-Elo calibration scripts
 * (adversarial-sweep fix, PR #358 finding 1).
 *
 * The scripts used to boot the FULL AppModule, which is anything but
 * read-only: DailyService fires pregeneration on startup, and the bot,
 * duel-cleanup, records and notification schedulers all run for as long as
 * a long scan keeps the context alive — the "read-only baseline" could
 * mutate live content and games. This module carries exactly what the
 * scripts consume (SupabaseService and its Config/Redis dependencies):
 * no schedulers, no startup hooks, no cron.
 *
 * If a future script needs another service, add THAT provider here — never
 * switch back to AppModule.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    RedisModule,
    SupabaseModule,
  ],
})
export class CalibrationStandaloneModule {}
