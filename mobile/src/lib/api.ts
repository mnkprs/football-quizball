/**
 * A non-2xx answer from the backend. `code` is the machine-readable `error` field when the server sends one;
 * `body` is the parsed reply, which carries extra fields on some 409s (for example `available` and `required`).
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

/**
 * `empty`: this call may get a 2xx with no body at all (a 204, or a handler that returns nothing); it then resolves to null.
 * `token`: send this access token instead of the current session's, for a call that must act as the player it just checked.
 */
type Options = { method?: string; body?: unknown; empty?: boolean; token?: string };

/** Builds the backend caller. Paths include the `/api` segment because the backend has no global prefix. */
export function createApi(
  baseUrl: string,
  getToken: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
) {
  return async function api<T>(path: string, { method, body, empty, token: given }: Options = {}): Promise<T> {
    const token = given ?? (await getToken());
    const res = await fetchFn(baseUrl + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // Read as text first: no body at all and a body that cannot be parsed are different outcomes.
    let json = null;
    let unreadable = false;
    const text = await res.text().catch(() => null);
    if (text === null) unreadable = true;
    else if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        unreadable = true;
      }
    }
    if (!res.ok) {
      // NestJS sends `message` as a string or, for validation errors, a list of strings.
      const message = [json?.message].flat().filter(Boolean).join(', ') || `Request failed (${res.status})`;
      throw new ApiError(res.status, typeof json?.error === 'string' ? json.error : undefined, message, json);
    }
    // A 2xx that cannot be read is an unknown outcome, like a dropped connection: never an ApiError, so callers keep
    // their request key and retry instead of treating null as the reply.
    if (unreadable || (text === '' && !empty)) throw new Error(`Unreadable reply (${res.status})`);
    return json as T;
  };
}
