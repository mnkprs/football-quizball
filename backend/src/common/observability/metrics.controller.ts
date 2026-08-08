import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminApiKeyGuard } from '../guards/admin-api-key.guard';
import { MetricsService } from './metrics.service';

/**
 * W1.3 — per-worker metrics snapshot behind the same x-admin-key guard as
 * /api/admin. Cluster mode means repeated calls land on different workers;
 * use the `pid` field in the response to group samples.
 */
@Controller('api/metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @UseGuards(AdminApiKeyGuard)
  getMetrics() {
    return this.metricsService.snapshot();
  }
}
