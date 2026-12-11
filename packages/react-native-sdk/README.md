# Official React Native SDK for [Stream Video](https://getstream.io/video/sdk/react-native/)

<img src="https://github.com/GetStream/stream-video-js/assets/11586388/954bab42-303d-45a7-843f-ab244a994b82" alt="Stream Video for React Header image" style="box-shadow: 0 3px 10px rgb(0 0 0 / 0.2); border-radius: 1rem" />

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=GetStream_stream-video-js&metric=alert_status&token=fdc1439303911957da9c7ff2ce505f94c3c14d36)](https://sonarcloud.io/summary/new_code?id=GetStream_stream-video-js)
[![SDK Releases](https://img.shields.io/github/v/release/GetStream/stream-video-js)](https://github.com/GetStream/stream-video-js/releases)
[![SDK Sample App CI](https://github.com/GetStream/stream-video-js/workflows/React%20Native%20Dogfood%20Release/badge.svg)](https://github.com/GetStream/stream-video-js/actions/workflows/react-native-workflow.yml)

## **Quick Links**

- [Register](https://dashboard.getstream.io/signup/?product=video) to get an API key for Stream Video
- [React Native Video Tutorial](https://getstream.io/video/sdk/react-native/tutorial/video-calling/)
- [AI Agent Skills](https://getstream.io/agent-skills/docs/skills/stream-react-native/) for Claude Code, Cursor, and Codex
- [MCP Server](https://mcp.getstream.io/mcp)
- [Sample application](https://github.com/GetStream/stream-video-js/tree/main/sample-apps/react-native/dogfood)

## Current Version

**v1** is the current major version of `@stream-io/video-react-native-sdk`, for React Native CLI and Expo apps; v2 is in beta. Read the [documentation](https://getstream.io/video/docs/react-native/), and find the latest release on the [releases page](https://github.com/GetStream/stream-video-js/releases).

Newer features include:

- **Closed captions and transcriptions**
- **Noise cancellation**
- **Picture in picture**
- **Livestreaming**: host and watch livestreams, with HLS and RTMP
- **Ringing calls** with push notifications, and CallKit on iOS
- **Video filters**, such as background blur
- **End-to-end encryption**
- **Call statistics**
- **Speaking while muted** detection

## **What is Stream?**

Stream Video is a set of SDKs and a backend API for adding in-app video calling, audio calls, audio rooms and livestreaming to your app.

The best place to get started is with the tutorials:

- [Video & Audio Calling Tutorial](https://getstream.io/video/sdk/react-native/tutorial/video-calling/)
- [Audio Rooms Tutorial](https://getstream.io/video/sdk/react-native/tutorial/audio-room/)
- [Livestreaming Tutorial](https://getstream.io/video/sdk/react-native/tutorial/livestreaming/)

Stream provides UI components and state handling that make it easy to build video calling for your app. All calls run on Stream's network of edge servers around the world, ensuring optimal latency and reliability.

## 👩‍💻 Free for Makers 👨‍💻

Stream is free for most side and hobby projects. To qualify, your project/company needs to have < 5 team members and < $10k in monthly revenue. Makers get $100 in monthly credit for [video](https://getstream.io/video/) for free.

## 💡 Supported Features 💡

Here are some of the features we support:

- Developer experience: Great SDKs, docs, tutorials and support so you can build quickly
- Edge network: Servers around the world ensure optimal latency and reliability
- Chat: Stored chat, reactions, threads, typing indicators, URL previews etc
- Security & Privacy: Based in USA and EU, Soc2 certified, GDPR compliant
- Dynascale: Automatically switch resolutions, fps, bitrate, codecs and paginate video on large calls
- [Screen sharing](https://getstream.io/video/docs/react-native/guides/screensharing/overview/)
- [Picture-in-picture support](https://getstream.io/video/docs/react-native/ui-cookbook/picture-in-picture/)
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
- [Call recording](https://getstream.io/video/docs/react-native/advanced/recording/)
- Broadcasting to HLS

## **Repo Overview** 😎

This repo contains projects and samples developed by the team and Stream community.
Projects are broken up into directories containing the source code for each project.

## **Projects/Packages 🚀**

The React Native SDK is a part of the Stream Video JS monorepo.
The monorepo consists of multiple folders, the most important of which are `packages` and `sample-apps`.

- The `packages` folder contains the packages each of which is a separate npm package. The React Native SDK is one of the packages alongside:
  - [Our shared JS Call Engine](https://github.com/GetStream/stream-video-js/tree/main/packages/client) (`client`).
  - [React Bindings](../react-bindings) (`react-bindings`).
  - [React SDK](../react-sdk#official-react-sdk-for-stream-video) (`react-sdk`).
- The `sample-apps` folder contains the sample apps that are built using the packages from the `packages` folder.
  React Native's most relevant sample app is the `dogfood` app which is a complete app that implements most of the features of the SDK.

- The documentation and guides are on the [docs site](https://getstream.io/video/docs/react-native/).

## **Requirements** 🛠

Before running this project please ensure you have set up your [development environment for React Native](https://reactnative.dev/docs/environment-setup).
The Stream Video React Native SDK supports apps created with the React Native CLI and Expo. Expo apps use the SDK's config plugin with a development build, since Expo Go can't load the SDK's native modules; see the [Expo installation guide](https://getstream.io/video/docs/react-native/setup/installation/expo/).

### Optional native add-ons

Noise cancellation, video filters and CallKit/Telecom ringing ship as separate
optional peer packages. On the `2.0.0-beta` line they are published on their own
`1.0.0-beta` line under the `beta` npm tag, so install them from that tag:

```sh
yarn add @stream-io/noise-cancellation-react-native@beta # requires React Native >= 0.79 with the New Architecture enabled
yarn add @stream-io/video-filters-react-native@beta
yarn add @stream-io/react-native-callingx@beta
```

Installing the `latest` builds of these packages alongside the v2 beta pulls the
v1 line and will report an unmet peer dependency.

## Swift Package Manager (React Native 0.88+)

The SDK and its optional native add-ons (`@stream-io/react-native-callingx`, `@stream-io/noise-cancellation-react-native`, `@stream-io/video-filters-react-native`) are SPM-ready. Each ships a root `Package.swift`, so iOS apps can link them with Swift Package Manager (`cd ios && npx react-native spm add --deintegrate`) instead of CocoaPods. CocoaPods is still supported. `@stream-io/react-native-webrtc` needs an SPM-capable release, and every other native dependency of the app must ship a `Package.swift` (or be excluded from iOS autolinking).

The SDK itself needs two native dependencies:

- `react-native-svg`: use `>= 15.16.2`, which ships a `Package.swift` (it defines `RCT_NEW_ARCH_ENABLED`).
- `@react-native-community/netinfo`: ships no `Package.swift` yet. Interim: run `npx react-native spm scaffold` (generates it for pure ObjC/C++ libs), then fix the RN 0.88.0 scaffold output and persist the fixes with `patch-package`:
  - add `.define("RCT_NEW_ARCH_ENABLED", to: "1")` to the target's `cSettings` and `cxxSettings` (the scaffolder omits it, so the old-architecture code compiles and the module is no TurboModule);
  - netinfo's `#import "RNCNetInfoSpec.h"` doesn't resolve under SPM: add `ios/RNCNetInfoSpec.h` containing `#import <RNCNetInfoSpec/RNCNetInfoSpec.h>`.

Libraries that mix Swift and ObjC can't be scaffolded: exclude them (`platforms: { ios: null }` in `react-native.config.js`) or wait for upstream. See the [installation docs](https://getstream.io/video/docs/react-native/v2/setup/installation/react-native/).

## **Contributing** 🤝

- How can I submit a sample app?
  - Apps submissions are always welcomed 🥳 Open a pr with a proper description and we'll review it as soon as possible
- Spot a bug 🕷 ?
  - We welcome code changes that improve the apps or fix a problem. Please make sure to follow all best practices and add tests if applicable before submitting a Pull Request on Github.

---

## Roadmap

Stream's video roadmap and changelog are available [here](https://github.com/GetStream/protocol/discussions/127).

### 0.1, 0.2 and 0.3 milestone

- [x] Push notification- Android
- [x] Chat integration guide
- [x] Simulcasting- Android
- [x] Push notification- VoIP iOS
- [x] Reconnection
- [x] Simulcasting- iOS
- [x] Pinning and spotlighting participants
- [x] Components parity, alignment and refactor
- [x] Write docs:
  - [x] UI Components
  - [x] Tutorials
    - [x] Video Rooms Tutorial
    - [x] Audio Rooms Tutorial
    - [x] Livestream Tutorial
  - [x] Core
    - [x] Camera & Microphone
  - [x] Advanced
    - [x] Chat Integration
    - [x] Internationalization
    - [x] Push Notification (validate)
  - [x] UI Cookbook
    - [x] Call Controls
    - [x] Permission requests (native)
    - [x] Runtime layout switching
    - [x] Video Layout (refactor)
    - [x] ParticipantView customizations

### 0.4 Milestones

- [x] Expo Support

### Milestones

- [x] Regular Push Notification for Vanilla React Native
- [x] Ringing and Regular Push Notification for Expo
- [x] Landscape Support
- [x] Livestream components
- [x] Screen-share media track support
- [x] PiP on Android
- [x] Speaking while muted
- [x] Demo app on play-store and app-store
- [x] Transcriptions
- [x] Closed Captions
- [x] Speaker management
- [x] PiP on iOS
- [x] Video filters
- [x] CPU usage improvement
- [x] Improved stat collection and device performance metrics
- [x] Audio filters and Noise Cancellation
- [ ] Analytics Integration
- [ ] Long press to focus
- [x] Dynascale 2.0 (codec switching)
- [ ] Test coverage
