/**
 * Characterization tests for AnswerTypeModifierService.
 *
 * Locks in the in-memory cache + Supabase-backed write-through behavior:
 *   - getModifier prefers category-specific row over global
 *   - getModifier returns 0 for unknown / empty / whitespace keys
 *   - getModifier normalizes (trim + lowercase) on read
 *   - cache stores BOTH category-specific (`category:key`) and global (`key`)
 *   - ensureAnswerType short-circuits when cache already has the key
 *   - ensureAnswerType refreshes cache after a successful upsert
 *   - ensureAnswerType refreshes cache on unique-violation race (23505)
 *   - ensureAnswerType swallows generic insert errors (logs but does not throw)
 *
 * No application code is modified.
 */

import { AnswerTypeModifierService } from './answer-type-modifier.service';
import type { SupabaseService } from '../supabase/supabase.service';

type ModifierRow = {
  answer_type: string;
  modifier: number;
  category: string | null;
};

function makeSupabaseStub(
  selectData: ModifierRow[] | { data: ModifierRow[] | null; error: any },
  upsertResult: { error: any } = { error: null },
) {
  const selectResp = Array.isArray(selectData)
    ? { data: selectData, error: null }
    : selectData;

  const upsert = jest.fn().mockResolvedValue(upsertResult);
  const select = jest.fn().mockResolvedValue(selectResp);
  const from = jest.fn().mockReturnValue({ select, upsert });

  return {
    client: { from } as any,
    _from: from,
    _select: select,
    _upsert: upsert,
  } as unknown as SupabaseService & {
    _from: jest.Mock;
    _select: jest.Mock;
    _upsert: jest.Mock;
  };
}

