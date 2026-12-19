#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Only an expressly selected disposable local service may be used.
# Remove other libpq settings that could override the host or fixtures.
case "${PGHOST:-}" in 127.0.0.1|localhost|::1) ;; *) echo "Set PGHOST ke PostgreSQL fixture lokal" >&2; exit 2 ;; esac
[[ -n "${PGPORT:-}" && -n "${PGUSER:-}" ]] || { echo 'Set PGPORT dan PGUSER untuk fixture' >&2; exit 2; }
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGDATABASE PGAPPNAME
export NODE_PATH="$PWD/tests/fixtures/node_modules"
suffix="${BASHPID}_${RANDOM}"
databases=()
cleanup() {
  if [[ ${#databases[@]} -gt 0 ]]; then
    for db in "${databases[@]}"; do dropdb --no-password --if-exists "$db"; done
  fi
}
trap cleanup EXIT

run_sql() {
  local script="$1" db="x_${suffix}_${1//-/_}_test"
  createdb --no-password "$db"
  databases+=("$db")
  node "tests/$script.cjs" "$db"
}

for suite in orders-guard supabase-integration orders-concurrency site-concurrency media-cleanup record-concurrency; do
  run_sql "$suite"
done
node tests/commerce-v2.cjs
