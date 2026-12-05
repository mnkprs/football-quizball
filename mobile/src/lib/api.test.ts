import { ApiError, createApi } from './api';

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
  });
});

test('omits the Authorization header when there is no session', async () => {
  const fetchFn = respond(200, {});
  await createApi('https://x.test', async () => null, fetchFn)('/api/config/version');

  expect(fetchFn.mock.calls[0][1]).toEqual({ method: 'GET', headers: {}, body: undefined });
});

test('throws ApiError carrying the status and the server error code', async () => {
  const fetchFn = respond(409, { error: 'insufficient_points', message: 'Not enough points', statusCode: 409 });
  const call = createApi('https://x.test', async () => 'tok', fetchFn)('/api/x', { body: {} });

  await expect(call).rejects.toMatchObject({ status: 409, code: 'insufficient_points', message: 'Not enough points' });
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
