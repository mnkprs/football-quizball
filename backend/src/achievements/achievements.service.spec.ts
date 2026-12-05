import { Test, TestingModule } from '@nestjs/testing';
import { AchievementsService, getEloTier, AchievementContext } from './achievements.service';
import { SupabaseService } from '../supabase/supabase.service';

function buildMockSupabase(alreadyEarned: Set<string> = new Set()) {
  return {
    getUserAchievementIds: jest.fn().mockResolvedValue(alreadyEarned),
    awardAchievement: jest.fn().mockResolvedValue(undefined),
    getProfile: jest.fn().mockResolvedValue(null),
  };
}

describe('getEloTier', () => {
  it.each([
    [500, 'sunday_league', '#6b7280', 'Sunday League'],
    [600, 'sunday_league', '#6b7280', 'Sunday League'],
    [749, 'sunday_league', '#6b7280', 'Sunday League'],
    [750, 'academy', '#b45309', 'Academy'],
    [900, 'academy', '#b45309', 'Academy'],
    [999, 'academy', '#b45309', 'Academy'],
    [1000, 'substitute', '#94a3b8', 'Substitute'],
    [1100, 'substitute', '#94a3b8', 'Substitute'],
    [1299, 'substitute', '#94a3b8', 'Substitute'],
    [1300, 'pro', '#10b981', 'Pro'],
    [1500, 'pro', '#10b981', 'Pro'],
    [1649, 'pro', '#10b981', 'Pro'],
    [1650, 'starting_xi', '#2563eb', 'Starting XI'],
    [1800, 'starting_xi', '#2563eb', 'Starting XI'],
    [1999, 'starting_xi', '#2563eb', 'Starting XI'],
    [2000, 'ballon_dor', '#eab308', "Ballon d'Or"],
    [2200, 'ballon_dor', '#eab308', "Ballon d'Or"],
    [2399, 'ballon_dor', '#eab308', "Ballon d'Or"],
    [2400, 'goat', '#e8ff7a', 'GOAT'],
    [3000, 'goat', '#e8ff7a', 'GOAT'],
  ])(
    'elo=%i → tier=%s, color=%s, label=%s',
    (elo, expectedTier, expectedColor, expectedLabel) => {
      const result = getEloTier(elo);
      expect(result).toEqual({
        tier: expectedTier,
        color: expectedColor,
        label: expectedLabel,
      });
    },
  );

  it('returns sunday_league for values below 500', () => {
    expect(getEloTier(0)).toEqual({ tier: 'sunday_league', color: '#6b7280', label: 'Sunday League' });
    expect(getEloTier(499)).toEqual({ tier: 'sunday_league', color: '#6b7280', label: 'Sunday League' });
  });
});

