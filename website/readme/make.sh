#!/usr/bin/env bash
set -euo pipefail

for image in light/overview dark/overview places/04-paper; do
    if [[ ! -f "mobile/build/phone/$image.png" ]]; then
        echo "Missing $image.png. See website/readme/README.md for the phone captures." >&2
        exit 1
    fi
done

# The Blender derivation's physics library fails to compile against Metal on Darwin.
# Unpack Blender's signed arm64 release locally. No system installation is needed.
if [[ $(uname -sm) == "Darwin arm64" ]]; then
    dir=data/dev/renders/blender
    blender=$dir/Blender.app/Contents/MacOS/Blender
    if [[ ! -x $blender ]]; then
        mkdir -p "$dir"
        dmg=$(nix store prefetch-file --json \
            --expected-hash e3a3d7aac381fb4e4d05197f99cd8899484d7e8bc4497c134066e6733f372238 \
            https://download.blender.org/release/Blender4.5/blender-4.5.9-macos-arm64.dmg |
            bun -e 'console.log((await Bun.stdin.json()).storePath)')
        (cd "$dir" && nix shell nixpkgs#undmg -c undmg "$dmg")
    fi
    renderer=("$blender")
else
    renderer=(nix shell nixpkgs#blender -c blender)
fi
"${renderer[@]}" --background --factory-startup --python-exit-code 1 --python website/readme/scene.py --
