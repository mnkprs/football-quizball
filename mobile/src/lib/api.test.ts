import { ApiError, createApi, failureText } from './api';

const respond = (status: number, body: unknown) =>
  jest.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as jest.MockedFunction<typeof fetch>;

test('sends the bearer token and posts a JSON body', async () => {
  const fetchFn = respond(200, { ok: true });
  const api = createApi('https://x.test', async () => 'tok', fetchFn);

  await expect(api('/api/thing', { body: { a: 1 } })).resolves.toEqual({ ok: true });

  expect(fetchFn).toHaveBeenCalledWith('https://x.test/api/thing', {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: '{"a":1}',
    signal: expect.any(AbortSignal),
  });
});

test('omits the Authorization header when there is no session', async () => {
  const fetchFn = respond(200, {});
  await createApi('https://x.test', async () => null, fetchFn)('/api/config/version');

  expect(fetchFn.mock.calls[0][1]).toEqual({ method: 'GET', headers: {}, body: undefined, signal: expect.any(AbortSignal) });
});

test('a read that has not finished after 20 seconds rejects like a dropped connection; a write is never cut short', async () => {
  jest.useFakeTimers();
  try {
    let signal: AbortSignal | undefined;
    const stalled = jest.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    ) as unknown as typeof fetch;
    const outcome = createApi('https://x.test', async () => 'tok', stalled)('/api/x').catch((e: unknown) => e);

    await jest.advanceTimersByTimeAsync(19_999);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);

    // The headers came, the body never does: the same deadline ends it.
    const body = new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error('Aborted')), 20_000));
    const headersOnly = jest.fn(async () => ({ ok: true, status: 200, text: () => body })) as unknown as typeof fetch;
    const cut = createApi('https://x.test', async () => 'tok', headersOnly)('/api/x').catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await cut).not.toBeInstanceOf(ApiError);
    expect(jest.getTimerCount()).toBe(0);

    // The server may still finish a write or a question draw, so no deadline is set for them.
    for (const options of [{ body: {} }, { deadline: false }]) {
      void createApi('https://x.test', async () => 'tok', stalled)('/api/x', options).catch(() => {});
      await jest.advanceTimersByTimeAsync(60_000);
      expect(signal?.aborted).toBe(false);
    }
  } finally {
    jest.useRealTimers();
  }
});

test('throws ApiError carrying the status and the server error code', async () => {
  const fetchFn = respond(409, { error: 'insufficient_points', message: 'Not enough points', available: 3, required: 40 });
  const call = createApi('https://x.test', async () => 'tok', fetchFn)('/api/x', { body: {} });

  await expect(call).rejects.toMatchObject({
    status: 409,
    code: 'insufficient_points',
    message: 'Not enough points',
    body: { available: 3, required: 40 },
  });
  await expect(call).rejects.toBeInstanceOf(ApiError);
});

test('joins validation messages and survives a non-JSON error body', async () => {
  const list = createApi('https://x.test', async () => null, respond(400, { message: ['a is required', 'b is required'] }));
  await expect(list('/api/x')).rejects.toMatchObject({ message: 'a is required, b is required' });

  const html = jest.fn(async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch;
  await expect(createApi('https://x.test', async () => null, html)('/api/x')).rejects.toMatchObject({
    status: 502,
    message: 'Request failed (502)',
  });
});

test('a 2xx that cannot be read rejects as an unknown outcome, unless the call may be empty', async () => {
  const cut = jest.fn(async () => new Response('{"charg', { status: 201 })) as unknown as typeof fetch;
  const call = createApi('https://x.test', async () => 'tok', cut)('/api/powers/recharge', { body: {} });
  await expect(call).rejects.toThrow('Unreadable reply (201)');
  await expect(call).rejects.not.toBeInstanceOf(ApiError);

  // A cut-off body is never the "no body" answer, even for a call that may be empty.
  await expect(
    createApi('https://x.test', async () => 'tok', cut)('/api/daily/answer', { body: {}, empty: true }),
  ).rejects.toThrow('Unreadable reply (201)');

  const none = jest.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
  await expect(createApi('https://x.test', async () => 'tok', none)('/api/x', { method: 'DELETE', empty: true })).resolves.toBeNull();
  await expect(createApi('https://x.test', async () => 'tok', none)('/api/x')).rejects.toThrow('Unreadable reply (204)');
});

test('sends the given token instead of the session one', async () => {
  const fetchFn = respond(200, {});
  await createApi('https://x.test', async () => 'current', fetchFn)('/api/x', { token: 'checked' });
  expect(fetchFn.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer checked' } });
});

test("a failure shows the server's words, never a transport error", () => {
  expect(failureText(new ApiError(409, undefined, 'Daily already played'))).toBe('Daily already played');
  expect(failureText(new Error('Aborted'))).toBe('Check your connection and try again.');
});
