import { BadRequestException } from '@nestjs/common';
import { CosmeticsController } from './cosmetics.controller';
import type { AuthenticatedRequest } from '../common/interfaces/request.interface';

/**
 * CosmeticsController — input validation happens BEFORE the service is
 * touched: catalog id present, per-tap requestId in the powers-recharge shape
 * (8-64 url-safe chars). The user id always comes from the JWT (req.user.id),
 * never the body — UserIdMatchGuard rejects forged body ids upstream.
 */
describe('CosmeticsController', () => {
  let service: {
    getCosmetics: jest.Mock;
    purchase: jest.Mock;
    equip: jest.Mock;
  };
  let controller: CosmeticsController;
  const req = { user: { id: 'user-1' } } as AuthenticatedRequest;

  beforeEach(() => {
    service = {
      getCosmetics: jest.fn().mockResolvedValue({ catalog: [], owned: [], elo: 0 }),
      purchase: jest.fn().mockResolvedValue({ cosmetic_id: 'x', remaining_points: 0 }),
      equip: jest.fn().mockResolvedValue({ cosmetic_id: 'x', kind: 'title' }),
    };
    controller = new CosmeticsController(service as any);
  });

  it('GET delegates with the authenticated user id', async () => {
    await controller.getCosmetics(req);
    expect(service.getCosmetics).toHaveBeenCalledWith('user-1');
  });

  it('purchase forwards cosmeticId + requestId for the JWT user', async () => {
    await controller.purchase(req, {
      cosmeticId: 'title_super_sub',
      requestId: 'req-12345678',
    });
    expect(service.purchase).toHaveBeenCalledWith(
      'user-1',
      'title_super_sub',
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
      controller.purchase(req, { cosmeticId: 'title_super_sub', requestId }),
    ).toThrow(BadRequestException);
    expect(service.purchase).not.toHaveBeenCalled();
  });

  it('purchase rejects a missing cosmeticId', () => {
    expect(() =>
      controller.purchase(req, { requestId: 'req-12345678' }),
    ).toThrow(BadRequestException);
    expect(service.purchase).not.toHaveBeenCalled();
  });

  it('equip forwards the cosmeticId and rejects a blank one', async () => {
    await controller.equip(req, { cosmeticId: 'frame_golden_boot' });
    expect(service.equip).toHaveBeenCalledWith('user-1', 'frame_golden_boot');

    expect(() => controller.equip(req, { cosmeticId: '  ' })).toThrow(
      BadRequestException,
    );
  });
});
