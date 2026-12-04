// endscreen-scoreboard.types.ts
// Shared types for <app-endscreen-scoreboard>.
// Drop into frontend/src/app/shared/endscreen-scoreboard/ alongside the component.

import type { EloTier } from '../../core/elo-tier';

export type EndscreenMode =
  | 'logo-solo'    // Logo Quiz Solo — single player, ELO climb, logo grid run
  | 'solo'         // Solo Ranked  — single player, ELO climb, question history
  | 'duel'         // Logo Quiz Duel — 1v1 online, scoreline + ELO + XP + rank
  | 'two-player';  // 2-Player (categories board) — local or online, no ELO

export type EndscreenOutcome =
  | 'win'        // decisive win
  | 'loss'       // decisive loss
  | 'draw'       // tie (duel & 2P only)
  | 'flat'       // +0 ELO (ranked modes only)
  | 'walkover'   // opponent disconnected mid-match (duel & 2P only)
  | 'tier-up'    // promotion ceremony
  | 'tier-down'; // demotion

/** Versus-mode player profile (duel & 2-player). */
export interface EndscreenPlayer {
  name: string;
  score: number;
  /** Used to color the avatar ring. Optional. */
  tier?: EloTier;
  /** Initials override; defaults to first 2 chars of name. */
  initials?: string;
}

/** Feature block plugged into the bottom slot (Direction A, one per match). */
export type EndscreenFeature =
  | { kind: 'hot-category'; label: string; meta: string }
  | { kind: 'quest';        title: string; from: number; to: number; target: number }
  | { kind: 'weekly-arc';   matchesToday: number; target: number; streakDay: number }
  | { kind: 'pace-graph';   meSeconds: number[]; oppSeconds: number[]; meName?: string; oppName?: string }
  | { kind: 'none' };

/** All inputs the scoreboard needs. Each mode's wrapping component
 *  produces this from its existing store / signals. */
export interface EndscreenConfig {
  mode: EndscreenMode;
  outcome: EndscreenOutcome;

  /** Optional override; defaults derived from outcome+delta+margin. */
  headline?: string;
  subline?: string;

  /** ELO modes (logo-solo, solo, duel). Omit for two-player. */
  eloFrom?: number;
  eloTo?: number;
  /** Pre-computed tier-from / tier-to (use getEloTier() at the call site). */
  tierFrom?: EloTier;
  tierTo?: EloTier;
  /** Threshold of the next tier above tierTo (use nextTierThreshold()). null = top tier. */
  nextTierAt?: number | null;

  /** Solo-style stats (logo-solo & solo). */
  correct?: number;
  total?: number;
  timeLabel?: string;
  /** Logo-solo streak run: the run's best streak (adds a stat) and whether it beat the saved best. */
  bestStreak?: number;
  newRecord?: boolean;

  /** Duel-style versus block. */
  me?: EndscreenPlayer;
  opponent?: EndscreenPlayer;
  /** Duel extras. */
  xpGained?: number;
  rankDelta?: number | null;
  rankAfter?: number | null;
  /** Walkover-specific: how the duel ended ('opp-left' | 'self-left'). */
  walkoverSide?: 'opp-left' | 'self-left';

  /** 2-Player. */
  players?: [EndscreenPlayer, EndscreenPlayer];
  /** Optional per-category breakdown. */
  categories?: Array<{ label: string; p1: number; p2: number; max: number }>;

  /** Feature block (pick the one most relevant; see README for priority rules). */
  feature?: EndscreenFeature;

  /** Header strap label (e.g. "Logo Quiz · Solo"). Auto-derived from mode if omitted. */
  contextLabel?: string;

  /** Background image. Defaults to a stadium photo. */
  backdropSrc?: string;

  /** Treat numbers as freshly-changed and animate them on entry. Default true. */
  animate?: boolean;
}
