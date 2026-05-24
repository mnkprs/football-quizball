/**
 * Shared client-side validation constants for the onboarding profile form.
 * MUST stay in sync with the backend validators in
 * `backend/src/profile/onboarding-validation.ts`. The backend is the
 * authority — these are UX guards only.
 */
export const USERNAME_PATTERN = /^[a-zA-Z0-9_]+$/;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
export const COUNTRY_PATTERN = /^[A-Z]{2}$/;
export const BIO_MAX_LENGTH = 160;
