#!/usr/bin/env bash
set -euo pipefail

version=${GITHUB_REF_NAME#v}
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
notes="$RUNNER_TEMP/notes.md"
printf '%s\n' "$NOTES" > "$notes"
sed -e "s/{{version}}/$version/g" -e "s/{{digest}}/$DIGEST/g" .github/release-notes.md >> "$notes"

# A release download has no local Dockerfile. Keep the exact tag and remove the build fallback.
compose="$RUNNER_TEMP/docker-compose.yml"
sed '/^    build:/,/^      dockerfile:/d' docker-compose.yml > "$compose"
docker compose -f "$compose" config --quiet

# Compare every published stable release, including pages after the first.
published=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" \
  --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')
highest=$(printf '%s\n' "$published" "$GITHUB_REF_NAME" | grep -Ex 'v[0-9]+\.[0-9]+\.[0-9]+' | sort -V | tail -1)
latest=false
if [[ "$highest" == "$GITHUB_REF_NAME" ]]; then latest=true; fi

if gh release view "$GITHUB_REF_NAME" >/dev/null 2>&1; then
  gh release upload "$GITHUB_REF_NAME" "$compose" --clobber
  gh release edit "$GITHUB_REF_NAME" --draft=false --notes-file "$notes" --latest="$latest"
else
  gh release create "$GITHUB_REF_NAME" "$compose" --verify-tag --title "$GITHUB_REF_NAME" --notes-file "$notes" --latest="$latest"
fi
echo "latest=$latest" >> "$GITHUB_OUTPUT"
