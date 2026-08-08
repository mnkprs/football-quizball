import { recordUpstreamCall } from './request-context';

/**
 * W1.1 — fetch wrapper handed to the Supabase client (`global.fetch`), so
 * every PostgREST/Storage round trip is counted with its latency and size.
 *
 * Size comes from the `content-length` response header ONLY. Bodies are
 * never buffered or cloned to measure them — with gzip + chunked transfer
 * the header can be legitimately absent, and those responses are tallied
 * separately (`upstreamNoContentLength`) so the gap stays visible.
 *
 * Fail-open by construction: counting can never break the request, and a
 * failed fetch is still counted (size unknown) before the error is rethrown
 * untouched.
 */
export function createInstrumentedFetch(
  // Resolved at call time so tests can stub `globalThis.fetch`, and so we
  // never capture a stale reference before Sentry's instrumentation patches it.
  baseFetch: typeof fetch = (input, init) => globalThis.fetch(input, init),
): typeof fetch {
  return async (input, init) => {
    const startedAt = performance.now();
    let response: Response;
    try {
      response = await baseFetch(input, init);
    } catch (err) {
      recordUpstreamCall(undefined, performance.now() - startedAt);
      throw err;
    }
    try {
      const header = response.headers.get('content-length');
      recordUpstreamCall(
        header === null ? undefined : Number(header),
        performance.now() - startedAt,
      );
    } catch {
      // fail open — a broken Headers object must not break the request
    }
    return response;
  };
}
