/**
 * ProfileService characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Note: username-moderation.spec.ts already covers rejectUsername().
 * This file covers ProfileService-owned methods only.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ProfileService } from './profile.service';
import { SupabaseService } from '../supabase/supabase.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockSupabase() {
  return {
    updateUsername: jest.fn().mockResolvedValue(undefined),
    updateCountryCode: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
  };
}

async function buildService(
  overrides: Partial<ReturnType<typeof buildMockSupabase>> = {},
) {
  const mockSupabase = { ...buildMockSupabase(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      ProfileService,
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  }).compile();

  const service = module.get<ProfileService>(ProfileService);
  return { service, mockSupabase };
}

// ---------------------------------------------------------------------------
// validateUsername
// ---------------------------------------------------------------------------

describe('ProfileService — validateUsername', () => {
  let service: ProfileService;

  beforeEach(async () => {
    ({ service } = await buildService());
  });

  it('returns { valid: true } for a clean username', () => {
    expect(service.validateUsername('messi10')).toEqual({ valid: true });
  });

  it('returns { valid: false } when username is null', () => {
    const result = service.validateUsername(null);
    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns { valid: false } when username is undefined', () => {
    const result = service.validateUsername(undefined);
    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns { valid: false } when username is empty string', () => {
    const result = service.validateUsername('');
    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns { valid: false } when username is not a string (number)', () => {
    const result = service.validateUsername(42);
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when username is shorter than 3 chars (after trim)', () => {
    const result = service.validateUsername('ab');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/3/);
  });

  it('returns { valid: false } when username is longer than 20 chars', () => {
    const result = service.validateUsername('a'.repeat(21));
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/20/);
  });

  it('returns { valid: false } when username contains spaces', () => {
    const result = service.validateUsername('user name');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when username contains special characters', () => {
    const result = service.validateUsername('user!');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: true } for username with underscores', () => {
    const result = service.validateUsername('fan_of_arsenal');
    expect(result.valid).toBe(true);
  });

  it('returns { valid: true } for a 3-char username (boundary)', () => {
    expect(service.validateUsername('abc')).toEqual({ valid: true });
  });

  it('returns { valid: true } for a 20-char username (boundary)', () => {
    expect(service.validateUsername('a'.repeat(20))).toEqual({ valid: true });
  });
});

// ---------------------------------------------------------------------------
// validateCountryCode
// ---------------------------------------------------------------------------

describe('ProfileService — validateCountryCode', () => {
  let service: ProfileService;

  beforeEach(async () => {
    ({ service } = await buildService());
  });

  it('returns { valid: true } for a valid ISO alpha-2 code', () => {
    expect(service.validateCountryCode('GR')).toEqual({ valid: true });
  });

  it('returns { valid: false } when country_code is null', () => {
    const result = service.validateCountryCode(null);
    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns { valid: false } when country_code is undefined', () => {
    const result = service.validateCountryCode(undefined);
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when country_code is empty string', () => {
    const result = service.validateCountryCode('');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when country_code is lowercase', () => {
    const result = service.validateCountryCode('gr');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when country_code is 1 char', () => {
    const result = service.validateCountryCode('G');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when country_code is 3 chars', () => {
    const result = service.validateCountryCode('GRE');
    expect(result.valid).toBe(false);
  });

  it('returns { valid: false } when country_code contains digits', () => {
    const result = service.validateCountryCode('G1');
    expect(result.valid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// setUsername — delegates to SupabaseService with trimmed value
// ---------------------------------------------------------------------------

describe('ProfileService — setUsername', () => {
  it('trims the username before passing to supabase', async () => {
    const { service, mockSupabase } = await buildService();
    await service.setUsername('user-1', '  ronaldo7  ');
    expect(mockSupabase.updateUsername).toHaveBeenCalledWith(
      'user-1',
      'ronaldo7',
    );
  });

  it('delegates to supabaseService.updateUsername with correct userId', async () => {
    const { service, mockSupabase } = await buildService();
    await service.setUsername('user-abc', 'ronaldo7');
    expect(mockSupabase.updateUsername).toHaveBeenCalledWith(
      'user-abc',
      'ronaldo7',
    );
  });

  it('propagates errors from supabase', async () => {
    const { service } = await buildService({
      updateUsername: jest.fn().mockRejectedValue(new Error('supabase down')),
    });
    await expect(service.setUsername('u1', 'test')).rejects.toThrow(
      'supabase down',
    );
  });
});

// ---------------------------------------------------------------------------
// setCountry — delegates to SupabaseService
// ---------------------------------------------------------------------------

describe('ProfileService — setCountry', () => {
  it('delegates to supabaseService.updateCountryCode', async () => {
    const { service, mockSupabase } = await buildService();
    await service.setCountry('user-1', 'DE');
    expect(mockSupabase.updateCountryCode).toHaveBeenCalledWith('user-1', 'DE');
  });

  it('propagates errors from supabase', async () => {
    const { service } = await buildService({
      updateCountryCode: jest.fn().mockRejectedValue(new Error('write failed')),
    });
    await expect(service.setCountry('u1', 'DE')).rejects.toThrow(
      'write failed',
    );
  });
});

// ---------------------------------------------------------------------------
// deleteAccount — delegates to SupabaseService
// ---------------------------------------------------------------------------

describe('ProfileService — deleteAccount', () => {
  it('delegates to supabaseService.deleteUser', async () => {
    const { service, mockSupabase } = await buildService();
    await service.deleteAccount('user-delete-1');
    expect(mockSupabase.deleteUser).toHaveBeenCalledWith('user-delete-1');
  });

  it('propagates errors from supabase', async () => {
    const { service } = await buildService({
      deleteUser: jest.fn().mockRejectedValue(new Error('cannot delete')),
    });
    await expect(service.deleteAccount('u1')).rejects.toThrow('cannot delete');
  });
});
