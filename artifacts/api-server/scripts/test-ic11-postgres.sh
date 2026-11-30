#!/usr/bin/env bash
# Disposable socket-only PostgreSQL. Never inherits managed database credentials.
set -euo pipefail
cd "$(dirname "$0")/../../.."
scratch=$(mktemp -d /tmp/ic11-postgres.XXXXXX)
port=57497
role=ic11_test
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
  "select concat_ws('|',current_database(),current_user,inet_server_addr() is null,current_setting('port'),current_setting('unix_socket_directories'))")
[[ "$identity" == "postgres|$role|t|$port|$scratch" ]] || { echo "Disposable PostgreSQL identity check failed"; exit 1; }
"${psql_cmd[@]}" -d postgres -c 'CREATE DATABASE ic11_test' >/dev/null
"${psql_cmd[@]}" -d ic11_test -c 'CREATE EXTENSION pg_trgm' >/dev/null
"${pg_env[@]}" pnpm --filter @workspace/db exec drizzle-kit export --sql --dialect postgresql \
  --schema ./src/schema/index.ts > "$scratch/declarations.sql"
pnpm --filter @workspace/scripts exec tsx -e \
  "import {readFileSync,writeFileSync} from 'node:fs'; import {preserveRepeatedUniqueConstraints} from './src/replay-declaration-sql.ts'; writeFileSync('$scratch/replay.sql',preserveRepeatedUniqueConstraints(readFileSync('$scratch/declarations.sql','utf8')))" >/dev/null
"${psql_cmd[@]}" -d ic11_test --single-transaction -f "$scratch/replay.sql" >/dev/null
# Real pre-slice upgrade, then rerun guards. Only the verified empty private DB.
"${psql_cmd[@]}" -d ic11_test -c 'DROP TABLE statement_items,statements; ALTER TABLE customers DROP COLUMN send_monthly_statement; ALTER TABLE customers DROP CONSTRAINT customers_company_id_id_key; ALTER TABLE invoices DROP CONSTRAINT invoices_company_id_id_key' >/dev/null
for attempt in 1 2; do
  "${psql_cmd[@]}" -d ic11_test --single-transaction -f .migration-backup/migrations/0107_statements.sql >/dev/null
done
cd artifacts/api-server
"${pg_env[@]}" "DATABASE_URL=postgresql://$role@localhost:$port/ic11_test?host=$scratch" \
  PRIVATE_OBJECT_DIR=/ic11-fixture/private ./node_modules/.bin/vitest run --maxWorkers=1 "$@"
