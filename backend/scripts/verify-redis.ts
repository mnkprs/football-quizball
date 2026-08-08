#!/usr/bin/env npx ts-node
/**
 * W3 — Redis cutover verification (Upstash → Railway private-network Redis).
 *
 * Points at whatever REDIS_URL says and proves that target can actually run
 * this app, in order:
 *
 *   a. TCP + auth — connect (dual-stack lookup, same as RedisService) and PING.
 *   b. INFO sanity — redis_version, used_memory_human, and maxmemory_policy:
 *      anything other than `noeviction` gets a loud WARN, because an eviction
 *      policy may drop a LIVE LOCK KEY under memory pressure and silently
 *      break mutual exclusion. Our whole dataset is KBs — noeviction is safe.
 *   c. Primitive contract — every pattern the backend leans on, exercised
 *      with throwaway `verify:redis:*` keys on short TTLs: SET NX EX, the
 *      fenced-lock compare-and-delete Lua, HSETNX first-writer-wins, the
 *      HGETALL+DEL atomic pop, the GETDEL-style eval, and PEXPIRE/TTL.
 *      The Lua bodies are copied VERBATIM from RedisService — keep in sync.
 *   d. Latency — ~200 sequential PINGs → p50/p95/max, with a same-network
 *      vs cross-network verdict (informational, never a failure).
 *
 * Exit 1 on any contract failure. NEVER prints the URL, password, or full
 * hostname — output is redacted down to scheme + first host label, and error
 * messages are scrubbed of anything that appeared in the URL.
 *
 * Run:  npm run redis:verify            (from backend/; REDIS_URL from .env or env)
 * CI:   add --skip-if-unconfigured so the job no-ops when REDIS_URL is absent.
 * Note: a redis://….railway.internal URL only resolves inside Railway's
 * private network — see docs/ops/redis-cutover-runbook.md for how to run
 * this against the new instance before cutover.
 */
import * as path from 'path';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import * as dotenv from 'dotenv';

// ── Pure helpers (exported for tests) ───────────────────────────────────────

export interface RedactedTarget {
  scheme: string;
  /** First host label + '.…' — enough to tell Upstash from railway.internal
   *  from localhost without disclosing the full (credential-adjacent) host. */
  host: string;
  port: string;
  display: string;
}

export function redactRedisUrl(rawUrl: string): RedactedTarget {
  // Never echo unparseable input — it may still contain a password. Note the
  // hostname check: WHATWG URL accepts almost anything as an opaque-path URL
  // ('user:pw@garbage' parses with hostname ''), so "parsed" alone proves
  // nothing. A Redis URL always has a host.
  let parsed: URL | undefined;
  try {
    parsed = new URL(rawUrl);
  } catch {
    parsed = undefined;
  }
  if (!parsed || !parsed.hostname) {
    return {
      scheme: 'unknown',
      host: '<unparseable>',
      port: '',
      display: 'unknown://<unparseable>',
    };
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  const labels = parsed.hostname.split('.');
  // Single-label hosts (localhost, docker service names) identify nothing —
  // show them whole; multi-label hosts keep only the first label.
  const host = labels.length > 1 ? `${labels[0]}.…` : parsed.hostname;
  const port = parsed.port;
  return {
    scheme,
    host,
    port,
    display: `${scheme}://${host}${port ? `:${port}` : ''}`,
  };
}

/**
 * Returns a scrubber that strips everything secret-adjacent from arbitrary
 * text (driver error messages embed the hostname — e.g. "getaddrinfo
 * ENOTFOUND foo.upstash.io" — and could in principle embed the URL).
 */
export function buildSanitizer(rawUrl: string): (text: string) => string {
  const replacements: Array<[string, string]> = [[rawUrl, '<redis-url>']];
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) replacements.push([parsed.password, '***']);
    if (parsed.username && parsed.username !== 'default') {
      replacements.push([parsed.username, '***']);
    }
    if (parsed.hostname) {
      replacements.push([parsed.hostname, redactRedisUrl(rawUrl).host]);
    }
  } catch {
    // Unparseable URL: the full-string replacement above still applies.
  }
  return (text: string) =>
    replacements.reduce(
      (acc, [needle, sub]) => acc.split(needle).join(sub),
      text,
    );
}

