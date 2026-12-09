import { setClientDetails } from './utils/setClientDetails';
/** Initialize text encoder/decoder polyfill */
import 'text-encoding-polyfill';
/** Initialize URL polyfill */
import 'react-native-url-polyfill/auto';
/** i18next polyfill to handle intl format for pluralization. For more info see https://www.i18next.com/misc/json-format#i-18-next-json-v4 */
import 'intl-pluralrules';
import { registerGlobals } from '@stream-io/react-native-webrtc';
import Logger from '@stream-io/react-native-webrtc/src/Logger';
import { Platform } from 'react-native';
import { registerSDKGlobals } from './utils/internal/registerSDKGlobals';
import { keepAliveController } from './utils/keepCallAliveController';

// We're registering globals, because our video JS client is serving SDKs that use browser based webRTC functions.
// This will result in creation of 2 global objects: `window` and `navigator`
// Reference: https://github.com/react-native-webrtc/react-native-webrtc/blob/16cff1523da457dbcc27bb0744ee2bad3a987c41/Documentation/BasicUsage.md#registering-globals
if (Platform.OS !== 'web') {
  registerGlobals();
  registerSDKGlobals();
}

keepAliveController.registerHeadlessTask();

// only enable warning and error logs from webrtc library
Logger.enable(`${Logger.ROOT_PREFIX}:(WARN|ERROR)`);

export * from '@stream-io/video-client';
export * from '@stream-io/video-react-bindings';
import './customData';
export * from './components';
export * from './contexts';
export * from './hooks';
export * from './theme';
export * from './utils';
export * from './i18n';
export * from './modules/call-manager';

// Overriding 'StreamVideo' and 'StreamCall' from '@stream-io/video-react-bindings'
// Explicitly re-exporting to resolve ambiguity.
export { StreamVideo } from './providers/StreamVideo';
export { StreamCall } from './providers/StreamCall';
// Overriding 'EncryptionManager' from '@stream-io/video-client' with the React
// Native implementation, which is backed by the native WebRTC transform. React
// Native Web is not supported: `isSupported()` returns false there rather than
// falling back to the web manager.
export { EncryptionManager } from './modules/encryption';
export * from './providers/NoiseCancellation';

setClientDetails();
