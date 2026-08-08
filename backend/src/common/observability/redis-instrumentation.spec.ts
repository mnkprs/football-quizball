import { instrumentRedisSendCommand } from './redis-instrumentation';
import {
  getProcessCounters,
  getRequestCounters,
  resetProcessCountersForTest,
  runWithRequestContext,
} from './request-context';

describe('instrumentRedisSendCommand', () => {
  beforeEach(() => resetProcessCountersForTest());

  function buildFakeClient() {
    return {
      sent: [] as unknown[][],
      sendCommand(...args: unknown[]): string {
        // Uses `this` so the test also proves the original stays bound to
        // the client after patching.
        this.sent.push(args);
        return 'reply';
      },
    };
  }

  it('counts by command name, delegates all args, and returns the reply', () => {
    const client = buildFakeClient();
    instrumentRedisSendCommand(client);

    const command = { name: 'GET', args: ['key'] };
    const reply = client.sendCommand(command, 'stream-arg');

    expect(reply).toBe('reply');
    expect(client.sent).toEqual([[command, 'stream-arg']]);
    expect(getProcessCounters().redisCommands).toBe(1);
    expect(getProcessCounters().redisCommandsByName).toEqual({ get: 1 });
  });

  it('increments the active request context alongside the globals', () => {
    const client = buildFakeClient();
    instrumentRedisSendCommand(client);

    runWithRequestContext(() => {
      client.sendCommand({ name: 'set' });
      client.sendCommand({ name: 'set' });
      expect(getRequestCounters()!.redisCommands).toBe(2);
    });
    expect(getProcessCounters().redisCommandsByName).toEqual({ set: 2 });
  });

  it('counts commands issued through higher-level methods that funnel into sendCommand', () => {
    // Mirrors how ioredis generated commands AND the throttler storage
    // (which shares the client instance) reach the wire: everything calls
    // this.sendCommand internally, so one patch point covers all of them.
    const client = {
      ...buildFakeClient(),
      get(this: { sendCommand: (cmd: unknown) => unknown }, _key: string) {
        return this.sendCommand({ name: 'get' });
      },
      evalsha(this: { sendCommand: (cmd: unknown) => unknown }, _sha: string) {
        return this.sendCommand({ name: 'evalsha' });
      },
    };
    instrumentRedisSendCommand(client);

    client.get('k');
    client.evalsha('abc');

    expect(getProcessCounters().redisCommandsByName).toEqual({
      get: 1,
      evalsha: 1,
    });
  });

  it('commands without a usable name land under "unknown", nameless args do not throw', () => {
    const client = buildFakeClient();
    instrumentRedisSendCommand(client);

    expect(() => {
      client.sendCommand({});
      (client.sendCommand as (...args: unknown[]) => unknown)();
      client.sendCommand({ name: 42 });
    }).not.toThrow();

    expect(client.sent).toHaveLength(3);
    expect(getProcessCounters().redisCommandsByName).toEqual({ unknown: 3 });
  });
});