/** Nearest-rank percentile over an ASCENDING-sorted sample. */
export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return NaN;
  const rank = Math.ceil((p / 100) * sortedValues.length) - 1;
  return sortedValues[Math.min(sortedValues.length - 1, Math.max(0, rank))];
}

/** Parses `INFO` output ("key:value" lines, "#" section headers) to a map. */
export function parseInfo(info: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of info.split('\n')) {
    if (line.startsWith('#')) continue;
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    out[line.slice(0, sep)] = line.slice(sep + 1).trim();
  }
  return out;
}

// ── Lua bodies — VERBATIM copies of RedisService's scripts ──────────────────

const LUA_RELEASE_LOCK =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end; return 0";
const LUA_GET_DEL =
  "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v";
const LUA_HSETNX_EXPIRE =
  "local ok = redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2]); redis.call('EXPIRE', KEYS[1], ARGV[3]); return ok";
const LUA_HGETALL_DEL =
  "local v = redis.call('HGETALL', KEYS[1]); if #v > 0 then redis.call('DEL', KEYS[1]) end; return v";

// ── Runner ──────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function assert(condition: boolean, detail: string): void {
  if (!condition) throw new Error(detail);
}

async function main() {
  dotenv.config({ path: path.join(__dirname, '..', '.env') });

  const skipIfUnconfigured = process.argv.includes('--skip-if-unconfigured');
  const url = process.env.REDIS_URL;

  if (!url) {
    if (skipIfUnconfigured) {
      console.log('SKIP: REDIS_URL not set — nothing to verify.');
      return;
    }
    console.error('FAIL: REDIS_URL must be set (backend/.env or environment).');
    process.exit(1);
  }

  const target = redactRedisUrl(url);
  const sanitize = buildSanitizer(url);
  console.log(`Target: ${target.display} (scheme ${target.scheme})`);

  // Run-unique prefix so two concurrent runs can't trip over each other's keys.
  const prefix = `verify:redis:${randomUUID().slice(0, 8)}:`;
  const KEY_TTL = 60; // seconds — belt-and-suspenders if cleanup is skipped

  const client = new Redis(url, {
    // Same dual-stack lookup as RedisService — the point is to verify the
    // exact connection path the app will use (railway.internal is IPv6-only).
    family: 0,
    lazyConnect: true, // connect explicitly below so we can time it
    connectTimeout: 10_000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null, // a probe should fail fast, not retry forever
  });
  client.on('error', (err) => {
    console.error(`Redis client error: ${sanitize(err.message)}`);
  });

  const failures: string[] = [];
  const check = async (name: string, run: () => Promise<string>) => {
    try {
      const detail = await run();
      console.log(`PASS  ${name.padEnd(18)} ${detail}`);
    } catch (err) {
      const message = sanitize(
        err instanceof Error ? err.message : String(err),
      );
      console.error(`FAIL  ${name.padEnd(18)} ${message}`);
      failures.push(name);
    }
  };

  // a. TCP + auth — everything else is meaningless if this fails, so abort.
  try {
    const t0 = process.hrtime.bigint();
    await client.connect();
    const connectMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const t1 = process.hrtime.bigint();
    const pong = await client.ping();
    const pingMs = Number(process.hrtime.bigint() - t1) / 1e6;
    assert(pong === 'PONG', `PING returned '${pong}'`);
    console.log(
      `PASS  ${'connect+auth'.padEnd(18)} connect ${connectMs.toFixed(1)} ms, PING ${pingMs.toFixed(2)} ms`,
    );
  } catch (err) {
    const message = sanitize(err instanceof Error ? err.message : String(err));
    console.error(`FAIL  ${'connect+auth'.padEnd(18)} ${message}`);
    client.disconnect();
    process.exit(1);
  }

  // b. INFO sanity.
  await check('info', async () => {
    const info = parseInfo(await client.info());
    const policy = info.maxmemory_policy ?? '<missing>';
    if (policy !== 'noeviction') {
      console.warn(
        [
          '',
          `WARN: maxmemory_policy is '${policy}', not 'noeviction'.`,
          '      An eviction policy may drop a LIVE LOCK KEY under memory pressure,',
          '      silently breaking mutual exclusion (duplicate cron runs, double',
          '      spends). Our entire dataset is KBs — set maxmemory-policy=noeviction',
          '      on this instance before cutover.',
          '',
        ].join('\n'),
      );
    }
    return `redis_version=${info.redis_version ?? '?'}  maxmemory_policy=${policy}  used_memory_human=${info.used_memory_human ?? '?'}`;
  });

  // c. Primitive contract.
  const keys = {
    nx: `${prefix}nx`,
    lock: `${prefix}lock`,
    hash: `${prefix}hash`,
    pop: `${prefix}pop`,
    getdel: `${prefix}getdel`,
    ttl: `${prefix}ttl`,
  };

  try {
    await check('set-nx-ex', async () => {
      const first = await client.set(keys.nx, 'winner', 'EX', KEY_TTL, 'NX');
      assert(first === 'OK', `first SET NX returned '${first}'`);
      const second = await client.set(keys.nx, 'loser', 'EX', KEY_TTL, 'NX');
      assert(second === null, `second SET NX returned '${second}', not null`);
      assert(
        (await client.get(keys.nx)) === 'winner',
        'second NX overwrote the first value',
      );
      const ttl = await client.ttl(keys.nx);
      assert(ttl > 0 && ttl <= KEY_TTL, `TTL not applied (got ${ttl})`);
      return `second NX rejected, first value kept, TTL applied (${ttl}s)`;
    });

    await check('lock-release', async () => {
      const token = randomUUID();
      await client.set(keys.lock, token, 'EX', KEY_TTL, 'NX');
      const foreign = (await client.eval(
        LUA_RELEASE_LOCK,
        1,
        keys.lock,
        'not-the-owner',
      )) as number;
      assert(foreign === 0, 'foreign token DELETED the lock');
      assert(
        (await client.get(keys.lock)) === token,
        'lock vanished after foreign release attempt',
      );
      const owner = (await client.eval(
        LUA_RELEASE_LOCK,
        1,
        keys.lock,
        token,
      )) as number;
      assert(owner === 1, 'owning token failed to release');
      assert((await client.exists(keys.lock)) === 0, 'lock survived release');
      return 'foreign token refused, owning token released';
    });

    await check('hsetnx', async () => {
      const first = (await client.eval(
        LUA_HSETNX_EXPIRE,
        1,
        keys.hash,
        'field',
        'first',
        KEY_TTL,
      )) as number;
      const second = (await client.eval(
        LUA_HSETNX_EXPIRE,
        1,
        keys.hash,
        'field',
        'second',
        KEY_TTL,
      )) as number;
      assert(first === 1, 'first HSETNX did not win');
      assert(second === 0, 'second HSETNX claimed victory');
      assert(
        (await client.hget(keys.hash, 'field')) === 'first',
        'second writer clobbered the field',
      );
      const ttl = await client.ttl(keys.hash);
      assert(ttl > 0 && ttl <= KEY_TTL, `EXPIRE not applied (got ${ttl})`);
      return `first writer won, TTL applied (${ttl}s)`;
    });

    await check('hgetall-del-pop', async () => {
      await client.eval(LUA_HSETNX_EXPIRE, 1, keys.pop, 'a', '1', KEY_TTL);
      await client.eval(LUA_HSETNX_EXPIRE, 1, keys.pop, 'b', '2', KEY_TTL);
      const flat = (await client.eval(
        LUA_HGETALL_DEL,
        1,
        keys.pop,
      )) as string[];
      assert(
        Array.isArray(flat) && flat.length === 4,
        `pop returned ${flat?.length ?? 'nothing'} entries, expected 4`,
      );
      assert((await client.exists(keys.pop)) === 0, 'hash survived the pop');
      const again = (await client.eval(
        LUA_HGETALL_DEL,
        1,
        keys.pop,
      )) as string[];
      assert(
        Array.isArray(again) && again.length === 0,
        'second pop returned data — pop is not exactly-once',
      );
      return 'whole hash popped exactly once';
    });

    await check('getdel-eval', async () => {
      await client.set(keys.getdel, 'once', 'EX', KEY_TTL);
      const value = (await client.eval(LUA_GET_DEL, 1, keys.getdel)) as
        | string
        | null;
      assert(value === 'once', `pop returned '${value}'`);
      assert((await client.exists(keys.getdel)) === 0, 'key survived the pop');
      const empty = await client.eval(LUA_GET_DEL, 1, keys.getdel);
      assert(
        empty === null || empty === undefined,
        'second pop returned data — pop is not exactly-once',
      );
      return 'value claimed exactly once';
    });

    await check('pexpire-ttl', async () => {
      await client.set(keys.ttl, '1', 'EX', KEY_TTL);
      await client.pexpire(keys.ttl, 500);
      const pttl = await client.pttl(keys.ttl);
      assert(
        pttl > 0 && pttl <= 500,
        `PTTL reported ${pttl} after PEXPIRE 500`,
      );
      await sleep(700);
      assert(
        (await client.exists(keys.ttl)) === 0,
        'key still alive 700ms after a 500ms PEXPIRE',
      );
      return `PTTL tracked (${pttl}ms), key expired on schedule`;
    });
  } finally {
    // Every check deletes its own keys on success; sweep anyway so a failed
    // assertion never strands test keys for their full TTL.
    await client.del(...Object.values(keys)).catch(() => undefined);
  }

  // d. Latency profile — sequential on purpose: pipelining would hide the
  // per-command round trip, which is exactly what changes at cutover.
  const PING_COUNT = 200;
  const samples: number[] = [];
  for (let i = 0; i < PING_COUNT; i++) {
    const t0 = process.hrtime.bigint();
    await client.ping();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  samples.sort((a, b) => a - b);
  const p50 = percentile(samples, 50);
  const p95 = percentile(samples, 95);
  const max = samples[samples.length - 1];
  console.log(
    `Latency (${PING_COUNT} sequential PINGs): p50=${p50.toFixed(2)} ms  p95=${p95.toFixed(2)} ms  max=${max.toFixed(2)} ms`,
  );
  if (p50 < 1) {
    console.log('Verdict: p50 < 1 ms — same-network latency.');
  } else if (p50 > 2) {
    console.log(
      'Verdict: p50 > 2 ms — likely a cross-network target (fine for a pre-cutover probe from outside Railway; NOT what the deployed backend should see against the private URL).',
    );
  } else {
    console.log('Verdict: p50 between 1–2 ms — ambiguous; check the topology.');
  }

  await client.quit();

  if (failures.length > 0) {
    console.error(
      `\nFAIL: ${failures.length} contract check(s) failed: ${failures.join(', ')}`,
    );
    process.exit(1);
  }
  console.log('\nOK: all Redis contract checks passed.');
}

// Guarded so the pure helpers above are importable from tests without
// side effects (verify-migrations-applied.ts runs unconditionally; this one
// is also a library).
if (require.main === module) {
  main().catch((err) => {
    // Scrub even unexpected errors — driver messages can embed the hostname.
    const raw = err instanceof Error ? err.message : String(err);
    const message = process.env.REDIS_URL
      ? buildSanitizer(process.env.REDIS_URL)(raw)
      : raw;
    console.error(`FAIL: ${message}`);
    process.exit(1);
  });
}
