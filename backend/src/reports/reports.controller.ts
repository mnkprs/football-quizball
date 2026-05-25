import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ReportsService } from './reports.service';
import { ReportProblemDto } from './dto/report-problem.dto';
import { IpThrottlerGuard } from '../common/throttler/ip-throttler.guard';

@Controller('api/reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  /**
   * POST /api/reports/problem — anonymous-by-design.
   *
   * Security model (locked-in by PR #245's spec triage):
   *   • No AuthGuard: guest players (no account) must be able to file reports.
   *     The DTO schema is deliberately reporter-identity-free.
   *   • Abuse resistance leans on three legs:
   *       (a) class-validator MaxLength bounds on every free-text field
   *           (enforced by ValidationPipe whitelist/forbidNonWhitelisted globally)
   *       (b) IP-based rate limiting — IpThrottlerGuard + @Throttle below
   *           (closes wave3 #217 / post-245-followup #4 DoS-trivial gap)
   *       (c) render-layer sanitization of stored reports in the admin dashboard
   *
   * Why IpThrottlerGuard instead of the global UserThrottlerGuard:
   *   The global UserThrottlerGuard keys off `req.user.id`. On this anonymous
   *   endpoint `req.user` is always undefined, so without an IP-keyed override
   *   every anonymous request collapses into a single shared bucket — a single
   *   attacker can exhaust the bucket for every legitimate caller. IpThrottlerGuard
   *   keys off `req.ips[0] ?? req.ip` so each client gets its own bucket.
   *
   * Double-bucketing note:
   *   The global UserThrottlerGuard also runs and applies its baseline
   *   120/min limit (it falls back to IP keying when no user is present —
   *   see UserThrottlerGuard.getTracker). With both guards active the
   *   stricter IpThrottlerGuard limit (5/min) wins for this endpoint, which
   *   is the intended behavior. We deliberately do NOT use @SkipThrottle
   *   here because it would also instruct IpThrottlerGuard to skip — the
   *   throttler metadata is read by every ThrottlerGuard instance.
   *
   * Limit: 5/minute/IP. A real user filing 5+ problem reports within a minute
   * is anomalous; this is generous for legitimate use but tight enough to make
   * automated spam expensive.
   */
  @Post('problem')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(IpThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async reportProblem(@Body() dto: ReportProblemDto): Promise<void> {
    await this.reportsService.reportProblem(dto);
  }
}
