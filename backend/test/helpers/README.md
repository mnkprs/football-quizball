# Backend Test Helpers

Shared utilities for backend jest specs. Anything that gets copy-pasted into a third spec file belongs here.

---

## `supabase-chain.mock.ts`

Chainable Supabase query-builder mock for unit specs. Replaces the real `supabase.client` so service-layer tests can assert on which methods were called with which arguments — without spinning up Postgres or hitting a real Supabase instance.

### When to use it

- Service-layer unit tests where the SUT calls `supabase.client.from('table').select('*').eq(...).single()` (any chainable subset).
- You want to verify the **shape of the query** (predicates, CAS guards, `.eq` / `.is` / `.in` calls) as well as the SUT's behaviour given specific results.
- You don't need real Postgres semantics — RLS, triggers, foreign keys, etc. (Those belong in integration tests against a test schema.)

### When **not** to use it

- Integration tests that need real Supabase behaviour (RLS policies, RPCs, JSONB column operators, etc.).
- E2E tests — those go through HTTP and hit a real backend that hits real Supabase.

### Basic usage

```ts
import { makeChainable } from '../../test/helpers/supabase-chain.mock';

describe('MyService.doThing', () => {
  let service: MyService;
  let supabase: any;

  beforeEach(async () => {
    const chain = makeChainable({ data: null, error: null });
    supabase = { client: chain, /* other methods */ };

    const module = await Test.createTestingModule({
      providers: [
        MyService,
        { provide: SupabaseService, useValue: supabase },
      ],
    }).compile();
    service = module.get(MyService);
  });

  it('returns the row when found', async () => {
    const chain = makeChainable({ data: { id: 'x' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(chain);

    const result = await service.doThing('x');

    expect(chain.from).toHaveBeenCalledWith('my_table');
    expect(chain.select).toHaveBeenCalledWith('*');
    expect(chain.eq).toHaveBeenCalledWith('id', 'x');
    expect(result).toEqual({ id: 'x' });
  });
});
```

### Asserting on race-condition guards (CAS updates)

Supabase doesn't have native CAS, but you can simulate it with conditional `.update().eq(...)` chains that only succeed when a precondition holds. The helper supports asserting these:

```ts
it('refuses to flip status when row is no longer waiting', async () => {
  // Simulate the CAS losing the race: update returns no rows.
  const chain = makeChainable({ data: null, error: null });
  supabase.client.from = jest.fn().mockReturnValue(chain);

  await expect(service.accept('game-1')).rejects.toThrow(ConflictException);

  // Pin the CAS guards — these are the only thing protecting against double-accepts.
  expect(chain.eq).toHaveBeenCalledWith('status', 'reserved');
  expect(chain.is).toHaveBeenCalledWith('host_accepted_at', null);
});
```

**Why this matters**: a regression that drops `.eq('status', 'reserved')` from the SUT update would leave the row unguarded. Asserting only on the update payload (`{ host_accepted_at: <now> }`) wouldn't catch it because the payload itself is still correct.

### Sequential `.from()` calls with different results

When the SUT makes multiple `from()` calls in one method (e.g. fetch → update → insert), use a counter:

```ts
it('falls through to insert when update CAS loses the race', async () => {
  const fetchChain = makeChainable({ data: existingRow, error: null });
  const updateChain = makeChainable({ data: null, error: null }); // CAS lost
  const insertChain = makeChainable({ data: newRow, error: null });

  let call = 0;
  supabase.client.from = jest.fn().mockImplementation(() => {
    call += 1;
    if (call === 1) return fetchChain;
    if (call === 2) return updateChain;
    return insertChain;
  });

  const result = await service.joinQueue('user-1');

  expect(updateChain.update).toHaveBeenCalled(); // tried CAS
  expect(insertChain.insert).toHaveBeenCalled(); // and fell back to insert
  expect(result.id).toBe('new-row');
});
```

### Chained methods supported

The helper returns an object where every Supabase query-builder method returns `this` (so chains compose), and the terminal methods (`single`, `maybeSingle`, `then`) resolve with the result you passed in. Currently chained:

```
from, select, update, insert, eq, is, in, or, neq, lt, not, order, limit, single, maybeSingle, then
```

If you need a method that isn't listed (e.g. `gte`, `match`, `range`), add it to the helper rather than rolling your own variant. The drift between three duplicate copies of this helper — one of which was missing `maybeSingle` — silently weakened the test suite for weeks. **Don't fork.**

### See also

- Live consumers in `backend/src/duel/`: `duel.reservation.spec.ts`, `duel.matchmaking.spec.ts`, `duel.create-game.spec.ts`, `duel.join-by-code.spec.ts`, `duel.mark-ready.spec.ts`, `duel.submit-answer.spec.ts`, `duel.timeout-question.spec.ts`
- The real chainable API: https://supabase.com/docs/reference/javascript/select
