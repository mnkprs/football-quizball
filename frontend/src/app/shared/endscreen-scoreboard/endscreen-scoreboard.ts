// endscreen-scoreboard.ts
// Direction A — Stadium Scoreboard. Shared end-game screen for all four modes.
//
// Drop into frontend/src/app/shared/endscreen-scoreboard/.
// See README.md in the same folder for per-mode wire-up.

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  OnDestroy,
  output,
  signal,
} from '@angular/core';
import { CommonModule, DecimalPipe, UpperCasePipe } from '@angular/common';
import { PrimaryBtnComponent } from '../primary-btn/primary-btn';
import { EndscreenTierRailComponent } from './endscreen-tier-rail';
import { EndscreenFeatureBlockComponent } from './endscreen-feature-block';
import { EndscreenConfettiComponent } from './endscreen-confetti';
import type {
  EndscreenConfig,
  EndscreenMode,
  EndscreenOutcome,
  EndscreenPlayer,
} from './endscreen-scoreboard.types';

const TICKER_DURATION_MS = 1100;
const TICKER_DELAY_MS = 200;

@Component({
  selector: 'app-endscreen-scoreboard',
  standalone: true,
  imports: [
    CommonModule,
    DecimalPipe,
    UpperCasePipe,
    PrimaryBtnComponent,
    EndscreenTierRailComponent,
    EndscreenFeatureBlockComponent,
    EndscreenConfettiComponent,
  ],
  templateUrl: './endscreen-scoreboard.html',
  styleUrl: './endscreen-scoreboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'endscreen-scoreboard-host' },
})
export class EndscreenScoreboardComponent implements OnDestroy {

  /** All data + mode in one signal. Components hand us a single config. */
  config = input.required<EndscreenConfig>();

  primaryClick = output<void>();   // "Play Again" / "Rematch"
  secondaryClick = output<void>(); // "Find New" (duel) / hidden otherwise
  shareClick = output<void>();
  homeClick = output<void>();

  // ── Derived: outcome → accent color ───────────────────────────────────────
  readonly accentColor = computed(() => {
    const o = this.config().outcome;
    switch (o) {
      case 'win':       return 'var(--color-win, #22C55E)';
      case 'tier-up':   return 'var(--color-accent, #007AFF)';
      case 'loss':
      case 'tier-down': return 'var(--color-loss, #ef4444)';
      case 'draw':      return 'var(--color-draw, #eab308)';
      case 'flat':      return 'var(--color-fg-muted, #6b7a8d)';
      case 'walkover':  return 'var(--color-warning, #FF9500)';
    }
  });

  // ── Derived: ELO delta from inputs ────────────────────────────────────────
  readonly eloDelta = computed(() => {
    const c = this.config();
    if (c.eloFrom == null || c.eloTo == null) return 0;
    return c.eloTo - c.eloFrom;
  });

  readonly hasElo = computed(() => {
    const c = this.config();
    return c.eloFrom != null && c.eloTo != null;
  });

  // ── Animated tickers ──────────────────────────────────────────────────────
  // Numbers we count up: eloTo, eloDelta, scoreMe, scoreOp.
  readonly tickerEloTo   = signal(0);
  readonly tickerEloDelta = signal(0);
  readonly tickerScoreMe = signal(0);
  readonly tickerScoreOp = signal(0);

  constructor() {
    effect(() => {
      const c = this.config();
      const animate = c.animate !== false;
      if (animate) {
        this.runTicker(this.tickerEloTo,    c.eloFrom ?? 0, c.eloTo ?? 0);
        this.runTicker(this.tickerEloDelta, 0,              this.eloDelta());
        this.runTicker(this.tickerScoreMe,  0,              this.meScore());
        this.runTicker(this.tickerScoreOp,  0,              this.opScore());
      } else {
        this.tickerEloTo.set(c.eloTo ?? 0);
        this.tickerEloDelta.set(this.eloDelta());
        this.tickerScoreMe.set(this.meScore());
        this.tickerScoreOp.set(this.opScore());
      }
    });
  }

  private rafHandles: number[] = [];

  private runTicker(target: ReturnType<typeof signal<number>>, from: number, to: number): void {
    // Cancel prior animation on the same signal — last-write-wins.
    const startedAt = performance.now() + TICKER_DELAY_MS;
    const step = (now: number) => {
      const t = Math.max(0, now - startedAt);
      const k = Math.min(1, t / TICKER_DURATION_MS);
      const eased = 1 - Math.pow(1 - k, 3); // easeOutCubic
      const v = from + (to - from) * eased;
      target.set(Math.round(v));
      if (k < 1) this.rafHandles.push(requestAnimationFrame(step));
      else      target.set(to);
    };
    target.set(from);
    this.rafHandles.push(requestAnimationFrame(step));
  }

  // ── Mode role helpers ─────────────────────────────────────────────────────
  readonly isSoloMode = computed(() => {
    const m = this.config().mode;
    return m === 'logo-solo' || m === 'solo';
  });

  readonly isVersusMode = computed(() => {
    const m = this.config().mode;
    return m === 'duel' || m === 'two-player';
  });

  readonly isDuelMode    = computed(() => this.config().mode === 'duel');
  readonly isTwoPMode    = computed(() => this.config().mode === 'two-player');

