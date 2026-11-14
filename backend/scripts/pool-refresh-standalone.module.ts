import { Module } from '@nestjs/common';
import { LlmModule } from '../src/llm/llm.module';
import { CalibrationStandaloneModule } from './calibration-standalone.module';

/**
 * Minimal application context for seed-pool-refresh.ts: SupabaseService and
 * its Config/Redis dependencies (CalibrationStandaloneModule) plus LlmService
 * for `embedTexts`, so candidates are embedded by the same code — same model,
 * same task type — as the generator and the backfill.
 *
 * Not AppModule, for the reason spelled out in calibration-standalone.module.ts:
 * the full app fires startup hooks and schedulers that write, and a dry run
 * here must write nothing.
 */
@Module({
  imports: [CalibrationStandaloneModule, LlmModule],
})
export class PoolRefreshStandaloneModule {}
