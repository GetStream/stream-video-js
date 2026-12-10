#!/usr/bin/env bash
# Builds a throwaway SPM copy of dogfood (../dogfood-spm, gitignored) for the iOS Simulator. Needs
# `yarn install` + `yarn build:react-native:deps` at the repo root. See SPM-QA.md.
# Usage: scripts/ios-spm-build.sh <Debug|Release>
#   ENTRY_FILE=index.spm.js  bundle the smoke-test + QA entry (Release) instead of index.js
#   QA_AUTOJOIN=1            QA screen joins call `spm-qa` on launch (logs `STREAM_QA join ok`)
#   DEVICE=<udid>            signed build for that device (`xcrun devicectl list devices`) + install, no launch;
#                            DEVELOPMENT_TEAM=<team> overrides the project's team
#   SMOKE=1                  install + launch on a simulator, wait up to SMOKE_TIMEOUT s (default 90) for
#                            STREAM_SPM_SMOKE_OK (non-zero on FAIL/timeout, with diagnostics; with QA_AUTOJOIN
#                            also `join ok`). The simulator boots in the background while the app builds.
#   SMOKE_DEVICE=<udid>      simulator (default: booted iPhone, else first available)
set -euo pipefail

configuration="${1:-}"
if [[ "$configuration" != "Debug" && "$configuration" != "Release" ]]; then
  echo "usage: $0 <Debug|Release>" >&2
  exit 1
fi
device_udid="${DEVICE:-}"
if [[ -n "$device_udid" && "${SMOKE:-}" == "1" ]]; then
  echo "error: SMOKE=1 runs on a simulator; it cannot be combined with DEVICE" >&2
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

if [[ "${QA_AUTOJOIN:-}" == "1" ]]; then
  qa_config="$dst/spm-qa/qaConfig.ts"
  sed -i '' 's/^export const QA_AUTOJOIN = false;$/export const QA_AUTOJOIN = true;/' "$qa_config"
  if ! grep -qx 'export const QA_AUTOJOIN = true;' "$qa_config"; then
    echo "error: could not enable QA_AUTOJOIN in $qa_config" >&2
    exit 1
  fi
fi

cd "$dst/ios"
# Generate a Package.swift for the SPM_SCAFFOLDED deps of react-native.config.js (required by the SDK, ship
# none). Writes into the copy's node_modules only (APFS clone), never into the shared installs.
# After scaffolding, the command also runs the full SPM setup, which refuses the still CocoaPods-integrated
# project; `spm add --deintegrate` below cannot run first (it needs the manifests). Tolerate only that error.
if ! scaffold_log="$(npx react-native spm scaffold 2>&1)"; then
  echo "$scaffold_log"
  if ! grep -qF 'xcodeproj setup failed: CocoaPods-integrated project' <<<"$scaffold_log"; then
    echo "error: \`react-native spm scaffold\` failed" >&2
    exit 1
  fi
else
  echo "$scaffold_log"
fi
scaffold_marker='// AUTO-SCAFFOLDED by react-native spm scaffold'
for dep in @react-native-community/netinfo react-native-svg; do
  if ! grep -qF "$scaffold_marker" "$dst/node_modules/$dep/Package.swift" 2>/dev/null; then
    echo "error: \`react-native spm scaffold\` did not generate $dst/node_modules/$dep/Package.swift" >&2
    exit 1
  fi
done
repo_root="$(cd "$src/../../.." && pwd)"
if leaked="$(grep -rlF --include=Package.swift "$scaffold_marker" "$repo_root/node_modules" "$src/node_modules")"; then
  echo "error: scaffolded manifests leaked into shared node_modules:" >&2
  echo "$leaked" >&2
  exit 1
fi

