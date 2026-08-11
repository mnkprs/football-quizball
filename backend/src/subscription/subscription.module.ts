import { Module } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';
import { SubscriptionController } from './subscription.controller';
import { IapValidationService } from './iap-validation.service';
import { IapStatsService } from './iap-stats.service';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';
import { VoidedPurchasesService } from './voided-purchases.service';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';

@Module({
  imports: [AuthModule, SupabaseModule],
  controllers: [SubscriptionController],
  providers: [
    AppleJwsVerifierService,
    IapValidationService,
    IapStatsService,
    SubscriptionService,
    VoidedPurchasesService,
  ],
  exports: [IapStatsService],
})
export class SubscriptionModule {}
