-- draw_board: break the lock convoy — SKIP LOCKED fast path, blocking fallback.
--
-- Locking history:
--   20260321000000  first single-RPC board draw, FOR UPDATE SKIP LOCKED
--   20260407020000  switched to blocking FOR UPDATE because SKIP LOCKED made
--                   concurrent draws skip each other's locked rows and falsely
--                   report a slot empty (triggering the LLM fallback while
--                   questions existed)
--   20260615000010  current definition (p_exclude_ids + p_user_ids, 7 return
--                   columns, stats counters, user_question_history) kept the
--                   blocking FOR UPDATE
--
-- The blocking FOR UPDATE fixed the false-empty bug by serializing every
-- concurrent board draw behind every other: each of the 14 slots holds the row
-- locks of all previous slots while the next slot sorts its whole category
-- subset by random(). No compute tier removes a lock convoy
-- (docs/plans/2026-08-06-scaling-to-10k-concurrent.md, W0.2).
--
-- New strategy, per slot:
--   1. Fast path: FOR UPDATE SKIP LOCKED. Concurrent draws take disjoint rows
--      and never queue. With a healthy pool every slot fills here.
--   2. Only when the fast path returns fewer rows than the slot needs: blocking
--      FOR UPDATE for the remainder. Blocking is what distinguishes "every
--      remaining candidate is locked by a concurrent draw" from "the slot is
--      truly empty": we wait, and on the competitor's commit the READ COMMITTED
--      recheck sees used = true and moves on to the next candidate (or, on its
--      rollback, takes the row). That preserves the 20260407020000 false-empty
--      fix on the only path where it ever mattered.
--
-- Deadlock exposure is not made worse: the blocking path still orders by
-- random(), qp.id exactly as today, and it now runs only when a slot is nearly
-- drained instead of on every draw. If Postgres ever does abort one of two
-- colliding fallbacks (40P01), the backend already treats an RPC error as a
-- pool miss and falls back to the LLM generator.
--
-- Everything else is byte-identical to 20260615000010: signature, return
-- shape, availability reset sweep, exclude/user-history semantics, stats
-- counters, unlocked NEWS draw, ORDER BY random(), qp.id tiebreak.
--
-- SET search_path is stated inline: the live function was pinned via ALTER by
-- 20260618000001, and CREATE OR REPLACE wipes proconfig, so omitting it here
-- would silently undo that hardening. EXECUTE grants were never customized for
-- draw_board (creation-time defaults apply) and CREATE OR REPLACE preserves
-- the existing ACL, so no GRANT/REVOKE is restated.

