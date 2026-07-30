import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RedisModule } from '../redis/redis.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { PowersController } from './powers.controller';
import { PowersService } from './powers.service';

@Module({
  imports: [AuthModule, SupabaseModule, RedisModule],
  controllers: [PowersController],
  providers: [PowersService],
  exports: [PowersService],
})
export class PowersModule {}
