const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../../..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
  // The SDK is bundled from source, so its unhoisted deps resolve here. Last,
  // so react/react-native stay single-copy.
  path.resolve(workspaceRoot, 'packages/react-native-sdk/node_modules'),
  // @stream-io/i18n's deps stay nested under it (its optional react peer
  // differs per app), so they are unreachable without hierarchical lookup.
  path.resolve(workspaceRoot, 'node_modules/@stream-io/i18n/node_modules'),
];

config.resolver.disableHierarchicalLookup = true;

// The workspace root has react-native-video (dogfood, SDK tests), but this app
// doesn't link it natively: resolve it to an empty module, so the SDK plays
// HLS with expo-video, as in an app that only installs expo-video.
const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'react-native-video') {
    return { type: 'empty' };
  }
  const resolve = upstreamResolveRequest ?? context.resolveRequest;
  return resolve(context, moduleName, platform);
};

module.exports = config;
