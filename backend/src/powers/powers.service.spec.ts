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
  };

  beforeEach(() => {
    redisStore = new Map();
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
    redisStore.set('power:mark:u1:q9', { powers: ['fifty_fifty'] });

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
    redisStore.set('power:mark:u1:q9', { powers: ['fifty_fifty'] });

    const results = await Promise.all([
      service.takeAnswerPowers('u1', 'q9'),
      service.takeAnswerPowers('u1', 'q9'),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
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
