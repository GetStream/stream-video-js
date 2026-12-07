#!/usr/bin/env bash
# Spike: builds the ringing-tutorial Expo app with Swift Package Manager (iOS Simulator, no signing).
# Works on a throwaway copy, sample-apps/react-native/ringing-tutorial-spm/ (gitignored, excluded from the
# Yarn workspaces); the committed app stays untouched. The copy is a sibling so the workspace-relative
# symlinks in node_modules and the Metro config (`../../..`) still resolve.
# The copy enables `expo.experiments.swiftPackageManager`, `expo prebuild` then runs `react-native spm add`.
# Native deps that ship no Package.swift are dropped from iOS autolinking: non-Expo libs through
# STREAM_VIDEO_SPM_ONLY=1 (see react-native.config.js), Expo modules through `expo.autolinking.exclude`
# (EXPO_SPM_EXCLUDE, comma separated, defaults to the list below).
# Prerequisites: `yarn install` and `yarn build:react-native:deps` at the repo root, `pod` on PATH.
# Usage: scripts/ios-spm-build.sh <Debug|Release>
set -euo pipefail

configuration="${1:-}"
if [[ "$configuration" != "Debug" && "$configuration" != "Release" ]]; then
  echo "usage: $0 <Debug|Release>" >&2
  exit 1
fi

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dst="$(dirname "$src")/ringing-tutorial-spm"
scheme=ringingtutorial

if [[ ! -d "$src/node_modules" ]]; then
  echo "error: run \`yarn install\` at the repo root first" >&2
  exit 1
fi
command -v pod >/dev/null || { echo "error: \`pod\` must be on PATH (Expo prebuild needs it)" >&2; exit 1; }

# Expo modules without a prebuilt artifact / Package.swift that the app does not need.
export EXPO_SPM_EXCLUDE="${EXPO_SPM_EXCLUDE-expo-dev-client,expo-dev-launcher,expo-dev-menu,expo-dev-menu-interface,expo-json-utils,expo-modules-jsi,expo-updates-interface}"
# Read by react-native.config.js: drop non-SPM native deps from iOS autolinking.
export STREAM_VIDEO_SPM_ONLY=1
# CocoaPods (`pod deintegrate`) needs a UTF-8 locale.
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8

echo "Copying ringing-tutorial to $dst"
rm -rf "$dst"
mkdir -p "$dst"
rsync -a \
  --exclude '/node_modules' \
  --exclude '/ios' \
  --exclude '/android' \
  --exclude '/.expo' \
  "$src/" "$dst/"
# APFS clone: fast and takes no extra space.
cp -cR "$src/node_modules" "$dst/node_modules"

cd "$dst"
node - <<'JS'
const fs = require('fs');
const app = JSON.parse(fs.readFileSync('app.json', 'utf8'));
app.expo.experiments = { ...app.expo.experiments, swiftPackageManager: true };
fs.writeFileSync('app.json', JSON.stringify(app, null, 2));
const exclude = (process.env.EXPO_SPM_EXCLUDE || '').split(',').filter(Boolean);
if (exclude.length) {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  pkg.expo = { ...pkg.expo, autolinking: { ...pkg.expo?.autolinking, exclude } };
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
}
JS

npx expo prebuild --platform ios --clean

cd ios
if [[ ! -f "$scheme.xcodeproj/.spm-injected.json" ]]; then
  echo "error: Expo prebuild did not inject Swift packages into $scheme.xcodeproj" >&2
  exit 1
fi

xcodebuild \
  -project "$scheme.xcodeproj" \
  -scheme "$scheme" \
  -configuration "$configuration" \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build/spm \
  CODE_SIGNING_ALLOWED=NO \
  build
