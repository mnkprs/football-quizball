import { Injectable, inject } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { Capacitor } from '@capacitor/core';

/**
 * Recovery for stale-deploy chunk-load failures.
 *
 * Every deploy renames the hashed lazy chunks. A client still running the
 * previous build — a long-open tab, or a service-worker-cached shell — resolves
 * a lazy route to a chunk URL the new deploy no longer serves, and the dynamic
 * import rejects with "Failed to fetch dynamically imported module"
 * (JAVASCRIPT-ANGULAR-5, /privacy on stepover.xyz). Angular surfaces that
 * through the ErrorHandler and the navigation dies there: the route never
 * renders, so the user is left on a blank page with no way forward.
 *
 * Reloading onto a fresh index.html — and therefore the current chunk names —
 * is the only client-side cure. The cooldown is what keeps that safe: when the
 * chunk is missing for any reason OTHER than a stale build (a broken deploy, an
 * extension blocking the request, a captive portal), the reloaded page fails
 * identically, and without a guard the two would spin against each other.
 */

/** Minimum gap between two recovery reloads. Long enough that an unrecoverable
 *  failure reloads once and then stops, short enough that a tab left open
 *  across several deploys can still recover from each of them. */
export const RELOAD_COOLDOWN_MS = 30_000;

/** sessionStorage (not localStorage): the guard is per-tab, and a tab that
 *  reloads keeps its sessionStorage while a newly opened one starts clean. */
const LAST_ATTEMPT_KEY = 'so_chunk_reload_at';

/**
 * Whether `error` is a failed lazy-chunk / dynamic-import load.
 *
 * Deliberately narrow: the bare "Failed to fetch" of a dead API call must NOT
 * match, or any backend blip would reload the app out from under the user.
 * Every branch requires module/chunk wording, which only ever comes from the
 * module loader.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && (error as { name?: unknown }).name === 'ChunkLoadError') {
    return true;
  }
  const message =
    typeof error === 'string'
      ? error
      : typeof (error as { message?: unknown }).message === 'string'
        ? ((error as { message: string }).message)
        : '';
  if (!message) return false;
  return (
    // Chrome / Edge
    /failed to fetch dynamically imported module/i.test(message) ||
    // Firefox
    /error loading dynamically imported module/i.test(message) ||
    // Safari / WebKit
    /importing a module script failed/i.test(message) ||
    /unable to load module/i.test(message) ||
    // Bundler-flavoured wording (kept for @defer + any non-ESM fallback path)
    /loading (?:css )?chunk .* failed/i.test(message)
  );
}

export interface ChunkRecoveryInput {
  /** Capacitor.isNativePlatform() — true inside the iOS/Android shell. */
  readonly isNative: boolean;
  /** navigator.onLine. */
  readonly online: boolean;
  /** Timestamp of the previous recovery reload, or null if there wasn't one. */
  readonly lastAttemptAt: number | null;
  /** Date.now(). */
  readonly now: number;
}

/**
 * Pure decision for "is a reload worth attempting". Kept separate from the
 * service so the three refusals below are unit-testable without a DOM.
 *
 *   - Native: the shell's chunks ship inside the app bundle and never change
 *     under a running install, so a reload re-runs byte-identical assets. A
 *     failure there is not a stale deploy and reloading cannot fix it.
 *   - Offline: the import failed because the network is gone. Reloading throws
 *     away a working in-memory app for a page load that will fare no better.
 *   - Cooldown: the previous reload didn't fix it, so this isn't a stale build.
 *     Stop, and let the error reach Sentry instead of looping.
 */
export function shouldAttemptRecovery(input: ChunkRecoveryInput): boolean {
  if (input.isNative) return false;
  if (!input.online) return false;
  if (input.lastAttemptAt !== null && input.now - input.lastAttemptAt < RELOAD_COOLDOWN_MS) {
    return false;
  }
  return true;
}

@Injectable({ providedIn: 'root' })
export class ChunkLoadRecoveryService {
  private swUpdate = inject(SwUpdate, { optional: true });

  /**
   * Reload onto the current build if `error` is a recoverable chunk-load
   * failure. Returns whether a reload was started, so the caller can tag the
   * Sentry report — the event is still reported either way, since the rate of
   * these is the signal that says whether the fix is holding.
   */
  handle(error: unknown): boolean {
    if (!isChunkLoadError(error)) return false;
    if (typeof window === 'undefined') return false;
    if (
      !shouldAttemptRecovery({
        isNative: Capacitor.isNativePlatform(),
        online: navigator.onLine !== false,
        lastAttemptAt: this.readLastAttempt(),
        now: Date.now(),
      })
    ) {
      return false;
    }
    // No persisted guard means no way to stop a reload loop, so refuse to
    // start one. Reporting the error is the better failure mode.
    if (!this.writeLastAttempt(Date.now())) return false;
    void this.reload();
    return true;
  }

  /**
   * ngsw keeps serving the cached shell to already-loaded clients until a new
   * version is explicitly activated, so on a service-worker page a bare reload
   * would re-serve the same stale index.html and fail on the same missing
   * chunk. Activate first when an update is sitting there, then reload.
   */
  private async reload(): Promise<void> {
    if (this.swUpdate?.isEnabled) {
      try {
        const found = await this.swUpdate.checkForUpdate();
        if (found) await this.swUpdate.activateUpdate();
      } catch {
        /* SW wedged or unreachable — a plain reload is still worth a shot */
      }
    }
    this.reloadNow();
  }

  /** Seam: jsdom defines `location.reload` as non-configurable, so specs
   *  override this rather than stubbing the global. */
  protected reloadNow(): void {
    location.reload();
  }

  /** sessionStorage throws in Safari private mode and when storage is blocked;
   *  a failed read just means "no previous attempt". */
  private readLastAttempt(): number | null {
    try {
      const raw = sessionStorage.getItem(LAST_ATTEMPT_KEY);
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Returns whether the guard was actually persisted. */
  private writeLastAttempt(at: number): boolean {
    try {
      sessionStorage.setItem(LAST_ATTEMPT_KEY, String(at));
      return true;
    } catch {
      return false;
    }
  }
}
