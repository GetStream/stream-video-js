Hi 👋

We're happy that you'd like to contribute to this project. The following guide will help you get started.

## Setting up your local environment

### Install dependencies

Run the following command in the repository root

```
yarn install
```

### Build packages

```
yarn build:all
```

There are also build scripts for individual packages in case you don't need to build everything.

### Running packages

This repository contains multiple packages. Depending on your contribution you'll need to run some of these. Please refer to the [package overview](./README.md#projectspackages-) to understand which are the relevant packages for you.

Each package has the necessary scripts inside the root [`package.json`](./package.json) file.

Please note that some packages could require extra setup steps:

- please check the README of each package as well
- please check for `.env-example` files that show you how to create a local `.env` file for the given package to hold credentials

## Guidelines

### React SDK

- Don't forget to update [the documentation](https://github.com/GetStream/docs-content/tree/main/chat-sdk/react)
- If you need to update tutorials, don't forget to also update the [relevant codesandboxes](https://codesandbox.io/dashboard/recent?workspace=cc639528-2089-4e83-ad4c-d161569e2f37) as well (in case we have one)
- Don't forget to update relevant sample apps located in `sample-apps/react`

### React Native SDK

- Don't forget to update [the documentation](https://github.com/GetStream/docs-content/tree/main/chat-sdk/react-native)
  // TODO

### Client

- Don't forget to add/update unit and/or integration tests
- Documentation for the Node.js client lives in the [protocol repository](https://github.com/GetStream/protocol), don't forget to update that

#### SFU API changes (internal)

To update SFU models and API endpoints [generate ts client](https://github.com/GetStream/protocol#generate-sdk-with-docker) and copy the files to the `packages/client/src/gen` folder.

#### Coordinator API changes (internal)

We have a shell script which will generate the Coordinator client from the
OpenAPI spec, using the in-house generator (`chat/tools/openapi`). The spec is built
from a local `chat` checkout rather than the published `protocol` repository, so
the client can never drift from a stale published file.

This script expects the following directory structure to be set up:

- `chat` - the `chat` repository
- `stream-video-js` - current repository

```sh
cd stream-video-js/packages/client && yarn generate:open-api
```

Pass a path if your `chat` checkout is elsewhere:
`./generate-openapi.sh /path/to/chat`.

The output under `src/gen/coordinator` is committed, so CI never needs the
generator. Do not hand-edit it - the script wipes that directory on
every run. Hand-written types belong in `src/gen/shims.ts`, which sits beside
it.

## PRs

- CI checks are running on PRs, please pay attention to them, and fix issues in case an action fails
- Many sample applications are deployed to a preview environment, you can check your changes there as well, check the relevant action's output for links (some applications are internal, and only available to Stream developers)
- (internal) documentation is deployed to the [staging docs site](https://staging.getstream.io/video/docs/), you can check your changes there as well

## Release flow (internal)

### Release branches

Two long-lived branches release in parallel:

| Branch       | Line                | npm dist-tag |
| ------------ | ------------------- | ------------ |
| `main`       | v2 (`2.0.0-beta.N`) | `beta`       |
| `release-v1` | v1 (`1.x.y`)        | `latest`     |

The dist-tag is derived from the branch by the release workflow, never passed in
by hand. A dispatch from any other branch is rejected before it can publish.

Fix v1 bugs on `release-v1` first, then `git cherry-pick -x` them forward to
`main`. Forward-porting is easier than back-porting once the branches diverge.

### Cutting a release

Releases are **not** automatic. Run the `Version and release` workflow manually
(`workflow_dispatch`) against the branch you want to release. It will:

- Version and release all changed packages
  - The new version is calculated for each package automatically based on [conventional commits](https://www.conventionalcommits.org/en/v1.0.0/)
  - The release configuration for each public package can be found in the `packages/<package name>/project.json` file
  - For more information checkout the documentation of the [release tool](https://github.com/jscutlery/semver) we are using
  - Every publish goes through `scripts/release/publish.mts`, which refuses to
    publish a version that does not belong to the branch's release line, for
    example a prerelease to `latest` or a stable version to `beta`
  - [Known issue about the release process](https://getstream.slack.com/archives/C04ATV49DU3/p1687161389232829)
- Deploy documentation to the [production site](https://getstream.io/video/docs/). An exception is the Node.js documentation, which needs to be deployed separately ([see Client section](#client) for more details).
- Trigger a sample-app deploy on the same branch. Whether an app reaches
  production depends on its `production-branch` in
  `.github/workflows/deploy-react-sample-apps.yml`: pronto, pronto-staging and
  the video demo deploy from `main` on every push, and pronto-sales after a
  release from `main`. The other sample apps deploy from `release-v1`, so they
  stay on v1. Every other ref gets a preview deployment.

App-store releases of the React Native dogfood app run only from `release-v1`,
since the app builds the SDKs from workspace source and store builds must ship
v1.
