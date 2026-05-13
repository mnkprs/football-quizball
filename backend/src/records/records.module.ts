import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { SupabaseModule } from '../supabase/supabase.module';
import { RecordsRefreshService } from './records-refresh.service';

@Module({
  imports: [ScheduleModule, SupabaseModule],
  providers: [RecordsRefreshService],
})
export class RecordsModule {}
