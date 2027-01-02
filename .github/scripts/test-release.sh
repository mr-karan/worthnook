#!/usr/bin/env bash
# Exercise the release scripts without publishing to GitHub or GHCR.
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export RUNNER_TEMP="$tmp" GITHUB_OUTPUT="$tmp/out" GITHUB_REPOSITORY=worthnook/worthnook
export GITHUB_SHA=abc123 IMAGE=ghcr.io/worthnook/worthnook
export DIGEST="sha256:$(printf '%064d' 1)"
export GITHUB_REF_NAME=v0.3.9 GITHUB_REF=refs/tags/v0.3.9
export NOTES='### Fixed
- A change with "quotes" and $variables.'

gh() {
  case "$1 $2" in
    'attestation verify') [[ "$3" == "oci://$IMAGE@$DIGEST" && "$*" == *"--source-digest $GITHUB_SHA"* && "$SIGNED" == yes ]] ;;
    'api --paginate') jq -r "$5" "$RUNNER_TEMP/releases.json" ;;
    'release view') [[ "$EXISTS" == yes ]] ;;
    'release upload'|'release create'|'release edit') echo "$*" >> "$RUNNER_TEMP/calls" ;;
    *) exit 1 ;;
  esac
}
docker() {
  if [[ "$1" == compose ]]; then command docker "$@"; return; fi
  case "$INSPECT" in
    missing) echo "ERROR: $IMAGE:0.3.9: not found" >&2; return 1 ;;
    denied) echo 'permission denied' >&2; return 1 ;;
    found) echo "$DIGEST" ;;
    *) exit 1 ;;
  esac
}
export -f gh docker

INSPECT=missing bash .github/scripts/existing-image.sh
[[ ! -s "$GITHUB_OUTPUT" ]]
if INSPECT=denied bash .github/scripts/existing-image.sh 2>/dev/null; then exit 1; fi
if INSPECT=found SIGNED=no bash .github/scripts/existing-image.sh; then exit 1; fi
INSPECT=found SIGNED=yes bash .github/scripts/existing-image.sh
grep -qx "digest=$DIGEST" "$GITHUB_OUTPUT"

cat > "$tmp/releases.json" <<'JSON'
[{"tag_name":"v0.3.8","draft":false,"prerelease":false},
 {"tag_name":"v1.0.0","draft":true,"prerelease":false},
 {"tag_name":"v2.0.0","draft":false,"prerelease":true}]
JSON
EXISTS=no bash .github/scripts/release.sh
grep -qx 'latest=true' "$GITHUB_OUTPUT"
grep -q '^release create v0.3.9 .* --latest=true$' "$tmp/calls"
[[ $(head -n 2 "$tmp/notes.md") == "$NOTES" ]]
grep -Fq "$IMAGE:0.3.9@$DIGEST" "$tmp/notes.md"
grep -Fq 'docker compose up -d --wait worthnook' "$tmp/notes.md"
docker compose -f "$tmp/docker-compose.yml" config --format json |
  jq -e --arg image "$(docker compose config --images)" '.services.worthnook | .image == $image and (has("build") | not)' >/dev/null

# A later page can contain the highest version. A rerun still refreshes the attachment.
echo '[{"tag_name":"v0.3.10","draft":false,"prerelease":false}]' >> "$tmp/releases.json"
EXISTS=yes bash .github/scripts/release.sh
grep -qx 'latest=false' "$GITHUB_OUTPUT"
grep -q '^release upload v0.3.9 .* --clobber$' "$tmp/calls"
grep -q '^release edit v0.3.9 .* --latest=false$' "$tmp/calls"

# A failed release lookup must not be mistaken for an empty release history.
mv "$tmp/releases.json" "$tmp/unavailable.json"
if EXISTS=no bash .github/scripts/release.sh 2>/dev/null; then exit 1; fi
