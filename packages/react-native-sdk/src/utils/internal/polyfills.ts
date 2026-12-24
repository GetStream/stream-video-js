/**
 * Loads a polyfill only when the runtime lacks what the SDK itself needs.
 */

// Used for the SFU protobuf messages. Hermes has `TextDecoder` from React Native 0.88.
if (typeof TextEncoder === 'undefined' || typeof TextDecoder === 'undefined') {
  // only fills in the globals that are missing
  require('text-encoding-polyfill');
}

// Used for the query of the WebSocket urls. Before React Native 0.80 `set` throws "not implemented".
try {
  new URLSearchParams().set('a', '1');
} catch {
  // replaces both `URL` and `URLSearchParams`
  require('react-native-url-polyfill').setupURLPolyfill();
}
