// Test helper: chainable supabase query mock — reused across duel specs

/**
 * Returns a fluent Supabase query-builder stub where every chain method
 * returns `this` and terminal methods (`.single()`, `.maybeSingle()`) resolve
 * with `result`. The chain is also directly awaitable via `.then` for queries
 * that don't end with a terminal method.
 */
export function makeChainable<T>(result: T) {
  const chain: any = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    or: jest.fn().mockReturnThis(),
    neq: jest.fn().mockReturnThis(),
    lt: jest.fn().mockReturnThis(),
    not: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue(result),
    maybeSingle: jest.fn().mockResolvedValue(result),
    // Make the chain itself awaitable for queries that don't end with .single()
    then: (resolve: any, reject?: any) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}
