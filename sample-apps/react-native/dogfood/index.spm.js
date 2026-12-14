/**
 * Smoke-test + QA entry point, the same JS for the CocoaPods and the Swift Package
 * Manager builds of this app (`ENTRY_FILE=index.spm.js scripts/ios-spm-build.sh Release`,
 * `scripts/ios-pods-device-build.sh`; see SPM-QA.md).
 *
 * On mount, resolves each Stream TurboModule, calls one Swift-backed method per linked
 * library and logs `STREAM_SPM_SMOKE_OK` or `STREAM_SPM_SMOKE_FAIL <reason>`; it also
 * renders the interactive QA screen (`spm-qa/`, logs `STREAM_QA ...`).
 * Imports only the SDK and libraries linked in the SPM build: it excludes
 * native libraries that ship no Package.swift, and their JS may throw at
 * import time. The SDK root import is static on purpose: it loads the SDK's
 * native deps (netinfo needs its TurboModule at import) at app start.
 */
import { useEffect, useState } from 'react';
import { AppRegistry, TurboModuleRegistry, View } from 'react-native';
import {
  StreamVideo,
  StreamVideoClient,
} from '@stream-io/video-react-native-sdk';
import RTCViewPip from '@stream-io/video-react-native-sdk/src/native/RTCViewPipNativeComponent';
import Svg, { Rect } from 'react-native-svg';
import { name as appName } from './app.json';
import { QAApp } from './spm-qa/QAApp';
import { setQaPushConfig } from './spm-qa/session';

// Before the first render: a VoIP push can cold-start the app.
setQaPushConfig();

// Stream libraries linked through their Package.swift in the SPM build.
// Add a library here once it ships a manifest; the others are skipped.
const LINKED_LIBS = new Set([
  '@stream-io/video-filters-react-native',
  '@stream-io/noise-cancellation-react-native',
  '@stream-io/react-native-callingx',
  '@stream-io/video-react-native-sdk',
]);

const CHECKS = [
  {
    lib: '@stream-io/video-filters-react-native',
    module: 'VideoFiltersReactNative',
    call: (m) => m.unregisterAllFilters(),
  },
  {
    lib: '@stream-io/noise-cancellation-react-native',
    module: 'NoiseCancellationReactNative',
    call: (m) => m.isEnabled(),
  },
  {
    lib: '@stream-io/react-native-callingx',
    module: 'Callingx',
    call: (m) => m.hasRegisteredCall(),
  },
  {
    lib: '@stream-io/video-react-native-sdk',
    module: 'StreamVideoReactNative',
    call: (m) => m.currentThermalState(),
  },
  {
    lib: '@stream-io/video-react-native-sdk',
    module: 'StreamInCallManager',
    call: (m) => m.setAudioRole('communicator'),
  },
];

const runSmoke = async () => {
  // Fails if the SDK root import was tree-shaken or resolved to nothing.
  if (typeof StreamVideo !== 'function' || !StreamVideoClient) {
    throw new Error('SDK root exports missing');
  }
  // SDK dependencies linked through a scaffolded Package.swift.
  for (const module of ['RNCNetInfo', 'RNSVGSvgViewModule']) {
    if (!TurboModuleRegistry.get(module)) {
      throw new Error(`${module} is not registered`);
    }
  }
  for (const { lib, module, call } of CHECKS) {
    if (!LINKED_LIBS.has(lib)) {
      console.log(`STREAM_SPM_SMOKE skip ${module}: ${lib} not linked`);
      continue;
    }
    const nativeModule = TurboModuleRegistry.get(module);
    if (!nativeModule) {
      throw new Error(`${module} is not registered`);
    }
    try {
      const result = await call(nativeModule);
      console.log(`STREAM_SPM_SMOKE ${module} -> ${String(result)}`);
    } catch (e) {
      throw new Error(`${module} call threw: ${e?.message ?? e}`);
    }
  }
};

const SmokeApp = () => {
  const [smokeDone, setSmokeDone] = useState(false);
  useEffect(() => {
    runSmoke()
      .then(
        () => console.log('STREAM_SPM_SMOKE_OK'),
        (e) => console.log(`STREAM_SPM_SMOKE_FAIL ${e?.message ?? e}`),
      )
      .finally(() => setSmokeDone(true));
  }, []);
  return (
    <View style={{ flex: 1 }}>
      <QAApp />
      {/* Smoke-only views, unmounted afterwards so this RTCViewPip does not compete with
          the one CallContent mounts for PiP during QA. */}
      {!smokeDone && (
        <>
          {/* Mounts the RTCViewPip Fabric component (an unregistered one renders a red box). */}
          <RTCViewPip style={{ width: 1, height: 1 }} />
          {/* Mounts react-native-svg's Fabric components (scaffolded manifest). */}
          <Svg width={1} height={1}>
            <Rect width={1} height={1} fill="black" />
          </Svg>
        </>
      )}
    </View>
  );
};

AppRegistry.registerComponent(appName, () => SmokeApp);
