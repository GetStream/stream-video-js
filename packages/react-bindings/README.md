# @stream-io/video-react-bindings

React hooks and context providers for [Stream Video](https://getstream.io/video/). They connect the call state of the JavaScript client to React, and are shared by the React and React Native SDKs.

## Do I need to install it?

No. This is an internal library that comes with the SDKs, and both of them re-export everything in it:

- [`@stream-io/video-react-sdk`](../react-sdk) for React
- [`@stream-io/video-react-native-sdk`](../react-native-sdk) for React Native

Import the hooks from the SDK you use, not from this package. That way, your app and the SDK's components always share the same React contexts.

## How it fits together

| Layer    | Package                                                           | Role                                                                        |
| -------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Client   | [`@stream-io/video-client`](../client)                            | Manages calls and media, and exposes the state as observables.              |
| Bindings | `@stream-io/video-react-bindings`                                 | Turns that state into React hooks, so components re-render when it changes. |
| SDKs     | `@stream-io/video-react-sdk`, `@stream-io/video-react-native-sdk` | Provide the UI components, built on top of the hooks.                       |

This package has no UI of its own, and works the same way in the browser and in React Native, apart from a few hooks for features that only one of them has.

## Usage

Wrap your app in the SDK's `StreamVideo` and `StreamCall` components, and use the hooks anywhere below them:

```tsx
import {
  type Call,
  CallingState,
  StreamCall,
  StreamVideo,
  type StreamVideoClient,
  useCallStateHooks,
} from '@stream-io/video-react-sdk';

type AppProps = { client: StreamVideoClient; call: Call };

export const App = ({ client, call }: AppProps) => (
  <StreamVideo client={client}>
    <StreamCall call={call}>
      <CallStatus />
    </StreamCall>
  </StreamVideo>
);

const CallStatus = () => {
  const { useCallCallingState, useMicrophoneState, useParticipants } =
    useCallStateHooks();
  const callingState = useCallCallingState();
  const participants = useParticipants();
  const { microphone, isMute } = useMicrophoneState();

  if (callingState !== CallingState.JOINED) return <p>Joining...</p>;

  return (
    <div>
      <p>{participants.length} in the call</p>
      <button onClick={() => microphone.toggle()}>
        {isMute ? 'Unmute' : 'Mute'}
      </button>
    </div>
  );
};
```

## What's inside

### Client and call

- `useStreamVideoClient` and `useCall` return the client and the call from the closest provider.
- `useCalls` and `useConnectedUser` return the calls the client tracks, including ringing ones, and the connected user.

### Call state

`useCallStateHooks()` returns all of the call state hooks in one object. Each hook subscribes to one piece of the call state. The most used ones are:

- **Call:** `useCallCallingState`, `useCallSession`, `useCallSettings`, `useCallMembers`, `useCallCustomData`, `useIsCallLive`
- **Participants:** `useParticipants`, `useLocalParticipant`, `useRemoteParticipants`, `useDominantSpeaker`, `useParticipantCount`
- **Devices:** `useCameraState`, `useMicrophoneState`, `useSpeakerState`, `useScreenShareState`
- **Recording and captions:** `useIsCallRecordingInProgress`, `useIsCallTranscribingInProgress`, `useCallClosedCaptions`
- **Permissions:** `useOwnCapabilities`, `useHasPermissions`

If you use the React Compiler, call `useCallStateHooks()` once at module scope instead of inside your components. The [codemod](../codemod) can make this change for you.

### Helpers

- `useToggleCallRecording` starts and stops a recording, and tells you when the change is pending.
- `useRequestPermission` lets a participant ask for a permission they don't have, such as for a "raise hand" button.
- `Restricted` renders its children only when the user has, or can request, the capabilities you pass.

## Documentation

See the call and participant state guide for [React](https://getstream.io/video/docs/react/guides/call-and-participant-state/) or [React Native](https://getstream.io/video/docs/react-native/guides/call-and-participant-state/) for all hooks and what they return.
