/**
 * Rolling-window counter implementation note (B1 decision):
 *
 * Window strategy: SINGLE 5-MINUTE BUCKET (simplest).
 * On every increment or getStats() call, if now − windowStart > 300 s the
 * counters are zeroed and the window restarts. No setInterval — expiry is
 * lazy and avoids teardown complexity in tests and Nest module lifecycle.
 *
 * Extension seam: swap the check-and-reset logic in _maybeRotateWindow()
 * for a multi-bucket or exponential-decay implementation without touching
 * the call sites. See PushStatsSnapshot for the public contract.
 *
 * USER_DECISION: window granularity — currently single 5-minute window.
 * Alternatives: 1-min buckets ×5, or exponential decay. Revisit when
 * Redis-backed cross-worker aggregation is justified (M12+).
 *
 * MAX_WORKERS quirk (documented per B1):
 * This counter is per-process. At MAX_WORKERS=4 (Railway default) each
 * worker independently tracks ~¼ of total push volume. The /api/admin/push-stats
 * endpoint returns a single worker's snapshot. Documented quirk per B1;
 * revisit when Redis-backed counter is justified.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as admin from 'firebase-admin';
import { SupabaseService } from '../supabase/supabase.service';

export interface PushPayload {
  title: string;
  body: string;
  /** Optional route to deep-link to on tap. Goes into FCM data payload as `route`. */
  route?: string;
  /** Optional metadata for the client to consume on tap. Stringified into FCM data. */
  metadata?: Record<string, string | number | boolean>;
}

/** Snapshot returned by getStats() and the /api/admin/push-stats endpoint. */
export interface PushStatsSnapshot {
  /** Length of the rolling window in seconds (currently 300 = 5 minutes). */
  window_seconds: number;
  /** Number of individual FCM tokens that received a successful delivery. */
  success: number;
  /** Number of individual FCM tokens that failed delivery, plus batch-level errors × token count. */
  failure: number;
  /** Number of sendPush() calls that were silently skipped (FCM not ready). */
  no_op: number;
  /** ISO 8601 timestamp at which this snapshot was captured. */
  observed_at_iso: string;
}

const WINDOW_MS = 300_000; // 5 minutes

