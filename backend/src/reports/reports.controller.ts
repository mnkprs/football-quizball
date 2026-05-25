import { Controller, Post, Body, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ReportsService } from './reports.service';
import { ReportProblemDto } from './dto/report-problem.dto';
import { IpThrottlerGuard } from '../common/throttler/ip-throttler.guard';

@Controller('api/reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Post('problem')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(IpThrottlerGuard)
  // 5 reports per IP per 10 minutes.
  // Rationale: a legitimate player submitting multiple reports in one session
  // is unusual; 5 gives comfortable headroom while making bulk-flooding
  // (scripted spam of problem_reports) require thousands of distinct IPs.
  // Anonymous endpoint by design — guests must be able to file reports during
  // gameplay without an account. IP throttle is the primary abuse guard.
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  async reportProblem(@Body() dto: ReportProblemDto): Promise<void> {
    await this.reportsService.reportProblem(dto);
  }
}
