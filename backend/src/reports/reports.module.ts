import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { SupabaseModule } from '../supabase/supabase.module';
import { IpThrottlerGuard } from '../common/throttler/ip-throttler.guard';

@Module({
  imports: [SupabaseModule],
  controllers: [ReportsController],
  // IpThrottlerGuard is referenced by @UseGuards on POST /problem. Listing it
  // here lets Nest's DI container construct it with the global ThrottlerModule
  // dependencies (options, storage, reflector).
  providers: [ReportsService, IpThrottlerGuard],
})
export class ReportsModule {}
