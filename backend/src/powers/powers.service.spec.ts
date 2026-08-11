import { ConflictException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PowersService } from './powers.service';
import { HARDCORE_DRIP_POINTS, QUIZ_DRIP_POINTS } from './powers.constants';

/**
 * PowersService — charge consumption + server-side application invariants
 * (Monetization v2 Phase 4). The SQL atomicity lives in the RPCs; these pin
 * the service contract: hardcore rejection, availability gating, idempotent
 * per-question effects (no double charge), the 2x drip doubling, and the
 * per-answer audit pop.
 */
describe('PowersService', () => {
  let rpc: jest.Mock;
  let maybeSingle: jest.Mock;
  let redisStore: Map<string, unknown>;
  let hashStore: Map<string, Map<string, string>>;
  let service: PowersService;

  const redis = {
    get: jest.fn((key: string) => Promise.resolve(redisStore.get(key))),
    set: jest.fn((key: string, value: unknown) => {
      redisStore.set(key, value);
      return Promise.resolve();
    }),
    del: jest.fn((key: string) => {
      redisStore.delete(key);
      return Promise.resolve();
    }),
    // Modelled as genuinely atomic (read + delete in one step) so tests can
    // exercise the exactly-one-winner contract the real Lua CAS provides.
    getDel: jest.fn((key: string) => {
      const value = redisStore.get(key);
      redisStore.delete(key);
      return Promise.resolve(value);
    }),
    // Atomic like the real SET NX: the synchronous has()+set() pair models
    // exactly-one-winner under Promise.all racing.
    setNX: jest.fn((key: string, value: unknown) => {
      if (redisStore.has(key)) return Promise.resolve(false);
      redisStore.set(key, value);
      return Promise.resolve(true);
    }),
    hGet: jest.fn((key: string, field: string) => {
      const raw = hashStore.get(key)?.get(field);
      return Promise.resolve(raw === undefined ? undefined : JSON.parse(raw));
    }),
    hSetNX: jest.fn((key: string, field: string, value: unknown) => {
      const map = hashStore.get(key) ?? new Map<string, string>();
      if (map.has(field)) return Promise.resolve(false);
      map.set(field, JSON.stringify(value));
      hashStore.set(key, map);
      return Promise.resolve(true);
    }),
    // Unconditional field write — publish-after-pay overwrites the pending
    // claim sentinel with the paid-for effect.
    hSet: jest.fn((key: string, field: string, value: unknown) => {
      const map = hashStore.get(key) ?? new Map<string, string>();
      map.set(field, JSON.stringify(value));
      hashStore.set(key, map);
      return Promise.resolve();
    }),
    hDel: jest.fn((key: string, field: string) => {
      hashStore.get(key)?.delete(field);
      return Promise.resolve();
    }),
    hGetAllDel: jest.fn((key: string) => {
      const map = hashStore.get(key);
      if (!map || map.size === 0) return Promise.resolve(undefined);
      hashStore.delete(key);
      return Promise.resolve(Object.fromEntries(map));
    }),
  };

  beforeEach(() => {
    redisStore = new Map();
    hashStore = new Map();
    maybeSingle = jest.fn();
    rpc = jest.fn();
    const client = {
      rpc,
      from: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({ maybeSingle }),
        }),
      }),
    };
    service = new PowersService({ client } as any, redis as any);
    jest.clearAllMocks();
  });

  it('rejects every power in hardcore mode (server-side, 403)', async () => {
    await expect(
      service.usePower('u1', 'fifty_fifty', 'logo_quiz_hardcore', 'q1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects unavailable (not yet wired) powers for use and recharge', async () => {
    await expect(
      service.usePower('u1', 'skip', 'solo', 'q1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.recharge('u1', 'second_chance', 1, 'req-12345678'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects powers outside their allowed modes', async () => {
    // 50/50 is MCQ-only (solo); logo quiz is text entry.
    await expect(
      service.usePower('u1', 'fifty_fifty', 'logo_quiz', 'q1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('double_points consumes one charge, arms the flag, and re-use is free', async () => {
    rpc.mockResolvedValue({ data: { success: true, charges: 1 }, error: null });

    const first = await service.usePower('u1', 'double_points', 'solo');
    expect(first.doubleActive).toBe(true);
    expect(rpc).toHaveBeenCalledWith('consume_power_charge', {
      p_user_id: 'u1',
      p_power: 'double_points',
    });

    rpc.mockClear();
    const second = await service.usePower('u1', 'double_points', 'solo');
    expect(second.doubleActive).toBe(true);
    expect(rpc).not.toHaveBeenCalled(); // already armed — no second charge
  });

  it('fifty_fifty removes 2 of 3 wrongs, returns the two standing candidates, and is idempotent per question', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { wrong_choices: ['A', 'B', 'C'], correct_answer: 'X' } },
      error: null,
    });
    rpc.mockResolvedValue({ data: { success: true, charges: 4 }, error: null });

    const first = await service.usePower('u1', 'fifty_fifty', 'solo', 'q9');
    expect(first.removed).toHaveLength(2);
    expect(['A', 'B', 'C']).toEqual(expect.arrayContaining(first.removed!));
    // Typed-answer hosts (solo) render `choices`: the correct answer + the
    // one surviving wrong — never a removed option.
    expect(first.choices).toHaveLength(2);
    expect(first.choices).toContain('X');
    const survivor = first.choices!.find((c) => c !== 'X')!;
    expect(['A', 'B', 'C']).toContain(survivor);
    expect(first.removed).not.toContain(survivor);

    rpc.mockClear();
    const replay = await service.usePower('u1', 'fifty_fifty', 'solo', 'q9');
    expect(replay.removed).toEqual(first.removed); // same stored effect
    expect(replay.choices).toEqual(first.choices);
    expect(rpc).not.toHaveBeenCalled(); // no double charge
  });

  it('fifty_fifty surfaces no_charges as a 409 buy-flow state', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { wrong_choices: ['A', 'B', 'C'], correct_answer: 'X' } },
      error: null,
    });
    rpc.mockResolvedValue({
      data: { success: false, error: 'no_charges' },
      error: null,
    });
    await expect(
      service.usePower('u1', 'fifty_fifty', 'solo', 'q9'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('letter_reveal refuses questions served into a hardcore run (laundering guard)', async () => {
    redisStore.set('logo:served:hardcore:u1:q3', true);
    await expect(
      service.usePower('u1', 'letter_reveal', 'logo_quiz', 'q3'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('letter_reveal reveals the first letter plus one inner letter of the answer', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { correct_answer: 'Arsenal' } },
      error: null,
    });
    rpc.mockResolvedValue({ data: { success: true, charges: 0 }, error: null });

    const res = await service.usePower('u1', 'letter_reveal', 'logo_quiz', 'q3');
    expect(res.revealed![0]).toEqual({ index: 0, char: 'A' });
    expect(res.revealed).toHaveLength(2);
    expect(res.revealed![1].index).toBeGreaterThan(0);
    expect('Arsenal'[res.revealed![1].index]).toBe(res.revealed![1].char);
  });

  it('grantSessionDrip doubles the amount and consumes the flag when 2x is armed', async () => {
    redisStore.set('power:2x:u1:solo', true);
    rpc.mockResolvedValue({
      data: { granted: true, amount: QUIZ_DRIP_POINTS * 2 },
      error: null,
    });

    const res = await service.grantSessionDrip('u1', 'sess-1', 'solo');

    expect(res).toEqual({ granted: true, amount: QUIZ_DRIP_POINTS * 2, doubled: true });
    expect(rpc).toHaveBeenCalledWith('grant_quiz_drip', {
      p_user_id: 'u1',
      p_session_ref: 'sess-1',
      p_amount: QUIZ_DRIP_POINTS * 2,
      p_daily_cap: expect.any(Number),
    });
    expect(redisStore.has('power:2x:u1:solo')).toBe(false); // one game only
  });

  it('takeAnswerPowers pops the marker so it lands on at most one answer', async () => {
    hashStore.set(
      'power:mark:v2:u1:q9',
      new Map([['p:fifty_fifty', 'true']]),
    );

    expect(await service.takeAnswerPowers('u1', 'q9')).toEqual(['fifty_fifty']);
    expect(await service.takeAnswerPowers('u1', 'q9')).toBeNull();
    expect(await service.takeAnswerPowers('u1', null)).toBeNull();
  });

  // ── Solo split (Monetization v3 Phase 1) ──────────────────────────────────

  it('rejects every power in solo_hardcore mode (server-side, 403)', async () => {
    await expect(
      service.usePower('u1', 'fifty_fifty', 'solo_hardcore', 'q1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.usePower('u1', 'double_points', 'solo_hardcore'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('fifty_fifty is blocked on a solo-hardcore-served question even via forged mode=solo', async () => {
    await service.markServedHardcoreSolo('u1', 'q7');

    await expect(
      service.usePower('u1', 'fifty_fifty', 'solo', 'q7'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled(); // no charge consumed
  });

  it('letter_reveal is blocked on a solo-hardcore-served question even via forged mode=logo_quiz', async () => {
    await service.markServedHardcoreSolo('u1', 'q8');

    await expect(
      service.usePower('u1', 'letter_reveal', 'logo_quiz', 'q8'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('fireDoubleIfArmed consumes the solo arm exactly once', async () => {
    expect(await service.fireDoubleIfArmed('u1')).toBe(false);

    redisStore.set('power:2x:u1:solo', true);
    expect(await service.fireDoubleIfArmed('u1')).toBe(true);
    expect(redisStore.has('power:2x:u1:solo')).toBe(false);
    expect(await service.fireDoubleIfArmed('u1')).toBe(false);
  });

  it('one reserved 2x fires exactly once across CONCURRENT sessions', async () => {
    // Sessions are minted freely, so a user can drive several in parallel. A
    // get-then-del would let every racer read the same arm and double its own
    // answer AND its own session drip — one charge paying out N times.
    redisStore.set('power:2x:u1:solo', true);

    const fires = await Promise.all([
      service.fireDoubleIfArmed('u1'),
      service.fireDoubleIfArmed('u1'),
      service.fireDoubleIfArmed('u1'),
    ]);

    expect(fires.filter(Boolean)).toHaveLength(1);
    expect(redisStore.has('power:2x:u1:solo')).toBe(false);
  });

  it('isDoubleArmed peeks without consuming the arm', async () => {
    redisStore.set('power:2x:u1:solo', true);

    expect(await service.isDoubleArmed('u1')).toBe(true);
    expect(await service.isDoubleArmed('u1')).toBe(true);
    expect(redisStore.has('power:2x:u1:solo')).toBe(true);
    // …and the arm is still there to be fired.
    expect(await service.fireDoubleIfArmed('u1')).toBe(true);
  });

  it('takeAnswerPowers records the marker on exactly one of two concurrent commits', async () => {
    hashStore.set(
      'power:mark:v2:u1:q9',
      new Map([['p:fifty_fifty', 'true']]),
    );

    const results = await Promise.all([
      service.takeAnswerPowers('u1', 'q9'),
      service.takeAnswerPowers('u1', 'q9'),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  // ── W0.7 — money-path races (double-tap / concurrent-power atomicity) ──────

  it('a double-tapped 2x arm nets exactly ONE charge (pay-then-arm + refund on lost race)', async () => {
    rpc.mockResolvedValue({ data: { success: true, charges: 1 }, error: null });

    const [a, b] = await Promise.all([
      service.usePower('u1', 'double_points', 'solo'),
      service.usePower('u1', 'double_points', 'solo'),
    ]);

    // Both taps land armed. Pay-before-publish means both racers consume and
    // the SET NX loser refunds — net exactly one charge, and the arm never
    // exists unpaid (the old arm-then-pay order let a zero-charge racer fire
    // an arm whose payment then failed).
    expect(a.doubleActive).toBe(true);
    expect(b.doubleActive).toBe(true);
    const consumes = rpc.mock.calls.filter(
      (c) => c[0] === 'consume_power_charge',
    ).length;
    const refunds = rpc.mock.calls.filter(
      (c) => c[0] === 'refund_power_charge',
    ).length;
    expect(consumes).toBe(2);
    expect(refunds).toBe(1);
    expect(consumes - refunds).toBe(1); // the net-one-charge invariant
  });

  it('a zero-charge user can never end up armed (payment precedes the arm)', async () => {
    rpc.mockResolvedValue({
      data: { success: false, error: 'no_charges' },
      error: null,
    });

    await Promise.all([
      expect(
        service.usePower('u1', 'double_points', 'solo'),
      ).rejects.toBeInstanceOf(ConflictException),
      expect(
        service.usePower('u1', 'double_points', 'solo'),
      ).rejects.toBeInstanceOf(ConflictException),
    ]);
    expect(redisStore.has('power:2x:u1:solo')).toBe(false);
  });

  it('a failed consume rolls the 2x arm back so the player is not armed for free', async () => {
    rpc.mockResolvedValue({
      data: { success: false, error: 'no_charges' },
      error: null,
    });

    await expect(
      service.usePower('u1', 'double_points', 'solo'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(redisStore.has('power:2x:u1:solo')).toBe(false);

    // The freed claim lets a later (recharged) tap try again.
    rpc.mockResolvedValue({ data: { success: true, charges: 0 }, error: null });
    const retry = await service.usePower('u1', 'double_points', 'solo');
    expect(retry.doubleActive).toBe(true);
  });

  it('a double-tapped fifty_fifty pays once; the loser retries into the SAME paid effect', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { wrong_choices: ['A', 'B', 'C'], correct_answer: 'X' } },
      error: null,
    });
    rpc.mockResolvedValue({ data: { success: true, charges: 4 }, error: null });

    // Publish-after-pay: while the winner's payment is in flight the loser
    // must NOT receive the effect (the old claim-time publish handed a
    // possibly-never-paid assist to the loser). It gets a clean retry signal.
    const [a, b] = await Promise.allSettled([
      service.usePower('u1', 'fifty_fifty', 'solo', 'q9'),
      service.usePower('u1', 'fifty_fifty', 'solo', 'q9'),
    ]);
    const winner = a.status === 'fulfilled' ? a : b;
    const loser = a.status === 'fulfilled' ? b : a;
    expect(winner.status).toBe('fulfilled');
    expect(loser.status).toBe('rejected');
    expect(
      (loser as PromiseRejectedResult).reason,
    ).toBeInstanceOf(ConflictException);

    expect(rpc).toHaveBeenCalledTimes(1); // exactly one payer

    // The loser's retry lands on the published effect, idempotent + unpaid.
    const retry = await service.usePower('u1', 'fifty_fifty', 'solo', 'q9');
    const won = (winner as PromiseFulfilledResult<Awaited<ReturnType<typeof service.usePower>>>).value;
    expect(retry.removed).toEqual(won.removed);
    expect(retry.choices).toEqual(won.choices);
    expect(retry.charges).toBe(-1); // no second charge
    expect(rpc).toHaveBeenCalledTimes(1); // still one payer
  });

  it('a failed fifty_fifty consume frees the claim for a clean retry', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { wrong_choices: ['A', 'B', 'C'], correct_answer: 'X' } },
      error: null,
    });
    rpc.mockResolvedValue({
      data: { success: false, error: 'no_charges' },
      error: null,
    });

    await expect(
      service.usePower('u1', 'fifty_fifty', 'solo', 'q9'),
    ).rejects.toBeInstanceOf(ConflictException);

    rpc.mockResolvedValue({ data: { success: true, charges: 3 }, error: null });
    const retry = await service.usePower('u1', 'fifty_fifty', 'solo', 'q9');
    expect(retry.removed).toHaveLength(2); // paid this time, not stuck idempotent
    expect(retry.charges).toBe(3);
  });

  it('CONCURRENT fifty_fifty + letter_reveal on one question are BOTH audited', async () => {
    // The v1 JSON-blob marker made this a read-modify-write: each power read
    // powers:[] and wrote back only itself, so one audit entry vanished.
    maybeSingle.mockResolvedValue({
      data: {
        question: { wrong_choices: ['A', 'B', 'C'], correct_answer: 'Arsenal' },
      },
      error: null,
    });
    rpc.mockResolvedValue({ data: { success: true, charges: 2 }, error: null });

    await Promise.all([
      service.usePower('u1', 'fifty_fifty', 'solo', 'q9'),
      service.usePower('u1', 'letter_reveal', 'logo_quiz', 'q9'),
    ]);

    const audited = await service.takeAnswerPowers('u1', 'q9');
    expect(audited).toHaveLength(2);
    expect(audited).toEqual(
      expect.arrayContaining(['fifty_fifty', 'letter_reveal']),
    );
  });

  it('markAnswerPower + concurrent effect write cannot clobber each other', async () => {
    maybeSingle.mockResolvedValue({
      data: { question: { correct_answer: 'Arsenal' } },
      error: null,
    });
    rpc.mockResolvedValue({ data: { success: true, charges: 1 }, error: null });

    await Promise.all([
      service.markAnswerPower('u1', 'q5', 'double_points'),
      service.usePower('u1', 'letter_reveal', 'logo_quiz', 'q5'),
    ]);

    const audited = await service.takeAnswerPowers('u1', 'q5');
    expect(audited).toEqual(
      expect.arrayContaining(['double_points', 'letter_reveal']),
    );
  });

  it('grantSessionDrip with explicit doubled flag never touches the solo arm key', async () => {
    // The solo arm persists across sessions (founder ruling): an armed-but-
    // unfired 2x must survive a session end where doubled=false.
    redisStore.set('power:2x:u1:solo', true);
    rpc.mockResolvedValue({ data: { granted: true, amount: 5 }, error: null });

    const res = await service.grantSessionDrip('u1', 'sess-2', 'solo', {
      amount: QUIZ_DRIP_POINTS,
      doubled: false,
    });

    expect(res.granted).toBe(true);
    expect(res.doubled).toBe(false);
    expect(redisStore.has('power:2x:u1:solo')).toBe(true); // arm untouched
    expect(rpc).toHaveBeenCalledWith('grant_quiz_drip', {
      p_user_id: 'u1',
      p_session_ref: 'sess-2',
      p_amount: QUIZ_DRIP_POINTS,
      p_daily_cap: expect.any(Number),
    });
  });

  it('grantSessionDrip doubles the explicit amount when the 2x fired this session', async () => {
    rpc.mockResolvedValue({ data: { granted: true, amount: 10 }, error: null });

    await service.grantSessionDrip('u1', 'sess-3', 'solo', {
      amount: QUIZ_DRIP_POINTS,
      doubled: true,
    });

    expect(rpc).toHaveBeenCalledWith(
      'grant_quiz_drip',
      expect.objectContaining({ p_amount: QUIZ_DRIP_POINTS * 2 }),
    );
  });

  it('solo_hardcore drip is never doubled, even with a stale arm or forced flag', async () => {
    redisStore.set('power:2x:u1:solo', true);
    rpc.mockResolvedValue({
      data: { granted: true, amount: HARDCORE_DRIP_POINTS },
      error: null,
    });

    const res = await service.grantSessionDrip('u1', 'sess-4', 'solo_hardcore', {
      amount: HARDCORE_DRIP_POINTS,
      doubled: true, // hostile caller — must be ignored for hardcore
    });

    expect(res.doubled).toBe(false);
    expect(rpc).toHaveBeenCalledWith(
      'grant_quiz_drip',
      expect.objectContaining({ p_amount: HARDCORE_DRIP_POINTS }),
    );
    expect(redisStore.has('power:2x:u1:solo')).toBe(true); // hardcore never consumes arms
  });
});
