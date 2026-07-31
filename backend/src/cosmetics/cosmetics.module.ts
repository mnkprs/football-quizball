import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { CosmeticsController } from './cosmetics.controller';
import { CosmeticsService } from './cosmetics.service';

@Module({
  imports: [AuthModule, SupabaseModule],
  controllers: [CosmeticsController],
  providers: [CosmeticsService],
})
export class CosmeticsModule {}
