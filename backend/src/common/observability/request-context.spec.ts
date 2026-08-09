import {
  getProcessCounters,
  getRequestCounters,
  pinoHttpCustomProps,
  recordRedisCommand,
  recordUpstreamCall,
  requestContextMiddleware,
  resetProcessCountersForTest,
  runWithRequestContext,
  type RequestCounters,
} from './request-context';

describe('request-context', () => {
  beforeEach(() => resetProcessCountersForTest());

  it('records upstream + redis into the active request context', () => {
    runWithRequestContext(() => {
      recordUpstreamCall(100, 5);
      recordUpstreamCall(50, 3);
      recordRedisCommand('GET');

      expect(getRequestCounters()).toEqual({
        upstreamCalls: 2,
        upstreamBytes: 150,
        upstreamMs: 8,
        redisCommands: 1,
      });
    });
  });

  it('in-request activity also lands on the process totals', () => {
    runWithRequestContext(() => {
      recordUpstreamCall(100, 5);
      recordRedisCommand('get');
    });
    const totals = getProcessCounters();
    expect(totals.upstreamCalls).toBe(1);
    expect(totals.upstreamBytes).toBe(100);
    expect(totals.redisCommands).toBe(1);
    // Command names are lowercased so GET/get aggregate together.
    expect(totals.redisCommandsByName).toEqual({ get: 1 });
  });

  it('tolerates getStore() === undefined: counts into globals, never throws', () => {
    expect(getRequestCounters()).toBeUndefined();

    expect(() => {
      recordUpstreamCall(10, 1);
      recordRedisCommand('incr');
    }).not.toThrow();

    const totals = getProcessCounters();
    expect(totals.upstreamCalls).toBe(1);
    expect(totals.upstreamBytes).toBe(10);
    expect(totals.redisCommands).toBe(1);
    expect(totals.redisCommandsByName).toEqual({ incr: 1 });
  });

  it('missing/unparseable content-length is tallied separately, never added to bytes', () => {
    runWithRequestContext(() => {
      recordUpstreamCall(undefined, 1); // header absent
      recordUpstreamCall(NaN, 1); // header unparseable
      recordUpstreamCall(-5, 1); // header nonsense
      recordUpstreamCall(200, 1); // header present

      expect(getRequestCounters()).toEqual({
        upstreamCalls: 4,
        upstreamBytes: 200,
        upstreamMs: 4,
        redisCommands: 0,
      });
    });
    const totals = getProcessCounters();
    expect(totals.upstreamBytes).toBe(200);
    expect(totals.upstreamNoContentLength).toBe(3);
  });

  it('two concurrent async chains do not cross-contaminate', async () => {
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    const chain = (calls: number, bytes: number) =>
      runWithRequestContext(async () => {
        for (let i = 0; i < calls; i++) {
          await tick();
          recordUpstreamCall(bytes, 1);
          recordRedisCommand('get');
          await tick();
        }
        return { ...getRequestCounters()! };
      });

    const [a, b] = await Promise.all([chain(3, 10), chain(5, 100)]);

    expect(a).toEqual({
      upstreamCalls: 3,
      upstreamBytes: 30,
      upstreamMs: 3,
      redisCommands: 3,
    });
    expect(b).toEqual({
      upstreamCalls: 5,
      upstreamBytes: 500,
      upstreamMs: 5,
      redisCommands: 5,
    });
    // Globals absorbed both chains.
    expect(getProcessCounters().upstreamCalls).toBe(8);
    expect(getProcessCounters().redisCommandsByName).toEqual({ get: 8 });
  });

  it('middleware enters a fresh context for the downstream chain only', () => {
    let inside: RequestCounters | undefined;
    requestContextMiddleware({} as never, {} as never, () => {
      inside = getRequestCounters();
    });
    expect(inside).toEqual({
      upstreamCalls: 0,
      upstreamBytes: 0,
      upstreamMs: 0,
      redisCommands: 0,
    });
    expect(getRequestCounters()).toBeUndefined();
  });

  // pino-http calls customProps twice per request: once from its middleware
  // (request time — bindings would be baked into req.log's chindings) and once
  // from onResFinished (response time — merged into the completed line). The
  // helper must bind nothing on the first call and the FINAL values on the
  // second, or the completion line would carry stale zeros.
  describe('pinoHttpCustomProps', () => {
    type PinoRes = { locals?: { requestCounters?: RequestCounters } };

    it('request-time call stashes the live counters on res.locals and binds nothing', () => {
      runWithRequestContext(() => {
        const res: PinoRes = {};
        expect(pinoHttpCustomProps({}, res)).toEqual({});
        expect(res.locals?.requestCounters).toBe(getRequestCounters());
      });
    });

    it('response-time call returns the final accumulated counters', () => {
      runWithRequestContext(() => {
        const res: PinoRes = {};
        pinoHttpCustomProps({}, res); // request-time stash

        recordUpstreamCall(100, 5);
        recordUpstreamCall(50, 3);
        recordRedisCommand('get');

        expect(pinoHttpCustomProps({}, res)).toEqual({
          upstreamCalls: 2,
          upstreamBytes: 150,
          redisCommands: 1,
        });
      });
    });

    it('response-time read works via the stash even when the ALS context is gone (finish/close emit)', () => {
      const res: PinoRes = {};
      runWithRequestContext(() => {
        pinoHttpCustomProps({}, res);
        recordRedisCommand('get');
      });

      expect(getRequestCounters()).toBeUndefined();
      expect(pinoHttpCustomProps({}, res)).toEqual({
        upstreamCalls: 0,
        upstreamBytes: 0,
        redisCommands: 1,
      });
    });

    it('fails open with no bindings when there is no context at all', () => {
      const res: PinoRes = {};
      expect(pinoHttpCustomProps({}, res)).toEqual({});
      expect(pinoHttpCustomProps({}, res)).toEqual({}); // second call too
    });
  });
});
