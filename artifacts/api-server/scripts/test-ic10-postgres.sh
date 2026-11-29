#!/usr/bin/env bash
# Private local PostgreSQL only. No inherited managed DB credentials reach tests.
set -euo pipefail
cd "$(dirname "$0")/../../.."
root=$PWD
scratch=$(mktemp -d /tmp/ic10-postgres.XXXXXX)
port=57496
role=ic10_test
pg_env=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8)
psql_cmd=("${pg_env[@]}" psql -X -v ON_ERROR_STOP=1 -h "$scratch" -p "$port" -U "$role" -w)
cleanup() {
  if [[ -f "$scratch/cluster/postmaster.pid" ]]; then
    "${pg_env[@]}" pg_ctl -D "$scratch/cluster" -m fast -w stop >/dev/null
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
"${pg_env[@]}" initdb --auth=trust --username="$role" -D "$scratch/cluster" >/dev/null
"${pg_env[@]}" pg_ctl -D "$scratch/cluster" -l "$scratch/postgres.log" \
  -o "-c listen_addresses='' -c unix_socket_directories='$scratch' -p $port" -w start >/dev/null
identity=$("${psql_cmd[@]}" -d postgres -Atc \
  "select concat_ws('|', current_database(), current_user, inet_server_addr() is null, current_setting('port'), current_setting('unix_socket_directories'))")
[[ "$identity" == "postgres|$role|t|$port|$scratch" ]] || { echo "Disposable PostgreSQL identity check failed"; exit 1; }
"${psql_cmd[@]}" -d postgres -c 'CREATE DATABASE ic10_test' >/dev/null
"${psql_cmd[@]}" -d ic10_test -c 'CREATE EXTENSION pg_trgm' >/dev/null
"${pg_env[@]}" pnpm --filter @workspace/db exec drizzle-kit export --sql --dialect postgresql \
  --schema ./src/schema/index.ts > "$scratch/declarations.sql"
# Retain separately named duplicate UNIQUE keys required by some composite FKs.
pnpm --filter @workspace/scripts exec tsx -e \
  "import {readFileSync,writeFileSync} from 'node:fs'; import {preserveRepeatedUniqueConstraints} from './src/replay-declaration-sql.ts'; writeFileSync('$scratch/replay.sql',preserveRepeatedUniqueConstraints(readFileSync('$scratch/declarations.sql','utf8')))" >/dev/null
"${psql_cmd[@]}" -d ic10_test --single-transaction -f "$scratch/replay.sql" >/dev/null
# Rehearse upgrading an actual pre-IC10 invoices table, not merely replaying
# against a column already present in the current declaration export.
"${psql_cmd[@]}" -d ic10_test -c 'ALTER TABLE invoices DROP COLUMN supplements_invoice_id CASCADE' >/dev/null
"${psql_cmd[@]}" -d ic10_test -f .migration-backup/migrations/0106_invoice_supplements.sql >/dev/null
cd artifacts/api-server
"${pg_env[@]}" "DATABASE_URL=postgresql://$role@localhost:$port/ic10_test?host=$scratch" \
  PRIVATE_OBJECT_DIR=/ic10-fixture/private ./node_modules/.bin/vitest run --maxWorkers=1 "$@"
