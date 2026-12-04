-- Near-duplicate detection, stage 1 of 2: return CANDIDATES, not a verdict.
--
-- `find_near_duplicate_in_pool` (20260405100000) answers "is there any pool
-- row within cosine distance 0.12?" and the backend treated a hit as a
-- duplicate. That drops valid questions: the same question asked about a
-- different year sits far inside the threshold (measured on the live pool:
-- "top 5 goalscorers 2022-23 Serie A" vs "…2023-24…" = distance 0.016;
-- "Benfica … 1962 European Cup Final" vs "…1961…" = 0.028).
--
-- This function returns the nearest few rows WITH their text and answer so
-- the backend can confirm or overrule each one (year check + LLM verdict —
-- see backend/src/questions/dedup/near-duplicate.ts). It returns several
-- rows, not one: if the nearest neighbour is a year variant that gets
-- overruled, a real duplicate in second place must still be visible.
--
-- The old function is left in place: older backends keep calling it, and
-- the new backend falls back to it if this migration is not applied yet.

CREATE OR REPLACE FUNCTION find_near_duplicate_candidates(
  query_embedding vector(768),
  p_category text,
  p_threshold float DEFAULT 0.12,
  p_limit int DEFAULT 10
)
RETURNS TABLE(
  id uuid,
  similarity float,
  question_text text,
  correct_answer text
)
LANGUAGE plpgsql STABLE
AS $$
BEGIN
  -- The HNSW scan collects ef_search nearest rows across ALL categories and
  -- the category filter runs afterwards. Raise it from the default 40 so the
  -- filter still leaves p_limit rows for a category. Transaction-local.
  -- (Set here, not with a function-level `SET hnsw.ef_search`: a
  -- non-superuser cannot attach that clause — "permission denied to set
  -- parameter" — because the pgvector library is not loaded at CREATE time.)
  PERFORM set_config('hnsw.ef_search', '100', true);

  RETURN QUERY
  SELECT
    qp.id,
    (1 - (qp.embedding <=> query_embedding))::float AS similarity,
    qp.question->>'question_text' AS question_text,
    qp.question->>'correct_answer' AS correct_answer
  FROM question_pool qp
  WHERE qp.category = p_category
    AND qp.embedding IS NOT NULL
    AND (qp.embedding <=> query_embedding) < p_threshold
  ORDER BY qp.embedding <=> query_embedding
  LIMIT LEAST(GREATEST(p_limit, 1), 50);
END;
$$;

-- Returns answers, so it is backend-only.
REVOKE ALL ON FUNCTION find_near_duplicate_candidates(vector, text, float, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION find_near_duplicate_candidates(vector, text, float, int)
  TO service_role;
