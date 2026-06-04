import { AdminUserService } from './admin-user.service';
import { SupabaseService } from '../supabase/supabase.service';
import { ErrorLogService } from './error-log.service';

/**
 * Unit tests for the admin "revoke Pro" action. The revoke must perform a
 * FULL entitlement clear (is_pro, pro_lifetime_owned, purchase_type,
 * subscription_expires_at) rather than only flipping is_pro — otherwise a
 * lifetime owner stays effectively entitled and Pro returns on the next
 * status read. The store transaction id / pro_purchased_at are preserved.
 */
describe('AdminUserService.revokePro', () => {
  let service: AdminUserService;
  let supabase: { getProStatus: jest.Mock; setProStatus: jest.Mock };
  let errorLog: { writeAuditLog: jest.Mock };

  const FULL_CLEAR = {
    isPro: false,
    proLifetimeOwned: false,
    proSource: null,
    proExpiresAt: null,
  };

  beforeEach(() => {
    supabase = {
      getProStatus: jest.fn().mockResolvedValue(null),
      setProStatus: jest.fn().mockResolvedValue(undefined),
    };
    errorLog = {
      writeAuditLog: jest.fn().mockResolvedValue(undefined),
    };
    service = new AdminUserService(
      supabase as unknown as SupabaseService,
      errorLog as unknown as ErrorLogService,
    );
  });

  it('performs a full entitlement clear, not just is_pro=false', async () => {
    supabase.getProStatus.mockResolvedValue({
      is_pro: true,
      purchase_type: 'lifetime',
      pro_lifetime_owned: true,
    });

    const result = await service.revokePro('user-1');

    expect(supabase.setProStatus).toHaveBeenCalledWith('user-1', FULL_CLEAR);
    expect(result.changed).toBe(true);
  });

  it('writes a revoke-pro audit log entry', async () => {
    await service.revokePro('user-1');

    expect(errorLog.writeAuditLog).toHaveBeenCalledWith(
      'revoke-pro',
      'user-1',
      expect.objectContaining({ hadWarning: expect.any(Boolean) }),
    );
  });

  it('returns a re-grant warning for a paid lifetime source but still clears fully', async () => {
    supabase.getProStatus.mockResolvedValue({ purchase_type: 'lifetime' });

    const result = await service.revokePro('user-1');

    expect(result.warning).toMatch(/re-grant Pro/i);
    expect(supabase.setProStatus).toHaveBeenCalledWith('user-1', FULL_CLEAR);
    expect(errorLog.writeAuditLog).toHaveBeenCalledWith(
      'revoke-pro',
      'user-1',
      {
        hadWarning: true,
      },
    );
  });

  it('returns a re-grant warning for a paid subscription source', async () => {
    supabase.getProStatus.mockResolvedValue({ purchase_type: 'subscription' });

    const result = await service.revokePro('user-1');

    expect(result.warning).toMatch(/re-grant Pro/i);
    expect(supabase.setProStatus).toHaveBeenCalledWith('user-1', FULL_CLEAR);
  });

  it('returns no warning for a non-paid source (admin_grant) and still clears fully', async () => {
    supabase.getProStatus.mockResolvedValue({ purchase_type: 'admin_grant' });

    const result = await service.revokePro('user-1');

    expect(result.warning).toBeUndefined();
    expect(supabase.setProStatus).toHaveBeenCalledWith('user-1', FULL_CLEAR);
    expect(errorLog.writeAuditLog).toHaveBeenCalledWith(
      'revoke-pro',
      'user-1',
      {
        hadWarning: false,
      },
    );
  });
});
