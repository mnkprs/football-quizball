import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
// AppConfigModule provides (and exports) FeatureFlagsService — it MUST be
// imported here or PowerBundlesService's DI resolution crashes at boot.
import { AppConfigModule } from '../config/config.module';
import { RedisModule } from '../redis/redis.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { PowersController } from './powers.controller';
import { PowersService } from './powers.service';
import { PowerBundlesService } from './power-bundles.service';

@Module({
  imports: [AuthModule, SupabaseModule, RedisModule, AppConfigModule],
  controllers: [PowersController],
  providers: [PowersService, PowerBundlesService],
  exports: [PowersService],
})
export class PowersModule {}