# Small fixes to the scaffolded manifests (react-native 0.88.0 scaffolder):
# - it does not define RCT_NEW_ARCH_ENABLED (CocoaPods' install_modules_dependencies does), so the
#   libraries compile their old-architecture code: svg's Fabric views then crash the app at launch
#   (EXC_BAD_ACCESS in ComponentDescriptorRegistry::add) and netinfo is no TurboModule;
# - the RNSVG target (`path: "."`) compiles react-native-svg's .metal shaders as SPM resources, which needs
#   the optional Metal Toolchain ("cannot execute tool 'metal' due to missing Metal Toolchain"). CocoaPods
#   never compiles them (its podspec bundles the prebuilt *.metallib), so exclude them;
# - new-arch headers the podspecs expose through CocoaPods-only paths: netinfo's flat
#   `#import "RNCNetInfoSpec.h"` (codegen header, at <RNCNetInfoSpec/RNCNetInfoSpec.h> under SPM; a shim
#   next to the importing file wins quoted-include lookup) and svg's `<rnsvg/...>` (podspec `header_dir`).
for dep in @react-native-community/netinfo react-native-svg; do
  manifest="$dst/node_modules/$dep/Package.swift"
  sed -i '' -E 's/(c|cxx)Settings: \[/&.define("RCT_NEW_ARCH_ENABLED", to: "1"), /' "$manifest"
  for settings in cSettings cxxSettings; do
    if ! grep -qE "$settings: \\[.*define\\(\"RCT_NEW_ARCH_ENABLED\"" "$manifest"; then
      echo "error: could not define RCT_NEW_ARCH_ENABLED in $settings of $manifest" >&2
      exit 1
    fi
  done
done
echo '#import <RNCNetInfoSpec/RNCNetInfoSpec.h>' >"$dst/node_modules/@react-native-community/netinfo/ios/RNCNetInfoSpec.h"
svg_manifest="$dst/node_modules/react-native-svg/Package.swift"
sed -i '' -E 's/(c|cxx)Settings: \[/&.headerSearchPath("common\/cpp\/react\/renderer\/components"), /' "$svg_manifest"
for settings in cSettings cxxSettings; do
  if ! grep -qE "$settings: \\[.*headerSearchPath\\(\"common/cpp/react/renderer/components\"\\)" "$svg_manifest"; then
    echo "error: could not add the rnsvg header search path to $settings of $svg_manifest" >&2
    exit 1
  fi
done
svg_metal="$(cd "$dst/node_modules/react-native-svg" && find apple -name '*.metal' | sort | sed 's/.*/"&"/' | paste -sd, -)"
if [[ -n "$svg_metal" ]]; then
  sed -i '' "s|^\\( *\\)path: \".\",\$|&\\
\\1exclude: [$svg_metal],|" "$svg_manifest"
  if ! grep -qF "exclude: [$svg_metal]" "$svg_manifest"; then
    echo "error: could not exclude .metal files from $svg_manifest" >&2
    exit 1
  fi
fi

npx react-native spm add --deintegrate --yes

if [[ ! -f "$scheme.xcodeproj/.spm-injected.json" ]]; then
  echo "error: \`react-native spm add\` did not inject Swift packages into $scheme.xcodeproj" >&2
  exit 1
fi

# App-facing import check (compile-only, copy only): the module imports / headers apps use must resolve
# under SPM as they do under CocoaPods. A missing module or symbol fails the build below.
swift_check="$dst/ios/FoldRegionObserver.swift"
{
  cat <<'EOF'
import Callingx
import WebRTC
import stream_io_noise_cancellation_react_native
import stream_io_video_filters_react_native
import stream_react_native_webrtc
import stream_video_react_native

private enum StreamSPMImportCheck {
  static func run() {
    _ = StreamVideoReactNative.self
    _ = Callingx.hasAnyActiveCall()
    _ = VoipPushHandler.self
    _ = NoiseCancellationManager.self
    _ = NoiseCancellationManagerObjc.self
    _ = stream_io_video_filters_react_native.VideoFilter.self
    _ = WebRTCModuleOptions.sharedInstance()
    _ = RTCVideoFrame.self
  }
}
EOF
  cat "$swift_check"
} >"$swift_check.tmp"
mv "$swift_check.tmp" "$swift_check"
cat >>"$dst/ios/RCTFoldRegion.mm" <<'EOF'

