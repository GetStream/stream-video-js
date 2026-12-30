# Official React Native SDK for [Stream Video](https://getstream.io/video/sdk/react-native/)

<img src="https://github.com/GetStream/stream-video-js/assets/11586388/954bab42-303d-45a7-843f-ab244a994b82" alt="Stream Video for React Native Header image" style="box-shadow: 0 3px 10px rgb(0 0 0 / 0.2); border-radius: 1rem" />

[![npm version](https://img.shields.io/npm/v/@stream-io/video-react-native-sdk)](https://www.npmjs.com/package/@stream-io/video-react-native-sdk)
[![SDK Sample App CI](https://github.com/GetStream/stream-video-js/workflows/React%20Native%20Dogfood%20Release/badge.svg)](https://github.com/GetStream/stream-video-js/actions/workflows/react-native-workflow.yml)

## **Quick Links**

- [Register](https://dashboard.getstream.io/signup/?product=video) to get an API key for Stream Video
- [React Native Video Tutorial](https://getstream.io/video/sdk/react-native/tutorial/video-calling/)
- [AI Agent Skills](https://getstream.io/agent-skills/docs/skills/stream-video/) for Claude Code, Cursor, and Codex
- [MCP Server](https://mcp.getstream.io/mcp)
- [Sample application](https://github.com/GetStream/stream-video-js/tree/main/sample-apps/react-native/dogfood)

## Documentation

Read the [documentation](https://getstream.io/video/docs/react-native/), and find the latest release on the [releases page](https://github.com/GetStream/stream-video-js/releases).

Newer features include:

- **Closed captions and transcriptions**
- **Noise cancellation**
- **Picture in picture**
- **Livestreaming**: host and watch livestreams, with HLS and RTMP
- **Ringing calls** with push notifications, using CallKit on iOS and Telecom on Android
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

Stream is free for most side and hobby projects. To qualify for a [Maker Account](https://getstream.io/maker-account/), your project or company needs to have 5 or fewer team members, less than $10k in monthly revenue and less than $100k in funding. On every plan, the first $100 of video usage each month is free.

## 💡 Supported Features 💡

Here are some of the features we support:

- Developer experience: Great SDKs, docs, tutorials and support so you can build quickly
- Edge network: Servers around the world ensure optimal latency and reliability
- Chat: Stored chat, reactions, threads, typing indicators, URL previews etc
- Security & Privacy: Based in USA and EU, Soc2 certified, GDPR compliant
- Dynascale: Automatically switch resolutions, fps, bitrate, codecs and paginate video on large calls
- [Video Filters](https://getstream.io/video/docs/react-native/advanced/video-filters/usage/) and [Noise Cancellation](https://getstream.io/video/docs/react-native/guides/noise-cancellation/)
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

Before you start, set up your [development environment for React Native](https://reactnative.dev/docs/environment-setup).
The Stream Video React Native SDK supports apps created with the React Native CLI and Expo. Expo apps use the SDK's config plugin with a development build, since Expo Go can't load the SDK's native modules; see the [Expo installation guide](https://getstream.io/video/docs/react-native/setup/installation/expo/).

### Optional native add-ons

Noise cancellation, video filters and CallKit/Telecom ringing ship as separate, optional packages. Install the ones you need:

```sh
yarn add @stream-io/noise-cancellation-react-native
yarn add @stream-io/video-filters-react-native
yarn add @stream-io/react-native-callingx
```

## **Contributing** 🤝

- How can I submit a sample app?
  - App submissions are always welcome. 🥳 Open a PR with a proper description and we'll review it as soon as possible.
- Spot a bug 🕷 ?
  - We welcome code changes that improve the apps or fix a problem. Please make sure to follow all best practices and add tests if applicable before submitting a Pull Request on Github.
