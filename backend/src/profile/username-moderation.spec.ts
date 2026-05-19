/**
 * Characterization tests for `rejectUsername`.
 *
 * Goal: lock in the EXACT current behavior of username moderation —
 * including the leetspeak normalization quirks, the reserved-prefix matching
 * style (anchored vs full-string), and the user-facing error strings.
 *
 * No application code is modified. Any test that initially disagreed with
 * the implementation was rewritten to match the implementation, not the
 * other way around.
 */

import { rejectUsername } from './username-moderation';

describe('rejectUsername (characterization)', () => {
  // ── Acceptable usernames ───────────────────────────────────────────────

  describe('accepts ordinary usernames', () => {
    it.each([
      ['messi10'],
      ['emm'],
      ['fan_of_arsenal'],
      ['Cristiano'],
      ['user1234'],
      ['a'], // length is not enforced here
    ])('"%s" → null', (name) => {
      expect(rejectUsername(name)).toBeNull();
    });
  });

  // ── Reserved prefix patterns (anchored with ^) ─────────────────────────

  describe('reserved-prefix patterns', () => {
    it.each([
      ['admin', 'This username is reserved'],
      ['Admin', 'This username is reserved'],
      ['ADMIN', 'This username is reserved'],
      ['adminfan', 'This username is reserved'], // prefix matches anywhere from start
      ['moderator', 'This username is reserved'],
      ['moderator99', 'This username is reserved'],
      ['support', 'This username is reserved'],
      ['supportTeam', 'This username is reserved'],
      ['staff', 'This username is reserved'],
      ['staff_2025', 'This username is reserved'],
      ['official', 'This username is reserved'],
      ['officialAccount', 'This username is reserved'],
    ])('"%s" is reserved', (name, expected) => {
      expect(rejectUsername(name)).toBe(expected);
    });

    it.each([
      // Quirk: ^admin only matches at the START — internal occurrences pass.
      ['superadmin'],
      ['notadmin'],
      ['xstaff'],
      ['notsupport'],
      ['unofficial'],
    ])('"%s" is allowed (prefix only matches at start)', (name) => {
      expect(rejectUsername(name)).toBeNull();
    });
  });

  // ── Exact-only reserved identifiers ────────────────────────────────────

  describe('exact-match reserved identifiers', () => {
    it.each([
      ['help', 'This username is reserved'],
      ['Help', 'This username is reserved'],
      ['HELP', 'This username is reserved'],
      ['root', 'This username is reserved'],
      ['Root', 'This username is reserved'],
      ['system', 'This username is reserved'],
      ['null', 'This username is reserved'],
      ['undefined', 'This username is reserved'],
    ])('exact "%s" is reserved', (name, expected) => {
      expect(rejectUsername(name)).toBe(expected);
    });

    it.each([
      // Quirk: these are EXACT-match patterns (^x$), so anything else passes.
      ['helper'],
      ['helping'],
      ['rooted'],
      ['systemic'],
      ['nullable'],
    ])('"%s" is allowed (exact patterns do not partial-match)', (name) => {
      expect(rejectUsername(name)).toBeNull();
    });
  });

  // ── Brand impersonation: stepover variants ─────────────────────────────

  describe('brand impersonation — stepover variants', () => {
    it.each([
      ['stepov', 'This username is reserved'],
      ['stepovr', 'This username is reserved'],
      ['stepove', 'This username is reserved'],
      ['stepover', 'This username is reserved'],
      ['StepOver', 'This username is reserved'],
      ['STEPOVER', 'This username is reserved'],
      ['stepover_team', 'This username is reserved'],
      ['stepoverteam', 'This username is reserved'],
      ['stepovteam', 'This username is reserved'],
      ['stepovr_team', 'This username is reserved'],
    ])('"%s" is reserved as brand', (name, expected) => {
      expect(rejectUsername(name)).toBe(expected);
    });

    it.each([
      // Quirk: pattern is anchored ^stepove?r?(_?team)?$ — extra suffix fails.
      ['stepoverfan'],
      ['stepover123'],
      ['fanofstepover'],
    ])('"%s" is allowed (anchored regex excludes non-suffix variants)', (name) => {
      expect(rejectUsername(name)).toBeNull();
    });
  });

  // ── Deny terms + leetspeak normalization ───────────────────────────────

  describe('deny terms via leetspeak normalization', () => {
    it.each([
      ['retard', 'Please choose a different username'],
      ['Retard', 'Please choose a different username'],
      ['RETARD', 'Please choose a different username'],
      ['xx_retard_xx', 'Please choose a different username'], // substring match after normalize
      ['n4z1', 'Please choose a different username'], // 4→a, 1→i → "nazi"
      ['n4zi', 'Please choose a different username'],
      ['h1tler', 'Please choose a different username'], // 1→i → "hitler"
      ['p3do', 'Please choose a different username'], // 3→e → "pedo"
      ['p3dophile', 'Please choose a different username'],
      ['r4p1st', 'Please choose a different username'], // 4→a, 1→i → "rapist"
    ])('"%s" is denied', (name, expected) => {
      expect(rejectUsername(name)).toBe(expected);
    });

    it('normalizes punctuation+digits before substring check', () => {
      // Normalize strips non-letters AFTER digit→letter substitution.
      // "n.4.z.i" → "n4zi" → "nazi" → contains 'nazi' → denied.
      expect(rejectUsername('n.4.z.i')).toBe('Please choose a different username');
    });

    it('digit-only strings normalize to a non-matching letter sequence and are NOT denied', () => {
      // Digits without a→a-z mapping (2, 6, 8, 9) are stripped; mapped digits
      // are converted (1→i, 3→e, 4→a, 5→s, 7→t). "1234567" → "ieast" → no
      // deny-term hit.
      expect(rejectUsername('1234567')).toBeNull();
    });
  });

  // ── Trimming + whitespace ──────────────────────────────────────────────

  describe('trimming behavior', () => {
    it('trims surrounding whitespace before reserved-prefix check', () => {
      expect(rejectUsername('  admin  ')).toBe('This username is reserved');
    });

    it('trims surrounding whitespace before exact-match check', () => {
      expect(rejectUsername('  help  ')).toBe('This username is reserved');
    });

    it('does not trim internal whitespace', () => {
      // "ad min" — after trim the prefix check tests /^admin/i against "ad min"
      // — that fails, deny-term normalize strips the space → "admin" → no
      // deny term hit. So allowed.
      expect(rejectUsername('ad min')).toBeNull();
    });
  });

  // ── Empty / null-ish inputs ────────────────────────────────────────────

  describe('empty inputs', () => {
    it('empty string is allowed (no patterns match)', () => {
      expect(rejectUsername('')).toBeNull();
    });

    it('whitespace-only is allowed (trims to empty)', () => {
      expect(rejectUsername('     ')).toBeNull();
    });
  });

  // ── Precedence: reserved-prefix runs BEFORE deny terms ─────────────────

  describe('precedence', () => {
    it('reserved-prefix message wins over deny-term message when both could match', () => {
      // "adminnazi" starts with "admin" → reserved-prefix hits first
      // and returns "This username is reserved" without falling through.
      expect(rejectUsername('adminnazi')).toBe('This username is reserved');
    });
  });
});