#import "StreamVideoReactNative.h"
#import "NoiseCancellationManagerObjc.h"
#import <Callingx/CallingxPublic.h>
#import <Callingx/VoipPushHandler.h>

__attribute__((unused)) static void StreamSPMImportCheck(void) {
  (void)[StreamVideoReactNative class];
  (void)[NoiseCancellationManagerObjc sharedInstance];
  (void)[Callingx hasAnyActiveCall];
  (void)[VoipPushHandler sharedInstance];
}
EOF

# ENTRY_FILE is read by the "Bundle React Native code and images" build phase (Release).
if [[ -n "$device_udid" ]]; then
  # The committed Release config signs manually with an App Store profile: switch both targets (app +
  # Broadcast Extension) to automatic development signing for a device install.
  team="${DEVELOPMENT_TEAM:-$(sed -n '/^[[:space:]]*DEVELOPMENT_TEAM = [A-Z0-9]\{10\};$/{s/.*= \([A-Z0-9]\{10\}\);$/\1/p;q;}' "$scheme.xcodeproj/project.pbxproj")}"
  if [[ -z "$team" ]]; then
    echo "error: no DEVELOPMENT_TEAM in $scheme.xcodeproj; pass DEVELOPMENT_TEAM=<team>" >&2
    exit 1
  fi
  xcodebuild \
    -project "$scheme.xcodeproj" \
    -scheme "$scheme" \
    -configuration "$configuration" \
    -destination "id=$device_udid" \
    -derivedDataPath build/spm \
    -allowProvisioningUpdates \
    CODE_SIGN_STYLE=Automatic \
    CODE_SIGN_IDENTITY="Apple Development" \
    PROVISIONING_PROFILE_SPECIFIER= \
    DEVELOPMENT_TEAM="$team" \
    build
  app="build/spm/Build/Products/$configuration-iphoneos/$scheme.app"
  echo "Installing $app on device $device_udid"
  xcrun devicectl device install app --device "$device_udid" "$app"
  exit 0
fi

ts() { echo "[$(date +%T)] $*"; }

