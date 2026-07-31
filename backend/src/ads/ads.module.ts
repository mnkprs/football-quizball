import { Module } from '@nestjs/common';
import { AdsController } from './ads.controller';
import { AdsSsvService } from './ads-ssv.service';
import { AdsPowerService } from './ads-power.service';

/**
 * Ads module — the AdMob rewarded SSV callbacks (duel legacy, Points faucet,
 * power-charge rescue) plus the power ad-intent registration endpoint.
 * SupabaseService is provided globally (SupabaseModule is @Global), so no
 * explicit import is needed for the grant RPCs.
 */
@Module({
  controllers: [AdsController],
  providers: [AdsSsvService, AdsPowerService],
})
export class AdsModule {}
