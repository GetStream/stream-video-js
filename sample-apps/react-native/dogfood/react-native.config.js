const fs = require('fs');
const path = require('path');

// `scripts/ios-spm-build.sh` sets STREAM_VIDEO_SPM_ONLY=1 to build a copy of this
// app with Swift Package Manager. SPM cannot link a library without a
// Package.swift, so those are dropped from iOS autolinking in that mode.
const spmOnly = process.env.STREAM_VIDEO_SPM_ONLY === '1';
// Required by the SDK and ship no Package.swift: kept in SPM autolinking,
// `scripts/ios-spm-build.sh` generates one with `react-native spm scaffold`.
const SPM_SCAFFOLDED = ['@react-native-community/netinfo', 'react-native-svg'];

const dependencies = {
  '@react-native-firebase/app': {
    platforms: {
      ios: null,
    },
  },
  '@react-native-firebase/messaging': {
    platforms: {
      ios: null,
    },
  },
};

if (spmOnly) {
  const { dependencies: deps = {} } = require('./package.json');
  const excluded = [];
  for (const name of Object.keys(deps)) {
    if (name === 'react-native' || SPM_SCAFFOLDED.includes(name)) continue;
    let root;
    try {
      root = path.dirname(
        require.resolve(`${name}/package.json`, { paths: [__dirname] }),
      );
    } catch {
      continue;
    }
    const hasManifest = ['Package.swift', 'ios/Package.swift'].some((file) =>
      fs.existsSync(path.join(root, file)),
    );
    const hasIosCode =
      fs.existsSync(path.join(root, 'ios')) ||
      fs.readdirSync(root).some((file) => file.endsWith('.podspec'));
    if (hasManifest || !hasIosCode) continue;
    excluded.push(name);
    dependencies[name] = {
      ...dependencies[name],
      platforms: { ...dependencies[name]?.platforms, ios: null },
    };
  }
  // the CLI loads this file many times per command, log once per process tree
  if (!process.env.STREAM_VIDEO_SPM_EXCLUDED_LOGGED) {
    process.env.STREAM_VIDEO_SPM_EXCLUDED_LOGGED = '1';
    console.warn(
      `[STREAM_VIDEO_SPM_ONLY] iOS autolinking excludes (no Package.swift): ${excluded.join(', ')}; scaffolded: ${SPM_SCAFFOLDED.join(', ')}`,
    );
  }
}

module.exports = {
  project: {
    ios: {
      automaticPodsInstallation: !spmOnly,
    },
  },
  dependencies,
};
