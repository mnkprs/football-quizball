-- Add bio column to profiles for onboarding flow.
-- Nullable, max 160 characters (mirrors backend validator in
-- backend/src/profile/onboarding-validation.ts).
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS bio TEXT CHECK (char_length(bio) <= 160);
