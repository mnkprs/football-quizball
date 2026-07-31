import { Module } from '@nestjs/common';
import { ConfigController } from './config.controller';
import { FeatureFlagsService } from './feature-flags.service';
import { SupabaseModule } from '../supabase/supabase.module';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [SupabaseModule, RedisModule],
  controllers: [ConfigController],
  providers: [FeatureFlagsService],
  // Exported so gameplay services can gate on a flag SERVER-side (duel powers).
  exports: [FeatureFlagsService],
})
export class AppConfigModule {}
