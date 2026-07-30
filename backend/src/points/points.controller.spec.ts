import { AuthGuard } from '../auth/auth.guard';
import { PointsController } from './points.controller';

/**
 * GET /api/points/ledger is auth-gated, read-only, and clamps the limit
 * parameter to something sane before hitting the service.
 */
describe('PointsController', () => {
  let getLedger: jest.Mock;
  let controller: PointsController;

  beforeEach(() => {
    getLedger = jest.fn().mockResolvedValue({ balance: 0, entries: [] });
    controller = new PointsController({ getLedger } as any);
  });

  it('guards the ledger route with AuthGuard', () => {
    const guards: unknown[] =
      Reflect.getMetadata('__guards__', PointsController.prototype.getLedger) ??
      [];
    expect(guards).toContain(AuthGuard);
  });

  it('reads the ledger for the authenticated user with the default limit', async () => {
    await controller.getLedger({ user: { id: 'user-1' } } as any, undefined);
    expect(getLedger).toHaveBeenCalledWith('user-1', 50);
  });

  it('passes a parsed numeric limit through', async () => {
    await controller.getLedger({ user: { id: 'user-1' } } as any, '10');
    expect(getLedger).toHaveBeenCalledWith('user-1', 10);
  });

  it('falls back to the default on a garbage limit', async () => {
    await controller.getLedger({ user: { id: 'user-1' } } as any, 'lots');
    expect(getLedger).toHaveBeenCalledWith('user-1', 50);
  });
});
