-- ── IAP claim integrity: one store transaction = one owning profile ─────────
-- Adversarial-sweep fix (PR #374 finding 1). validate-receipt's cross-user
-- check (J4) reads the current owner BEFORE the user-scoped debounce lock, so
-- two accounts presenting the same receipt could both observe "no owner" and
-- both be granted Pro (TOCTOU). This index makes the database the arbiter:
-- the second profile UPDATE claiming the same store transaction fails with
-- unique_violation (23505), which the backend maps to
-- TRANSACTION_ALREADY_CLAIMED.
--
-- Single-column (not (platform, txn)): Apple originalTransactionIDs and
-- Google purchaseTokens are format-disjoint, and findUserByTransactionId
-- already looks up by transaction id alone. A composite index would also
-- weaken the guard wherever iap_platform is NULL (NULLs never collide in
-- unique indexes).
--
-- Aborts loudly if duplicate claims already exist — resolve ownership
-- manually first (keep the earliest claimant, NULL the others).

DO $$
DECLARE
  v_dupes TEXT;
BEGIN
  SELECT string_agg(iap_original_transaction_id || ' × ' || cnt, ', ')
    INTO v_dupes
  FROM (
    SELECT iap_original_transaction_id, COUNT(*) AS cnt
    FROM profiles
    WHERE iap_original_transaction_id IS NOT NULL
    GROUP BY iap_original_transaction_id
    HAVING COUNT(*) > 1
  ) d;
  IF v_dupes IS NOT NULL THEN
    RAISE EXCEPTION
      'iap_claim_unique: duplicate IAP claims exist, resolve ownership before applying: %',
      v_dupes;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_iap_original_transaction_id
  ON profiles (iap_original_transaction_id)
  WHERE iap_original_transaction_id IS NOT NULL;
