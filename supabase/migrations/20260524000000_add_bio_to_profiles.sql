-- Add bio column to profiles for user bio on their profile.
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS bio TEXT CHECK (char_length(bio) <= 160);
