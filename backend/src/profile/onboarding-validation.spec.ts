import { BadRequestException } from '@nestjs/common';
import { validateOnboardingBody } from './onboarding-validation';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function valid(overrides: Record<string, unknown> = {}) {
  return {
    username: 'messi10',
    country_code: 'GR',
    bio: 'Football fan',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('validateOnboardingBody — happy path', () => {
  it('returns trimmed username, country_code, and bio for valid input', () => {
    const result = validateOnboardingBody(valid());
    expect(result).toEqual({
      username: 'messi10',
      country_code: 'GR',
      bio: 'Football fan',
      // Absent from the payload → not consented → stays off public leaderboards.
      leaderboard_consent: false,
    });
  });

  it('trims leading/trailing whitespace from username', () => {
    const result = validateOnboardingBody(valid({ username: '  messi10  ' }));
    expect(result.username).toBe('messi10');
  });

  it('whitespace-only bio returns bio: null', () => {
    const result = validateOnboardingBody(valid({ bio: '   ' }));
    expect(result.bio).toBeNull();
  });

  it('empty-string bio returns bio: null', () => {
    const result = validateOnboardingBody(valid({ bio: '' }));
    expect(result.bio).toBeNull();
  });

  it('null bio returns bio: null', () => {
    const result = validateOnboardingBody(valid({ bio: null }));
    expect(result.bio).toBeNull();
  });

  it('bio at exactly 160 chars is accepted', () => {
    const bio = 'a'.repeat(160);
    const result = validateOnboardingBody(valid({ bio }));
    expect(result.bio).toBe(bio);
  });
});

// ---------------------------------------------------------------------------
// Username validation
// ---------------------------------------------------------------------------

describe('validateOnboardingBody — username errors', () => {
  it('throws BadRequestException when username is missing (empty string)', () => {
    expect(() => validateOnboardingBody(valid({ username: '' }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when username is not a string (number)', () => {
    expect(() => validateOnboardingBody(valid({ username: 42 }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when username is null', () => {
    expect(() => validateOnboardingBody(valid({ username: null }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when username is too short (< 3 chars after trim)', () => {
    expect(() => validateOnboardingBody(valid({ username: 'ab' }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when username is too long (> 20 chars)', () => {
    expect(() =>
      validateOnboardingBody(valid({ username: 'a'.repeat(21) })),
    ).toThrow(BadRequestException);
  });

  it('username of exactly 3 chars is accepted', () => {
    expect(() =>
      validateOnboardingBody(valid({ username: 'abc' })),
    ).not.toThrow();
  });

  it('username of exactly 20 chars is accepted', () => {
    expect(() =>
      validateOnboardingBody(valid({ username: 'a'.repeat(20) })),
    ).not.toThrow();
  });

  it('throws BadRequestException when username contains invalid characters (!)', () => {
    expect(() => validateOnboardingBody(valid({ username: 'user!' }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when username contains a space', () => {
    expect(() =>
      validateOnboardingBody(valid({ username: 'user name' })),
    ).toThrow(BadRequestException);
  });

  it('throws BadRequestException for moderated username (reserved prefix "admin")', () => {
    expect(() =>
      validateOnboardingBody(valid({ username: 'admin123' })),
    ).toThrow(BadRequestException);
  });

  it('trims username before length validation (2-char core after trim throws)', () => {
    expect(() => validateOnboardingBody(valid({ username: '  ab  ' }))).toThrow(
      BadRequestException,
    );
  });
});

// ---------------------------------------------------------------------------
// country_code validation
// ---------------------------------------------------------------------------

describe('validateOnboardingBody — country_code (optional, guideline 5.1.1(v))', () => {
  it('empty string means "not provided" and returns country_code: null', () => {
    const result = validateOnboardingBody(valid({ country_code: '' }));
    expect(result.country_code).toBeNull();
  });

  it('null returns country_code: null', () => {
    const result = validateOnboardingBody(valid({ country_code: null }));
    expect(result.country_code).toBeNull();
  });

  it('missing key returns country_code: null', () => {
    const { country_code: _omitted, ...body } = valid();
    const result = validateOnboardingBody(body as never);
    expect(result.country_code).toBeNull();
  });

  it('a valid code is passed through', () => {
    const result = validateOnboardingBody(valid({ country_code: 'BR' }));
    expect(result.country_code).toBe('BR');
  });

  it('throws BadRequestException when country_code is a non-string (number)', () => {
    expect(() => validateOnboardingBody(valid({ country_code: 42 }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when country_code is lowercase', () => {
    expect(() => validateOnboardingBody(valid({ country_code: 'gr' }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when country_code is 3 letters', () => {
    expect(() =>
      validateOnboardingBody(valid({ country_code: 'GRE' })),
    ).toThrow(BadRequestException);
  });

  it('throws BadRequestException when country_code contains a digit', () => {
    expect(() => validateOnboardingBody(valid({ country_code: 'G1' }))).toThrow(
      BadRequestException,
    );
  });
});

// ---------------------------------------------------------------------------
// bio validation
// ---------------------------------------------------------------------------

describe('validateOnboardingBody — bio errors', () => {
  it('throws BadRequestException when bio is a number (not string or null)', () => {
    expect(() => validateOnboardingBody(valid({ bio: 42 }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when bio is an object', () => {
    expect(() => validateOnboardingBody(valid({ bio: {} }))).toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when bio exceeds 160 characters', () => {
    const longBio = 'a'.repeat(161);
    expect(() => validateOnboardingBody(valid({ bio: longBio }))).toThrow(
      BadRequestException,
    );
  });

  it('bio error message mentions "bio" or "160"', () => {
    const longBio = 'a'.repeat(161);
    try {
      validateOnboardingBody(valid({ bio: longBio }));
      fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const msg = (err as BadRequestException).message.toLowerCase();
      expect(msg).toMatch(/bio|160/);
    }
  });
});
