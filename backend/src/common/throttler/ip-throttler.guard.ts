import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limit tracker that ALWAYS keys off the request IP — never the user id.
 *
 * Counterpart to {@link UserThrottlerGuard}. Use this on endpoints that are
 * intentionally anonymous (no AuthGuard, no req.user). On those routes, the
 * default user-keyed guard collapses every anonymous caller into a single
 * shared bucket because `req.user.id` is `undefined`, which is a trivial DoS
 * amplifier — a single attacker exhausts the bucket for everyone.
 *
 * Why per-IP here (despite the carrier-NAT caveat from UserThrottlerGuard):
 *   • On an anonymous endpoint there is no auth identity to key on. IP is the
 *     only handle the request layer offers.
 *   • The NAT collision risk is acceptable for low-volume endpoints with a
 *     conservative limit (e.g. 5 reports per IP per minute on /reports/problem).
 *     A real user filing 5+ problem reports in a single minute is anomalous;
 *     even on carrier NAT, the bucket size is large enough for legitimate use.
 *
 * Proxy awareness:
 *   Express populates `req.ip` from the leftmost untrusted entry in
 *   X-Forwarded-For ONLY when `app.set('trust proxy', …)` is configured
 *   (which we do for Railway / Vercel front-doors). `req.ips` exposes the full
 *   forwarded chain; the leftmost entry is the original client. We prefer
 *   `req.ips[0]` when present, falling back to `req.ip`, then to a sentinel.
 *   See https://docs.nestjs.com/security/rate-limiting#proxies
 */
@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const ips = (req as { ips?: string[] }).ips;
    if (Array.isArray(ips) && ips.length > 0 && typeof ips[0] === 'string' && ips[0].length > 0) {
      return `ip:${ips[0]}`;
    }
    const ip = (req as { ip?: string }).ip;
    return `ip:${ip ?? 'unknown'}`;
  }
}
