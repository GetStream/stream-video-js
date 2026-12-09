#!/usr/bin/env bash
# CocoaPods counterpart of `DEVICE=<udid> ENTRY_FILE=index.spm.js scripts/ios-spm-build.sh Release`: builds
# the committed dogfood workspace in Release, bundling the smoke-test + QA entry point (index.spm.js), signed
# with automatic signing and the project's DEVELOPMENT_TEAM, then installs it on a connected device (no
# launch). Both modes then run identical JS (see SPM-QA.md).
# Runs `pod install`, which may rewrite unrelated Podfile.lock checksums: do not commit that churn.
# Prerequisites: `yarn install` and `yarn build:react-native:deps` at the repo root.
# Usage: scripts/ios-pods-device-build.sh <udid>   (udid from `xcrun devicectl list devices`)
#   DEVELOPMENT_TEAM=<team>  signing team (default: the project's)
set -euo pipefail

device_udid="${1:-}"
if [[ -z "$device_udid" ]]; then
  echo "usage: $0 <device udid>" >&2
  exit 1
fi

app_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
scheme=StreamReactNativeVideoSDKSample

if [[ ! -d "$app_dir/node_modules" ]]; then
  echo "error: run \`yarn install\` at the repo root first" >&2
  exit 1
fi

# CocoaPods needs a UTF-8 locale.
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8
# Read by the "Bundle React Native code and images" build phase (react-native-xcode.sh).
export ENTRY_FILE=index.spm.js

cd "$app_dir/ios"
pod install

team="${DEVELOPMENT_TEAM:-$(sed -n 's/^[[:space:]]*DEVELOPMENT_TEAM = \([A-Z0-9]\{10\}\);$/\1/p' "$scheme.xcodeproj/project.pbxproj" | head -1)}"
if [[ -z "$team" ]]; then
  echo "error: no DEVELOPMENT_TEAM in $scheme.xcodeproj; pass DEVELOPMENT_TEAM=<team>" >&2
  exit 1
fi

# The committed Release config signs manually with an App Store profile: switch both targets (app +
# Broadcast Extension) to automatic development signing for a device install.
xcodebuild \
  -workspace "$scheme.xcworkspace" \
  -scheme "$scheme" \
  -configuration Release \
  -destination "id=$device_udid" \
  -derivedDataPath build/pods-device \
  -allowProvisioningUpdates \
  CODE_SIGN_STYLE=Automatic \
  CODE_SIGN_IDENTITY="Apple Development" \
  PROVISIONING_PROFILE_SPECIFIER= \
  DEVELOPMENT_TEAM="$team" \
  build

app="build/pods-device/Build/Products/Release-iphoneos/$scheme.app"
echo "Installing $app on device $device_udid"
xcrun devicectl device install app --device "$device_udid" "$app"
