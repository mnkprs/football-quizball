/**
 * Pure-logic tests for scripts/verify-redis.ts (W3 cutover verification).
 *
 * The load-bearing invariant: NOTHING credential-adjacent from REDIS_URL —
 * password, username, full hostname, or the URL itself — may survive into
 * any string the script prints. The redaction/sanitizer helpers are the only
 * thing standing between a paste-the-output habit and a leaked prod password.
 */
import {
  buildSanitizer,
  parseInfo,
  percentile,
  redactRedisUrl,
} from '../scripts/verify-redis';

describe('redactRedisUrl', () => {
  it('keeps only scheme + first host label for an Upstash-style URL', () => {
    const out = redactRedisUrl(
      'rediss://default:placeholder-password@one-two-34567.upstash.example:6379',
    );
    expect(out).toEqual({
      scheme: 'rediss',
      host: 'one-two-34567.…',
      port: '6379',
      display: 'rediss://one-two-34567.…:6379',
    });
    expect(out.display).not.toContain('placeholder-password');
    expect(out.display).not.toContain('upstash.example');
  });

  it('redacts a railway.internal private URL down to the service label', () => {
    const out = redactRedisUrl(
      'redis://default:placeholder-password@redis.railway.internal:6379',
    );
    expect(out.display).toBe('redis://redis.…:6379');
  });

  it('shows single-label hosts whole (localhost identifies nothing)', () => {
    expect(redactRedisUrl('redis://localhost:6379').display).toBe(
      'redis://localhost:6379',
    );
  });

  it('omits the port segment when the URL has none', () => {
    expect(redactRedisUrl('redis://localhost').display).toBe(
      'redis://localhost',
    );
  });

  it('never echoes unparseable input (it may still contain a password)', () => {
    const out = redactRedisUrl('default:placeholder-password@half a url');
    expect(out.display).toBe('unknown://<unparseable>');
    expect(JSON.stringify(out)).not.toContain('placeholder-password');
  });
});

describe('buildSanitizer', () => {
  const url = 'rediss://appuser:placeholder-password@one-two-34567.upstash.example:6379';
  const sanitize = buildSanitizer(url);

  it('scrubs the hostname out of driver error messages', () => {
    expect(sanitize('getaddrinfo ENOTFOUND one-two-34567.upstash.example')).toBe(
      'getaddrinfo ENOTFOUND one-two-34567.…',
    );
  });

  it('scrubs the password and non-default username', () => {
    const out = sanitize(`auth failed for appuser with placeholder-password at ${url}`);
    expect(out).not.toContain('placeholder-password');
    expect(out).not.toContain('appuser');
    expect(out).not.toContain(url);
  });

  it('scrubs a full-URL occurrence even when the URL is unparseable', () => {
    const bad = 'default:placeholder-password@not a real url';
    expect(buildSanitizer(bad)(`could not connect to ${bad}`)).toBe(
      'could not connect to <redis-url>',
    );
  });
});

describe('percentile (nearest-rank over a sorted sample)', () => {
  const oneToHundred = Array.from({ length: 100 }, (_, i) => i + 1);

  it('returns NaN for an empty sample', () => {
    expect(percentile([], 50)).toBeNaN();
  });

  it('picks the nearest rank for p50/p95 of 1..100', () => {
    expect(percentile(oneToHundred, 50)).toBe(50);
    expect(percentile(oneToHundred, 95)).toBe(95);
  });

  it('clamps to the last element at p100 and to the first for tiny p', () => {
    expect(percentile(oneToHundred, 100)).toBe(100);
    expect(percentile(oneToHundred, 0.0001)).toBe(1);
  });

  it('handles a single-element sample at every percentile', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 95)).toBe(7);
  });
});

describe('parseInfo', () => {
  it('parses key:value lines and skips section headers', () => {
    const info = [
      '# Server',
      'redis_version:7.2.4',
      'maxmemory_policy:noeviction',
      'used_memory_human:2.10M',
      '',
    ].join('\r\n');
    expect(parseInfo(info)).toMatchObject({
      redis_version: '7.2.4',
      maxmemory_policy: 'noeviction',
      used_memory_human: '2.10M',
    });
  });
});
