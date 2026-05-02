import { Injectable, signal, computed } from '@angular/core';

/**
 * Duel-queue quota and cooldown state.
 *
 * Hydrated from `/api/subscription/status` (via ProService.loadStatus) and
 * from 429 responses on duel-queue endpoints. Lives separately from
 * ProService because the cooldown applies to free *and* pro users — it
 * shared an HTTP envelope with subscription status, not a domain.
 */
@Injectable({ providedIn: 'root' })
export class DuelQuotaService {
  /** Number of free duels remaining today. */
  readonly dailyDuelsRemaining = signal<number>(1);
  /** ISO timestamp the duel queue is blocked until (3-strike no-show cooldown), or null. */
  readonly duelQueueBlockedUntil = signal<string | null>(null);

  /** Re-evaluated every second while a cooldown is active so the Find-Duel
   *  button label / disabled state stay in sync without manual subscriptions. */
  private readonly nowTick = signal<number>(Date.now());

  /** True iff the cooldown is currently in the future. */
  readonly isDuelQueueBlocked = computed(() => {
    const until = this.duelQueueBlockedUntil();
    if (!until) return false;
    return new Date(until).getTime() > this.nowTick();
  });

  /** "HH:MM:SS" countdown until the cooldown elapses, or null. */
  readonly duelQueueRetryLabel = computed(() => {
    const until = this.duelQueueBlockedUntil();
    if (!until) return null;
    const diff = new Date(until).getTime() - this.nowTick();
    if (diff <= 0) return null;
    const totalS = Math.ceil(diff / 1000);
    const h = Math.floor(totalS / 3600);
    const m = Math.floor((totalS % 3600) / 60);
    const s = totalS % 60;
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  });

  private blockTicker?: ReturnType<typeof setInterval>;

  /**
   * Apply duel-quota fields from the `/subscription/status` response. Called
   * by ProService after a successful status load — keeps the HTTP shape in
   * one place while letting this service own the resulting state.
   */
  applyStatus(status: { daily_duels_remaining?: number; duel_queue_blocked_until?: string | null }): void {
    this.dailyDuelsRemaining.set(status.daily_duels_remaining ?? 1);
    this.applyDuelQueueBlock(status.duel_queue_blocked_until ?? null);
  }

  /** Reset all quota state — used on sign-out / account switch. */
  reset(): void {
    this.dailyDuelsRemaining.set(1);
    this.duelQueueBlockedUntil.set(null);
    this.stopBlockTicker();
  }

  /**
   * Apply (or clear) the duel-queue cooldown. Spins up a 1s ticker while a
   * block is active so the countdown computed signal updates without manual
   * subscriptions; tears it down once elapsed.
   */
  applyDuelQueueBlock(blockedUntil: string | null): void {
    if (!blockedUntil || new Date(blockedUntil).getTime() <= Date.now()) {
      this.duelQueueBlockedUntil.set(null);
      this.stopBlockTicker();
      return;
    }
    this.duelQueueBlockedUntil.set(blockedUntil);
    this.startBlockTicker();
  }

  /**
   * Convenience adapter for the Find-Duel callsites: parse retry_after out of
   * a 429 HttpErrorResponse and apply it. Returns true if the error was a
   * queue-block 429 we recognized (so callers can suppress generic error
   * toasts), false otherwise.
   */
  applyDuelQueueBlockFromError(err: unknown): boolean {
    const status = (err as { status?: number })?.status;
    if (status !== 429) return false;
    const body = (err as { error?: { retry_after?: string; message?: string } })?.error;
    const retryAfter = body?.retry_after;
    if (!retryAfter) return false;
    // Daily-limit 429 also carries retry_after but it's tomorrow's midnight.
    // Distinguish from the queue cooldown by message; daily-limit messages
    // are kept separate so we don't clobber the queue countdown signal with
    // a tomorrow-midnight value (which would mis-render the button).
    if ((body?.message ?? '').toLowerCase().includes('queue')) {
      this.applyDuelQueueBlock(retryAfter);
      return true;
    }
    return false;
  }

  private startBlockTicker(): void {
    if (this.blockTicker) return;
    this.blockTicker = setInterval(() => {
      const until = this.duelQueueBlockedUntil();
      const now = Date.now();
      this.nowTick.set(now);
      if (until && new Date(until).getTime() <= now) {
        // Cooldown elapsed — clear and stop ticking.
        this.duelQueueBlockedUntil.set(null);
        this.stopBlockTicker();
      }
    }, 1000);
  }

  private stopBlockTicker(): void {
    if (this.blockTicker) {
      clearInterval(this.blockTicker);
      this.blockTicker = undefined;
    }
  }
}
