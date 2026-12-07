import { newRequestId } from './request-id';

test('makes ids the server accepts, a new one each time', () => {
  const ids = Array.from({ length: 500 }, newRequestId);
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(new Set(ids).size).toBe(ids.length);
});
