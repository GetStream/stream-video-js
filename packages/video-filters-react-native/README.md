# @stream-io/video-filters-react-native

Video Filters for React Native WebRTC

## Installation

```sh
npm install @stream-io/video-filters-react-native @stream-io/react-native-webrtc
```

## Usage

```ts
import {
  registerBackgroundBlurVideoFilters,
  registerVirtualBackgroundFilter,
} from '@stream-io/video-filters-react-native';

// step 1: register your filters for once in your app's lifecycle
// the helpers are synchronous and throw if registration fails
try {
  registerBackgroundBlurVideoFilters();
  const imageOneUri = registerVirtualBackgroundFilter({
    uri: 'https://example.com/path/to/remoteImage.png',
  });
  const imageTwoUri = registerVirtualBackgroundFilter(
    require('../path/to/localImage.jpg'),
  );
} catch (error) {
  console.error('Failed to register video filters', error);
}

// step 2: apply the filter to the local media stream
function setMediumBlurFilter() {
  // the names of background filters are 'BackgroundBlurLight', 'BackgroundBlurMedium' and 'BackgroundBlurHeavy'
  localMediaStream?.getVideoTracks().forEach((track) => {
    track._setVideoEffect('BackgroundBlurMedium');
  });
}

function setImageBackgroundFilter(uri: string) {
  // the filter name is derived from the image uri
  const filterName = `VirtualBackground-${uri}`;
  localMediaStream?.getVideoTracks().forEach((track) => {
    track._setVideoEffect(filterName);
  });
}

// to remove all filters
function clearVideoFilters() {
  // pass null as the filter name to clear the video filters
  localMediaStream?.getVideoTracks().forEach((track) => {
    track._setVideoEffect(null);
  });
}
```

## Migrating from Promise-based helpers

The helpers (`registerBackgroundBlurVideoFilters`, `registerBlurVideoFilters`, `registerVirtualBackgroundFilter` and `unregisterAllFilters`) now return their values synchronously and throw synchronously on failure. Replace `.then()`/`.catch()` chains with direct calls and `try`/`catch`:

```ts
// before
registerBackgroundBlurVideoFilters()
  .then(() => console.log('registered'))
  .catch((error) => console.error(error));

// after
try {
  registerBackgroundBlurVideoFilters();
  console.log('registered');
} catch (error) {
  console.error(error);
}
```

## Much easier to use with Stream Video React Native SDK

The Stream Video React Native SDK is a comprehensive toolkit designed to help you swiftly implement features such as video calling, audio calling, audio rooms, and live streaming within your app. It uses this library and exposes APIs to directly apply video filters to your media stream. See the [video filters guide](https://getstream.io/video/docs/react-native/advanced/video-filters/usage/) for usage in the SDK, previews of the filters, and how to add your own custom filters.

---

Made with [create-react-native-library](https://github.com/callstack/react-native-builder-bob)
