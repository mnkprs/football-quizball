import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';

/**
 * Process-local cache of bearer tokens that AuthGuard has ALREADY verified
 * against GoTrue, mapping sha256(token) → subject.
 *
 * Written by AuthService.validateToken on success; read by UserThrottlerGuard
 * to decide whether a request may claim a per-user rate-limit bucket. It is
 * never an authorization decision — a miss only means "IP bucket until this
 * token proves itself once".
 *
 * Why this exists (adversarial-sweep fix, PR #365 finding 1): the throttler
 * used to trust the UNVERIFIED `sub` claim, so rotating forged subjects
 * minted unlimited fresh buckets (limit bypass) and a forged victim UUID
 * drained the victim's bucket. Requiring one successful AuthGuard validation
 * before a token maps to a user bucket closes both: forged tokens never
 * enter this cache, so they stay in the attacker's own IP bucket.
 *
 * Per-instance by design: after a deploy or on a new replica, a token's
 * first request lands in the IP bucket and graduates once AuthGuard runs.
 * Tokens are stored hashed so a heap dump of this map is not a session dump.
 */
const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 10_000;

@Injectable()
export class VerifiedTokenCacheService {
  private readonly entries = new Map<
    string,
    { sub: string; expiresAt: number }
  >();

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('base64url');
  }

  set(token: string, sub: string): void {
    if (this.entries.size >= MAX_ENTRIES) {
      this.sweepExpired();
      // Still full after the sweep → evict oldest (Map preserves insertion order).
      while (this.entries.size >= MAX_ENTRIES) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    }
    this.entries.set(this.hash(token), {
      sub,
      expiresAt: Date.now() + TTL_MS,
    });
  }

  /** The verified subject for this token, or null if unknown/expired. */
  get(token: string): string | null {
    const key = this.hash(token);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.sub;
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}