describe('AchievementsService', () => {
  let service: AchievementsService;
  let mockSupabase: ReturnType<typeof buildMockSupabase>;

  beforeEach(async () => {
    mockSupabase = buildMockSupabase();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AchievementsService,
        { provide: SupabaseService, useValue: mockSupabase },
      ],
    }).compile();

    service = module.get<AchievementsService>(AchievementsService);
  });

  describe('checkAndAward — solo game achievements', () => {
    it('awards first_solo_win when soloGamesPlayed >= 1', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 1 });
      expect(awarded).toContain('first_solo_win');
    });

    it('awards solo_10_games when soloGamesPlayed >= 10', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 10 });
      expect(awarded).toContain('first_solo_win');
      expect(awarded).toContain('solo_10_games');
    });

    it('awards solo_50_games when soloGamesPlayed >= 50', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 50 });
      expect(awarded).toContain('solo_50_games');
    });

    it('awards solo_100_games when soloGamesPlayed >= 100', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 100 });
      expect(awarded).toContain('solo_100_games');
    });

    it('awards solo_500_games when soloGamesPlayed >= 500', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 500 });
      expect(awarded).toContain('solo_500_games');
    });

    it('does not award solo_10_games when soloGamesPlayed < 10', async () => {
      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 9 });
      expect(awarded).not.toContain('solo_10_games');
    });
  });

  describe('checkAndAward — already earned skipping', () => {
    it('does not re-award achievements the user already has', async () => {
      mockSupabase.getUserAchievementIds.mockResolvedValue(
        new Set(['first_solo_win', 'solo_10_games']),
      );

      const awarded = await service.checkAndAward('user-1', { soloGamesPlayed: 50 });

      expect(awarded).not.toContain('first_solo_win');
      expect(awarded).not.toContain('solo_10_games');
      expect(awarded).toContain('solo_50_games');
    });
  });

  describe('checkAndAward — ELO tier achievements', () => {
    it('awards all ELO thresholds at or below currentElo=1300', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1300 });

      expect(awarded).toContain('elo_750');
      expect(awarded).toContain('elo_1000');
      expect(awarded).toContain('elo_1200');
      expect(awarded).toContain('elo_1300');
    });

    it('does not award ELO thresholds above currentElo=1300', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1300 });

      expect(awarded).not.toContain('elo_1400');
      expect(awarded).not.toContain('elo_1600');
      expect(awarded).not.toContain('elo_1650');
      expect(awarded).not.toContain('elo_1800');
      expect(awarded).not.toContain('elo_2000');
      expect(awarded).not.toContain('elo_2400');
    });
  });

  describe('checkAndAward — streak logic', () => {
    it('uses maxCorrectStreak over currentStreak when both are provided', async () => {
      const awarded = await service.checkAndAward('user-1', {
        maxCorrectStreak: 10,
        currentStreak: 3,
      });

      expect(awarded).toContain('streak_3');
      expect(awarded).toContain('streak_10');
      expect(awarded).not.toContain('streak_25');
    });

    it('falls back to currentStreak when maxCorrectStreak is undefined', async () => {
      const awarded = await service.checkAndAward('user-1', {
        currentStreak: 5,
      });

      expect(awarded).toContain('streak_3');
      expect(awarded).not.toContain('streak_10');
    });

    it('awards streak_3 and streak_10 but not streak_25 for streak=10', async () => {
      const awarded = await service.checkAndAward('user-1', {
        maxCorrectStreak: 10,
      });

      expect(awarded).toContain('streak_3');
      expect(awarded).toContain('streak_10');
      expect(awarded).not.toContain('streak_25');
    });
  });

  describe('checkAndAward — empty context', () => {
    it('awards nothing when context is empty', async () => {
      const awarded = await service.checkAndAward('user-1', {});

      expect(awarded).toEqual([]);
    });

    it('does not call awardAchievement when nothing is awarded', async () => {
      await service.checkAndAward('user-1', {});

      expect(mockSupabase.awardAchievement).not.toHaveBeenCalled();
    });
  });

  describe('checkAndAward — calls awardAchievement for each new achievement', () => {
    it('calls awardAchievement once per newly awarded achievement', async () => {
      const awarded = await service.checkAndAward('user-1', {
        soloGamesPlayed: 10,
        currentElo: 750,
      });

      expect(mockSupabase.awardAchievement).toHaveBeenCalledTimes(awarded.length);

      for (const id of awarded) {
        expect(mockSupabase.awardAchievement).toHaveBeenCalledWith('user-1', id);
      }
    });

    it('calls awardAchievement with correct userId and achievement id', async () => {
      await service.checkAndAward('user-42', { soloGamesPlayed: 1 });

      expect(mockSupabase.awardAchievement).toHaveBeenCalledWith(
        'user-42',
        'first_solo_win',
      );
    });
  });

  // ── Accuracy ────────────────────────────────────────────────────────────────

  describe('checkAndAward — accuracy achievements', () => {
    it.each([
      ['accuracy_80', 80],
      ['accuracy_90', 90],
    ])('awards %s when soloAccuracy >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { soloAccuracy: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award accuracy_80 when soloAccuracy = 79', async () => {
      const awarded = await service.checkAndAward('user-1', { soloAccuracy: 79 });
      expect(awarded).not.toContain('accuracy_80');
    });

    it('does not award accuracy_90 when soloAccuracy = 89', async () => {
      const awarded = await service.checkAndAward('user-1', { soloAccuracy: 89 });
      expect(awarded).not.toContain('accuracy_90');
    });
  });

  // ── Blitz scores ────────────────────────────────────────────────────────────

  describe('checkAndAward — blitz score achievements', () => {
    it.each([
      ['blitz_50', 50],
      ['blitz_100', 100],
      ['blitz_150', 150],
    ])('awards %s when blitzBestScore >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { blitzBestScore: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award blitz_50 when blitzBestScore = 49', async () => {
      const awarded = await service.checkAndAward('user-1', { blitzBestScore: 49 });
      expect(awarded).not.toContain('blitz_50');
    });

    it('awards blitz_50 and blitz_100 but not blitz_150 when score = 100', async () => {
      const awarded = await service.checkAndAward('user-1', { blitzBestScore: 100 });
      expect(awarded).toContain('blitz_50');
      expect(awarded).toContain('blitz_100');
      expect(awarded).not.toContain('blitz_150');
    });
  });

  // ── Mayhem ──────────────────────────────────────────────────────────────────

  describe('checkAndAward — mayhem achievements', () => {
    it('awards mayhem_master when mayhemGamesPlayed >= 10', async () => {
      const awarded = await service.checkAndAward('user-1', { mayhemGamesPlayed: 10 });
      expect(awarded).toContain('mayhem_master');
    });

    it('does not award mayhem_master when mayhemGamesPlayed = 9', async () => {
      const awarded = await service.checkAndAward('user-1', { mayhemGamesPlayed: 9 });
      expect(awarded).not.toContain('mayhem_master');
    });
  });

  // ── Match wins ──────────────────────────────────────────────────────────────

  describe('checkAndAward — match win achievements', () => {
    it.each([
      ['match_winner', 1],
      ['match_10_wins', 10],
      ['match_50_wins', 50],
    ])('awards %s when matchWins >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { matchWins: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award match_winner when matchWins = 0', async () => {
      const awarded = await service.checkAndAward('user-1', { matchWins: 0 });
      expect(awarded).not.toContain('match_winner');
    });

    it('does not award match_10_wins when matchWins = 9', async () => {
      const awarded = await service.checkAndAward('user-1', { matchWins: 9 });
      expect(awarded).not.toContain('match_10_wins');
    });

    it('does not award match_50_wins when matchWins = 49', async () => {
      const awarded = await service.checkAndAward('user-1', { matchWins: 49 });
      expect(awarded).not.toContain('match_50_wins');
    });
  });

  // ── Duel achievements ───────────────────────────────────────────────────────

  describe('checkAndAward — duel achievements', () => {
    it.each([
      ['first_duel', { duelGamesPlayed: 1 }, undefined],
      ['duel_5_wins', { duelWins: 5 }, undefined],
      ['duel_50_wins', { duelWins: 50 }, undefined],
      ['duel_100_wins', { duelWins: 100 }, undefined],
    ])('awards %s on happy path', async (id, ctx) => {
      const awarded = await service.checkAndAward('user-1', ctx);
      expect(awarded).toContain(id);
    });

    it('does not award first_duel when duelGamesPlayed = 0', async () => {
      const awarded = await service.checkAndAward('user-1', { duelGamesPlayed: 0 });
      expect(awarded).not.toContain('first_duel');
    });

    it('does not award duel_5_wins when duelWins = 4', async () => {
      const awarded = await service.checkAndAward('user-1', { duelWins: 4 });
      expect(awarded).not.toContain('duel_5_wins');
    });

    it('does not award duel_50_wins when duelWins = 49', async () => {
      const awarded = await service.checkAndAward('user-1', { duelWins: 49 });
      expect(awarded).not.toContain('duel_50_wins');
    });

    it('does not award duel_100_wins when duelWins = 99', async () => {
      const awarded = await service.checkAndAward('user-1', { duelWins: 99 });
      expect(awarded).not.toContain('duel_100_wins');
    });
  });

  // ── Logo quiz ───────────────────────────────────────────────────────────────

  describe('checkAndAward — logo quiz achievements', () => {
    it.each([
      ['first_logo', 1],
      ['logo_50', 50],
      ['logo_250', 250],
    ])('awards %s when logoQuizCorrect >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { logoQuizCorrect: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award first_logo when logoQuizCorrect = 0', async () => {
      const awarded = await service.checkAndAward('user-1', { logoQuizCorrect: 0 });
      expect(awarded).not.toContain('first_logo');
    });

    it('does not award logo_50 when logoQuizCorrect = 49', async () => {
      const awarded = await service.checkAndAward('user-1', { logoQuizCorrect: 49 });
      expect(awarded).not.toContain('logo_50');
    });

    it('does not award logo_250 when logoQuizCorrect = 249', async () => {
      const awarded = await service.checkAndAward('user-1', { logoQuizCorrect: 249 });
      expect(awarded).not.toContain('logo_250');
    });

    it('awards logo_streak_5 and logo_streak_10 but not logo_streak_25 for a best streak of 10', async () => {
      const awarded = await service.checkAndAward('user-1', { logoBestStreak: 10 });
      expect(awarded).toEqual(
        expect.arrayContaining(['logo_streak_5', 'logo_streak_10']),
      );
      expect(awarded).not.toContain('logo_streak_25');
    });

    it('awards logo_streak_25 at exactly 25 and nothing at 4', async () => {
      expect(
        await service.checkAndAward('user-1', { logoBestStreak: 25 }),
      ).toContain('logo_streak_25');
      const low = await service.checkAndAward('user-1', { logoBestStreak: 4 });
      expect(low).not.toContain('logo_streak_5');
    });

    it('logo play without currentElo unlocks no ELO achievement', async () => {
      const awarded = await service.checkAndAward('user-1', {
        logoQuizCorrect: 300,
        logoBestStreak: 30,
      });
      expect(awarded.filter((id) => id.startsWith('elo_'))).toEqual([]);
    });
  });

  // ── Battle Royale ───────────────────────────────────────────────────────────

  describe('checkAndAward — battle royale achievements', () => {
    it('awards first_battle_royale when brGamesPlayed >= 1', async () => {
      const awarded = await service.checkAndAward('user-1', { brGamesPlayed: 1 });
      expect(awarded).toContain('first_battle_royale');
    });

    it('does not award first_battle_royale when brGamesPlayed = 0', async () => {
      const awarded = await service.checkAndAward('user-1', { brGamesPlayed: 0 });
      expect(awarded).not.toContain('first_battle_royale');
    });

    it.each([
      ['br_wins_10', 10],
      ['br_wins_50', 50],
    ])('awards %s when brWins >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { brWins: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award br_wins_10 when brWins = 9', async () => {
      const awarded = await service.checkAndAward('user-1', { brWins: 9 });
      expect(awarded).not.toContain('br_wins_10');
    });

    it('does not award br_wins_50 when brWins = 49', async () => {
      const awarded = await service.checkAndAward('user-1', { brWins: 49 });
      expect(awarded).not.toContain('br_wins_50');
    });
  });

  // ── Daily streak ────────────────────────────────────────────────────────────

  describe('checkAndAward — daily streak achievements', () => {
    it.each([
      ['daily_3', 3],
      ['daily_7', 7],
      ['daily_30', 30],
    ])('awards %s when dailyStreak >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { dailyStreak: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award daily_3 when dailyStreak = 2', async () => {
      const awarded = await service.checkAndAward('user-1', { dailyStreak: 2 });
      expect(awarded).not.toContain('daily_3');
    });

    it('does not award daily_7 when dailyStreak = 6', async () => {
      const awarded = await service.checkAndAward('user-1', { dailyStreak: 6 });
      expect(awarded).not.toContain('daily_7');
    });

    it('does not award daily_30 when dailyStreak = 29', async () => {
      const awarded = await service.checkAndAward('user-1', { dailyStreak: 29 });
      expect(awarded).not.toContain('daily_30');
    });
  });

  // ── All modes (Explorer) ────────────────────────────────────────────────────

  describe('checkAndAward — all_modes (Explorer) achievement', () => {
    it('awards all_modes when modesPlayed has 6 or more entries', async () => {
      const awarded = await service.checkAndAward('user-1', {
        modesPlayed: ['solo', 'duel', 'blitz', 'mayhem', 'battle_royale', 'logo'],
      });
      expect(awarded).toContain('all_modes');
    });

    it('does not award all_modes when modesPlayed has only 5 entries', async () => {
      const awarded = await service.checkAndAward('user-1', {
        modesPlayed: ['solo', 'duel', 'blitz', 'mayhem', 'battle_royale'],
      });
      expect(awarded).not.toContain('all_modes');
    });

    it('does not award all_modes when modesPlayed is empty', async () => {
      const awarded = await service.checkAndAward('user-1', { modesPlayed: [] });
      expect(awarded).not.toContain('all_modes');
    });
  });

  // ── Total questions ─────────────────────────────────────────────────────────

  describe('checkAndAward — total questions achievements', () => {
    it.each([
      ['first_correct', 1],
      ['questions_1000', 1000],
      ['questions_5000', 5000],
    ])('awards %s when totalQuestionsAllModes >= %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { totalQuestionsAllModes: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award first_correct when totalQuestionsAllModes = 0', async () => {
      const awarded = await service.checkAndAward('user-1', { totalQuestionsAllModes: 0 });
      expect(awarded).not.toContain('first_correct');
    });

    it('does not award questions_1000 when totalQuestionsAllModes = 999', async () => {
      const awarded = await service.checkAndAward('user-1', { totalQuestionsAllModes: 999 });
      expect(awarded).not.toContain('questions_1000');
    });

    it('does not award questions_5000 when totalQuestionsAllModes = 4999', async () => {
      const awarded = await service.checkAndAward('user-1', { totalQuestionsAllModes: 4999 });
      expect(awarded).not.toContain('questions_5000');
    });
  });

  // ── Perfect solo round ──────────────────────────────────────────────────────

  describe('checkAndAward — perfect_solo_round achievement', () => {
    it('awards perfect_solo_round when perfectSoloSession = true', async () => {
      const awarded = await service.checkAndAward('user-1', { perfectSoloSession: true });
      expect(awarded).toContain('perfect_solo_round');
    });

    it('does not award perfect_solo_round when perfectSoloSession = false', async () => {
      const awarded = await service.checkAndAward('user-1', { perfectSoloSession: false });
      expect(awarded).not.toContain('perfect_solo_round');
    });

    it('does not award perfect_solo_round when perfectSoloSession is omitted', async () => {
      const awarded = await service.checkAndAward('user-1', {});
      expect(awarded).not.toContain('perfect_solo_round');
    });
  });

  // ── Level milestones ────────────────────────────────────────────────────────

  describe('checkAndAward — level milestones', () => {
    it.each([
      ['level_5', 5],
      ['level_10', 10],
      ['level_25', 25],
      ['level_50', 50],
      ['level_100', 100],
    ])('awards %s when currentLevel >= %i (totalXp also supplied)', async (id, threshold) => {
      // Supply both currentLevel and totalXp to avoid triggering the lazy getProfile fetch
      const awarded = await service.checkAndAward('user-1', {
        currentLevel: threshold,
        totalXp: 0,
      });
      expect(awarded).toContain(id);
    });

    it('does not award level_5 when currentLevel = 4', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 4, totalXp: 0 });
      expect(awarded).not.toContain('level_5');
    });

    it('does not award level_10 when currentLevel = 9', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 9, totalXp: 0 });
      expect(awarded).not.toContain('level_10');
    });

    it('does not award level_100 when currentLevel = 99', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 99, totalXp: 0 });
      expect(awarded).not.toContain('level_100');
    });
  });

  // ── Cumulative XP milestones ────────────────────────────────────────────────

  describe('checkAndAward — XP milestones', () => {
    it.each([
      ['xp_1000', 1000],
      ['xp_10000', 10000],
      ['xp_50000', 50000],
    ])('awards %s when totalXp >= %i (currentLevel also supplied)', async (id, threshold) => {
      // Supply both to avoid triggering the lazy getProfile fetch
      const awarded = await service.checkAndAward('user-1', {
        currentLevel: 1,
        totalXp: threshold,
      });
      expect(awarded).toContain(id);
    });

    it('does not award xp_1000 when totalXp = 999', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 1, totalXp: 999 });
      expect(awarded).not.toContain('xp_1000');
    });

    it('does not award xp_10000 when totalXp = 9999', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 1, totalXp: 9999 });
      expect(awarded).not.toContain('xp_10000');
    });

    it('does not award xp_50000 when totalXp = 49999', async () => {
      const awarded = await service.checkAndAward('user-1', { currentLevel: 1, totalXp: 49999 });
      expect(awarded).not.toContain('xp_50000');
    });
  });

  // ── Legacy ELO thresholds ───────────────────────────────────────────────────

  describe('checkAndAward — legacy ELO thresholds', () => {
    it.each([
      ['elo_1200', 1200],
      ['elo_1400', 1400],
      ['elo_1600', 1600],
      ['elo_1800', 1800],
    ])('awards %s when currentElo >= %i (boundary)', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { currentElo: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award elo_1200 when currentElo = 1199', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1199 });
      expect(awarded).not.toContain('elo_1200');
    });

    it('does not award elo_1400 when currentElo = 1399', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1399 });
      expect(awarded).not.toContain('elo_1400');
    });

    it('does not award elo_1600 when currentElo = 1599', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1599 });
      expect(awarded).not.toContain('elo_1600');
    });

    it('does not award elo_1800 when currentElo = 1799', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1799 });
      expect(awarded).not.toContain('elo_1800');
    });
  });

  // ── New-tier ELO thresholds not yet in earlier suite ───────────────────────

  describe('checkAndAward — new ELO tier thresholds (boundary exact match)', () => {
    it.each([
      ['elo_1650', 1650],
      ['elo_2000', 2000],
      ['elo_2400', 2400],
    ])('awards %s when currentElo exactly = %i', async (id, threshold) => {
      const awarded = await service.checkAndAward('user-1', { currentElo: threshold });
      expect(awarded).toContain(id);
    });

    it('does not award elo_1650 when currentElo = 1649', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1649 });
      expect(awarded).not.toContain('elo_1650');
    });

    it('does not award elo_2000 when currentElo = 1999', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 1999 });
      expect(awarded).not.toContain('elo_2000');
    });

    it('does not award elo_2400 when currentElo = 2399', async () => {
      const awarded = await service.checkAndAward('user-1', { currentElo: 2399 });
      expect(awarded).not.toContain('elo_2400');
    });
  });

  // ── streak_bonus_15 ─────────────────────────────────────────────────────────

  describe('checkAndAward — streak_bonus_15', () => {
    it('awards streak_bonus_15 when bestStreak >= 15', async () => {
      const awarded = await service.checkAndAward('user-1', { maxCorrectStreak: 15 });
      expect(awarded).toContain('streak_bonus_15');
    });

    it('awards streak_bonus_15 via currentStreak when maxCorrectStreak is absent', async () => {
      const awarded = await service.checkAndAward('user-1', { currentStreak: 15 });
      expect(awarded).toContain('streak_bonus_15');
    });

    it('does not award streak_bonus_15 when bestStreak = 14', async () => {
      const awarded = await service.checkAndAward('user-1', { maxCorrectStreak: 14 });
      expect(awarded).not.toContain('streak_bonus_15');
    });
  });
});
