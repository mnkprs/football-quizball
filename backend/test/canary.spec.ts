// Canary spec — validates that the Jest harness itself is healthy independent
// of any application code. Tests:
//   1. globalSetup ran (env vars populated)
//   2. ts-jest compiles TypeScript with strict null checks
//   3. helpers + factories load and behave at runtime
//
// If this fails, no other backend spec is trustworthy — start here.

import { makeSupabaseMock } from './helpers/supabase.mock';
import { makeRedisMock } from './helpers/redis.mock';
import { makeLlmMock } from './helpers/llm.mock';
import { makeProfile } from './factories/profile.factory';
import { makeMatch } from './factories/match.factory';
import { makeQuestion } from './factories/question.factory';

describe('test harness canary', () => {
  describe('globalSetup', () => {
    it('populates required env vars', () => {
      expect(process.env.SUPABASE_URL).toBeDefined();
      expect(process.env.SUPABASE_SERVICE_ROLE_KEY).toBeDefined();
      expect(process.env.REDIS_URL).toBeDefined();
      expect(process.env.NODE_ENV).toBe('test');
    });
  });

  describe('makeSupabaseMock', () => {
    it('returns a typed partial with jest.fn() defaults', async () => {
      const supabase = makeSupabaseMock();
      await expect(supabase.getProfile!('id')).resolves.toBeNull();
      await expect(supabase.getLeaderboard!(10)).resolves.toEqual([]);
      expect(supabase.updateElo).toHaveBeenCalledTimes(0);
    });

    it('honors per-spec overrides', async () => {
      const profile = makeProfile({ elo: 1500 });
      const supabase = makeSupabaseMock({
        getProfile: jest.fn().mockResolvedValue(profile),
      });
      await expect(supabase.getProfile!('id')).resolves.toEqual(profile);
    });
  });

  describe('makeRedisMock', () => {
    it('round-trips get/set in memory', async () => {
      const redis = makeRedisMock();
      await redis.set!('key', { hello: 'world' });
      await expect(redis.get!('key')).resolves.toEqual({ hello: 'world' });
      await redis.del!('key');
      await expect(redis.get!('key')).resolves.toBeUndefined();
    });

    it('honors fenced-lock semantics (one winner; only the owning token releases)', async () => {
      const redis = makeRedisMock();
      const token = await redis.acquireLockToken!('lock-x', 5);
      expect(token).toEqual(expect.any(String));
      await expect(redis.acquireLockToken!('lock-x', 5)).resolves.toBeNull();
      await expect(redis.releaseLockToken!('lock-x', 'foreign')).resolves.toBe(
        false,
      );
      await expect(redis.releaseLockToken!('lock-x', token!)).resolves.toBe(
        true,
      );
      await expect(redis.acquireLockToken!('lock-x', 5)).resolves.toEqual(
        expect.any(String),
      );
    });
  });

  describe('makeLlmMock', () => {
    it('returns the default canned response', async () => {
      const llm = makeLlmMock({ category: 'PLAYER' });
      await expect(
        llm.generateStructuredJson!('prompt', 'schema' as never, {} as never),
      ).resolves.toEqual({ category: 'PLAYER' });
    });
  });

  describe('factories', () => {
    it('makeProfile returns a stable default and accepts overrides', () => {
      expect(makeProfile().elo).toBe(1000);
      expect(makeProfile({ elo: 2500 }).elo).toBe(2500);
    });

    it('makeMatch and makeQuestion produce typed rows', () => {
      expect(makeMatch().match_mode).toBe('duel');
      expect(makeQuestion().category).toBe('PLAYER');
    });
  });
});
