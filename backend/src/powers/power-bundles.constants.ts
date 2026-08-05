import { PowerKey } from './powers.constants';

/**
 * Combined power bundles (Shop v2). Server-authoritative like POWER_CATALOG
 * and COSMETICS_CATALOG: the client only ever names a bundle id + a per-tap
 * requestId — prices and contents live HERE and are passed to the
 * purchase_power_bundle RPC by the backend, never by the client.
 *
 * Pricing: `listPrice` is the à-la-carte reference (sum of the contents at
 * POWER_CATALOG ×1 prices) and `price` is what is actually charged —
 * `savePercent` = round((1 − price / listPrice) × 100), display-only.
 */
export interface PowerBundleLine {
  power: PowerKey;
  count: number;
}

export interface PowerBundleDef {
  id: string;
  name: string;
  /** Shop shelf label (Starter / Duels / Logo Quiz / Solo / Everything). */
  tag: string;
  contents: ReadonlyArray<PowerBundleLine>;
  /** À-la-carte reference: sum of contents at ×1 catalog prices. */
  listPrice: number;
  /** The only number ever charged (Stepover Points). */
  price: number;
  /** round((1 − price / listPrice) × 100) — display only. */
  savePercent: number;
  /**
   * Contains `skip` (a duel-only power) → sellable only while the
   * `powers.duel` feature flag is ON. Derived, never hand-set: the GET
   * catalog filter AND the purchase 403 both key off this.
   */
  requiresDuelFlag: boolean;
}

function defineBundle(
  def: Omit<PowerBundleDef, 'requiresDuelFlag'>,
): PowerBundleDef {
  return {
    ...def,
    requiresDuelFlag: def.contents.some((line) => line.power === 'skip'),
  };
}

export const POWER_BUNDLES: ReadonlyArray<PowerBundleDef> = [
  defineBundle({
    id: 'first_touch',
    name: 'First Touch',
    tag: 'Starter',
    contents: [
      { power: 'fifty_fifty', count: 1 },
      { power: 'double_points', count: 1 },
      { power: 'skip', count: 1 },
    ],
    listPrice: 150,
    price: 120,
    savePercent: 20,
  }),
  defineBundle({
    id: 'derby_day',
    name: 'Derby Day',
    tag: 'Duels',
    contents: [
      { power: 'skip', count: 3 },
      { power: 'double_points', count: 3 },
    ],
    listPrice: 330,
    price: 250,
    savePercent: 24,
  }),
  defineBundle({
    id: 'crest_collector',
    name: 'Crest Collector',
    tag: 'Logo Quiz',
    contents: [
      { power: 'letter_reveal', count: 5 },
      { power: 'double_points', count: 5 },
    ],
    listPrice: 425,
    price: 330,
    savePercent: 22,
  }),
  defineBundle({
    id: 'match_winner',
    name: 'Match Winner',
    tag: 'Solo',
    contents: [
      { power: 'fifty_fifty', count: 5 },
      { power: 'double_points', count: 5 },
    ],
    listPrice: 450,
    price: 350,
    savePercent: 22,
  }),
  defineBundle({
    id: 'full_kit',
    name: 'Full Kit',
    tag: 'Everything',
    contents: [
      { power: 'fifty_fifty', count: 10 },
      { power: 'double_points', count: 10 },
      { power: 'skip', count: 5 },
      { power: 'letter_reveal', count: 5 },
    ],
    listPrice: 1375,
    price: 950,
    savePercent: 31,
  }),
];

/** id → def lookup for the purchase path. */
export const POWER_BUNDLES_BY_ID: ReadonlyMap<string, PowerBundleDef> =
  new Map(POWER_BUNDLES.map((bundle) => [bundle.id, bundle]));
