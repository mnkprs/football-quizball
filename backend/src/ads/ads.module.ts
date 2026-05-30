import { Module } from '@nestjs/common';
import { AdsController } from './ads.controller';
import { AdsSsvService } from './ads-ssv.service';

/**
 * Ads module — currently just the AdMob rewarded SSV callback for the duel
 * bonus. SupabaseService is provided globally (SupabaseModule is @Global), so
 * no explicit import is needed for the grant RPC.
 */
@Module({
  controllers: [AdsController],
  providers: [AdsSsvService],
})
export class AdsModule {}
