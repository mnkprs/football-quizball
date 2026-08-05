/**
 * Prestige cosmetics catalog (Monetization v3 Phase 5 — advisory §2 #1).
 * Server-authoritative constants, exactly like POINTS_PACKS: the client never
 * names a price, a kind, or a gate — CosmeticsService resolves everything from
 * this table and passes it into the purchase_cosmetic RPC.
 *
 * Price bands (advisory): titles 150–250 · frames 300–500 · flair 650–790.
 * Anchor: 1 Point ≈ 1¢.
 *
 * The hardcore-exclusive line (requiredElo > 0) is gated on a hardcore-ELO
 * TIER threshold — profiles.elo IS the hardcore rating post-split (Phase 1)
 * — never on raw answer counts, which free-text garbage submissions can farm.
 * ELO is anomaly-protected, so the gate makes the cosmetic proof-of-skill:
 * buying it REINFORCES hardcore identity instead of diluting it.
 */

export type CosmeticKind = 'title' | 'frame' | 'flair';

export interface CosmeticDef {
  id: string;
  kind: CosmeticKind;
  name: string;
  description: string;
  /** Price in Stepover Points. */
  cost: number;
  /**
   * Minimum hardcore ELO (profiles.elo) required to purchase. 0 = ungated.
   * Always a tier threshold from the canonical 7-tier ladder (Sunday League →
   * GOAT), mirrored from frontend/src/app/core/elo-tier.ts.
   */
  requiredElo: number;
}

/** Canonical ELO tier thresholds used as cosmetic gates (elo-tier.ts). */
export const ELO_TIER_PRO = 1300; // ⚽ Pro
export const ELO_TIER_STARTING_XI = 1650; // 🎽 Starting XI
export const ELO_TIER_BALLON_DOR = 2000; // 🥇 Ballon d'Or
export const ELO_TIER_GOAT = 2400; // 🐐 GOAT

export const COSMETICS_CATALOG: readonly CosmeticDef[] = [
  // ── Titles (150–250) ──────────────────────────────────────────────────────
  {
    id: 'title_super_sub',
    kind: 'title',
    name: 'Super Sub',
    description: 'Comes off the bench and changes the game.',
    cost: 150,
    requiredElo: 0,
  },
  {
    id: 'title_tiki_taka',
    kind: 'title',
    name: 'Tiki-Taka Maestro',
    description: 'One-touch answers, total control.',
    cost: 200,
    requiredElo: 0,
  },
  {
    id: 'title_el_capitano',
    kind: 'title',
    name: 'El Capitano',
    description: 'Hardcore exclusive — armband earned at Pro tier.',
    cost: 250,
    requiredElo: ELO_TIER_PRO,
  },
  // ── Frames (300–500) ──────────────────────────────────────────────────────
  {
    id: 'frame_dressing_room',
    kind: 'frame',
    name: 'Dressing Room',
    description: 'Kit hung up, boots polished, name on the peg.',
    cost: 300,
    requiredElo: 0,
  },
  {
    id: 'frame_floodlights',
    kind: 'frame',
    name: 'Friday Night Floodlights',
    description: 'Your profile under the big-match lights.',
    cost: 380,
    requiredElo: 0,
  },
  {
    id: 'frame_golden_boot',
    kind: 'frame',
    name: 'Golden Boot',
    description: 'Hardcore exclusive — reserved for the Starting XI.',
    cost: 500,
    requiredElo: ELO_TIER_STARTING_XI,
  },
  // ── Animated flair (650–790) ──────────────────────────────────────────────
  {
    id: 'flair_trophy_parade',
    kind: 'flair',
    name: 'Trophy Parade',
    description: 'Open-top bus confetti behind your name.',
    cost: 650,
    requiredElo: 0,
  },
  {
    id: 'flair_bicycle_kick',
    kind: 'flair',
    name: 'Bicycle Kick',
    description: "Hardcore exclusive — a Ballon d'Or finish.",
    cost: 720,
    requiredElo: ELO_TIER_BALLON_DOR,
  },
  {
    id: 'flair_goat_aura',
    kind: 'flair',
    name: 'GOAT Aura',
    description: 'Hardcore exclusive — the 🐐 glow. Proof, not purchase.',
    cost: 790,
    requiredElo: ELO_TIER_GOAT,
  },
] as const;

/**
 * Streak Freeze (advisory §2 #3): fair-neutral — protects the habit metric,
 * never touches ELO or answers. 150 pts, bank capped at 2 (enforced in
 * purchase_streak_freeze + a CHECK constraint). Constants live here because
 * stepovr.constants.ts is owned by the Shop/ads pass.
 */
export const STREAK_FREEZE_COST = 150;
export const STREAK_FREEZE_BANK_CAP = 2;
