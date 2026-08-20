import { Test, TestingModule } from '@nestjs/testing';
import { MatchHistoryService } from './match-history.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AchievementsService } from '../achievements/achievements.service';
import { CacheService } from '../cache/cache.service';

function buildMockSupabase() {
  return {
    getProfile: jest.fn().mockResolvedValue(null),
    getProStatus: jest.fn().mockResolvedValue(null),
    getMatchHistory: jest.fn().mockResolvedValue([]),
    saveMatchResult: jest.fn().mockResolvedValue(true),
    getMatchWinCount: jest.fn().mockResolvedValue(0),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 0 }),
    getMatchById: jest.fn().mockResolvedValue(null),
    getDuelGameById: jest.fn().mockResolvedValue(null),
    getOnlineGameById: jest.fn().mockResolvedValue(null),
    getBRRoomWithPlayers: jest
      .fn()
      .mockResolvedValue({ room: null, players: [] }),
  };
}

function buildMockAchievements() {
  return {
    checkAndAward: jest.fn().mockResolvedValue([]),
  };
}

function buildMockCache() {
  return {
    get: jest.fn().mockResolvedValue(null),
  };
}

const LOCAL_GAME_ID = 'g-local-1';

function buildLocalMatchPayload(overrides: Record<string, unknown> = {}) {
  return {
    player1_id: 'u1',
    player2_id: null,
    player1_username: 'Alice',
    player2_username: 'Bob',
    winner_id: null,
    player1_score: 0,
    player2_score: 0,
    match_mode: 'local' as const,
    game_ref_id: LOCAL_GAME_ID,
    game_ref_type: 'local',
    ...overrides,
  };
}

function buildBoardCell(overrides: Record<string, unknown> = {}) {
  return {
    question_id: 'q1',
    category: 'HISTORY',
    difficulty: 'easy',
    points: 2,
    answered: false,
    ...overrides,
  };
}

