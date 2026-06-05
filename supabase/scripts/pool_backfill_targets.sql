-- Pool backfill targets: where is question_pool thinnest?
-- Read-only. Run in Supabase Dashboard: SQL Editor > New query > paste and run.
--
-- Purpose: pick a backfill target. Find the category (query 1) and the
-- (category, level) slot (query 2) with the fewest questions, then generate
-- more for that category + difficulty.
--
-- "Valid" (category, difficulty) slots are the ones the board actually draws,
-- per CATEGORY_DIFFICULTY_SLOTS in backend/src/questions/config/category.config.ts:
--   HISTORY / GEOGRAPHY / GUESS_SCORE -> EASY, MEDIUM, HARD
--   PLAYER_ID / HIGHER_OR_LOWER       -> MEDIUM only (fixed-difficulty)
--   TOP_5                             -> HARD only  (fixed-difficulty)
-- Zeros outside those slots are by design, not gaps. LOGO_QUIZ is excluded from
-- query 2 — it has its own generation pipeline (LogoQuizService), not the pool draw.
-- `total` = inventory size (stable). `unanswered` = used=false (live drawable; the
-- `used` cursor recycles when a slot drains, so it fluctuates).

-- 1) Per-category totals, thinnest category first (with difficulty breakdown).
SELECT
  category,
  count(*)                                       AS total,
  count(*) FILTER (WHERE used = false)           AS unanswered,
  count(*) FILTER (WHERE difficulty = 'EASY')    AS easy,
  count(*) FILTER (WHERE difficulty = 'MEDIUM')  AS medium,
  count(*) FILTER (WHERE difficulty = 'HARD')    AS hard
FROM question_pool
GROUP BY category
ORDER BY total ASC;

-- 2) Per VALID (category, difficulty) slot, thinnest first = backfill targets.
--    By-design-empty buckets and LOGO_QUIZ are excluded, so the top row is the
--    genuine thinnest slot worth generating more questions for.
WITH valid_slots (category, difficulty) AS (
  VALUES
    ('HISTORY', 'EASY'), ('HISTORY', 'MEDIUM'), ('HISTORY', 'HARD'),
    ('GEOGRAPHY', 'EASY'), ('GEOGRAPHY', 'MEDIUM'), ('GEOGRAPHY', 'HARD'),
    ('GUESS_SCORE', 'EASY'), ('GUESS_SCORE', 'MEDIUM'), ('GUESS_SCORE', 'HARD'),
    ('PLAYER_ID', 'MEDIUM'),
    ('HIGHER_OR_LOWER', 'MEDIUM'),
    ('TOP_5', 'HARD')
)
SELECT
  v.category,
  v.difficulty,
  count(qp.id)                                   AS total,
  count(qp.id) FILTER (WHERE qp.used = false)     AS unanswered
FROM valid_slots v
LEFT JOIN question_pool qp
  ON qp.category::text = v.category
 AND qp.difficulty::text = v.difficulty
GROUP BY v.category, v.difficulty
ORDER BY total ASC, v.category, v.difficulty;
