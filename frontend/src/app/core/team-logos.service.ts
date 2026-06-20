import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { LogoQuizApiService, TeamLogoEntry } from './logo-quiz-api.service';
import type { MatchMeta } from '../shared/game-question/game-question.types';

/**
 * Team-name → crest URL resolver.
 *
 * Surfaces that have a free-form team name (e.g. the GUESS_SCORE match-meta
 * card on the 2-player board) call `resolveCrest(name)` to render the team's
 * crest from the existing LOGO_QUIZ pool. When the name doesn't match any
 * entry — different LLM phrasing, missing logo, mid-load — the resolver
 * returns `undefined` and the caller renders its placeholder.
 *
 * Matching is fully auto-inferred from the LOGO_QUIZ pool — no manual alias
 * list. Two progressive normalization stages are tried in order:
 *
 *   1. strict — lowercase + NFD + alnum-only. Catches the common cases
 *      (diacritics, casing, punctuation, hyphens).
 *   2. loose  — strict, plus auto-dropping common football affix tokens
 *      (FC, CF, AC, AFC, SC, CD, BK, SK, FK, FSV, SV, RCD, UD). Catches
 *      "Real Madrid CF" ↔ "Real Madrid", "AC Milan" ↔ "Milan", etc.
 *
 * Every LOGO_QUIZ entry is indexed under both keys at load time; lookups
 * try strict first (deterministic) and fall back to loose (forgiving).
 */
@Injectable({ providedIn: 'root' })
export class TeamLogosService {
  private readonly api = inject(LogoQuizApiService);

  /** strict_key → image_url. */
  private readonly strictMap = signal<ReadonlyMap<string, string>>(new Map());
  /** loose_key → image_url (suffix-stripped tokens). */
  private readonly looseMap = signal<ReadonlyMap<string, string>>(new Map());
  /** Public read signal — components can react to load completion. */
  readonly loaded = signal<boolean>(false);

  private loadPromise: Promise<void> | null = null;

  /**
   * Lazy-load the team-logo list (idempotent). Safe to call from `ngOnInit`
   * or inside a computed — the underlying HTTP call is `shareReplay(1)`-ed.
   */
  ensureLoaded(): Promise<void> {
    if (this.loaded()) return Promise.resolve();
    if (!this.loadPromise) {
      this.loadPromise = firstValueFrom(this.api.getTeamLogos())
        .then((entries: TeamLogoEntry[]) => {
          const strict = new Map<string, string>();
          const loose = new Map<string, string>();
          for (const e of entries) {
            if (!e.image_url) continue;
            const s = strictKey(e.name);
            const l = looseKey(e.name);
            if (s && !strict.has(s)) strict.set(s, e.image_url);
            if (l && !loose.has(l)) loose.set(l, e.image_url);
          }
          this.strictMap.set(strict);
          this.looseMap.set(loose);
          this.loaded.set(true);
        })
        .catch(() => {
          // Crest enrichment is non-essential — swallow network failures
          // and let callers render placeholders.
          this.loaded.set(true);
        });
    }
    return this.loadPromise;
  }

  /**
   * Returns the un-obscured crest URL for `teamName`, or `undefined` when no
   * LOGO_QUIZ row matches (or the list is still loading). Synchronous.
   */
  resolveCrest(teamName: string | null | undefined): string | undefined {
    if (!teamName) return undefined;
    const s = strictKey(teamName);
    if (s) {
      const hit = this.strictMap().get(s);
      if (hit) return hit;
    }
    const l = looseKey(teamName);
    if (l) {
      const hit = this.looseMap().get(l);
      if (hit) return hit;
    }
    return undefined;
  }

  /**
   * Builds a renderable `MatchMeta` for the GUESS_SCORE card from a question's
   * raw `meta` blob, resolving each team's crest from the LOGO_QUIZ pool.
   * Returns `undefined` when the meta carries no `home_team` (non-match
   * questions). Reads the `loaded` signal so callers invoking this inside a
   * computed re-run once the crest map arrives — keeping the body's crests
   * reactive without coupling it to the resolver. Shared by the solo board
   * (features/question) and the 1v1 duel (features/online-game) adapters.
   */
  buildMatchMeta(meta: Record<string, unknown> | undefined): MatchMeta | undefined {
    if (!meta || !meta['home_team']) return undefined;
    const homeTeam = meta['home_team'] as string;
    const awayTeam = meta['away_team'] as string;
    this.loaded();
    return {
      home_team: homeTeam,
      away_team: awayTeam,
      competition: meta['competition'] as string,
      date: meta['date'] as string,
      home_crest_url: this.resolveCrest(homeTeam),
      away_crest_url: this.resolveCrest(awayTeam),
    };
  }
}

// Combining diacritic range, used to strip accents after NFD normalization.
// Explicit \u-escapes (not literal characters) so the regex survives bundlers
// and source-normalization round-trips identically across all build pipelines.
const DIACRITICS_RE = /[\u0300-\u036f]/g;

/**
 * Strict normalization — mirrors `LogoQuizService.fuzzyMatch` so the crest
 * lookup behaves consistently with how Logo Quiz validates answers.
 */
function strictKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(DIACRITICS_RE, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Common football club affix tokens auto-dropped before strict normalization.
 * Catches the bulk of "Real Madrid CF" ↔ "Real Madrid" style mismatches
 * without needing a hand-curated alias map.
 */
const AFFIX_TOKENS = new Set<string>([
  'fc', 'cf', 'afc', 'ac', 'sc', 'cd', 'bk', 'sk', 'fk', 'ks',
  'fsv', 'sv', 'rcd', 'ud', 'cp', 'as', 'ss', 'us',
]);

/**
 * Loose normalization — drops common football affix tokens (FC/CF/AC/…),
 * then applies strict normalization. Catches the long tail of suffix/prefix
 * variations between LOGO_QUIZ canonical names and LLM-generated GUESS_SCORE
 * team names, with no manual alias maintenance.
 */
function looseKey(name: string): string {
  // Drop (don't replace with space) non-alnum/non-space chars first. This
  // keeps punctuated forms like "C.F." together as a single token "cf" so
  // the affix-set drop fires. Replacing with space instead would split
  // "C.F." into ['c','f'] — neither of which is a recognized affix token,
  // so the suffix would survive and "Real Madrid C.F." wouldn't match
  // "Real Madrid".
  const stripped = name
    .toLowerCase()
    .normalize('NFD')
    .replace(DIACRITICS_RE, '')
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !AFFIX_TOKENS.has(tok))
    .join('');
  return stripped.trim();
}
