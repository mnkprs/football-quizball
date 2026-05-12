-- Drop 16 duplicate logo-quiz teams that existed in both their domestic-league
-- bucket and the country-clubs bucket. Keeps the prefixed/official slug from
-- the domestic-league section (e.g. sl-benfica) and removes the bare slug from
-- the country-clubs section (e.g. benfica). 16 slugs x 2 difficulties = 32 rows.
-- footy-logos.json was synced in the same change.
DELETE FROM question_pool
WHERE category = 'LOGO_QUIZ'
  AND question->'meta'->>'slug' IN (
    'amorebieta','annecy','arouca','avai','benfica','casa-pia-ac','catanzaro',
    'famalicao','farense','hoffenheim','internacional','monza','nantes',
    'suditrol','toulouse','vizela'
  );
