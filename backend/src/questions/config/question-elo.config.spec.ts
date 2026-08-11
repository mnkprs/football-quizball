/**
 * shrinkProvisionalQuestionElo — the maturity-shrinkage blend for provisional
 * learned ratings (question-Elo flag prereq 1/3, PR #358 review):
 *
 *   effective = bandSeed + (learned − bandSeed) × min(1, elo_games / MATURE_ELO_GAMES)
 *
 * The load-bearing invariants: 0 (or missing) rated games means the band seed
 * verbatim — an immature rating must not steer player ELO at all — and
 * MATURE_ELO_GAMES rated games means the learned value verbatim, with a
 * linear walk between and a hard cap past maturity.
 */
import {
  MATURE_ELO_GAMES,
  shrinkProvisionalQuestionElo,
} from './question-elo.config';

describe('shrinkProvisionalQuestionElo', () => {
  const SEED = 1100; // MEDIUM band seed
  const LEARNED = 1500;

  it('returns the band seed verbatim at 0 rated games', () => {
    expect(shrinkProvisionalQuestionElo(SEED, LEARNED, 0)).toBe(SEED);
  });

  it('treats missing elo_games (null/undefined) as 0 — the safe prior', () => {
    expect(shrinkProvisionalQuestionElo(SEED, LEARNED, null)).toBe(SEED);
    expect(shrinkProvisionalQuestionElo(SEED, LEARNED, undefined)).toBe(SEED);
  });

  it('returns the learned value verbatim at exactly MATURE_ELO_GAMES', () => {
    expect(shrinkProvisionalQuestionElo(SEED, LEARNED, MATURE_ELO_GAMES)).toBe(
      LEARNED,
    );
  });

  it('caps maturity at 1 — far past MATURE_ELO_GAMES stays the learned value', () => {
    expect(
      shrinkProvisionalQuestionElo(SEED, LEARNED, MATURE_ELO_GAMES * 10),
    ).toBe(LEARNED);
  });

  it('blends linearly at half maturity', () => {
    const half = Math.round(SEED + (LEARNED - SEED) * 0.5);
    expect(
      shrinkProvisionalQuestionElo(SEED, LEARNED, MATURE_ELO_GAMES / 2),
    ).toBe(half);
  });

  it('walks the blend monotonically from seed toward learned as games grow', () => {
    let prev = -Infinity;
    for (let games = 0; games <= MATURE_ELO_GAMES; games++) {
      const value = shrinkProvisionalQuestionElo(SEED, LEARNED, games);
      expect(value).toBeGreaterThanOrEqual(prev);
      expect(value).toBeGreaterThanOrEqual(SEED);
      expect(value).toBeLessThanOrEqual(LEARNED);
      prev = value;
    }
  });

  it('shrinks symmetrically when the learned value is BELOW the seed', () => {
    const learnedBelow = 700;
    expect(shrinkProvisionalQuestionElo(SEED, learnedBelow, 0)).toBe(SEED);
    expect(
      shrinkProvisionalQuestionElo(SEED, learnedBelow, MATURE_ELO_GAMES),
    ).toBe(learnedBelow);
    expect(
      shrinkProvisionalQuestionElo(SEED, learnedBelow, MATURE_ELO_GAMES / 2),
    ).toBe(Math.round(SEED + (learnedBelow - SEED) * 0.5));
  });

  it('clamps negative elo_games to 0 rather than extrapolating past the seed', () => {
    expect(shrinkProvisionalQuestionElo(SEED, LEARNED, -5)).toBe(SEED);
  });

  it('is the identity when learned already equals the seed', () => {
    expect(shrinkProvisionalQuestionElo(SEED, SEED, 7)).toBe(SEED);
  });
});
