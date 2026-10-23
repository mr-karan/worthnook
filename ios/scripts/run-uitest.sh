#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
port="${WORTHNOOK_TEST_PORT:-18999}"
url="http://127.0.0.1:$port"
simulator_name="${WORTHNOOK_TEST_SIMULATOR:-WorthnookShell}"
# The seed's dev login is allowed only on a throwaway ledger in the system temp directory.
workdir="$(mktemp -d)"
database="$workdir/ledger.db"
derived="${WORTHNOOK_TEST_DERIVED:-/tmp/worthnook-dd-shell}"
result="${WORTHNOOK_TEST_RESULT:-/tmp/worthnook-uitest-$$.xcresult}"
server_pid=""
model_pid=""
cleanup() {
    for pid in "$server_pid" "$model_pid"; do
        if [[ -n "$pid" ]]; then
            kill "$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true
        fi
    done
    rm -rf "$workdir"
}
trap cleanup EXIT

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
    printf 'Port %s is already occupied. Stop that server before running ios-uitest.\n' "$port" >&2
    exit 1
fi
simulator="$(xcrun simctl list devices available -j | SIMULATOR_NAME="$simulator_name" bun -e 'let s="";process.stdin.on("data",v=>s+=v);process.stdin.on("end",()=>{const all=Object.values(JSON.parse(s).devices).flat();process.stdout.write(all.find(d=>d.name===process.env.SIMULATOR_NAME)?.udid??"")})')"
if [[ -z "$simulator" ]]; then
    # The newest installed iOS runtime: an Xcode update removes the old ones.
    runtime="$(xcrun simctl list runtimes available -j | bun -e 'let s="";process.stdin.on("data",v=>s+=v);process.stdin.on("end",()=>{const ios=JSON.parse(s).runtimes.filter(r=>r.platform==="iOS");process.stdout.write(ios.at(-1)?.identifier??"")})')"
    simulator="$(xcrun simctl create "$simulator_name" 'iPhone 17 Pro' "$runtime")"
fi
xcrun simctl boot "$simulator" 2>/dev/null || true
xcrun simctl bootstatus "$simulator" -b
# The photo tests share and pick the newest library image, so it must be the test receipt.
xcrun simctl addmedia "$simulator" "$root/ios/WorthnookUITests/Fixtures/receipt.png"

model_env=()
# Opt in for the statement import and docs tests; the stub model turns AI on for the whole run, so run other reading tests without it.
if [[ "${WORTHNOOK_TEST_STATEMENT_MODEL:-0}" == "1" ]]; then
    model_port=$((port + 1))
    bun "$root/ios/scripts/statement-model-stub.ts" --port "$model_port" &
    model_pid=$!
    model_env=(WORTHNOOK_MODEL_BASE_URL="http://127.0.0.1:$model_port/v1" WORTHNOOK_MODEL_API_KEY=stub WORTHNOOK_MODEL_ID=stub
        WORTHNOOK_TRANSCRIBE_BASE_URL="http://127.0.0.1:$model_port/v1" WORTHNOOK_TRANSCRIBE_API_KEY=stub)
fi

(cd "$root/server" && WORTHNOOK_DB_PATH="$database" bun run db:seed -- --dev-passwords)
(cd "$root/server" && exec env ${model_env[@]+"${model_env[@]}"} WORTHNOOK_DB_PATH="$database" WORTHNOOK_PORT="$port" WORTHNOOK_BACKUP_DIR="$workdir/backups" WORTHNOOK_REQUIRE_AUTH=1 bun src/index.ts) &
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
    exit 1
fi

cd "$root"
xcodebuild -project ios/Worthnook.xcodeproj -scheme Worthnook \
    -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "$derived" \
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= \
    -parallel-testing-enabled NO build-for-testing
ios/scripts/sign-simulator.sh "$derived"
TEST_RUNNER_WORTHNOOK_TEST_URL="$url" TEST_RUNNER_WORTHNOOK_TEST_ISOLATED=1 xcodebuild -project ios/Worthnook.xcodeproj -scheme Worthnook \
    -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "$derived" \
    -resultBundlePath "$result" CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= \
    -parallel-testing-enabled NO -collect-test-diagnostics never test-without-building "$@"
printf 'UI test result: %s\n' "$result"
