import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { SupabaseModule } from '../supabase/supabase.module';
import { RedisModule } from '../redis/redis.module';
import { RecordsRefreshService } from './records-refresh.service';

@Module({
  imports: [ScheduleModule, SupabaseModule, RedisModule],
  providers: [RecordsRefreshService],
})
export class RecordsModule {}
