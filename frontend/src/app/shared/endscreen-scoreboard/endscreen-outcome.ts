// endscreen-outcome.ts
// Shared deriveOutcome() helper — call from each mode's wrapping component to
// turn raw signal values into the EndscreenOutcome union the scoreboard
// component consumes.

import type { EloTierId } from '../../core/elo-tier';
import type { EndscreenOutcome } from './endscreen-scoreboard.types';

export interface DeriveOutcomeInput {
  eloDelta?: number;
  myScore?: number | null;
  oppScore?: number | null;
  promotedTo?: EloTierId | null;
  demotedTo?: EloTierId | null;
  walkover?: boolean;
}

export function deriveOutcome(opts: DeriveOutcomeInput): EndscreenOutcome {
  if (opts.promotedTo) return 'tier-up';
  if (opts.demotedTo)  return 'tier-down';
  if (opts.walkover)   return 'walkover';

  if (opts.myScore != null && opts.oppScore != null) {
    if (opts.myScore > opts.oppScore) return 'win';
    if (opts.myScore < opts.oppScore) return 'loss';
    return 'draw';
  }

  const d = opts.eloDelta ?? 0;
  if (d > 0) return 'win';
  if (d < 0) return 'loss';
  return 'flat';
}
