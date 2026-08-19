import { signal } from '@angular/core';

export interface GameTimer {
  readonly timeLeft: ReturnType<typeof signal<number>>;
  start(seconds: number, onExpire: () => void): void;
  /** Freeze a running countdown, keeping the remaining time. No-op unless running. */
  pause(): void;
  /** Continue a paused countdown from its remaining time. No-op unless paused. */
  resume(): void;
  stop(): void;
  destroy(): void;
}

export function createGameTimer(): GameTimer {
  const timeLeft = signal(0);
  let interval: ReturnType<typeof setInterval> | null = null;
  let startedAt = 0;
  let duration = 0;
  let onExpireCb: (() => void) | null = null;
  /** Seconds left at pause() time (fractional — resume must not round away
   *  sub-second remainders), or null when not paused. */
  let pausedRemaining: number | null = null;

  function clearTick(): void {
    if (interval) {
      clearInterval(interval);
      interval = null;
    }
  }

  function run(seconds: number, onExpire: () => void): void {
    clearTick();
    duration = seconds;
    onExpireCb = onExpire;
    timeLeft.set(Math.ceil(seconds));

    startedAt = Date.now();

    interval = setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      timeLeft.set(Math.max(0, Math.ceil(duration - elapsed)));

      if (elapsed >= duration) {
        clearTick();
        onExpire();
      }
    }, 1000);
  }

  function stop(): void {
    clearTick();
    pausedRemaining = null;
  }

  return {
    timeLeft,
    start(seconds: number, onExpire: () => void): void {
      pausedRemaining = null;
      run(seconds, onExpire);
    },
    pause(): void {
      if (!interval) return; // never started, stopped, expired, or already paused
      pausedRemaining = Math.max(0, duration - (Date.now() - startedAt) / 1000);
      clearTick();
    },
    resume(): void {
      if (pausedRemaining === null || !onExpireCb) return;
      const remaining = pausedRemaining;
      pausedRemaining = null;
      run(remaining, onExpireCb);
    },
    stop,
    destroy(): void {
      stop();
    },
  };
}
