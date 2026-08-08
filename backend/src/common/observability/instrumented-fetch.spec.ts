import { createInstrumentedFetch } from './instrumented-fetch';
import {
  getProcessCounters,
  getRequestCounters,
  resetProcessCountersForTest,
  runWithRequestContext,
} from './request-context';

/**
 * Fake Response — only `headers.get('content-length')` is consumed by the
 * wrapper, and by contract it must NEVER buffer, clone, or otherwise touch
 * the body.
 */
function fakeResponse(contentLength?: string): Response {
  return {
    headers: {
      get: (name: string) =>
        name === 'content-length' ? (contentLength ?? null) : null,
    },
  } as unknown as Response;
}

describe('createInstrumentedFetch', () => {
  beforeEach(() => resetProcessCountersForTest());

  it('delegates input/init and returns the upstream response untouched', async () => {
    const response = fakeResponse('42');
    const baseFetch = jest.fn().mockResolvedValue(response);
    const wrapped = createInstrumentedFetch(baseFetch);

    const init = { method: 'POST' };
    await expect(wrapped('https://x.test/rest/v1/profiles', init)).resolves.toBe(
      response,
    );
    expect(baseFetch).toHaveBeenCalledWith('https://x.test/rest/v1/profiles', init);
  });

  it('counts calls, content-length bytes, and elapsed ms on the request context', async () => {
    const baseFetch = jest
      .fn()
      .mockResolvedValueOnce(fakeResponse('100'))
      .mockResolvedValueOnce(fakeResponse('23'));
    const wrapped = createInstrumentedFetch(baseFetch);

    await runWithRequestContext(async () => {
      await wrapped('https://x.test/a');
      await wrapped('https://x.test/b');

      const counters = getRequestCounters()!;
      expect(counters.upstreamCalls).toBe(2);
      expect(counters.upstreamBytes).toBe(123);
      expect(counters.upstreamMs).toBeGreaterThanOrEqual(0);
    });
    expect(getProcessCounters().upstreamNoContentLength).toBe(0);
  });

  it('absent content-length: call counted, bytes untouched, gap tally bumped', async () => {
    const wrapped = createInstrumentedFetch(
      jest.fn().mockResolvedValue(fakeResponse(undefined)),
    );
    await runWithRequestContext(async () => {
      await wrapped('https://x.test/gzip-chunked');
      expect(getRequestCounters()).toMatchObject({
        upstreamCalls: 1,
        upstreamBytes: 0,
      });
    });
    expect(getProcessCounters().upstreamNoContentLength).toBe(1);
  });

  it('unparseable content-length counts as missing, not NaN bytes', async () => {
    const wrapped = createInstrumentedFetch(
      jest.fn().mockResolvedValue(fakeResponse('not-a-number')),
    );
    await wrapped('https://x.test/weird');

    const totals = getProcessCounters();
    expect(totals.upstreamCalls).toBe(1);
    expect(totals.upstreamBytes).toBe(0);
    expect(totals.upstreamNoContentLength).toBe(1);
  });

  it('a failed fetch is still counted (size unknown) and rethrown untouched', async () => {
    const boom = new Error('ECONNRESET');
    const wrapped = createInstrumentedFetch(jest.fn().mockRejectedValue(boom));

    await expect(wrapped('https://x.test/down')).rejects.toBe(boom);

    const totals = getProcessCounters();
    expect(totals.upstreamCalls).toBe(1);
    expect(totals.upstreamNoContentLength).toBe(1);
  });

  it('fails open: a broken Headers object never breaks the request', async () => {
    const broken = {
      headers: {
        get: () => {
          throw new Error('headers exploded');
        },
      },
    } as unknown as Response;
    const wrapped = createInstrumentedFetch(jest.fn().mockResolvedValue(broken));

    await expect(wrapped('https://x.test/broken')).resolves.toBe(broken);
  });
});
