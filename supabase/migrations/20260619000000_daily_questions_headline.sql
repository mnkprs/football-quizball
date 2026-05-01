-- Add a one-line "today's headline" surfaced on the daily lobby so the
-- title carries information beyond the date hero. Nullable for backwards
-- compatibility with any existing rows.
ALTER TABLE daily_questions
  ADD COLUMN IF NOT EXISTS headline TEXT;
