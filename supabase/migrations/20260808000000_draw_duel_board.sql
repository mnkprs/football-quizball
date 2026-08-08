-- W0.3 (scaling plan 2026-08-06): collapse the duel question draw into ONE RPC.
--
-- drawForDuel previously walked 30 slots as 30 draw_questions calls (6 batches
-- of 5), re-uploading the caller's ENTIRE growing exclude array in every
-- uncompressed request body — ~1.7 MB of UUID upload and 30 round trips per
-- duel creation, formerly all inside a 5 s Redis lock. This RPC receives the
-- slot plan once, the exclude list once, and loops locally.
--
-- The slot plan stays in TypeScript (QuestionDrawService.buildDuelSlotPlan,
-- derived from DUEL_CATEGORIES) — SQL just loops whatever it is handed, so a
-- category rotation change never needs a migration. Slots are drawn in array
-- order and rows are returned in that order: the result sequence IS the
-- gameplay sequence.
--
-- Per-row semantics replicate the LATEST draw_questions definition
-- (20260627000000_logo_quiz_replayable_ignore_used.sql) exactly:
--   • gate `used = false` for every category EXCEPT LOGO_QUIZ (logos are
--     replayable and neither read nor write the recycle cursor);
--   • difficulty matches via COALESCE(allowed_difficulties, ARRAY[difficulty]),
--     and the RETURNED difficulty is the REQUESTED slot difficulty;
--   • excludes match on qp.id::text only (draw_questions semantics — the
--     question->>'id' variant belongs to return_questions_to_pool);
--   • drawn rows get used/used_at/times_shown/last_shown_at bumped, except
--     NEWS and LOGO_QUIZ which draw_questions leaves untouched entirely.
--
-- ONE deliberate difference: FOR UPDATE SKIP LOCKED instead of FOR UPDATE.
-- For a duel draw a locked row just means a concurrent draw is taking it and
-- alternatives exist; skipping beats queueing on somebody else's transaction.
-- A slot that comes up short returns fewer rows — drawForDuel already
-- tolerates results < n.

CREATE OR REPLACE FUNCTION public.draw_duel_board(p_slots jsonb, p_exclude_ids text[] DEFAULT NULL::text[])
 RETURNS TABLE(id uuid, category text, difficulty text, question jsonb, translations jsonb, question_elo integer, image_url text, source_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  _slot       RECORD;
  _q          RECORD;
  _drawn_ids  uuid[] := ARRAY[]::uuid[];
  _mark_ids   uuid[] := ARRAY[]::uuid[];
BEGIN
  -- p_slots: [{"category": "HISTORY", "difficulty": "EASY", "count": 1}, …].
  -- service_role-only caller, so shape is trusted; unknown categories simply
  -- match nothing and shorten the board.
  FOR _slot IN
    SELECT s->>'category'                 AS cat,
           s->>'difficulty'               AS diff,
           COALESCE((s->>'count')::int, 1) AS cnt
    FROM jsonb_array_elements(p_slots) AS s
  LOOP
    FOR _q IN
      SELECT qp.id, qp.category, qp.question, qp.question_elo,
             qp.image_url, qp.source_url,
             COALESCE(qp.translations, '{}'::jsonb) AS translations
      FROM question_pool qp
      WHERE (_slot.cat = 'LOGO_QUIZ' OR qp.used = false)
        AND qp.category = _slot.cat
        AND _slot.diff = ANY(COALESCE(qp.allowed_difficulties, ARRAY[qp.difficulty]))
        AND NOT (qp.id = ANY(_drawn_ids))
        AND (p_exclude_ids IS NULL OR cardinality(p_exclude_ids) = 0
             OR NOT (qp.id::text = ANY(p_exclude_ids)))
      ORDER BY random()
      LIMIT _slot.cnt
      FOR UPDATE SKIP LOCKED
    LOOP
      -- _drawn_ids doubles as the intra-board dedupe: replayable LOGO_QUIZ
      -- rows never flip `used`, so without it the same crest could satisfy
      -- two slots of one board (the legacy TS loop had this hole inside each
      -- parallel batch of 5).
      _drawn_ids := _drawn_ids || _q.id;
      IF _q.category NOT IN ('NEWS', 'LOGO_QUIZ') THEN
        _mark_ids := _mark_ids || _q.id;
      END IF;
      id           := _q.id;
      category     := _q.category::text;
      difficulty   := _slot.diff;
      question     := _q.question;
      translations := _q.translations;
      question_elo := _q.question_elo;
      image_url    := _q.image_url;
      source_url   := _q.source_url;
      RETURN NEXT;
    END LOOP;
  END LOOP;

  IF cardinality(_mark_ids) > 0 THEN
    UPDATE question_pool qp
    SET used          = true,
        used_at       = now(),
        times_shown   = times_shown + 1,
        last_shown_at = now()
    WHERE qp.id = ANY(_mark_ids);
  END IF;
END;
$function$;

-- Brand-new function ⇒ creation-time default EXECUTE for PUBLIC. Its only
-- caller is the backend's service_role client, so lock it down the same way
-- the revoke-era value-path RPCs are (20260704000000_points_ad_ssv.sql).
REVOKE EXECUTE ON FUNCTION public.draw_duel_board(jsonb, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.draw_duel_board(jsonb, text[])
  TO service_role;
