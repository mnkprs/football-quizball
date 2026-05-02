-- Per-user, per-question progress for the "Today in Football" daily mode.
-- The (user_id, question_date, question_index) primary key gates double-claim
-- of XP: each row inserts at most once via ON CONFLICT DO NOTHING; the daily
-- service only awards XP when the insert returns a row.
CREATE TABLE IF NOT EXISTS user_daily_progress (
  user_id        uuid        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  question_date  date        NOT NULL,
  question_index smallint    NOT NULL,
  answered_at    timestamptz NOT NULL DEFAULT now(),
  correct        boolean     NOT NULL,
  PRIMARY KEY (user_id, question_date, question_index)
);

CREATE INDEX IF NOT EXISTS idx_user_daily_progress_user_date
  ON user_daily_progress(user_id, question_date);

ALTER TABLE user_daily_progress ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own rows" ON user_daily_progress
  FOR ALL USING ((select auth.uid()) = user_id);
