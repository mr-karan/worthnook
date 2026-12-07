set shell := ["bash", "-eu", "-o", "pipefail", "-c"]

root := justfile_directory()

# The local dev environment: a seeded, throwaway ledger under data/dev/
# (gitignored). Nothing here reads or writes a database you keep.
dev_dir := root / "data" / "dev"
dev_db := dev_dir / "worthnook.db"
api_port := env("WORTHNOOK_DEV_API_PORT", "8787")
web_port := env("WORTHNOOK_DEV_WEB_PORT", "5173")
dev_env := "WORTHNOOK_DATA_DIR='" + dev_dir + "' WORTHNOOK_DB_PATH='" + dev_db + "' WORTHNOOK_PORT=" + api_port + " WORTHNOOK_HOST=127.0.0.1 WORTHNOOK_REQUIRE_AUTH=true WORTHNOOK_TIMEZONE=Asia/Kolkata WORTHNOOK_DEFAULT_CURRENCY=INR WORTHNOOK_BACKUP_INTERVAL_HOURS=0"

# List recipes.
default:
    @just --list

# ── Setup ────────────────────────────────────────────────────────────────────

# Install every package's dependencies from its lockfile.
setup:
    cd server && bun install --frozen-lockfile
    cd server/webapp && bun install --frozen-lockfile

# ── Dev environment ──────────────────────────────────────────────────────────

# Run the API and the web client against the dev ledger (seeds it on first run).
dev: _dev-db
    #!/usr/bin/env bash
    set -euo pipefail
    trap 'kill 0' EXIT
    echo "API  http://127.0.0.1:{{api_port}}   web  http://localhost:{{web_port}}/app/   ledger {{dev_db}}"
    (cd server && {{dev_env}} bun scripts/dev-login.ts)
    (cd server && {{dev_env}} bun run dev) &
    (cd server/webapp && WORTHNOOK_API_URL=http://127.0.0.1:{{api_port}} bunx vite --port {{web_port}} --strictPort) &
    wait

# Wipe the dev ledger and seed 12 months of realistic single-user INR data (dev / devpassword).
dev-seed:
    mkdir -p "{{dev_dir}}"
    cd server && {{dev_env}} bun run db:seed -- --force --dev-passwords

# Run only the API against the dev ledger.
server-dev: _dev-db
    cd server && {{dev_env}} bun run dev

# Run only the web client, proxying to the dev API.
web-dev:
    cd server/webapp && WORTHNOOK_API_URL=http://127.0.0.1:{{api_port}} bunx vite --port {{web_port}} --strictPort

[private]
_dev-db:
    #!/usr/bin/env bash
    set -euo pipefail
    if [[ ! -f "{{dev_db}}" ]]; then just --justfile {{quote(justfile())}} --set dev_dir {{quote(dev_dir)}} --set dev_db {{quote(dev_db)}} dev-seed; fi

# ── Checks ───────────────────────────────────────────────────────────────────

# Typecheck and test the server, web client, and design tokens.
check:
    cd server && bun run typecheck && bun run test
    cd server/webapp && bun run typecheck && bun run test
    bun test ./tools/export-design-tokens.test.ts
    bun tools/export-design-tokens.ts --check

# Typecheck every package without running tests.
typecheck:
    cd server && bun run typecheck
    cd server/webapp && bun run typecheck

# Run server tests; pass paths to run only those (just test-server src/routes/reports.test.ts).
test-server *paths:
    cd server && bun run test {{paths}}

# Run web client tests; pass paths to run only those.
test-web *paths:
    cd server/webapp && bun run test {{paths}}

# Build the web client for production.
build-web:
    cd server/webapp && bun run build

# Build and push the linux/amd64 production image for HEAD from the Mac.
image-publish:
    #!/usr/bin/env bash
    set -euo pipefail
    [[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash first: the image must match a commit." >&2; exit 1; }
    sha="$(git rev-parse HEAD)"
    image="git.mrkaran.dev/mr-karan/worthnook"
    docker buildx build --platform linux/amd64 -f server/Dockerfile \
        --build-arg WORTHNOOK_BUILD_REVISION="$sha" \
        -t "$image:sha-${sha:0:12}" -t "$image:latest" --push .
    tag="$image:sha-${sha:0:12}"
    docker pull --platform linux/amd64 "$tag"
    label="$(docker image inspect "$tag" --format '{{{{ index .Config.Labels "org.opencontainers.image.revision" }}')"
    platform="$(docker image inspect "$tag" --format '{{{{.Os}}/{{{{.Architecture}}')"
    [[ "$label" == "$sha" && "$platform" == linux/amd64 ]] || { echo "Pushed image revision or platform mismatch" >&2; exit 1; }
    digest="$(docker image inspect "$tag" --format '{{{{range .RepoDigests}}{{{{println .}}{{{{end}}' | awk -v prefix="$image@sha256:" 'index($0, prefix) == 1 { print }')"
    [[ "$digest" == "$image@"* && "${digest#"$image@"}" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Tags already pushed; expected one resolved repository digest" >&2; exit 1; }
    image_id="$(docker image inspect "$tag" --format '{{{{.Id}}')"
    [[ "$(docker image inspect "$digest" --format '{{{{.Id}}')" == "$image_id" ]] || { echo "Tags already pushed; digest image ID mismatch" >&2; exit 1; }
    echo "Published revision=$sha platform=$platform digest=$digest image_id=$image_id"

# Build and push the public amd64 and arm64 image for HEAD, tagged with the version and latest.
image-release image="ghcr.io/mr-karan/worthnook":
    #!/usr/bin/env bash
    set -euo pipefail
    [[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash first: the image must match a commit." >&2; exit 1; }
    sha="$(git rev-parse HEAD)"
    version="$(bun -p 'require("./server/package.json").version')"
    docker buildx build --platform linux/amd64,linux/arm64 -f server/Dockerfile \
        --build-arg WORTHNOOK_BUILD_REVISION="$sha" \
        -t "{{image}}:$version" -t "{{image}}:latest" --push .
    docker buildx imagetools inspect "{{image}}:$version"

# ── Database ─────────────────────────────────────────────────────────────────

# Generate a migration after editing server/src/db/schema.ts.
db-generate:
    cd server && bun run db:generate

# Apply pending migrations to the configured database.
db-migrate:
    cd server && bun run db:migrate

# Back up the configured database into a new generation under DIR.
db-backup dir:
    cd server && bun run db:backup -- --output-dir "{{dir}}"

# Restore a backup generation to a new database file (refuses to overwrite).
db-restore from to:
    cd server && bun run db:restore -- --from "{{from}}" --to "{{to}}"

# Apply pending migrations to the dev ledger.
dev-migrate:
    cd server && {{dev_env}} bun run db:migrate

# ── iPhone ───────────────────────────────────────────────────────────────────

# Regenerate iPhone palette from the web token source.
ios-tokens:
    bun tools/export-design-tokens.ts

# Refresh typed iPhone API fixtures from an isolated seeded server.
ios-fixtures:
    bun ios/scripts/generate-fixtures.mjs

# Build the iPhone app and its extensions for any installed iOS simulator.
ios-build:
    xcodebuild -project ios/Worthnook.xcodeproj -scheme Worthnook -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/worthnook-dd CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= build
    ios/scripts/sign-simulator.sh /tmp/worthnook-dd

# Test the shared kit.
ios-test:
    cd ios/WorthnookKit && swift test

# Run the live server integration test for WorthnookKit.
ios-integration:
    ios/scripts/run-session-integration.sh
