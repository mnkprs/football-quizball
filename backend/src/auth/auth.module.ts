import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { DuelProGuard } from './duel-pro.guard';
import { SupabaseModule } from '../supabase/supabase.module';

@Module({
  imports: [SupabaseModule],
  providers: [AuthService, AuthGuard, DuelProGuard],
  exports: [AuthService, AuthGuard, DuelProGuard],
})
export class AuthModule {}
