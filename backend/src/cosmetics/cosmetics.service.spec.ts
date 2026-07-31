import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CosmeticsService } from './cosmetics.service';
import {
  COSMETICS_CATALOG,
  ELO_TIER_GOAT,
  STREAK_FREEZE_BANK_CAP,
  STREAK_FREEZE_COST,
} from './cosmetics.constants';

/**
 * CosmeticsService — prestige cosmetics (Monetization v3 Phase 5, advisory
 * §2). The SQL atomicity lives in purchase_cosmetic/equip_cosmetic; these pin
 * the service contract: server-authoritative catalog (prices, kinds, ELO
 * gates — the client only names ids), the purchase/equip RPC plumbing, and
 * the refund-and-keep read filter (suspended rows count as owned only while
 * the balance is >= 0).
 */
describe('CosmeticsService', () => {
  let rpc: jest.Mock;
  let cosmeticsRows: jest.Mock;
  let profileRow: jest.Mock;
  let service: CosmeticsService;

  beforeEach(() => {
    rpc = jest.fn();
    cosmeticsRows = jest.fn().mockResolvedValue({ data: [], error: null });
    profileRow = jest.fn().mockResolvedValue({
      data: { stepovr_points: 0, elo: 1000 },
      error: null,
    });
    const from = jest.fn((table: string) => {
      if (table === 'user_cosmetics') {
        return { select: jest.fn().mockReturnValue({ eq: cosmeticsRows }) };
      }
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({ maybeSingle: profileRow }),
        }),
      };
    });
    service = new CosmeticsService({ client: { rpc, from } } as any);
  });

  // ── Catalog invariants (server-authoritative constants) ───────────────────

  it('catalog respects the advisory price bands per kind', () => {
    const bands = {
      title: [150, 250],
      frame: [300, 500],
      flair: [650, 790],
    } as const;
    for (const item of COSMETICS_CATALOG) {
      const [min, max] = bands[item.kind];
      expect(item.cost).toBeGreaterThanOrEqual(min);
      expect(item.cost).toBeLessThanOrEqual(max);
    }
  });

  it('catalog includes a hardcore-exclusive line gated on ELO tier, topping out at GOAT', () => {
    const gated = COSMETICS_CATALOG.filter((c) => c.requiredElo > 0);
    expect(gated.length).toBeGreaterThanOrEqual(3);
    // Gates are tier thresholds (Sunday League→GOAT ladder), never tiny raw
    // numbers that an answer count could reach.
    for (const item of gated) {
      expect([1300, 1650, 2000, ELO_TIER_GOAT]).toContain(item.requiredElo);
    }
    expect(gated.some((c) => c.requiredElo === ELO_TIER_GOAT)).toBe(true);
    // Unique ids — a duplicate would break the (user_id, cosmetic_id) PK model.
    const ids = COSMETICS_CATALOG.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('streak freeze constants match the founder ruling (150 pts, bank cap 2)', () => {
    expect(STREAK_FREEZE_COST).toBe(150);
    expect(STREAK_FREEZE_BANK_CAP).toBe(2);
  });

  // ── Purchase plumbing ─────────────────────────────────────────────────────

  it('purchase resolves cost/kind/ELO gate from the catalog — never from the client', async () => {
    rpc.mockResolvedValue({
      data: { success: true, cosmetic_id: 'flair_goat_aura', remaining_points: 10 },
      error: null,
    });
    const def = COSMETICS_CATALOG.find((c) => c.id === 'flair_goat_aura')!;

    const res = await service.purchase('u1', 'flair_goat_aura', 'req-12345678');

    expect(rpc).toHaveBeenCalledWith('purchase_cosmetic', {
      p_user_id: 'u1',
      p_cosmetic_id: 'flair_goat_aura',
      p_kind: def.kind,
      p_cost: def.cost,
      p_required_elo: def.requiredElo,
      p_request_id: 'req-12345678',
    });
    expect(res).toEqual({
      cosmetic_id: 'flair_goat_aura',
      remaining_points: 10,
    });
  });

  it('purchase rejects ids not in the catalog without touching the DB', async () => {
    await expect(
      service.purchase('u1', 'flair_totally_invented', 'req-12345678'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['insufficient_points', { available: 20, required: 150 }],
    ['elo_gate', { elo: 900, required_elo: 2400 }],
    ['already_owned', {}],
  ])('purchase surfaces %s as a 409 with its distinct payload', async (verdict, extra) => {
    rpc.mockResolvedValue({
      data: { success: false, error: verdict, ...extra },
      error: null,
    });
    const thrown: unknown = await service
      .purchase('u1', 'title_super_sub', 'req-12345678')
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      error: verdict,
      ...extra,
    });
  });

  // ── Equip ─────────────────────────────────────────────────────────────────

  it('equip forwards to the RPC and returns the kind', async () => {
    rpc.mockResolvedValue({
      data: { success: true, cosmetic_id: 'title_super_sub', kind: 'title' },
      error: null,
    });
    const res = await service.equip('u1', 'title_super_sub');
    expect(rpc).toHaveBeenCalledWith('equip_cosmetic', {
      p_user_id: 'u1',
      p_cosmetic_id: 'title_super_sub',
    });
    expect(res).toEqual({ cosmetic_id: 'title_super_sub', kind: 'title' });
  });

  it('equip maps not_owned to 404 and suspended to 409', async () => {
    rpc.mockResolvedValueOnce({
      data: { success: false, error: 'not_owned' },
      error: null,
    });
    await expect(service.equip('u1', 'title_super_sub')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    rpc.mockResolvedValueOnce({
      data: { success: false, error: 'suspended' },
      error: null,
    });
    await expect(service.equip('u1', 'title_super_sub')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  // ── Refund-and-keep read filter ───────────────────────────────────────────

  it('getCosmetics hides suspended rows while the balance is negative', async () => {
    cosmeticsRows.mockResolvedValue({
      data: [
        {
          cosmetic_id: 'title_super_sub',
          kind: 'title',
          equipped: true,
          suspended: true,
          purchased_at: '2026-07-30T00:00:00Z',
        },
        {
          cosmetic_id: 'frame_dressing_room',
          kind: 'frame',
          equipped: false,
          suspended: false,
          purchased_at: '2026-07-01T00:00:00Z',
        },
      ],
      error: null,
    });
    profileRow.mockResolvedValue({
      data: { stepovr_points: -120, elo: 1500 },
      error: null,
    });

    const res = await service.getCosmetics('u1');

    expect(res.owned.map((o) => o.cosmetic_id)).toEqual([
      'frame_dressing_room',
    ]);
    expect(res.elo).toBe(1500);
    expect(res.catalog).toBe(COSMETICS_CATALOG);
  });

  it('getCosmetics auto-lifts the suspension once the balance is restored — no write needed', async () => {
    cosmeticsRows.mockResolvedValue({
      data: [
        {
          cosmetic_id: 'title_super_sub',
          kind: 'title',
          equipped: true,
          suspended: true,
          purchased_at: '2026-07-30T00:00:00Z',
        },
      ],
      error: null,
    });
    profileRow.mockResolvedValue({
      data: { stepovr_points: 0, elo: 1500 },
      error: null,
    });

    const res = await service.getCosmetics('u1');

    expect(res.owned.map((o) => o.cosmetic_id)).toEqual(['title_super_sub']);
    expect(res.owned[0].equipped).toBe(true);
  });
});