interface WindowState {
  windowStart: number;
  success: number;
  failure: number;
  no_op: number;
}

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private fcmReady = false;

  /** Rolling-window counter state. Reset lazily on window expiry. */
  private window: WindowState = {
    windowStart: Date.now(),
    success: 0,
    failure: 0,
    no_op: 0,
  };

  constructor(private readonly supabaseService: SupabaseService) {}

  /**
   * Reset the window counters if the current window has expired.
   * Called on every increment path and on getStats(). Lazy — no timer needed.
   */
  private maybeRotateWindow(): void {
    if (Date.now() - this.window.windowStart > WINDOW_MS) {
      this.window = {
        windowStart: Date.now(),
        success: 0,
        failure: 0,
        no_op: 0,
      };
    }
  }

  /**
   * Return a snapshot of the current rolling-window counters.
   *
   * Per-process quirk: at MAX_WORKERS=4 this value reflects ~¼ of true
   * cluster-wide volume. Documented per B1; revisit when Redis-backed
   * counter is justified.
   */
  getStats(): PushStatsSnapshot {
    this.maybeRotateWindow();
    return {
      window_seconds: WINDOW_MS / 1000,
      success: this.window.success,
      failure: this.window.failure,
      no_op: this.window.no_op,
      observed_at_iso: new Date().toISOString(),
    };
  }

  /**
   * Lazy-init Firebase Admin SDK from the FIREBASE_SERVICE_ACCOUNT_JSON env var.
   * If the env var is missing or invalid, log a warning and disable push (DB
   * notifications still work — only the FCM/APNs delivery layer degrades).
   *
   * The service account JSON is downloaded from Firebase Console → Project
   * Settings → Service accounts → Generate new private key. Paste the entire
   * JSON object into FIREBASE_SERVICE_ACCOUNT_JSON env var (single-line, no
   * surrounding quotes if your shell needs them).
   */
  onModuleInit(): void {
    if (admin.apps.length > 0) {
      this.fcmReady = true;
      return;
    }
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      // Logged at error level so it surfaces on Railway, where LOG_LEVEL
      // defaults to 'error' and would otherwise hide a degraded push state.
      // This is a misconfiguration worth alerting on, not a quiet warn.
      this.logger.error(
        '[PushService] FIREBASE_SERVICE_ACCOUNT_JSON not set — push delivery disabled. ' +
          'In-app notifications still work; backgrounded users will not receive pushes.',
      );
      return;
    }
    try {
      const credentials = JSON.parse(raw);
      admin.initializeApp({ credential: admin.credential.cert(credentials) });
      this.fcmReady = true;
      this.logger.log('[PushService] Firebase Admin SDK initialized');
    } catch (err) {
      this.logger.error(
        `[PushService] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON: ${(err as Error).message}. ` +
          'Push delivery disabled.',
      );
    }
  }

  /**
   * Upsert a device token. If the token already exists (different user logged
   * in on the same device), it is reassigned to the new user.
   */
  async registerToken(
    userId: string,
    token: string,
    platform: string,
  ): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('device_tokens')
      .upsert(
        {
          user_id: userId,
          token,
          platform,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'token' },
      );

    if (error) {
      this.logger.error(`Failed to register token: ${error.message}`);
      throw error;
    }
  }

  /** Remove a specific device token (called on logout). */
  async unregisterToken(userId: string, token: string): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('device_tokens')
      .delete()
      .eq('user_id', userId)
      .eq('token', token);

    if (error) {
      this.logger.error(`Failed to unregister token: ${error.message}`);
    }
  }

  /** Get all tokens for a user (for sending push notifications). */
  async getTokensForUser(
    userId: string,
  ): Promise<{ token: string; platform: string }[]> {
    const { data, error } = await this.supabaseService.client
      .from('device_tokens')
      .select('token, platform')
      .eq('user_id', userId);

    if (error) {
      this.logger.error(`Failed to get tokens: ${error.message}`);
      return [];
    }

    return (data ?? []) as { token: string; platform: string }[];
  }

  /**
   * Send a push notification to all of a user's devices via FCM (Android +
   * iOS APNs through Firebase). Fail-open: if FCM isn't initialized, returns
   * silently. Invalid tokens (`messaging/registration-token-not-registered`,
   * `messaging/invalid-registration-token`) are deleted from device_tokens
   * so the next send doesn't waste a quota call.
   */
  async sendPush(userId: string, payload: PushPayload): Promise<void> {
    if (!this.fcmReady) {
      // Silent no-op — DB notification still happened upstream. Logged once
      // per onModuleInit, not per call, to avoid log noise.
      this.maybeRotateWindow();
      this.window.no_op += 1;
      return;
    }

    const tokens = await this.getTokensForUser(userId);
    if (tokens.length === 0) return;

    // FCM data payload values must be strings.
    const data: Record<string, string> = {};
    if (payload.route) data.route = payload.route;
    if (payload.metadata) {
      for (const [k, v] of Object.entries(payload.metadata)) {
        data[k] = String(v);
      }
    }

    const message: admin.messaging.MulticastMessage = {
      tokens: tokens.map((t) => t.token),
      notification: { title: payload.title, body: payload.body },
      data,
      apns: {
        payload: {
          aps: {
            sound: 'default',
            // contentAvailable enables background delivery on iOS so the app
            // can react even when not in foreground (per Apple's APNs docs).
            contentAvailable: true,
          },
        },
      },
      android: {
        priority: 'high',
        notification: { sound: 'default' },
      },
    };

    try {
      const response = await admin.messaging().sendEachForMulticast(message);

      // Per-failure diagnostic: capture each per-token error code + message +
      // platform + token prefix. Required to diagnose APNs auth / token-route
      // failures that don't trigger the invalid-token cleanup path.
      const failureDetails: string[] = [];
      response.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error) {
          const platform = tokens[idx]?.platform ?? 'unknown';
          const tokenPrefix = (tokens[idx]?.token ?? '').slice(0, 12);
          failureDetails.push(
            `${platform}:${tokenPrefix}…=${resp.error.code}(${resp.error.message})`,
          );
        }
      });

      // Part A: per-send result log (satisfies Phase 4 acceptance criterion).
      this.logger.log(
        `[PushService] sendPush userId=${userId} successCount=${response.successCount} failureCount=${response.failureCount}` +
          (failureDetails.length > 0 ? ` failures=[${failureDetails.join('; ')}]` : ''),
      );

      // Rolling-window counter: increment per-entry.
      this.maybeRotateWindow();
      response.responses.forEach((resp) => {
        if (resp.success) {
          this.window.success += 1;
        } else {
          this.window.failure += 1;
        }
      });

      // Cleanup invalid tokens — Firebase reports per-token failures; we
      // delete tokens whose error code indicates they're no longer valid.
      if (response.failureCount > 0) {
        const invalidErrors = new Set([
          'messaging/registration-token-not-registered',
          'messaging/invalid-registration-token',
          'messaging/invalid-argument',
        ]);
        const stale: string[] = [];
        response.responses.forEach((resp, idx) => {
          if (
            !resp.success &&
            resp.error &&
            invalidErrors.has(resp.error.code)
          ) {
            stale.push(tokens[idx].token);
          }
        });
        if (stale.length > 0) {
          this.logger.warn(
            `[PushService] cleaning up ${stale.length} invalid tokens for user ${userId}`,
          );
          await this.supabaseService.client
            .from('device_tokens')
            .delete()
            .in('token', stale);
        }
      }
    } catch (err) {
      // Don't throw — DB notification already succeeded; push is best-effort.
      // Count every token in the batch as failed: the entire multicast call
      // threw, so no individual token succeeded.
      this.maybeRotateWindow();
      this.window.failure += tokens.length;
      this.logger.warn(
        `[PushService] sendPush failed for user ${userId}: ${(err as Error).message}`,
      );
    }
  }
}
