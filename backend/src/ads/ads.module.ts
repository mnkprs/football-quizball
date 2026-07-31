import { Module } from '@nestjs/common';
import { AdsController } from './ads.controller';
import { AdsSsvService } from './ads-ssv.service';
import { AdsPowerService } from './ads-power.service';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';

/**
 * Ads module — the AdMob rewarded SSV callbacks (duel legacy, Points faucet,
 * power-charge rescue) plus the power ad-intent registration endpoint.
 *
 * AuthModule is REQUIRED here: POST /api/ads/power-intent and
 * GET /api/ads/power-intent/remaining carry AuthGuard, and Nest resolves a
 * guard's dependencies (AuthService) against the module that hosts the
 * controller — the SSV callbacks being public kept this module auth-free
 * historically, and its absence crashed the whole app at bootstrap
 * (UnknownDependenciesException) the moment the guarded routes landed.
 * DI wiring like this only fails on a real boot, never in unit tests.
 */
@Module({
  imports: [AuthModule, SupabaseModule],
  controllers: [AdsController],
  providers: [AdsSsvService, AdsPowerService],
})
export class AdsModule {}