CREATE OR REPLACE FUNCTION public.draw_board(p_exclude_ids text[] DEFAULT NULL::text[], p_user_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  _drawn_ids  uuid[] := ARRAY[]::uuid[];
  _slot       RECORD;
  _q          RECORD;
  _got        int;
BEGIN
  UPDATE question_pool qp
  SET used = false, used_at = NULL
  FROM (
    SELECT * FROM (VALUES
      ('HISTORY'::text,   'EASY'::text),
      ('HISTORY',         'MEDIUM'),
      ('HISTORY',         'HARD'),
      ('PLAYER_ID',       'MEDIUM'),
      ('HIGHER_OR_LOWER', 'MEDIUM'),
      ('GUESS_SCORE',     'EASY'),
      ('GUESS_SCORE',     'MEDIUM'),
      ('GUESS_SCORE',     'HARD'),
      ('TOP_5',           'HARD'),
      ('GEOGRAPHY',       'EASY'),
      ('GEOGRAPHY',       'MEDIUM'),
      ('GEOGRAPHY',       'HARD'),
      ('LOGO_QUIZ',       'EASY'),
      ('LOGO_QUIZ',       'HARD')
    ) AS s(cat, diff)
    WHERE NOT EXISTS (
      SELECT 1 FROM question_pool q2
      WHERE q2.used = false
        AND q2.category = s.cat
        AND s.diff = ANY(COALESCE(q2.allowed_difficulties, ARRAY[q2.difficulty]))
    )
  ) empty_slots
  WHERE qp.category = empty_slots.cat
    AND empty_slots.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]));

  FOR _slot IN
    SELECT * FROM (VALUES
      ('HISTORY'::text,  'EASY'::text,   1::int),
      ('HISTORY',        'MEDIUM',       1),
      ('HISTORY',        'HARD',         1),
      ('PLAYER_ID',      'MEDIUM',       2),
      ('HIGHER_OR_LOWER','MEDIUM',       2),
      ('GUESS_SCORE',    'EASY',         1),
      ('GUESS_SCORE',    'MEDIUM',       1),
      ('GUESS_SCORE',    'HARD',         1),
      ('TOP_5',          'HARD',         2),
      ('GEOGRAPHY',      'EASY',         1),
      ('GEOGRAPHY',      'MEDIUM',       1),
      ('GEOGRAPHY',      'HARD',         1),
      ('LOGO_QUIZ',      'EASY',         2),
      ('LOGO_QUIZ',      'HARD',         1)
    ) AS t(cat, diff, cnt)
  LOOP
    _got := 0;

    -- Fast path: skip rows locked by concurrent draws instead of queueing
    -- behind them. Rows the fast path returns are locked, so no two boards
    -- can carry the same question.
    FOR _q IN
      SELECT qp.id, qp.question, qp.image_url, qp.source_url,
             COALESCE(qp.translations, '{}'::jsonb) AS translations
      FROM question_pool qp
      WHERE qp.used = false
        AND qp.category = _slot.cat
        AND _slot.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]))
        AND NOT (qp.id = ANY(_drawn_ids))
        AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
             OR NOT (qp.id::text = ANY(p_exclude_ids)))
        AND (
          p_user_ids IS NULL
          OR cardinality(p_user_ids) = 0
          OR NOT EXISTS (
            SELECT 1 FROM user_question_history uqh
            WHERE uqh.user_id = ANY(p_user_ids)
              AND uqh.question_id = qp.id
          )
        )
      ORDER BY random(), qp.id
      LIMIT _slot.cnt
      FOR UPDATE SKIP LOCKED
    LOOP
      _drawn_ids   := _drawn_ids || _q.id;
      id           := _q.id;
      category     := _slot.cat;
      difficulty   := _slot.diff;
      question     := _q.question;
      translations := _q.translations;
      image_url    := _q.image_url;
      source_url   := _q.source_url;
      RETURN NEXT;
      _got := _got + 1;
    END LOOP;

    -- Rare path: the slot came up short. Every remaining candidate is either
    -- locked by a concurrent draw or the slot is genuinely empty — only a
    -- blocking lock can tell the two apart (the 20260407020000 fix). Rows the
    -- fast path already took are excluded via _drawn_ids.
    IF _got < _slot.cnt THEN
      FOR _q IN
        SELECT qp.id, qp.question, qp.image_url, qp.source_url,
               COALESCE(qp.translations, '{}'::jsonb) AS translations
        FROM question_pool qp
        WHERE qp.used = false
          AND qp.category = _slot.cat
          AND _slot.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]))
          AND NOT (qp.id = ANY(_drawn_ids))
          AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
               OR NOT (qp.id::text = ANY(p_exclude_ids)))
          AND (
            p_user_ids IS NULL
            OR cardinality(p_user_ids) = 0
            OR NOT EXISTS (
              SELECT 1 FROM user_question_history uqh
              WHERE uqh.user_id = ANY(p_user_ids)
                AND uqh.question_id = qp.id
            )
          )
        ORDER BY random(), qp.id
        LIMIT _slot.cnt - _got
        FOR UPDATE
      LOOP
        _drawn_ids   := _drawn_ids || _q.id;
        id           := _q.id;
        category     := _slot.cat;
        difficulty   := _slot.diff;
        question     := _q.question;
        translations := _q.translations;
        image_url    := _q.image_url;
        source_url   := _q.source_url;
        RETURN NEXT;
      END LOOP;
    END IF;
  END LOOP;

  UPDATE question_pool
  SET used          = true,
      used_at       = now(),
      times_shown   = times_shown + 1,
      last_shown_at = now()
  WHERE question_pool.id = ANY(_drawn_ids);

  IF p_user_ids IS NOT NULL AND cardinality(p_user_ids) > 0 AND cardinality(_drawn_ids) > 0 THEN
    INSERT INTO user_question_history (user_id, question_id, seen_at)
    SELECT uid, d_id, now()
    FROM UNNEST(_drawn_ids) AS d_id
    CROSS JOIN UNNEST(p_user_ids) AS uid
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN QUERY
  SELECT
    nq.id,
    'NEWS'::text                            AS category,
    'MEDIUM'::text                          AS difficulty,
    nq.question,
    COALESCE(nq.translations, '{}'::jsonb) AS translations,
    NULL::text                              AS image_url,
    NULL::text                              AS source_url
  FROM news_questions nq
  WHERE nq.expires_at > now()
    AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
         OR NOT (nq.id::text = ANY(p_exclude_ids)))
  ORDER BY random()
  LIMIT 2;
END;
$function$;

