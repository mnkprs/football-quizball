import { BadRequestException } from '@nestjs/common';
import { rejectUsername } from './username-moderation';

const USERNAME_PATTERN = /^[a-zA-Z0-9_]+$/;
const COUNTRY_PATTERN = /^[A-Z]{2}$/;
const USERNAME_MIN = 3;
const USERNAME_MAX = 20;
const BIO_MAX = 160;

export interface OnboardingBody {
  username: unknown;
  country_code: unknown;
  bio: unknown;
  leaderboard_consent?: unknown;
}

export interface OnboardingInput {
  username: string;
  country_code: string;
  bio: string | null;
  /**
   * Explicit opt-in to publishing username/country/scores on the public
   * leaderboard (App Store guideline 5.1.2). The server stamps
   * `profiles.leaderboard_consent_at` from this, and every public leaderboard
   * query filters on that stamp — so a profile that never sent `true` is
   * simply never listed.
   */
  leaderboard_consent: boolean;
}

export function validateOnboardingBody(body: OnboardingBody): OnboardingInput {
  // username
  if (typeof body.username !== 'string' || body.username.length === 0) {
    throw new BadRequestException('Username is required');
  }
  const username = body.username.trim();
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    throw new BadRequestException('Username must be 3–20 characters');
  }
  if (!USERNAME_PATTERN.test(username)) {
    throw new BadRequestException(
      'Username may only contain letters, numbers, and underscores',
    );
  }
  const moderationError = rejectUsername(username);
  if (moderationError) throw new BadRequestException(moderationError);

  // country_code
  if (typeof body.country_code !== 'string' || body.country_code.length === 0) {
    throw new BadRequestException('country_code is required');
  }
  if (!COUNTRY_PATTERN.test(body.country_code)) {
    throw new BadRequestException(
      'country_code must be a 2-character uppercase string (ISO 3166-1 alpha-2)',
    );
  }

  // bio
  if (body.bio !== null && typeof body.bio !== 'string') {
    throw new BadRequestException('bio must be a string or null');
  }
  const trimmedBio = typeof body.bio === 'string' ? body.bio.trim() : null;
  if (trimmedBio !== null && trimmedBio.length > BIO_MAX) {
    throw new BadRequestException('bio must not exceed 160 characters');
  }
  const bio = trimmedBio === '' ? null : trimmedBio;

  // leaderboard_consent — optional in the payload so older clients keep working,
  // but anything other than an explicit `true` means "not consented", which
  // keeps the profile off every public leaderboard.
  if (
    body.leaderboard_consent !== undefined &&
    typeof body.leaderboard_consent !== 'boolean'
  ) {
    throw new BadRequestException('leaderboard_consent must be a boolean');
  }
  const leaderboard_consent = body.leaderboard_consent === true;

  return { username, country_code: body.country_code, bio, leaderboard_consent };
}