# ---- SMOKE=1: pick the simulator and boot it now, so it is warm when the build ends (a cold CI simulator
# can take minutes to boot) ----
bundle_id=""
log_pid=""
if [[ "${SMOKE:-}" == "1" ]]; then
  device="${SMOKE_DEVICE:-}"
  if [[ -z "$device" ]]; then
    # Prefer an already booted iPhone, else the first available one (any iOS runtime).
    device="$(xcrun simctl list devices booted available | sed -n '/iPhone.*([0-9A-F-]\{36\})/{s/.*iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p;q;}')"
  fi
  if [[ -z "$device" ]]; then
    device="$(xcrun simctl list devices available | sed -n '/iPhone.*([0-9A-F-]\{36\})/{s/.*iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p;q;}')"
  fi
  if [[ -z "$device" ]]; then
    echo "error: no available iPhone simulator" >&2
    exit 1
  fi
  log_file="$(mktemp -t stream-spm-smoke)"
  was_booted="$(xcrun simctl list devices booted | grep -c "$device" || true)"
  cleanup() {
    [[ -n "$log_pid" ]] && kill "$log_pid" 2>/dev/null || true
    [[ -n "$bundle_id" ]] && xcrun simctl terminate "$device" "$bundle_id" >/dev/null 2>&1 || true
    [[ "$was_booted" == "0" ]] && xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT
  ts "Booting simulator $device in the background (was booted: $was_booted)"
  xcrun simctl boot "$device" >/dev/null 2>&1 || true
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

if [[ "${SMOKE:-}" != "1" ]]; then
  exit 0
fi

# ---- Runtime smoke test (index.spm.js logs STREAM_SPM_SMOKE_OK / STREAM_SPM_SMOKE_FAIL <reason>) ----
app="build/spm/Build/Products/$configuration-iphonesimulator/$scheme.app"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"
timeout="${SMOKE_TIMEOUT:-90}"

# Where the time went (and, on failure, what the app did): printed when the smoke test fails or times out.
diagnose() {
  {
    echo "---- smoke diagnostics (simulator $device, $bundle_id) ----"
    echo "app process:"
    xcrun simctl spawn "$device" launchctl list 2>&1 | grep -i "$bundle_id" || echo "  not running (exited or crashed)"
    echo "last 80 log lines of $scheme:"
    xcrun simctl spawn "$device" log show --last 10m --style compact \
      --predicate "process == \"$scheme\"" 2>&1 | tail -80 || true
    echo "crash reports since launch:"
    reports="$(find "$HOME/Library/Logs/DiagnosticReports" -maxdepth 2 -name "$scheme*.ips" -newer "$launch_marker" 2>/dev/null || true)"
    if [[ -z "$reports" ]]; then
      echo "  none"
    else
      while IFS= read -r report; do
        echo "== $report"
        head -60 "$report" || true
      done <<<"$reports"
    fi
    echo "---- end smoke diagnostics ----"
  } >&2 || true
}

ts "Waiting for simulator $device to finish booting"
xcrun simctl bootstatus "$device" -b >/dev/null
ts "Simulator booted"
xcrun simctl uninstall "$device" "$bundle_id" >/dev/null 2>&1 || true
xcrun simctl install "$device" "$app"
ts "App installed"

# Stream the app's logs (JS console.log arrives as `[javascript]` lines) before launching.
xcrun simctl spawn "$device" log stream --level debug \
  --predicate "process == \"$scheme\" AND (eventMessage CONTAINS \"STREAM_SPM_SMOKE\" OR eventMessage CONTAINS \"STREAM_QA\")" \
  >"$log_file" 2>&1 &
log_pid=$!
sleep 2
launch_marker="$(mktemp -t stream-spm-launch)"
xcrun simctl launch "$device" "$bundle_id" >/dev/null
ts "App launched (waiting up to ${timeout}s for the smoke result)"

# `STREAM_SPM_SMOKE_OK` must be matched as a whole word: per-module lines are `STREAM_SPM_SMOKE <name> -> ...`.
# With QA_AUTOJOIN=1 the QA screen's auto-join must also log `STREAM_QA join ok`.
smoke_ok=0
join_ok=0
[[ "${QA_AUTOJOIN:-}" == "1" ]] || join_ok=1
deadline=$((SECONDS + timeout))
while (( SECONDS < deadline )); do
  if grep -qE 'STREAM_SPM_SMOKE_FAIL|STREAM_QA (connect|join) fail' "$log_file"; then
    grep -E 'STREAM_SPM_SMOKE|STREAM_QA' "$log_file" >&2
    diagnose
    echo "error: smoke test failed" >&2
    exit 1
  fi
  grep -qE 'STREAM_SPM_SMOKE_OK' "$log_file" && smoke_ok=1
  grep -qE 'STREAM_QA join ok' "$log_file" && join_ok=1
  if (( smoke_ok && join_ok )); then
    grep -E 'STREAM_SPM_SMOKE|STREAM_QA' "$log_file"
    ts "Smoke result received"
    echo "STREAM_SPM_SMOKE_OK"
    exit 0
  fi
  sleep 1
done
grep -E 'STREAM_SPM_SMOKE|STREAM_QA' "$log_file" >&2 || true
diagnose
echo "error: smoke test timed out after ${timeout}s (smoke_ok=$smoke_ok join_ok=$join_ok)" >&2
exit 1
