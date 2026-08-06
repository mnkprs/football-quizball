import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limit tracker that keys off the authenticated user id instead of the
 * default IP address.
 *
 * Why per-user, not per-IP:
 *   • Carrier NAT means thousands of mobile users share an IP. IP throttling
 *     either blocks legit users (low limit) or does nothing to a single
 *     cheater (high limit).
 *   • A cheater on a jailbroken device can rotate IPs easily (VPN, tether,
 *     airplane-mode toggle) but cannot easily rotate auth tokens.
 *   • On un-auth'd routes we fall back to IP — a necessary compromise for
 *     the handful of public endpoints (health, teams list, etc.).
 *
 * ── Why we decode the JWT here instead of reading `req.user` ──────────────
 *
 * This guard is registered as APP_GUARD (app.module.ts). NestJS runs global
 * guards BEFORE route-scoped ones, and `AuthGuard` is applied per-controller
 * via `@UseGuards(AuthGuard)`. So `req.user` is ALWAYS undefined by the time
 * `getTracker` runs — every request used to fall through to the `ip:` branch,
 * collapsing the entire platform into one bucket per proxy IP.
 *
 * We therefore read the subject straight off the bearer token. `decodeJwt`
 * does NOT verify the signature — deliberately:
 *
 *   • Verifying would mean a GoTrue round trip per request (AuthService
 *     .validateToken calls auth.getUser over the network). Doubling upstream
 *     calls to pick a rate-limit bucket is a bad trade.
 *   • The value is only ever used as a bucket KEY, never as an authorization
 *     decision — `AuthGuard` still fully validates the token afterwards, so a
 *     forged `sub` grants a fresh rate-limit bucket and nothing else.
 *   • That residual weakness is strictly smaller than the status quo it
 *     replaces: an attacker could already mint fresh buckets by rotating IPs,
 *     which is easier than crafting a JWT.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    // Populated only if some future global guard runs before this one; prefer
    // it when present since it is the verified identity.
    const user = (req as { user?: { id?: string } }).user;
    if (user?.id) return `user:${user.id}`;

    const sub = this.subjectFromBearer(req);
    if (sub) return `user:${sub}`;

    // Public routes, and anything with a malformed/absent token. Requires
    // `trust proxy` to be set in main.ts, or this is the proxy's IP for
    // every caller rather than the client's.
    const ip = (req as { ip?: string }).ip;
    return `ip:${ip ?? 'unknown'}`;
  }

  /**
   * Best-effort, non-verifying read of the `sub` claim. Never throws.
   *
   * Decoded by hand rather than with `jose`: that package is ESM-only and
   * cannot be parsed by this repo's CommonJS Jest setup, and pulling a crypto
   * library in to base64-decode one claim we explicitly do NOT verify would be
   * misleading about the guarantee being made.
   */
  private subjectFromBearer(req: Record<string, unknown>): string | null {
    const headers = (req as { headers?: Record<string, unknown> }).headers;
    const raw = headers?.['authorization'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;

    const parts = header.slice(7).split('.');
    if (parts.length !== 3 || !parts[1]) return null;

    try {
      const payload = JSON.parse(
        Buffer.from(parts[1], 'base64url').toString('utf8'),
      ) as { sub?: unknown };
      return typeof payload.sub === 'string' && payload.sub.length > 0
        ? payload.sub
        : null;
    } catch {
      // Malformed token — AuthGuard will reject it properly. Fall back to IP
      // so a garbage Authorization header cannot dodge rate limiting entirely.
      return null;
    }
  }
}
