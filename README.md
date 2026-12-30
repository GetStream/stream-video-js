# Stream Video for JavaScript

<img src=".readme-assets/Github-Graphic-JS.jpg" alt="Stream Video for Javascript Header image" style="box-shadow: 0 3px 10px rgb(0 0 0 / 0.2); border-radius: 1rem" />

## **Quick Links**

- [Register](https://dashboard.getstream.io/signup/?product=video) to get an API key for Stream Video
- [React SDK](./packages/react-sdk#official-react-sdk-for-stream-video)
- [React Native SDK](./packages/react-native-sdk#official-react-native-sdk-for-stream-video)
- [JavaScript SDK](./packages/client#official-javascript-sdk-and-low-level-client-for-stream-video)
- Documentation: [React](https://getstream.io/video/docs/react/), [React Native](https://getstream.io/video/docs/react-native/), [JavaScript](https://getstream.io/video/docs/javascript/)
- [AI Agent Skills](https://getstream.io/agent-skills/docs/skills/stream/) for Claude Code, Cursor, and Codex
- [MCP Server](https://mcp.getstream.io/mcp)

## What is Stream?

Stream Video is a set of SDKs and a backend API for adding in-app video calling, audio calls, audio rooms and livestreaming to your app.

The best place to get started is with the tutorials:

- Video & Audio Calling Tutorial - [React](https://getstream.io/video/sdk/react/tutorial/video-calling/), [React Native](https://getstream.io/video/sdk/react-native/tutorial/video-calling/), [JavaScript](https://getstream.io/video/sdk/javascript/tutorial/video-calling/)
- Audio Rooms Tutorial - [React](https://getstream.io/video/sdk/react/tutorial/audio-room/), [React Native](https://getstream.io/video/sdk/react-native/tutorial/audio-room/), [JavaScript](https://getstream.io/video/sdk/javascript/tutorial/audio-room/)
- Livestreaming Tutorial - [React](https://getstream.io/video/sdk/react/tutorial/livestreaming/), [React Native](https://getstream.io/video/sdk/react-native/tutorial/livestreaming/), [JavaScript](https://getstream.io/video/sdk/javascript/tutorial/livestreaming/)

Stream provides UI components and state handling that make it easy to build video calling for your app. All calls run on Stream's network of edge servers around the world, ensuring optimal latency and reliability.

## 👩‍💻 Free for Makers 👨‍💻

Stream is free for most side and hobby projects. To qualify for a [Maker Account](https://getstream.io/maker-account/), your project or company needs to have 5 or fewer team members, less than $10k in monthly revenue and less than $100k in funding. On every plan, the first $100 of video usage each month is free.

## 💡Supported Features💡

Here are some of the features we support:

- Developer experience: Great SDKs, docs, tutorials and support so you can build quickly
- Edge network: Servers around the world ensure optimal latency and reliability
- Chat: Stored chat, reactions, threads, typing indicators, URL previews etc
- Security & Privacy: Based in USA and EU, Soc2 certified, GDPR compliant
- Dynascale: Automatically switch resolutions, fps, bitrate, codecs and paginate video on large calls
- Video Filters and Noise Cancellation
- Screen sharing
- Picture in picture support
- Active speaker
- Custom events
- Geofencing
- Notifications and ringing calls
- Opus DTX & Red for reliable audio
- Webhooks & SQS
- Backstage mode
- Flexible permissions system
- Joining calls by ID, link or invite
- Enabling and disabling audio and video when in calls
- Flipping, Enabling and disabling camera in calls
- Enabling and disabling speakerphone in calls
- Push notification providers support
- Call recording, transcriptions and closed captions
- End-to-end encryption
- Call statistics
- Speaking while muted detection
- Broadcasting to HLS

## Repo Overview 😎

This repo contains projects and samples developed by the team and Stream community. Projects are broken up into directories containing the source code for each project.

## **Projects/Packages 🚀**

- `packages`: contains all packages our customers can install and use in their apps.
- `packages/client`: our low-level client. It manages the lifecycle of a call, connects to our platform, and maintains the call state. The core part of our SDKs. Runs in browser and Node.js environments.
- `packages/react-bindings`: a set of React utilities and hooks that make it easy to work with the call state exposed by the `client` in React and React Native Apps.
- `packages/react-sdk`: the place where our React SDK lives.
- `packages/react-native-sdk`: the place where our React Native SDK lives.
- `packages/styling`: our theme stylesheets live here for web SDKs.
- `packages/audio-filters-web`: noise cancellation for the web.
- `packages/video-filters-web`: background blur and virtual backgrounds for the web.
- `packages/noise-cancellation-react-native`: noise cancellation for React Native.
- `packages/video-filters-react-native`: background blur and virtual backgrounds for React Native.
- `packages/react-native-callingx`: native calling UI for React Native, with CallKit on iOS and Telecom on Android.
- `packages/codemod`: codemods that help you upgrade between SDK versions.
- `sample-apps/client/*`: contains sample apps built on top of our Low Level Client, with pure browser APIs
- `sample-apps/react/*`: contains a few sample apps that we have built to showcase our SDK and platform capabilities
- `sample-apps/react-native/*`: a collection of React Native sample apps for showcasing our SDK and platform
- `sample-apps/ios/*`: a native app that loads the React SDK in a WebView, for troubleshooting audio

## Contributing

- How can I submit a sample app?
  - App submissions are always welcome. 🥳 Open a PR with a proper description and we'll review it as soon as possible.
- Spot a bug 🕷 ?
  - We welcome code changes that improve the apps or fix a problem. Please make sure to follow all best practices and add tests if applicable before submitting a Pull Request on Github.
