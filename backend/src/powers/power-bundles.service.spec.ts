import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';
import { PowersController } from './powers.controller';
import { PowerBundlesService } from './power-bundles.service';
import {
  POWER_BUNDLES,
  POWER_BUNDLES_BY_ID,
  PowerBundleLine,
} from './power-bundles.constants';
import { POWER_CATALOG, PowerKey } from './powers.constants';

/**
 * Power bundles (Shop v2) — one Points spend, several charge lines. The SQL
 * atomicity (single spend + same-transaction grants + replay) lives in
 * purchase_power_bundle; these pin the service contract: the FINAL catalog
 * table, server-authoritative price/contents on the wire, the powers.duel
 * gate on duel bundles (catalog filter AND purchase 403), and the buy-flow
 * error mapping shared with recharge/cosmetics.
 */
describe('PowerBundlesService', () => {
  let rpc: jest.Mock;
  let powersEnabled: jest.Mock;
  let service: PowerBundlesService;

  beforeEach(() => {
    rpc = jest.fn();
    powersEnabled = jest.fn().mockResolvedValue(true);
    service = new PowerBundlesService(
      { client: { rpc } } as any,
      { powersEnabled } as any,
    );
  });

  // ── Catalog integrity (the FINAL table — do not change) ───────────────────

  const FINAL_TABLE: Array<{
    id: string;
    tag: string;
    contents: Array<[PowerKey, number]>;
    listPrice: number;
    price: number;
    savePercent: number;
  }> = [
    {
      id: 'first_touch',
      tag: 'Starter',
      contents: [['fifty_fifty', 1], ['double_points', 1], ['skip', 1]],
      listPrice: 150,
      price: 120,
      savePercent: 20,
    },
    {
      id: 'derby_day',
      tag: 'Duels',
      contents: [['skip', 3], ['double_points', 3]],
      listPrice: 330,
      price: 250,
      savePercent: 24,
    },
    {
      id: 'crest_collector',
      tag: 'Logo Quiz',
      contents: [['letter_reveal', 5], ['double_points', 5]],
      listPrice: 425,
      price: 330,
      savePercent: 22,
    },
    {
      id: 'match_winner',
      tag: 'Solo',
      contents: [['fifty_fifty', 5], ['double_points', 5]],
      listPrice: 450,
      price: 350,
      savePercent: 22,
    },
    {
      id: 'full_kit',
      tag: 'Everything',
      contents: [
        ['fifty_fifty', 10],
        ['double_points', 10],
        ['skip', 5],
        ['letter_reveal', 5],
      ],
      listPrice: 1375,
      price: 950,
      savePercent: 31,
    },
  ];

  it('catalog matches the final table exactly (ids, contents, prices, save%)', () => {
    expect(POWER_BUNDLES.map((b) => b.id)).toEqual(FINAL_TABLE.map((b) => b.id));
    for (const expected of FINAL_TABLE) {
      const bundle = POWER_BUNDLES_BY_ID.get(expected.id)!;
      expect(bundle.tag).toBe(expected.tag);
      expect(bundle.listPrice).toBe(expected.listPrice);
      expect(bundle.price).toBe(expected.price);
      expect(bundle.savePercent).toBe(expected.savePercent);
      expect(bundle.contents.map((l) => [l.power, l.count])).toEqual(
        expected.contents,
      );
    }
  });

  it('listPrice is the à-la-carte sum and savePercent = round(1 − price/listPrice)', () => {
    for (const bundle of POWER_BUNDLES) {
      const alaCarte = bundle.contents.reduce(
        (sum, line) => sum + line.count * POWER_CATALOG[line.power].bundles[1],
        0,
      );
      expect(bundle.listPrice).toBe(alaCarte);
      expect(bundle.price).toBeLessThan(bundle.listPrice);
      expect(bundle.savePercent).toBe(
        Math.round((1 - bundle.price / bundle.listPrice) * 100),
      );
    }
  });

  it('requiresDuelFlag is derived exactly from skip contents; every power sold is available', () => {
    for (const bundle of POWER_BUNDLES) {
      const hasSkip = bundle.contents.some((l) => l.power === 'skip');
      expect(bundle.requiresDuelFlag).toBe(hasSkip);
      for (const line of bundle.contents) {
        // Never sell what isn't wired server-side (powers.constants doctrine).
        expect(POWER_CATALOG[line.power].available).toBe(true);
        expect(line.count).toBeGreaterThan(0);
      }
    }
    expect(
      POWER_BUNDLES.filter((b) => b.requiresDuelFlag).map((b) => b.id),
    ).toEqual(['first_touch', 'derby_day', 'full_kit']);
    // Unique ids — the lookup map must cover the whole catalog.
    expect(POWER_BUNDLES_BY_ID.size).toBe(POWER_BUNDLES.length);
  });

  // ── GET catalog: powers.duel filter ───────────────────────────────────────

  it('getBundles serves all five bundles while powers.duel is ON', async () => {
    const res = await service.getBundles();
    expect(res.bundles.map((b) => b.id)).toEqual([
      'first_touch',
      'derby_day',
      'crest_collector',
      'match_winner',
      'full_kit',
    ]);
    expect(powersEnabled).toHaveBeenCalledWith('duel');
    // The public shape carries no server-side flag field.
    for (const bundle of res.bundles) {
      expect(bundle).not.toHaveProperty('requiresDuelFlag');
      expect(Object.keys(bundle).sort()).toEqual([
        'contents',
        'id',
        'listPrice',
        'name',
        'price',
        'savePercent',
        'tag',
      ]);
    }
  });

  it('getBundles hides duel bundles while powers.duel is OFF', async () => {
    powersEnabled.mockResolvedValue(false);
    const res = await service.getBundles();
    expect(res.bundles.map((b) => b.id)).toEqual([
      'crest_collector',
      'match_winner',
    ]);
  });

  // ── Purchase ──────────────────────────────────────────────────────────────

  it('purchase sends the SERVER-side price + contents and the per-tap request id', async () => {
    const def = POWER_BUNDLES_BY_ID.get('match_winner')!;
    rpc.mockResolvedValue({
      data: {
        success: true,
        charges: { fifty_fifty: 7, double_points: 6 },
        new_balance: 150,
        remaining_points: 150,
      },
      error: null,
    });

    const res = await service.purchase('u1', 'match_winner', 'req-12345678');

    expect(rpc).toHaveBeenCalledWith('purchase_power_bundle', {
      p_user_id: 'u1',
      p_bundle_id: 'match_winner',
      p_price: 350, // catalog price — never a client number
      p_contents: def.contents,
      p_request_id: 'req-12345678',
    });
    expect(res).toEqual({
      success: true,
      newBalance: 150,
      granted: def.contents,
      charges: { fifty_fifty: 7, double_points: 6 },
    });
  });

  it('purchase refuses duel bundles with 403 while powers.duel is OFF (server-side, not UI-hidden)', async () => {
    powersEnabled.mockResolvedValue(false);
    for (const bundleId of ['first_touch', 'derby_day', 'full_kit']) {
      await expect(
        service.purchase('u1', bundleId, 'req-12345678'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(rpc).not.toHaveBeenCalled();

    // Non-duel bundles stay purchasable under the same flag state.
    rpc.mockResolvedValue({
      data: { success: true, charges: {}, new_balance: 0, remaining_points: 0 },
      error: null,
    });
    await expect(
      service.purchase('u1', 'crest_collector', 'req-12345678'),
    ).resolves.toMatchObject({ success: true });
  });

  it('purchase rejects unknown bundle ids without touching flags or the DB', async () => {
    await expect(
      service.purchase('u1', 'golden_boot_2026', 'req-12345678'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(powersEnabled).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('purchase surfaces insufficient_points as a 409 with { available, required }', async () => {
    rpc.mockResolvedValue({
      data: {
        success: false,
        error: 'insufficient_points',
        available: 40,
        required: 950,
      },
      error: null,
    });
    const thrown: unknown = await service
      .purchase('u1', 'full_kit', 'req-12345678')
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      error: 'insufficient_points',
      available: 40,
      required: 950,
    });
  });

  it('purchase maps an RPC transport error to 503', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(
      service.purchase('u1', 'match_winner', 'req-12345678'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('a replayed tap reports the prior success (idempotent) as a normal success', async () => {
    rpc.mockResolvedValue({
      data: {
        success: true,
        idempotent: true,
        charges: { fifty_fifty: 7, double_points: 6 },
        new_balance: 150,
        remaining_points: 150,
      },
      error: null,
    });
    const res = await service.purchase('u1', 'match_winner', 'req-12345678');
    expect(res.success).toBe(true);
    expect(res.newBalance).toBe(150);
    expect(res.charges).toEqual({ fifty_fifty: 7, double_points: 6 });
  });
});

/**
 * Controller input validation — everything rejected BEFORE the service is
 * touched, and the user id always comes from the JWT (UserIdMatchGuard
 * rejects forged body ids upstream).
 */
describe('PowersController bundles endpoints', () => {
  let bundles: { getBundles: jest.Mock; purchase: jest.Mock };
  let controller: PowersController;
  const req = { user: { id: 'user-1' } } as AuthenticatedRequest;

  beforeEach(() => {
    bundles = {
      getBundles: jest.fn().mockResolvedValue({ bundles: [] }),
      purchase: jest.fn().mockResolvedValue({
        success: true,
        newBalance: 0,
        granted: [] as PowerBundleLine[],
        charges: {},
      }),
    };
    controller = new PowersController({} as any, bundles as any);
  });

  it('GET bundles delegates to the service', async () => {
    await controller.getBundles();
    expect(bundles.getBundles).toHaveBeenCalled();
  });

  it('purchase forwards bundleId + requestId for the JWT user (never body.userId)', async () => {
    await controller.purchaseBundle(req, {
      userId: 'user-1',
      bundleId: 'full_kit',
      requestId: 'req-12345678',
    });
    expect(bundles.purchase).toHaveBeenCalledWith(
      'user-1',
      'full_kit',
      'req-12345678',
    );
  });

  it.each([
    ['missing', undefined],
    ['too short', 'short'],
    ['too long', 'x'.repeat(65)],
    ['bad chars', 'no spaces allowed!'],
  ])('purchase rejects a %s requestId before touching the service', (_label, requestId) => {
    expect(() =>
      controller.purchaseBundle(req, { bundleId: 'full_kit', requestId }),
    ).toThrow(BadRequestException);
    expect(bundles.purchase).not.toHaveBeenCalled();
  });

  it('purchase rejects a missing bundleId', () => {
    expect(() =>
      controller.purchaseBundle(req, { requestId: 'req-12345678' }),
    ).toThrow(BadRequestException);
    expect(bundles.purchase).not.toHaveBeenCalled();
  });
});
