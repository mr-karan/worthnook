#!/bin/sh
set -eu

build="$1/Build"
products="$build/Products/Debug-iphonesimulator"
entitlements="$(dirname "$0")/simulator-appgroup.entitlements"

for target in WorthnookWidgets WorthnookShare; do
    codesign --force --sign - --entitlements "$entitlements" "$products/$target.appex"
    codesign --force --sign - --entitlements "$entitlements" "$products/Worthnook.app/PlugIns/$target.appex"
done
codesign --force --sign - --entitlements "$entitlements" "$products/Worthnook.app"
