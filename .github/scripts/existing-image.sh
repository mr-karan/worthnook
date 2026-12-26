#!/usr/bin/env bash
set -euo pipefail

# Only an absent tag permits a new build. Never attest an image we didn't build.
ref="$IMAGE:${GITHUB_REF_NAME#v}"
if digest=$(docker buildx imagetools inspect "$ref" --format '{{.Manifest.Digest}}' 2>"$RUNNER_TEMP/inspect.err"); then
  gh attestation verify "oci://$IMAGE@$digest" --repo "$GITHUB_REPOSITORY" \
    --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/release.yml" \
    --source-ref "$GITHUB_REF" --source-digest "$GITHUB_SHA"
  echo "digest=$digest" >> "$GITHUB_OUTPUT"
elif ! grep -Fq "$ref: not found" "$RUNNER_TEMP/inspect.err"; then
  cat "$RUNNER_TEMP/inspect.err" >&2
  exit 1
fi
