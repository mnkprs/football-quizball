-- Eleven multiple-choice questions (all generation_version 3.3.0) list the
-- correct answer again among their wrong_choices, so Solo showed the same
-- answer on two tiles and only two real distractors.
--
-- Each of those rows already carries a fourth, distinct wrong answer in
-- question->'fifty_fifty_hint' (the 50/50 lifeline decoy; the generator's
-- validator requires it to be one of wrong_choices). Swap the duplicate for it,
-- in place, keeping the order of the other choices.
--
-- Idempotent: a fixed row no longer matches. A row whose hint is missing, equals
-- the answer or is already a wrong choice is left alone rather than guessed at.

UPDATE public.question_pool q
SET question = jsonb_set(
  q.question,
  '{wrong_choices}',
  (
    SELECT jsonb_agg(
      CASE
        WHEN lower(btrim(t.w)) = lower(btrim(q.question->>'correct_answer'))
          THEN q.question->'fifty_fifty_hint'
        ELSE to_jsonb(t.w)
      END
      ORDER BY t.ord
    )
    FROM jsonb_array_elements_text(q.question->'wrong_choices') WITH ORDINALITY AS t(w, ord)
  )
)
WHERE jsonb_typeof(q.question->'wrong_choices') = 'array'
  AND jsonb_typeof(q.question->'fifty_fifty_hint') = 'string'
  AND btrim(q.question->>'fifty_fifty_hint') <> ''
  AND lower(btrim(q.question->>'fifty_fifty_hint')) <> lower(btrim(q.question->>'correct_answer'))
  -- exactly one wrong choice repeats the answer
  AND (
    SELECT count(*)
    FROM jsonb_array_elements_text(q.question->'wrong_choices') w
    WHERE lower(btrim(w)) = lower(btrim(q.question->>'correct_answer'))
  ) = 1
  -- and the hint is not one of the choices already
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(q.question->'wrong_choices') w
    WHERE lower(btrim(w)) = lower(btrim(q.question->>'fifty_fifty_hint'))
  );
