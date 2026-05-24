/**
 * country-list.spec.ts — unit tests for the COUNTRIES constant.
 *
 * Verifies correctness of the ISO 3166-1 alpha-2 country list built at module
 * load from Intl.DisplayNames. Tests run in Vitest with globals: true.
 */

import { COUNTRIES } from './country-list';
import type { Country } from './country-list';

describe('COUNTRIES', () => {
  it('contains at least 200 entries', () => {
    expect(COUNTRIES.length).toBeGreaterThanOrEqual(200);
  });

  it('entries are sorted ascending by name using localeCompare', () => {
    for (let i = 1; i < COUNTRIES.length; i++) {
      const prev = COUNTRIES[i - 1].name;
      const curr = COUNTRIES[i].name;
      expect(prev.localeCompare(curr)).toBeLessThanOrEqual(0);
    }
  });

  it('every code matches /^[A-Z]{2}$/', () => {
    const pattern = /^[A-Z]{2}$/;
    for (const country of COUNTRIES) {
      expect(country.code).toMatch(pattern);
    }
  });

  it('US resolves to a non-empty name', () => {
    const us = COUNTRIES.find((c: Country) => c.code === 'US');
    expect(us).toBeDefined();
    expect(us!.name.length).toBeGreaterThan(0);
  });

  it('GB resolves to a non-empty name', () => {
    const gb = COUNTRIES.find((c: Country) => c.code === 'GB');
    expect(gb).toBeDefined();
    expect(gb!.name.length).toBeGreaterThan(0);
  });

  it('GR resolves to a non-empty name', () => {
    const gr = COUNTRIES.find((c: Country) => c.code === 'GR');
    expect(gr).toBeDefined();
    expect(gr!.name.length).toBeGreaterThan(0);
  });

  it('has no duplicate codes', () => {
    const codes = COUNTRIES.map((c: Country) => c.code);
    const unique = new Set(codes);
    expect(unique.size).toBe(codes.length);
  });
});
