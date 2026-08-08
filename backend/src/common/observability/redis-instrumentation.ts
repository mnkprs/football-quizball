import { recordRedisCommand } from './request-context';

type SendCommand = (...args: unknown[]) => unknown;

/**
 * W1.2 — patches `sendCommand` on the single ioredis client so every
 * dispatched command is counted (global per-command-name tally + the active
 * request's context). One patch point covers everything: all generated
 * command methods (get/set/eval/…), pipelines, and the throttler storage —
 * which shares this exact client instance — all funnel through
 * `sendCommand`.
 *
 * The original is bound to the client and delegated to unconditionally;
 * counting failures are swallowed so instrumentation can never block a
 * command.
 */
export function instrumentRedisSendCommand(client: object): void {
  const target = client as { sendCommand?: SendCommand };
  // Fail open all the way down: test doubles (and, in principle, a future
  // ioredis major) may not expose sendCommand — instrumentation silently
  // standing down beats crashing RedisService's constructor.
  if (typeof target.sendCommand !== 'function') return;
  const original = target.sendCommand.bind(client);
  target.sendCommand = (...args: unknown[]): unknown => {
    try {
      const name = (args[0] as { name?: unknown } | undefined)?.name;
      recordRedisCommand(typeof name === 'string' ? name : 'unknown');
    } catch {
      // fail open
    }
    return original(...args);
  };
}
