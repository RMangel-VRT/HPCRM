#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
root="$PWD"
scratch="$(mktemp -d "$root/generated-artifacts/rfp-p1-db.XXXXXX")"
port=55478
local_env=(env -i "PATH=$PATH" "HOME=$HOME" "LANG=C.UTF-8" "USER=$(id -un)")
"${local_env[@]}" initdb -D "$scratch/data" -U postgres --auth=trust > "$scratch/init.log"
trap '"${local_env[@]}" pg_ctl -D "$scratch/data" -m immediate stop >/dev/null 2>&1 || true' EXIT
"${local_env[@]}" pg_ctl -D "$scratch/data" -l "$scratch/postgres.log" -o "-h 127.0.0.1 -p $port -k $scratch" -w start
psql_local=("${local_env[@]}" psql -X -w -h 127.0.0.1 -p "$port" -U postgres -v ON_ERROR_STOP=1)
"${psql_local[@]}" -d postgres -c 'CREATE DATABASE rfp_p1_test'
identity="$("${psql_local[@]}" -d rfp_p1_test -Atc "SELECT current_database() || '|' || host(inet_server_addr()) || '|' || inet_server_port() || '|' || coalesce(current_setting('neon.endpoint_id',true),'local')")"
if [[ "$identity" != "rfp_p1_test|127.0.0.1|$port|local" ]]; then
  echo "Refusing test writes: disposable database identity did not match" >&2
  exit 1
fi
"${psql_local[@]}" -d rfp_p1_test -c 'CREATE EXTENSION pg_trgm'
test_env=("${local_env[@]}" "DATABASE_URL=postgresql://postgres@127.0.0.1:$port/rfp_p1_test" "SESSION_SECRET=disposable-rfp-test-signing-only" "RFP_P1_DB_TEST=1")
"${test_env[@]}" pnpm --filter @workspace/db exec drizzle-kit export --sql --dialect postgresql --schema ./src/schema/index.ts > "$scratch/schema.sql"
# Some deployed equivalent UNIQUE constraints have distinct names. Keep both in
# this disposable replay, just as the repository declaration-parity check does.
"${test_env[@]}" pnpm --filter @workspace/scripts exec tsx -e \
  "import {readFileSync,writeFileSync} from 'node:fs'; import {preserveRepeatedUniqueConstraints} from './src/replay-declaration-sql'; const p=process.argv[1]; writeFileSync(p,preserveRepeatedUniqueConstraints(readFileSync(p,'utf8')));" "$scratch/schema.sql"
"${psql_local[@]}" -d rfp_p1_test --single-transaction -f "$scratch/schema.sql" > "$scratch/schema.log"
"${test_env[@]}" pnpm --filter @workspace/api-server exec vitest run src/routes/rfpDocuments.integration.test.ts src/lib/ticketDocumentUploads.test.ts src/lib/ticketPhotoUploads.test.ts 2>&1 | tee "$root/generated-artifacts/rfp-p1-request-tests.log"
