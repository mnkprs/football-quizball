#!/usr/bin/env bash
# CI guard for supabase/migrations/ hygiene. Checks:
#   1. Filenames follow <14-digit timestamp>_<slug>.sql
#   2. Timestamp prefixes are unique (two branches picking the same
#      timestamp merge cleanly but break ordered apply)
#   3. Every SECURITY DEFINER function declares SET search_path
#      (see 20260618000001_security_definer_search_path.sql). Migrations
#      at or before that cutoff were patched by it and are grandfathered.
set -euo pipefail

cd "$(dirname "$0")/.."
MIGRATIONS_DIR="supabase/migrations"
CUTOFF="20260618000001"
failed=0

for f in "$MIGRATIONS_DIR"/*.sql; do
  base=$(basename "$f")
  if [[ ! "$base" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then
    echo "FAIL: $base does not match <14-digit timestamp>_<snake_case_slug>.sql"
    failed=1
  fi
done

dupes=$(ls "$MIGRATIONS_DIR" | grep -E '^[0-9]{14}' | cut -c1-14 | sort | uniq -d)
if [[ -n "$dupes" ]]; then
  echo "FAIL: duplicate migration timestamps:"
  echo "$dupes"
  failed=1
fi

for f in "$MIGRATIONS_DIR"/*.sql; do
  base=$(basename "$f")
  ts="${base:0:14}"
  [[ "$ts" > "$CUTOFF" ]] || continue
  # Strip `--` comments so prose mentioning SECURITY DEFINER doesn't count.
  code=$(sed 's/--.*//' "$f")
  definer_count=$(grep -cio 'SECURITY DEFINER' <<<"$code" || true)
  [[ "$definer_count" -gt 0 ]] || continue
  search_path_count=$(grep -cio 'SET search_path' <<<"$code" || true)
  if [[ "$search_path_count" -lt "$definer_count" ]]; then
    echo "FAIL: $base has $definer_count SECURITY DEFINER function(s) but only $search_path_count 'SET search_path' declaration(s)."
    echo "      Every SECURITY DEFINER function must declare: SET search_path = public, pg_temp"
    failed=1
  fi
done

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
echo "OK: migration filenames, timestamp uniqueness, and SECURITY DEFINER search_path all pass."
