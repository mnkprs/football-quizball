import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { DuelProGuard } from './duel-pro.guard';
import { UserIdMatchGuard } from './user-id-match.guard';
import { SupabaseModule } from '../supabase/supabase.module';

@Module({
  imports: [SupabaseModule],
  providers: [AuthService, AuthGuard, DuelProGuard, UserIdMatchGuard],
  exports: [AuthService, AuthGuard, DuelProGuard, UserIdMatchGuard],
})
export class AuthModule {}
