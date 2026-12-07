#!/usr/bin/env bash
# Builds the dogfood app with Swift Package Manager instead of CocoaPods (iOS Simulator, no signing).
# Works on a throwaway copy, sample-apps/react-native/dogfood-spm/ (gitignored, excluded from the Yarn
# workspaces), so the committed CocoaPods project stays untouched. The copy is a sibling of dogfood so the
# workspace-relative paths (`../../..`) used by Metro and the autolinked `workspace:` packages still resolve.
# Native deps that ship no Package.swift are dropped from iOS autolinking (STREAM_VIDEO_SPM_ONLY=1, see
# react-native.config.js); the app code guards their imports.
# Prerequisites: `yarn install` and `yarn build:react-native:deps` at the repo root.
# Usage: scripts/ios-spm-build.sh <Debug|Release>
#   ENTRY_FILE=index.spm.js  bundle the SPM smoke-test entry point (Release) instead of index.js
set -euo pipefail

configuration="${1:-}"
if [[ "$configuration" != "Debug" && "$configuration" != "Release" ]]; then
  echo "usage: $0 <Debug|Release>" >&2
  exit 1
fi

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dst="$(dirname "$src")/dogfood-spm"
scheme=StreamReactNativeVideoSDKSample

if [[ ! -d "$src/node_modules" ]]; then
  echo "error: run \`yarn install\` at the repo root first" >&2
  exit 1
fi

# Read by react-native.config.js: drop non-SPM native deps from iOS autolinking, skip `pod install`.
export STREAM_VIDEO_SPM_ONLY=1
# CocoaPods (`pod deintegrate`) needs a UTF-8 locale.
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8

echo "Copying dogfood to $dst"
rm -rf "$dst"
mkdir -p "$dst"
rsync -a \
  --exclude '/node_modules' \
  --exclude '/ios/Pods' \
  --exclude '/ios/build' \
  --exclude '/android/build' \
  --exclude '/android/app/build' \
  --exclude '/android/.gradle' \
  "$src/" "$dst/"
# APFS clone: fast and takes no extra space.
cp -cR "$src/node_modules" "$dst/node_modules"

cd "$dst/ios"
npx react-native spm add --deintegrate --yes

if [[ ! -f "$scheme.xcodeproj/.spm-injected.json" ]]; then
  echo "error: \`react-native spm add\` did not inject Swift packages into $scheme.xcodeproj" >&2
  exit 1
fi

# ENTRY_FILE is read by the "Bundle React Native code and images" build phase (Release).
xcodebuild \
  -project "$scheme.xcodeproj" \
  -scheme "$scheme" \
  -configuration "$configuration" \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build/spm \
  CODE_SIGNING_ALLOWED=NO \
  build
