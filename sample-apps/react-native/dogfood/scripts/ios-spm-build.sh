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
#   SMOKE=1                  after the build, install + launch the app on an iOS Simulator and wait up to
#                            SMOKE_TIMEOUT seconds (default 90) for STREAM_SPM_SMOKE_OK; exits non-zero on
#                            STREAM_SPM_SMOKE_FAIL or timeout. Use with ENTRY_FILE=index.spm.js and Release.
#   SMOKE_DEVICE=<udid>      simulator to use (default: a booted iPhone, else the first available iPhone)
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

if [[ "${SMOKE:-}" != "1" ]]; then
  exit 0
fi

# ---- Runtime smoke test (index.spm.js logs STREAM_SPM_SMOKE_OK / STREAM_SPM_SMOKE_FAIL <reason>) ----
app="build/spm/Build/Products/$configuration-iphonesimulator/$scheme.app"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"
timeout="${SMOKE_TIMEOUT:-90}"

device="${SMOKE_DEVICE:-}"
if [[ -z "$device" ]]; then
  # Prefer an already booted iPhone, else the first available one (any iOS runtime).
  device="$(xcrun simctl list devices booted available | sed -n 's/.*iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p' | head -1)"
fi
if [[ -z "$device" ]]; then
  device="$(xcrun simctl list devices available | sed -n 's/.*iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p' | head -1)"
fi
if [[ -z "$device" ]]; then
  echo "error: no available iPhone simulator" >&2
  exit 1
fi

log_file="$(mktemp -t stream-spm-smoke)"
log_pid=""
was_booted="$(xcrun simctl list devices booted | grep -c "$device" || true)"
cleanup() {
  [[ -n "$log_pid" ]] && kill "$log_pid" 2>/dev/null || true
  xcrun simctl terminate "$device" "$bundle_id" >/dev/null 2>&1 || true
  [[ "$was_booted" == "0" ]] && xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Smoke test on simulator $device ($bundle_id)"
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl uninstall "$device" "$bundle_id" >/dev/null 2>&1 || true
xcrun simctl install "$device" "$app"

# Stream the app's logs (JS console.log arrives as `[javascript]` lines) before launching.
xcrun simctl spawn "$device" log stream --level debug \
  --predicate "process == \"$scheme\" AND eventMessage CONTAINS \"STREAM_SPM_SMOKE\"" >"$log_file" 2>&1 &
log_pid=$!
sleep 2
xcrun simctl launch "$device" "$bundle_id" >/dev/null

# `STREAM_SPM_SMOKE_OK` must be matched as a whole word: per-module lines are `STREAM_SPM_SMOKE <name> -> ...`.
deadline=$((SECONDS + timeout))
while (( SECONDS < deadline )); do
  if grep -qE 'STREAM_SPM_SMOKE_FAIL' "$log_file"; then
    grep -E 'STREAM_SPM_SMOKE' "$log_file" >&2
    echo "error: smoke test failed" >&2
    exit 1
  fi
  if grep -qE 'STREAM_SPM_SMOKE_OK' "$log_file"; then
    grep -E 'STREAM_SPM_SMOKE' "$log_file"
    echo "STREAM_SPM_SMOKE_OK"
    exit 0
  fi
  sleep 1
done
grep -E 'STREAM_SPM_SMOKE' "$log_file" >&2 || true
echo "error: smoke test timed out after ${timeout}s (no STREAM_SPM_SMOKE_OK/FAIL)" >&2
exit 1
