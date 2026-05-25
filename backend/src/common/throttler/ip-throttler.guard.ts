import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limit tracker that keys buckets off the caller's IP address.
 *
 * Use this guard for intentionally anonymous endpoints where req.user is
 * absent (e.g. POST /api/reports/problem). UserThrottlerGuard falls back
 * to IP when no user is present, but all anonymous callers end up sharing
 * a single bucket — a trivial DoS amplifier. This guard dedicates a bucket
 * per distinct IP so a single abusive caller cannot consume the shared limit.
 *
 * IP resolution order (first truthy value wins):
 *   1. X-Forwarded-For header — Railway and Vercel inject this; the first
 *      entry in the comma-separated chain is the originating client address.
 *      We read the raw header rather than req.ips because main.ts does NOT
 *      call app.set('trust proxy', ...), so Express leaves req.ips empty.
 *   2. req.ip — Express-assigned value, populated when trust proxy IS
 *      configured. Safe to include as a fallback for future environments.
 *   3. req.socket.remoteAddress — raw TCP source address. Last resort; may
 *      be a proxy IP in hosted environments but better than nothing.
 *   4. 'unknown' — defensive fallback so the throttler always has a key.
 *
 * The bucket key is always prefixed with "ip:" to ensure namespace isolation
 * from UserThrottlerGuard's "user:<id>" keys in shared Redis storage.
 */
@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const ip = resolveClientIp(req);
    return `ip:${ip}`;
  }
}

function resolveClientIp(req: Record<string, unknown>): string {
  // 1. X-Forwarded-For header (Railway / Vercel proxy chain)
  const headers = req['headers'] as Record<string, string> | undefined;
  if (headers) {
    const xff = headers['x-forwarded-for'];
    if (xff && xff.trim().length > 0) {
      // The chain is "client, proxy1, proxy2, ..."; first entry is the origin.
      const first = xff.split(',')[0].trim();
      if (first.length > 0) return first;
    }
  }

  // 2. req.ip (Express, when trust proxy is configured)
  const reqIp = req['ip'] as string | undefined;
  if (reqIp) return reqIp;

  // 3. req.socket.remoteAddress (raw TCP connection)
  const socket = req['socket'] as { remoteAddress?: string } | undefined;
  if (socket?.remoteAddress) return socket.remoteAddress;

  // 4. Defensive fallback
  return 'unknown';
}
