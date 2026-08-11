import { Inject, Injectable, Optional } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { VerifiedTokenCacheService } from '../../auth/verified-token-cache.service';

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
 * ── Which requests may claim a per-user bucket ────────────────────────────
 *
 * This guard is registered as APP_GUARD (app.module.ts). NestJS runs global
 * guards BEFORE route-scoped ones, and `AuthGuard` is applied per-controller
 * via `@UseGuards(AuthGuard)`. So `req.user` is ALWAYS undefined by the time
 * `getTracker` runs.
 *
 * The previous implementation decoded the bearer token WITHOUT verification
 * and keyed the bucket off its `sub` claim. That made the rate limiter
 * attacker-controlled (adversarial-sweep fix, PR #365 finding 1): rotating
 * forged subjects minted unlimited fresh buckets on public routes, a forged
 * victim UUID consumed the victim's bucket, and every forged attempt bought
 * an un-throttled remote auth.getUser call.
 *
 * Now a token maps to a user bucket ONLY after AuthGuard has verified it at
 * least once (VerifiedTokenCacheService, populated on successful GoTrue
 * validation). Unverified callers — forged or first-seen — stay in their own
 * IP bucket, so forging buys nothing the attacker's IP didn't already have.
 * A legitimate token's first request per instance lands in the IP bucket and
 * graduates immediately after AuthGuard runs.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  // Property injection: ThrottlerGuard's constructor stays untouched (its DI
  // signature differs across @nestjs/throttler versions, and the spec builds
  // bare instances). Optional so a bare instance degrades to IP buckets.
  @Optional()
  @Inject(VerifiedTokenCacheService)
  private readonly verifiedTokens?: VerifiedTokenCacheService;

  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    // Populated only if some future global guard runs before this one; prefer
    // it when present since it is the verified identity.
    const user = (req as { user?: { id?: string } }).user;
    if (user?.id) return `user:${user.id}`;

    const token = this.tokenFromBearer(req);
    if (token) {
      const sub = this.verifiedTokens?.get(token) ?? null;
      if (sub) return `user:${sub}`;
    }

    // Public routes, unverified/forged/first-seen tokens, and anything with a
    // malformed or absent header. Requires `trust proxy` to be set in
    // main.ts, or this is the proxy's IP for every caller rather than the
    // client's.
    const ip = (req as { ip?: string }).ip;
    return `ip:${ip ?? 'unknown'}`;
  }

  /** The raw bearer token, or null. Never throws. */
  private tokenFromBearer(req: Record<string, unknown>): string | null {
    const headers = (req as { headers?: Record<string, unknown> }).headers;
    const raw = headers?.['authorization'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    const token = header.slice(7);
    return token.length > 0 ? token : null;
  }
}
