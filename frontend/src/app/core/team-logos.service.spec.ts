import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';

import { TeamLogosService } from './team-logos.service';
import { LogoQuizApiService, TeamLogoEntry } from './logo-quiz-api.service';

/**
 * TeamLogosService is the auto-inference layer between LLM-generated team
 * names (in GUESS_SCORE questions) and the canonical LOGO_QUIZ pool. Two
 * properties matter:
 *
 *  - strict-then-loose ordering: deterministic exact matches before
 *    affix-stripped fuzzy matches.
 *  - graceful degradation: load failure leaves the map empty so the body
 *    falls back to the placeholder instead of breaking.
 */
describe('TeamLogosService', () => {
  type LogoQuizApiSpy = { getTeamLogos: ReturnType<typeof vi.fn> };
  let api: LogoQuizApiSpy;

  const setup = (response: ReturnType<LogoQuizApiService['getTeamLogos']>) => {
    api = { getTeamLogos: vi.fn().mockReturnValue(response) };

    TestBed.configureTestingModule({
      providers: [
        TeamLogosService,
        { provide: LogoQuizApiService, useValue: api },
      ],
    });
    return TestBed.inject(TeamLogosService);
  };

  const entries = (rows: TeamLogoEntry[]) => of(rows);

  describe('resolveCrest — strict matches', () => {
    it('matches exact names ignoring case', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('arsenal')).toBe('https://cdn/arsenal.png');
      expect(svc.resolveCrest('ARSENAL')).toBe('https://cdn/arsenal.png');
    });

    it('matches across diacritics, hyphens, and punctuation drift', async () => {
      const svc = setup(entries([
        { name: 'Bayern München', image_url: 'https://cdn/bayern.png' },
        { name: 'Atlético Madrid', image_url: 'https://cdn/atletico.png' },
      ]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Bayern Munchen')).toBe('https://cdn/bayern.png');
      expect(svc.resolveCrest('bayern munich')).toBeUndefined(); // No 'munich' alias — that's a known limit
      expect(svc.resolveCrest('Atletico-Madrid')).toBe('https://cdn/atletico.png');
      expect(svc.resolveCrest('Atletico.Madrid')).toBe('https://cdn/atletico.png');
    });
  });

  describe('resolveCrest — loose (affix-stripped) matches', () => {
    it('drops FC/CF/AFC/AC/SC and similar suffixes', async () => {
      const svc = setup(entries([
        { name: 'Real Madrid', image_url: 'https://cdn/real.png' },
        { name: 'AC Milan', image_url: 'https://cdn/milan.png' },
      ]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Real Madrid CF')).toBe('https://cdn/real.png');
      expect(svc.resolveCrest('Real Madrid C.F.')).toBe('https://cdn/real.png');
      expect(svc.resolveCrest('Milan')).toBe('https://cdn/milan.png');
      expect(svc.resolveCrest('AFC Milan')).toBe('https://cdn/milan.png');
    });

    it('matches when the pool name has the affix and the query is bare', async () => {
      const svc = setup(entries([{ name: 'Liverpool FC', image_url: 'https://cdn/liverpool.png' }]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Liverpool')).toBe('https://cdn/liverpool.png');
      expect(svc.resolveCrest('Liverpool F.C.')).toBe('https://cdn/liverpool.png');
    });
  });

  describe('resolveCrest — misses degrade to placeholder (undefined)', () => {
    it('returns undefined for unknown team names', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Some Made-Up FC')).toBeUndefined();
    });

    it('returns undefined for empty / null / undefined inputs', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('')).toBeUndefined();
      expect(svc.resolveCrest(null)).toBeUndefined();
      expect(svc.resolveCrest(undefined)).toBeUndefined();
    });

    it('returns undefined before the map has loaded', () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      expect(svc.loaded()).toBe(false);
      expect(svc.resolveCrest('Arsenal')).toBeUndefined();
    });
  });

  describe('ensureLoaded — idempotency and failure handling', () => {
    it('calls the API exactly once even when invoked concurrently', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await Promise.all([svc.ensureLoaded(), svc.ensureLoaded(), svc.ensureLoaded()]);
      expect(api.getTeamLogos).toHaveBeenCalledTimes(1);
      expect(svc.loaded()).toBe(true);
    });

    it('skips entries with empty image_url so they do not poison the map', async () => {
      const svc = setup(entries([
        { name: 'Arsenal', image_url: '' },
        { name: 'Chelsea', image_url: 'https://cdn/chelsea.png' },
      ]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Arsenal')).toBeUndefined();
      expect(svc.resolveCrest('Chelsea')).toBe('https://cdn/chelsea.png');
    });

    it('marks loaded=true and degrades gracefully when the HTTP call fails', async () => {
      const svc = setup(throwError(() => new Error('network down')));
      await svc.ensureLoaded();
      expect(svc.loaded()).toBe(true);
      expect(svc.resolveCrest('Arsenal')).toBeUndefined();
    });
  });

  describe('strict-then-loose ordering', () => {
    it('prefers an exact (strict) match over a looser one when both exist', async () => {
      // The pool contains "Real Madrid" (strict-only) and "Real Madrid CF"
      // (which collapses to "realmadrid" under both keys). A query for
      // "Real Madrid" must hit the strict map first → the bare entry wins.
      const svc = setup(entries([
        { name: 'Real Madrid', image_url: 'https://cdn/real-strict.png' },
        { name: 'Real Madrid CF', image_url: 'https://cdn/real-cf.png' },
      ]));
      await svc.ensureLoaded();
      expect(svc.resolveCrest('Real Madrid')).toBe('https://cdn/real-strict.png');
    });
  });

  describe('buildMatchMeta — GUESS_SCORE card meta', () => {
    it('returns undefined when meta is missing or carries no home_team', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await svc.ensureLoaded();
      expect(svc.buildMatchMeta(undefined)).toBeUndefined();
      expect(svc.buildMatchMeta({})).toBeUndefined();
      expect(svc.buildMatchMeta({ competition: 'PL' })).toBeUndefined();
    });

    it('builds a MatchMeta with crests resolved from the pool', async () => {
      const svc = setup(entries([
        { name: 'Arsenal', image_url: 'https://cdn/arsenal.png' },
        { name: 'Chelsea FC', image_url: 'https://cdn/chelsea.png' },
      ]));
      await svc.ensureLoaded();
      expect(
        svc.buildMatchMeta({
          home_team: 'Arsenal',
          away_team: 'Chelsea',
          competition: 'Premier League',
          date: '2024-01-01',
        }),
      ).toEqual({
        home_team: 'Arsenal',
        away_team: 'Chelsea',
        competition: 'Premier League',
        date: '2024-01-01',
        home_crest_url: 'https://cdn/arsenal.png',
        away_crest_url: 'https://cdn/chelsea.png',
      });
    });

    it('leaves a crest URL undefined when the team is not in the pool (placeholder fallback)', async () => {
      const svc = setup(entries([{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }]));
      await svc.ensureLoaded();
      const meta = svc.buildMatchMeta({ home_team: 'Arsenal', away_team: 'Nowhere United' });
      expect(meta?.home_crest_url).toBe('https://cdn/arsenal.png');
      expect(meta?.away_crest_url).toBeUndefined();
    });
  });
});
