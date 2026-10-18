#!/usr/bin/env bash
# Retake the web docs screenshots from the seeded dev stack (see website/SHOTS.md).
# Needs `just dev-seed`, a running `just dev` and a logged-in agent-browser session.
set -euo pipefail

OUT="$(cd "$(dirname "$0")/.." && pwd)/public/docs/assets"
BASE="${SHOTS_BASE:-http://localhost:5173}"
TMP="$(mktemp -d)"
W=1024
X=225
CW=785

# shot <name> <path> <y> <h> [x] [w]: viewport 1024 CSS px at 2x, cropped to a CSS-px box.
shot() {
  local name=$1 path=$2 y=$3 h=$4 x=${5:-$X} w=${6:-$CW}
  agent-browser set viewport "$W" $((y + h + 40)) 2 >/dev/null
  for theme in light dark; do
    agent-browser set media "$theme" >/dev/null
    agent-browser open "$BASE$path" >/dev/null
    agent-browser wait 1800 >/dev/null
    [[ -n "${PRE:-}" ]] && eval "$PRE"
    agent-browser screenshot "$TMP/$theme.png" >/dev/null
    local suffix=""
    [[ $theme == dark ]] && suffix="-dark"
    cwebp -quiet -lossless -z 9 -crop $((x * 2)) $((y * 2)) $((w * 2)) $((h * 2)) \
      "$TMP/$theme.png" -o "$OUT/$name$suffix.webp"
  done
}

"$@"
