/** A non-2xx answer from the backend. `code` is the machine-readable `error` field when the server sends one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

type Options = { method?: string; body?: unknown };

/** Builds the backend caller. Paths include the `/api` segment because the backend has no global prefix. */
export function createApi(
  baseUrl: string,
  getToken: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
) {
  return async function api<T>(path: string, { method, body }: Options = {}): Promise<T> {
    const token = await getToken();
    const res = await fetchFn(baseUrl + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      // NestJS sends `message` as a string or, for validation errors, a list of strings.
      const message = [json?.message].flat().filter(Boolean).join(', ') || `Request failed (${res.status})`;
      throw new ApiError(res.status, typeof json?.error === 'string' ? json.error : undefined, message);
    }
    return json as T;
  };
}
