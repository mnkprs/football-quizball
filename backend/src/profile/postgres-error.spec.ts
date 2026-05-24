import { isPostgresUniqueViolation } from './postgres-error';

describe('isPostgresUniqueViolation', () => {
  // --- TRUE cases ---
  it('returns true for { code: "23505" }', () => {
    expect(isPostgresUniqueViolation({ code: '23505' })).toBe(true);
  });

  it('returns true for { message: "unique constraint violated" }', () => {
    expect(
      isPostgresUniqueViolation({ message: 'unique constraint violated' }),
    ).toBe(true);
  });

  it('returns true for { message: "duplicate key value violates unique" }', () => {
    expect(
      isPostgresUniqueViolation({
        message: 'duplicate key value violates unique',
      }),
    ).toBe(true);
  });

  it('returns true when message contains "unique" (case-insensitive)', () => {
    expect(
      isPostgresUniqueViolation({ message: 'ERROR: UNIQUE constraint failed' }),
    ).toBe(true);
  });

  it('returns true when message contains "duplicate" (case-insensitive)', () => {
    expect(
      isPostgresUniqueViolation({ message: 'DUPLICATE entry found' }),
    ).toBe(true);
  });

  // --- FALSE cases ---
  it('returns false for null', () => {
    expect(isPostgresUniqueViolation(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isPostgresUniqueViolation(undefined)).toBe(false);
  });

  it('returns false for a plain string', () => {
    expect(isPostgresUniqueViolation('23505')).toBe(false);
  });

  it('returns false for a number', () => {
    expect(isPostgresUniqueViolation(42)).toBe(false);
  });

  it('returns false for an empty object', () => {
    expect(isPostgresUniqueViolation({})).toBe(false);
  });

  it('returns false for an Error with an unrelated message', () => {
    expect(isPostgresUniqueViolation(new Error('DB connection timeout'))).toBe(
      false,
    );
  });

  it('returns false for { code: "23000" } (different PG error code)', () => {
    expect(isPostgresUniqueViolation({ code: '23000' })).toBe(false);
  });

  it('returns false for { message: "foreign key constraint violated" }', () => {
    expect(
      isPostgresUniqueViolation({ message: 'foreign key constraint violated' }),
    ).toBe(false);
  });
});
