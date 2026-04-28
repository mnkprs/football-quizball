import { Module } from '@nestjs/common';
import { ConfigController } from './config.controller';
import { SupabaseModule } from '../supabase/supabase.module';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [SupabaseModule, RedisModule],
  controllers: [ConfigController],
})
export class AppConfigModule {}
