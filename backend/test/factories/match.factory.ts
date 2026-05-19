// Typed builder for `match_history` rows. Use for any spec that asserts
// against persisted match outcomes (duel results, online games, BR finals).

export interface MatchFixture {
  id: string;
  player1_id: string;
  player2_id: string | null;
  winner_id: string | null;
  player1_score: number;
  player2_score: number;
  match_mode: 'duel' | 'online' | 'battle_royale' | 'mayhem' | 'blitz' | 'solo';
  played_at: string;
  detail_snapshot: Record<string, unknown> | null;
}

const DEFAULT: MatchFixture = {
  id: '00000000-0000-0000-0000-0000000000aa',
  player1_id: '00000000-0000-0000-0000-000000000001',
  player2_id: '00000000-0000-0000-0000-000000000002',
  winner_id: '00000000-0000-0000-0000-000000000001',
  player1_score: 5,
  player2_score: 3,
  match_mode: 'duel',
  played_at: '2026-01-01T00:00:00.000Z',
  detail_snapshot: null,
};

export function makeMatch(overrides: Partial<MatchFixture> = {}): MatchFixture {
  return { ...DEFAULT, ...overrides };
}
