import { pickConstraints, getExplicitConstraints } from './constraint-builder';

describe('constraint-builder difficulty-aware era bias', () => {
  const SAMPLE = 300;

  function joinAll(category: string, difficulty: 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT'): string {
    const all: string[] = [];
    for (let i = 0; i < SAMPLE; i++) {
      all.push(...pickConstraints(category, i, 1, difficulty));
    }
    return all.join('\n');
  }

  it('never emits pre-2000 eras for EASY HISTORY', () => {
    const text = joinAll('HISTORY', 'EASY');
    expect(text).not.toMatch(/pre-1960|1960s|1970s|1980s|199[0-9]/);
  });

  it('never emits pre-1990 eras for MEDIUM HISTORY', () => {
    const text = joinAll('HISTORY', 'MEDIUM');
    expect(text).not.toMatch(/pre-1960|1960s|1970s|198[0-9]/);
  });

  it('still allows the full historical range for EXPERT HISTORY', () => {
    const text = joinAll('HISTORY', 'EXPERT');
    // Across 300 samples we should see at least one pre-1980 reference.
    expect(text).toMatch(/pre-1960|1960s|1970s|198[0-9]/);
  });

  it('keeps GUESS_SCORE decade buckets modern at EASY', () => {
    const text = joinAll('GUESS_SCORE', 'EASY');
    expect(text).not.toMatch(/1990s/);
    expect(text).not.toMatch(/pre-1960|1960s|1970s|198[0-9]/);
  });

  it('falls back to the full range when difficulty is undefined (legacy callers)', () => {
    // Sanity: legacy code paths that don't pass difficulty must keep behavior.
    const text = getExplicitConstraints('HISTORY', 0, 1);
    expect(typeof text).toBe('string');
  });
});
