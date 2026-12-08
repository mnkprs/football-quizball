/**
 * An idempotency key for one spend attempt: 8 to 64 of A-Z a-z 0-9 _ -, as the server checks it.
 * Make one per attempt and reuse it for every retry of that attempt, so a retry never pays twice.
 * Unique per player is enough: the server's ledger key also carries the user id.
 */
export function newRequestId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}