-- ROLLBACK -------------------------------------------------------------------
-- Re-apply the 20260615000010 definition (all-blocking FOR UPDATE) verbatim,
-- then re-pin search_path — that definition predates the inline convention and
-- CREATE OR REPLACE would otherwise wipe the 20260618000001 hardening:
--
--   CREATE OR REPLACE FUNCTION public.draw_board(p_exclude_ids text[] DEFAULT NULL::text[], p_user_ids uuid[] DEFAULT NULL::uuid[])
--    RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, image_url text, source_url text)
--    LANGUAGE plpgsql
--    SECURITY DEFINER
--   AS $rollback$
--   DECLARE
--     _drawn_ids  uuid[] := ARRAY[]::uuid[];
--     _slot       RECORD;
--     _q          RECORD;
--   BEGIN
--     UPDATE question_pool qp
--     SET used = false, used_at = NULL
--     FROM (
--       SELECT * FROM (VALUES
--         ('HISTORY'::text,   'EASY'::text),
--         ('HISTORY',         'MEDIUM'),
--         ('HISTORY',         'HARD'),
--         ('PLAYER_ID',       'MEDIUM'),
--         ('HIGHER_OR_LOWER', 'MEDIUM'),
--         ('GUESS_SCORE',     'EASY'),
--         ('GUESS_SCORE',     'MEDIUM'),
--         ('GUESS_SCORE',     'HARD'),
--         ('TOP_5',           'HARD'),
--         ('GEOGRAPHY',       'EASY'),
--         ('GEOGRAPHY',       'MEDIUM'),
--         ('GEOGRAPHY',       'HARD'),
--         ('LOGO_QUIZ',       'EASY'),
--         ('LOGO_QUIZ',       'HARD')
--       ) AS s(cat, diff)
--       WHERE NOT EXISTS (
--         SELECT 1 FROM question_pool q2
--         WHERE q2.used = false
--           AND q2.category = s.cat
--           AND s.diff = ANY(COALESCE(q2.allowed_difficulties, ARRAY[q2.difficulty]))
--       )
--     ) empty_slots
--     WHERE qp.category = empty_slots.cat
--       AND empty_slots.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]));
--
--     FOR _slot IN
--       SELECT * FROM (VALUES
--         ('HISTORY'::text,  'EASY'::text,   1::int),
--         ('HISTORY',        'MEDIUM',       1),
--         ('HISTORY',        'HARD',         1),
--         ('PLAYER_ID',      'MEDIUM',       2),
--         ('HIGHER_OR_LOWER','MEDIUM',       2),
--         ('GUESS_SCORE',    'EASY',         1),
--         ('GUESS_SCORE',    'MEDIUM',       1),
--         ('GUESS_SCORE',    'HARD',         1),
--         ('TOP_5',          'HARD',         2),
--         ('GEOGRAPHY',      'EASY',         1),
--         ('GEOGRAPHY',      'MEDIUM',       1),
--         ('GEOGRAPHY',      'HARD',         1),
--         ('LOGO_QUIZ',      'EASY',         2),
--         ('LOGO_QUIZ',      'HARD',         1)
--       ) AS t(cat, diff, cnt)
--     LOOP
--       FOR _q IN
--         SELECT qp.id, qp.question, qp.image_url, qp.source_url,
--                COALESCE(qp.translations, '{}'::jsonb) AS translations
--         FROM question_pool qp
--         WHERE qp.used = false
--           AND qp.category = _slot.cat
--           AND _slot.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]))
--           AND NOT (qp.id = ANY(_drawn_ids))
--           AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
--                OR NOT (qp.id::text = ANY(p_exclude_ids)))
--           AND (
--             p_user_ids IS NULL
--             OR cardinality(p_user_ids) = 0
--             OR NOT EXISTS (
--               SELECT 1 FROM user_question_history uqh
--               WHERE uqh.user_id = ANY(p_user_ids)
--                 AND uqh.question_id = qp.id
--             )
--           )
--         ORDER BY random(), qp.id
--         LIMIT _slot.cnt
--         FOR UPDATE
--       LOOP
--         _drawn_ids   := _drawn_ids || _q.id;
--         id           := _q.id;
--         category     := _slot.cat;
--         difficulty   := _slot.diff;
--         question     := _q.question;
--         translations := _q.translations;
--         image_url    := _q.image_url;
--         source_url   := _q.source_url;
--         RETURN NEXT;
--       END LOOP;
--     END LOOP;
--
--     UPDATE question_pool
--     SET used          = true,
--         used_at       = now(),
--         times_shown   = times_shown + 1,
--         last_shown_at = now()
--     WHERE question_pool.id = ANY(_drawn_ids);
--
--     IF p_user_ids IS NOT NULL AND cardinality(p_user_ids) > 0 AND cardinality(_drawn_ids) > 0 THEN
--       INSERT INTO user_question_history (user_id, question_id, seen_at)
--       SELECT uid, d_id, now()
--       FROM UNNEST(_drawn_ids) AS d_id
--       CROSS JOIN UNNEST(p_user_ids) AS uid
--       ON CONFLICT DO NOTHING;
--     END IF;
--
--     RETURN QUERY
--     SELECT
--       nq.id,
--       'NEWS'::text                            AS category,
--       'MEDIUM'::text                          AS difficulty,
--       nq.question,
--       COALESCE(nq.translations, '{}'::jsonb) AS translations,
--       NULL::text                              AS image_url,
--       NULL::text                              AS source_url
--     FROM news_questions nq
--     WHERE nq.expires_at > now()
--       AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
--            OR NOT (nq.id::text = ANY(p_exclude_ids)))
--     ORDER BY random()
--     LIMIT 2;
--   END;
--   $rollback$;
--
--   ALTER FUNCTION public.draw_board(text[], uuid[]) SET search_path = public, pg_temp;
