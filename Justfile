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
    cd examples/bill-calendar && bun install --frozen-lockfile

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

# Wipe the dev ledger and seed 12 months of sample INR data. The login is printed by just dev.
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

# Typecheck and test the server and web client, and check the design rules and the site.
check:
    bun server/scripts/check-version.ts
    bun website/check.ts
    cd server && bun run typecheck && bun run test
    cd server/webapp && bun run typecheck && bun run plumber && bun run test
    just check-example

# Make the example app's types from this checkout and typecheck it. The server's tests run it.
check-example:
    cd server && bun scripts/openapi.ts > ../examples/bill-calendar/openapi.json
    cd examples/bill-calendar && bunx openapi-typescript openapi.json -o worthnook.d.ts && bunx tsc

# Typecheck every package without running tests.
typecheck:
    cd server && bun run typecheck
    cd server/webapp && bun run typecheck

# Run server tests; pass paths to run only those (just test-server src/routes/reports.test.ts).
test-server *paths:
    cd server && bun run test {{paths}}

# Compare models on made-up expenses and receipts, with the key in WORTHNOOK_MODEL_API_KEY. Add --misses to see what went wrong.
eval-ai *models:
    cd server && bun evals/run.ts {{models}}

# Run web client tests; pass paths to run only those.
test-web *paths:
    cd server/webapp && bun run test {{paths}}

# Build the web client for production.
build-web:
    cd server/webapp && bun run build

# Build the docs pages from website/docs into website/site/docs. Commit both.
docs:
    bun website/build-docs.ts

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

# Record the site in Chrome with OpenCode Browse. Optionally pass one media name.
capture-site name="": build-web
    cd server && bun ../website/capture/index.ts {{quote(name)}}

# Record the launch video's clips in Chrome with OpenCode Browse. Optionally pass one clip.
film-launch name="": build-web
    cd server && bun ../website/capture/launch.ts {{quote(name)}}

# Cut the launch video from the clips film-launch records. Optionally pass one scene.
launch-video scene="":
    nix shell nixpkgs#ffmpeg-headless nixpkgs#librsvg nixpkgs#python3Packages.fonttools nixpkgs#woff2 -c bun website/launch/make.ts data/dev/launch data/dev/launch.mp4 {{quote(scene)}}

# Render the README in Blender. See website/readme/README.md for the phone captures.
readme-pictures:
    bash website/readme/make.sh

# Frame the phone app's pictures for a store page. Record them with film-phone first.
store-pictures look="light":
    nix shell nixpkgs#ffmpeg-headless nixpkgs#librsvg nixpkgs#python3Packages.fonttools -c bun website/launch/store.ts mobile/build/phone/{{look}} data/dev/store/{{look}}

# ── Phone app ────────────────────────────────────────────────────────────────

# Build the phone app and install it on the phone that is plugged in. Pass the phone's name if there are several.
install-phone name="":
    cd mobile && bun tool/install.ts {{quote(name)}}

# Check the phone app's lints, format and unit tests.
check-mobile:
    cd mobile && flutter pub get && dart format --output=none --set-exit-if-changed lib test integration_test && flutter analyze && flutter test test

# Use the whole app on a booted iPhone simulator, against throwaway servers. Pass edit for the plan, spending and bills, or places for receipts, the map and reminders.
test-phone what="test":
    cd mobile && bun tool/phone.ts {{quote(what)}}

# Record the phone app's clips and pictures on a booted iPhone simulator.
film-phone look="light":
    cd mobile && bun tool/phone.ts film {{quote(look)}}