/** Minimal but structurally-valid GameSession fixture for the local-game cache. */
function buildLocalSession(board: unknown[][]) {
  return {
    id: LOCAL_GAME_ID,
    players: [
      { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
    currentPlayerIndex: 0,
    questions: [],
    board,
    status: 'FINISHED',
    createdAt: new Date(),
    updatedAt: new Date(),
    top5Progress: {},
    poolQuestionIds: [],
  };
}

describe('MatchHistoryService', () => {
  let service: MatchHistoryService;
  let supabase: ReturnType<typeof buildMockSupabase>;
  let achievements: ReturnType<typeof buildMockAchievements>;
  let cache: ReturnType<typeof buildMockCache>;

  beforeEach(async () => {
    supabase = buildMockSupabase();
    achievements = buildMockAchievements();
    cache = buildMockCache();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MatchHistoryService,
        { provide: SupabaseService, useValue: supabase },
        { provide: AchievementsService, useValue: achievements },
        { provide: CacheService, useValue: cache },
      ],
    }).compile();

    service = module.get<MatchHistoryService>(MatchHistoryService);
  });

  describe('getHistory — pro gating', () => {
    it('uses limit 10 when a non-pro user views their own history', async () => {
      const userId = 'u1';
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });
      supabase.getMatchHistory = jest.fn().mockResolvedValue([]);
      await service.getHistory(userId, userId);
      expect(supabase.getMatchHistory).toHaveBeenCalledWith(userId, 10);
    });

    it('uses limit 100 when a pro user views their own history', async () => {
      const userId = 'u1';
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });
      supabase.getMatchHistory = jest.fn().mockResolvedValue([]);
      await service.getHistory(userId, userId);
      expect(supabase.getMatchHistory).toHaveBeenCalledWith(userId, 100);
    });

    it('uses limit 10 when a pro user views another user\u2019s history', async () => {
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });
      supabase.getMatchHistory = jest.fn().mockResolvedValue([]);
      await service.getHistory('u2', 'u1');
      expect(supabase.getMatchHistory).toHaveBeenCalledWith('u2', 10);
      expect(supabase.getProStatus).not.toHaveBeenCalled();
    });
  });

  describe('getHistory — cross-user access (public-profile design)', () => {
    // Design intent: match history lists are treated as public profile data.
    // User A reading user B's list is PERMITTED — not an IDOR — but the rows
    // returned must be for the TARGET user, never the requester.
    // Product owner should confirm whether this public-profile model is acceptable.

    it('queries the TARGET user rows, not the requesting user rows, on cross-user read', async () => {
      const targetUserId = 'u2';
      const requestingUserId = 'u1';
      supabase.getMatchHistory = jest.fn().mockResolvedValue([]);
      await service.getHistory(targetUserId, requestingUserId);
      // Must be called with 'u2', never 'u1'
      expect(supabase.getMatchHistory).toHaveBeenCalledWith(targetUserId, 10);
      const calls = (supabase.getMatchHistory as jest.Mock).mock.calls;
      expect(
        calls.every((call: unknown[]) => call[0] !== requestingUserId),
      ).toBe(true);
    });

    it('returns rows that belong to the target user, not the requester', async () => {
      const targetUserId = 'u2';
      const requestingUserId = 'u1';
      const targetRows = [
        { id: 'm1', player1_id: 'u2', match_mode: 'duel' },
        { id: 'm2', player1_id: 'u2', match_mode: 'local' },
      ];
      supabase.getMatchHistory = jest.fn().mockResolvedValue(targetRows);
      const result = await service.getHistory(targetUserId, requestingUserId);
      expect(result).toBe(targetRows);
    });
  });

  describe('getHistory — result boundaries', () => {
    it('returns an empty array without error when the target user has no matches', async () => {
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });
      supabase.getMatchHistory = jest.fn().mockResolvedValue([]);
      const result = await service.getHistory('u1', 'u1');
      expect(result).toEqual([]);
    });

    it('returns a partial result (fewer rows than limit) without padding or error', async () => {
      const threeRows = [
        { id: 'm1', match_mode: 'duel' },
        { id: 'm2', match_mode: 'local' },
        { id: 'm3', match_mode: 'online' },
      ];
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });
      supabase.getMatchHistory = jest.fn().mockResolvedValue(threeRows);
      const result = await service.getHistory('u1', 'u1');
      // 3 rows returned even though limit is 10 — no padding
      expect(result).toHaveLength(3);
      expect(result).toBe(threeRows);
    });

    it('returns exactly limit rows (10) when Supabase delivers exactly the free-tier cap', async () => {
      const tenRows = Array.from({ length: 10 }, (_, i) => ({
        id: `m${i}`,
        match_mode: 'duel',
      }));
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });
      supabase.getMatchHistory = jest.fn().mockResolvedValue(tenRows);
      const result = await service.getHistory('u1', 'u1');
      expect(result).toHaveLength(10);
    });

    it('returns exactly limit rows (100) when a pro user is at the pro cap', async () => {
      const hundredRows = Array.from({ length: 100 }, (_, i) => ({
        id: `m${i}`,
        match_mode: 'duel',
      }));
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });
      supabase.getMatchHistory = jest.fn().mockResolvedValue(hundredRows);
      const result = await service.getHistory('u1', 'u1');
      expect(result).toHaveLength(100);
    });
  });

  describe('getMatchDetail — pro gating', () => {
    const userId = 'u1';
    const matchId = 'm1';

    it('keeps questions for pro users and sets flags', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: 'g1',
        game_ref_type: 'duel',
        detail_snapshot: {
          duel_questions: [
            {
              index: 0,
              winner: 'host',
              question_text: 'Q',
              correct_answer: 'A',
            },
          ],
        },
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.questionsAvailable).toBe(true);
      expect(detail.questionsLocked).toBe(false);
      expect(detail.duel_questions?.length).toBe(1);
    });

    it('strips questions for non-pro users and sets questionsLocked', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: 'g1',
        game_ref_type: 'duel',
        detail_snapshot: {
          duel_questions: [
            {
              index: 0,
              winner: 'host',
              question_text: 'Q',
              correct_answer: 'A',
            },
          ],
        },
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.questionsAvailable).toBe(true);
      expect(detail.questionsLocked).toBe(true);
      expect((detail as any).duel_questions).toBeUndefined();
      expect((detail as any).br_questions).toBeUndefined();
      expect((detail as any).question_results).toBeUndefined();
      // Regression guard: the nested snapshot must also be stripped so free
      // clients cannot read questions from detail.detail_snapshot.*_questions.
      expect((detail as any).detail_snapshot).toBeUndefined();
    });

    it('strips question_text / correct_answer / given_answer from detail.board for non-pro users', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'local',
        game_ref_id: 'g1',
        game_ref_type: 'local',
        detail_snapshot: {
          players: [
            { name: 'A', score: 5, lifelineUsed: false, doubleUsed: false },
            { name: 'B', score: 3, lifelineUsed: false, doubleUsed: false },
          ],
          board: [
            [
              {
                category: 'HISTORY',
                difficulty: 'easy',
                points: 2,
                answered_by: 'A',
                question_text: 'Leaked?',
                correct_answer: 'secret',
                given_answer: 'wrong',
              },
            ],
          ],
        },
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.questionsLocked).toBe(true);
      const cell = detail.board?.[0]?.[0] as unknown as Record<string, unknown>;
      expect(cell?.category).toBe('HISTORY');
      expect(cell?.question_text).toBeUndefined();
      expect(cell?.correct_answer).toBeUndefined();
      expect(cell?.given_answer).toBeUndefined();
    });

    it('sets questionsAvailable=false when snapshot is missing and no game_ref', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: null,
        game_ref_type: null,
        detail_snapshot: null,
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.questionsAvailable).toBe(false);
    });

    it('enriches duel question_results with image_url for logo duels', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: 'g1',
        game_ref_type: 'duel',
        detail_snapshot: null,
      });
      supabase.getDuelGameById = jest.fn().mockResolvedValue({
        id: 'g1',
        game_type: 'logo',
        question_results: [
          {
            index: 0,
            winner: 'host',
            question_text: 'Identify this club',
            correct_answer: 'Arsenal',
          },
          {
            index: 1,
            winner: 'guest',
            question_text: 'Identify this club',
            correct_answer: 'Chelsea',
          },
        ],
        questions: [
          { image_url: 'https://cdn/arsenal-obscured.png' },
          { image_url: 'https://cdn/chelsea-obscured.png' },
        ],
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.question_results?.[0]?.image_url).toBe(
        'https://cdn/arsenal-obscured.png',
      );
      expect(detail.question_results?.[1]?.image_url).toBe(
        'https://cdn/chelsea-obscured.png',
      );
    });

    it('leaves question_results unchanged for standard (non-logo) duels', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: 'g1',
        game_ref_type: 'duel',
        detail_snapshot: null,
      });
      supabase.getDuelGameById = jest.fn().mockResolvedValue({
        id: 'g1',
        game_type: 'standard',
        question_results: [
          {
            index: 0,
            winner: 'host',
            question_text: 'Who scored?',
            correct_answer: 'Messi',
          },
        ],
        questions: [
          // Standard duels may still carry question objects, but they have no image_url
          // and the enrichment path must leave results untouched.
          { category: 'HISTORY', difficulty: 'medium' },
        ],
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: true });

      const detail = await service.getMatchDetail(matchId, userId);
      expect(detail.question_results?.[0]?.image_url).toBeUndefined();
    });

    it('strips image_url for non-pro users along with the rest of question_results', async () => {
      supabase.getMatchById = jest.fn().mockResolvedValue({
        id: matchId,
        player1_id: userId,
        player2_id: null,
        match_mode: 'duel',
        game_ref_id: 'g1',
        game_ref_type: 'duel',
        detail_snapshot: null,
      });
      supabase.getDuelGameById = jest.fn().mockResolvedValue({
        id: 'g1',
        game_type: 'logo',
        question_results: [
          {
            index: 0,
            winner: 'host',
            question_text: 'Identify this club',
            correct_answer: 'Arsenal',
          },
        ],
        questions: [{ image_url: 'https://cdn/arsenal-obscured.png' }],
      });
      supabase.getProStatus = jest.fn().mockResolvedValue({ is_pro: false });

      const detail = await service.getMatchDetail(matchId, userId);
      // question_results deleted entirely for non-pro — image_url implicitly gone.
      expect(
        (detail as unknown as { question_results?: unknown }).question_results,
      ).toBeUndefined();
    });
  });

  describe('saveMatch — abandoned local session guard', () => {
    // Regression coverage for a production incident: a local session that
    // reaches "finished" (e.g. via the End Game action) without a single
    // board cell being answered must NOT be recorded as a match_history row.
    // Otherwise the player's history shows a 0-0/no-winner entry snapshotting
    // the pristine, unplayed board — misleading when they immediately start
    // and actually complete a different local game right after.

    function lastSavedMatch(): Record<string, unknown> {
      const mock = supabase.saveMatchResult as jest.Mock<
        Promise<boolean>,
        [Record<string, unknown>]
      >;
      const calls = mock.mock.calls;
      return calls[calls.length - 1][0];
    }

    it('skips the save entirely when the local session has zero answered board cells', async () => {
      cache.get = jest.fn().mockResolvedValue(
        buildLocalSession([
          [
            buildBoardCell({ question_id: 'q1' }),
            buildBoardCell({ question_id: 'q2' }),
          ],
          [
            buildBoardCell({ question_id: 'q3' }),
            buildBoardCell({ question_id: 'q4' }),
          ],
        ]),
      );

      await service.saveMatch('u1', buildLocalMatchPayload());

      expect(supabase.saveMatchResult).not.toHaveBeenCalled();
      // The whole post-save pipeline (achievement/streak checks) must also
      // be skipped — there was no real match to award progress for.
      expect(supabase.getMatchWinCount).not.toHaveBeenCalled();
      expect(supabase.updateDailyStreak).not.toHaveBeenCalled();
      expect(achievements.checkAndAward).not.toHaveBeenCalled();
    });

    it('saves normally when at least one board cell was actually answered', async () => {
      cache.get = jest.fn().mockResolvedValue(
        buildLocalSession([
          [
            buildBoardCell({
              question_id: 'q1',
              answered: true,
              answered_by: 'Alice',
              points_awarded: 2,
              given_answer: 'Correct answer',
            }),
          ],
        ]),
      );

      await service.saveMatch(
        'u1',
        buildLocalMatchPayload({
          winner_id: 'u1',
          player1_score: 2,
          player2_score: 0,
        }),
      );

      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
      expect(lastSavedMatch()).toMatchObject({
        player1_score: 2,
        detail_snapshot: {
          players: [
            { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
            { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: false },
          ],
          board: [[{ answered_by: 'Alice', given_answer: 'Correct answer' }]],
        },
      });

      // A genuinely played match still runs the full achievement/streak pipeline.
      expect(supabase.getMatchWinCount).toHaveBeenCalledWith('u1');
      expect(supabase.updateDailyStreak).toHaveBeenCalledWith('u1');
      expect(achievements.checkAndAward).toHaveBeenCalled();
    });

    it('does not consult the cache and saves unconditionally for non-local match modes', async () => {
      await service.saveMatch(
        'u1',
        buildLocalMatchPayload({
          match_mode: 'duel',
          game_ref_id: 'g-duel-1',
          game_ref_type: 'duel',
        }),
      );

      expect(cache.get).not.toHaveBeenCalled();
      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
      const savedMatch = lastSavedMatch();
      expect(savedMatch.detail_snapshot).toBeUndefined();
    });

    it('saves unconditionally when a local match has no game_ref_id (nothing to check progress against)', async () => {
      await service.saveMatch(
        'u1',
        buildLocalMatchPayload({
          game_ref_id: undefined,
          game_ref_type: undefined,
        }),
      );

      expect(cache.get).not.toHaveBeenCalled();
      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
    });

    it('saves unconditionally when the local session is missing from cache (e.g. expired TTL)', async () => {
      cache.get = jest.fn().mockResolvedValue(null);

      await service.saveMatch('u1', buildLocalMatchPayload());

      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
      const savedMatch = lastSavedMatch();
      expect(savedMatch.detail_snapshot).toBeUndefined();
    });
  });
});
