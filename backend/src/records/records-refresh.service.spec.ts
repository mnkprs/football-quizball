import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { RecordsRefreshService } from './records-refresh.service';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';

/**
 * RecordsRefreshService runs every 5 minutes and must NEVER throw —
 * Nest's scheduler logs unhandled exceptions but a failure here should be
 * silent in user-facing logs. Verify the error path stays inside the
 * service.
 */
describe('RecordsRefreshService', () => {
  let service: RecordsRefreshService;
  let rpcMock: jest.Mock;

  beforeEach(async () => {
    rpcMock = jest.fn();
    const supabaseStub = {
      client: { rpc: rpcMock },
    } as unknown as SupabaseService;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RecordsRefreshService,
        { provide: SupabaseService, useValue: supabaseStub },
        {
          // The cron takes a distributed lock so it runs once per tick across
          // all workers/replicas, not once per process.
          provide: RedisService,
          useValue: {
            acquireLockToken: jest.fn().mockResolvedValue('test-token'),
            releaseLockToken: jest.fn().mockResolvedValue(true),
          },
        },
      ],
    }).compile();
    service = module.get<RecordsRefreshService>(RecordsRefreshService);
  });

  it('calls refresh_records_current RPC', async () => {
    rpcMock.mockResolvedValueOnce({ error: null });
    await service.refresh();
    expect(rpcMock).toHaveBeenCalledWith('refresh_records_current');
  });

  it('swallows RPC errors and logs a warning (cron must never throw)', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    rpcMock.mockResolvedValueOnce({ error: { message: 'matview locked' } });

    await expect(service.refresh()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('matview locked'));
    warnSpy.mockRestore();
  });

  it('does not throw if the supabase client itself rejects', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    rpcMock.mockRejectedValueOnce(new Error('connection lost'));

    await expect(service.refresh()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
    warnSpy.mockRestore();
  });
});
