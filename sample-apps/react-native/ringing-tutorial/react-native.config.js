const fs = require('fs');
const path = require('path');

// `scripts/ios-spm-build.sh` sets STREAM_VIDEO_SPM_ONLY=1 to build a copy of this
// app with Swift Package Manager. SPM cannot link a library without a
// Package.swift, so those are dropped from iOS autolinking in that mode.
// Expo modules are not handled here: Expo autolinks them itself (see
// `expo.autolinking.exclude` in the copy's package.json). Without the env var
// this file is a no-op.
const spmOnly = process.env.STREAM_VIDEO_SPM_ONLY === '1';

const dependencies = {};

if (spmOnly) {
  // Also scans node_modules: transitive peers (e.g. masked-view via expo-router) are autolinked too.
  const modules = path.join(__dirname, 'node_modules');
  const names = [];
  for (const entry of fs.readdirSync(modules)) {
    if (entry.startsWith('.')) continue;
    if (entry.startsWith('@')) {
      for (const sub of fs.readdirSync(path.join(modules, entry))) {
        names.push(`${entry}/${sub}`);
      }
    } else {
      names.push(entry);
    }
  }
  const excluded = [];
  for (const name of names) {
    if (
      name === 'react-native' ||
      name === 'expo' ||
      name.startsWith('expo-') ||
      name.startsWith('@expo/')
    )
      continue;
    const root = path.join(modules, name);
    if (!fs.existsSync(path.join(root, 'package.json'))) continue;
    const hasManifest = ['Package.swift', 'ios/Package.swift'].some((file) =>
      fs.existsSync(path.join(root, file)),
    );
    const hasIosCode =
      fs.existsSync(path.join(root, 'ios')) ||
      fs.readdirSync(root).some((file) => file.endsWith('.podspec'));
    if (hasManifest || !hasIosCode) continue;
    excluded.push(name);
    dependencies[name] = { platforms: { ios: null } };
  }
  // the CLI loads this file many times per command, log once per process tree
  if (!process.env.STREAM_VIDEO_SPM_EXCLUDED_LOGGED) {
    process.env.STREAM_VIDEO_SPM_EXCLUDED_LOGGED = '1';
    console.warn(
      `[STREAM_VIDEO_SPM_ONLY] iOS autolinking excludes (no Package.swift): ${excluded.join(', ')}`,
    );
  }
}

module.exports = {
  dependencies,
};