  // ── Scoreline (versus modes) ──────────────────────────────────────────────
  readonly meScore = computed(() => {
    const c = this.config();
    if (c.me) return c.me.score;
    if (c.players) return c.players[0].score;
    return 0;
  });
  readonly opScore = computed(() => {
    const c = this.config();
    if (c.opponent) return c.opponent.score;
    if (c.players) return c.players[1].score;
    return 0;
  });
  readonly meWon = computed(() => this.meScore() > this.opScore());
  readonly opWon = computed(() => this.opScore() > this.meScore());

  readonly mePlayer = computed<EndscreenPlayer | null>(() => {
    const c = this.config();
    return c.me ?? c.players?.[0] ?? null;
  });
  readonly opPlayer = computed<EndscreenPlayer | null>(() => {
    const c = this.config();
    return c.opponent ?? c.players?.[1] ?? null;
  });

  // ── Accuracy (solo modes) ─────────────────────────────────────────────────
  readonly accuracyPct = computed(() => {
    const c = this.config();
    if (!c.total || c.total <= 0) return 0;
    return Math.round(((c.correct ?? 0) / c.total) * 100);
  });

  // ── Header strap ──────────────────────────────────────────────────────────
  readonly contextLabel = computed(() => {
    const c = this.config();
    if (c.contextLabel) return c.contextLabel;
    switch (c.mode) {
      case 'logo-solo':  return 'Logo Quiz · Solo';
      case 'solo':       return 'Sunday League · Solo';
      case 'duel':       return 'Logo Quiz · Duel';
      case 'two-player': return '2-Player · Local';
    }
  });

  // ── Title + verdict copy ──────────────────────────────────────────────────
  readonly verdictHeadline = computed(() => {
    const c = this.config();
    if (c.headline) return c.headline;
    return this.deriveVerdict().headline;
  });
  readonly verdictSubline = computed(() => {
    const c = this.config();
    if (c.subline !== undefined) return c.subline;
    return this.deriveVerdict().sub;
  });

  private deriveVerdict(): { headline: string; sub: string } {
    const c = this.config();
    const o = c.outcome;
    const d = this.eloDelta();
    if (o === 'tier-up')   return { headline: 'Promoted.',  sub: 'A new tier unlocked.' };
    if (o === 'tier-down') return { headline: 'Demoted.',   sub: 'Climb back. The ladder waits.' };
    if (o === 'walkover')  return { headline: 'Walkover.',  sub: 'Opponent left. Full points.' };
    if (o === 'flat')      return { headline: 'Held the line.', sub: 'No swing today.' };
    if (this.isVersusMode()) {
      const margin = this.meScore() - this.opScore();
      if (o === 'draw') return { headline: 'All square.', sub: 'Even contest, even points.' };
      if (margin >= 5)  return { headline: 'Comfortable.', sub: 'Statement performance.' };
      if (margin >= 3)  return { headline: 'Stylish win.', sub: 'Controlled tempo throughout.' };
      if (margin > 0)   return { headline: 'Edged it.',    sub: 'A scrap. You took the points.' };
      if (margin <= -5) return { headline: 'Tough lesson.', sub: 'Reset. Run it back.' };
      if (margin <= -3) return { headline: 'Outplayed.',    sub: 'Tighten up. Next match.' };
      return                    { headline: 'So close.',    sub: 'A point in it. Just a point.' };
    }
    // Solo
    if (d >= 40) return { headline: 'Strong session.', sub: 'Numbers up. Form looks good.' };
    if (d >= 15) return { headline: 'Solid hour.',     sub: 'Climbed the table.' };
    if (d > 0)   return { headline: 'Nudged up.',      sub: 'Inches forward.' };
    if (d < -25) return { headline: 'Tough one.',      sub: 'Shake it off. Back to the drawing board.' };
    if (d < 0)   return { headline: 'Slipped.',        sub: 'Tiny drop. Recoverable.' };
    return         { headline: 'Match complete.',     sub: '' };
  }

  // ── Promotion / demotion ribbon ───────────────────────────────────────────
  readonly showPromotionRibbon = computed(() => this.config().outcome === 'tier-up');
  readonly showDemotionRibbon  = computed(() => this.config().outcome === 'tier-down');
  readonly showWalkoverRibbon  = computed(() => this.config().outcome === 'walkover');

  // ── Confetti / camera-flash trigger flags ─────────────────────────────────
  readonly showConfetti = computed(() => {
    const c = this.config();
    if (c.outcome === 'tier-up' || c.newRecord) return true;
    if (c.outcome === 'win' && this.isSoloMode() && this.eloDelta() >= 40) return true;
    if (c.outcome === 'win' && this.isVersusMode() && (this.meScore() - this.opScore()) >= 5) return true;
    return false;
  });

  readonly confettiAccent = computed(() => {
    const c = this.config();
    return c.outcome === 'tier-up' || c.newRecord ? '#e6a800' : this.accentColor();
  });

  readonly showCameraFlashes = computed(() => this.config().outcome === 'win');

  // ── Primary button label per mode ─────────────────────────────────────────
  readonly primaryLabel = computed(() => {
    const m = this.config().mode;
    return m === 'duel' || m === 'two-player' ? 'Rematch' : 'Play Again';
  });

  // ── Trackers ──────────────────────────────────────────────────────────────
  ngOnDestroy(): void {
    this.rafHandles.forEach(cancelAnimationFrame);
    this.rafHandles = [];
  }

  // Template event passthroughs
  onPrimary()   { this.primaryClick.emit(); }
  onSecondary() { this.secondaryClick.emit(); }
  onShare()     { this.shareClick.emit(); }
  onHome()      { this.homeClick.emit(); }
}
