import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { DuelProGuard } from './duel-pro.guard';
import { UserIdMatchGuard } from './user-id-match.guard';
import { VerifiedTokenCacheService } from './verified-token-cache.service';
import { SupabaseModule } from '../supabase/supabase.module';

@Module({
  imports: [SupabaseModule],
  providers: [
    AuthService,
    AuthGuard,
    DuelProGuard,
    UserIdMatchGuard,
    VerifiedTokenCacheService,
  ],
  // VerifiedTokenCacheService is exported for the APP_GUARD
  // (UserThrottlerGuard) — AuthService writes it, the throttler reads it.
  exports: [
    AuthService,
    AuthGuard,
    DuelProGuard,
    UserIdMatchGuard,
    VerifiedTokenCacheService,
  ],
})
export class AuthModule {}
