#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
port="${WORTHNOOK_SESSION_TEST_PORT:-18997}"
url="http://127.0.0.1:$port"
workdir="$(mktemp -d)"
database="$workdir/ledger.db"
server_pid=""
cleanup() {
    if [[ -n "$server_pid" ]]; then
        kill "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    rm -rf "$workdir"
}
trap cleanup EXIT

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
    printf 'Port %s is already occupied.\n' "$port" >&2
    exit 1
fi
(cd "$root/server" && WORTHNOOK_DB_PATH="$database" bun run db:seed -- --dev-passwords) >"$workdir/seed.log" 2>&1
(cd "$root/server" && WORTHNOOK_DB_PATH="$database" WORTHNOOK_DATA_DIR="$workdir" WORTHNOOK_PORT="$port" \
    WORTHNOOK_REQUIRE_AUTH=1 WORTHNOOK_BACKUP_INTERVAL_HOURS=0 exec bun src/index.ts) >"$workdir/server.log" 2>&1 &
server_pid=$!
ready=0
for ((attempt=0; attempt<40; attempt++)); do
    if curl --silent --fail --max-time 1 "$url/api/v1/auth/status" >/dev/null; then
        ready=1
        break
    fi
    if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
    sleep 0.5
done
if [[ "$ready" -ne 1 ]]; then
    printf 'The seeded server did not become ready at %s.\n' "$url" >&2
    tail -n 20 "$workdir/server.log" >&2
    exit 1
fi

cd "$root/ios/WorthnookKit"
WORTHNOOK_SESSION_TEST_URL="$url" WORTHNOOK_SESSION_TEST_DB="$database" \
    swift test --filter SessionServerIntegrationTests "$@"