describe('AnswerTypeModifierService (characterization)', () => {
  describe('getModifier — without cache loaded', () => {
    it('returns 0 for any lookup before onModuleInit', () => {
      const supabase = makeSupabaseStub([]);
      const service = new AnswerTypeModifierService(supabase);
      expect(service.getModifier('country')).toBe(0);
      expect(service.getModifier('country', 'HISTORY')).toBe(0);
    });

    it('returns 0 for empty answer type without touching cache', () => {
      const supabase = makeSupabaseStub([]);
      const service = new AnswerTypeModifierService(supabase);
      expect(service.getModifier('')).toBe(0);
      expect(service.getModifier('   ')).toBe(0);
    });
  });

  describe('getModifier — after cache populated', () => {
    let service: AnswerTypeModifierService;

    beforeEach(async () => {
      const supabase = makeSupabaseStub([
        { answer_type: 'country', modifier: 0.05, category: null },
        { answer_type: 'player', modifier: 0.1, category: null },
        { answer_type: 'country', modifier: -0.02, category: 'HISTORY' },
        { answer_type: 'YEAR', modifier: 0.15, category: null }, // uppercase in DB
      ]);
      service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
    });

    it('returns the global modifier when no category is provided', () => {
      expect(service.getModifier('country')).toBe(0.05);
      expect(service.getModifier('player')).toBe(0.1);
    });

    it('normalizes lookup key (lowercase + trim)', () => {
      // "YEAR" was stored normalized to "year" on refreshCache.
      expect(service.getModifier('year')).toBe(0.15);
      expect(service.getModifier('YEAR')).toBe(0.15);
      expect(service.getModifier('  Year  ')).toBe(0.15);
    });

    it('prefers category-specific row over global row', () => {
      // Global "country" = 0.05, but HISTORY-specific "country" = -0.02.
      expect(service.getModifier('country', 'HISTORY')).toBe(-0.02);
    });

    it('falls back to global when category row is absent', () => {
      expect(service.getModifier('country', 'GEOGRAPHY')).toBe(0.05);
      expect(service.getModifier('player', 'TOP_5')).toBe(0.1);
    });

    it('returns 0 when neither category-specific nor global row exists', () => {
      expect(service.getModifier('manager', 'HISTORY')).toBe(0);
      expect(service.getModifier('manager')).toBe(0);
    });

    it('returns 0 for empty/whitespace keys regardless of category', () => {
      expect(service.getModifier('', 'HISTORY')).toBe(0);
      expect(service.getModifier('   ', 'HISTORY')).toBe(0);
    });

    it('does not strip non-alphanumeric characters when normalizing', () => {
      // Cache key is just trim + lowercase. Punctuation NOT removed.
      // So a key "player_name" in DB matches "player_name" in lookup but
      // NOT "playername".
      expect(service.getModifier('country!')).toBe(0); // no entry with that punctuation
    });
  });

  describe('refreshCache — error path', () => {
    it('keeps cache empty when select errors out', async () => {
      const supabase = makeSupabaseStub({
        data: null,
        error: { message: 'connection refused' },
      });
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      expect(service.getModifier('country')).toBe(0);
    });

    it('tolerates a null data array', async () => {
      const supabase = makeSupabaseStub({ data: null, error: null });
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      expect(service.getModifier('country')).toBe(0);
    });

    it('skips rows with empty answer_type during refresh', async () => {
      const supabase = makeSupabaseStub([
        { answer_type: '   ', modifier: 0.9, category: null },
        { answer_type: 'country', modifier: 0.05, category: null },
      ]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      expect(service.getModifier('country')).toBe(0.05);
      // The whitespace-only key is normalized away — no phantom hit.
      expect(service.getModifier('')).toBe(0);
      expect(service.getModifier('   ')).toBe(0);
    });
  });

  describe('ensureAnswerType — short-circuit', () => {
    it('does NOT call upsert when the global key is already cached', async () => {
      const supabase = makeSupabaseStub([
        { answer_type: 'country', modifier: 0.05, category: null },
      ]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      supabase._from.mockClear();

      await service.ensureAnswerType('country');
      // Only the .from call for refreshCache should ever have happened,
      // and we cleared after onModuleInit — so no further .from calls now.
      expect(supabase._from).not.toHaveBeenCalled();
    });

    it('does NOT call upsert when the category-specific key is already cached', async () => {
      const supabase = makeSupabaseStub([
        { answer_type: 'country', modifier: -0.02, category: 'HISTORY' },
      ]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      supabase._from.mockClear();

      await service.ensureAnswerType('country', 'HISTORY');
      expect(supabase._from).not.toHaveBeenCalled();
    });

    it('returns early for empty answer type without touching Supabase', async () => {
      const supabase = makeSupabaseStub([]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();
      supabase._from.mockClear();

      await service.ensureAnswerType('');
      await service.ensureAnswerType('   ');
      expect(supabase._from).not.toHaveBeenCalled();
    });
  });

  describe('ensureAnswerType — upsert path', () => {
    it('upserts a brand-new answer type and refreshes cache', async () => {
      const supabase = makeSupabaseStub([]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();

      // Switch the next select call to return the row we just "inserted".
      supabase._select.mockResolvedValueOnce({
        data: [
          { answer_type: 'manager', modifier: 0, category: null },
        ] as ModifierRow[],
        error: null,
      });

      await service.ensureAnswerType('Manager');

      expect(supabase._upsert).toHaveBeenCalledTimes(1);
      const upsertArgs = supabase._upsert.mock.calls[0];
      expect(upsertArgs[0]).toMatchObject({
        answer_type: 'manager', // normalized lowercase
        modifier: 0,
        category: null,
        source: 'llm_extracted',
      });
      expect(upsertArgs[1]).toMatchObject({
        onConflict: 'answer_type',
        ignoreDuplicates: true,
      });

      // Cache now contains the new row.
      expect(service.getModifier('manager')).toBe(0);
    });

    it('passes the category through to the upsert payload', async () => {
      const supabase = makeSupabaseStub([]);
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();

      supabase._select.mockResolvedValueOnce({
        data: [
          { answer_type: 'country', modifier: 0, category: 'HISTORY' },
        ] as ModifierRow[],
        error: null,
      });

      await service.ensureAnswerType('country', 'HISTORY');

      const upsertArgs = supabase._upsert.mock.calls[0];
      expect(upsertArgs[0]).toMatchObject({
        answer_type: 'country',
        category: 'HISTORY',
      });
    });

    it('on unique-violation (23505) refreshes cache and does not throw', async () => {
      const supabase = makeSupabaseStub([], {
        error: { code: '23505', message: 'duplicate key' },
      });
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();

      // Simulate the race: another process beat us to it, the second select
      // returns the row that now exists.
      supabase._select.mockResolvedValueOnce({
        data: [
          { answer_type: 'goalkeeper', modifier: 0, category: null },
        ] as ModifierRow[],
        error: null,
      });

      await expect(
        service.ensureAnswerType('goalkeeper'),
      ).resolves.toBeUndefined();
      expect(service.getModifier('goalkeeper')).toBe(0);
    });

    it('on a non-conflict error logs and returns without throwing', async () => {
      const supabase = makeSupabaseStub([], {
        error: { code: '42P01', message: 'relation does not exist' },
      });
      const service = new AnswerTypeModifierService(supabase);
      await service.onModuleInit();

      const selectCallsBefore = supabase._select.mock.calls.length;
      await expect(
        service.ensureAnswerType('referee'),
      ).resolves.toBeUndefined();

      // No cache refresh on generic error — only the original onModuleInit
      // select call should have happened (i.e. the count stays the same as
      // before ensureAnswerType ran).
      expect(supabase._select.mock.calls.length).toBe(selectCallsBefore);
      expect(service.getModifier('referee')).toBe(0);
    });
  });
});
