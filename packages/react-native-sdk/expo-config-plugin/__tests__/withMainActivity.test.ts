import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { getFixture } from '../fixtures/index';
import withMainActivity from '../src/withMainActivity';
import { ExpoConfig } from '@expo/config-types';
import { ConfigProps } from '../src/common/types';

// Define a custom type that extends ExpoConfig
interface CustomExpoConfig extends ExpoConfig {
  modResults: {
    language: string;
    contents: string;
  };
  modRequest?: {
    projectRoot: string;
  };
}

// the real withMainActivity doesnt return the updated config
// so we mock it to return the updated config using the callback we pass in the actual implementation
jest.mock('@expo/config-plugins', () => {
  const originalModule = jest.requireActual('@expo/config-plugins');
  return {
    ...originalModule,
    withMainActivity: jest.fn((config, callback) => {
      const updatedConfig: CustomExpoConfig = callback(
        config as CustomExpoConfig,
      );
      return updatedConfig;
    }),
  };
});

const ExpoModulesMainActivity = getFixture('MainActivity.java');

describe('withStreamVideoReactNativeSDKAppDelegate', () => {
  it('should modify config as per props', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'java',
        contents: ExpoModulesMainActivity,
      },
    };

    const props: ConfigProps = {
      androidPictureInPicture: true,
      enableScreenshare: true,
      ringing: true,
    };

    const updatedConfig = withMainActivity(config, props) as CustomExpoConfig;

    const props2: ConfigProps = {
      androidPictureInPicture: false,
      enableScreenshare: false,
    };

    const config2: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'java',
        contents: ExpoModulesMainActivity,
      },
    };

    const updatedConfig2 = withMainActivity(
      config2,
      props2,
    ) as CustomExpoConfig;

    expect(updatedConfig.modResults.contents).toMatch(
      /StreamVideoReactNative.onPictureInPictureModeChanged/,
    );

    const commonAssertions = [
      /StreamVideoReactNative.Companion.getCanAutoEnterPictureInPictureMode/,
      /options.enableMediaProjectionService = true/,
      /StreamVideoReactNative.setupCallActivity/,
    ];

    commonAssertions.forEach((regex) => {
      expect(updatedConfig.modResults.contents).toMatch(regex);
      expect(updatedConfig2.modResults.contents).not.toMatch(regex);
    });
  });

  it('should throw error for malformed manifest and unsupported language', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'java',
        // malformed contents
        contents: 'blabla',
      },
    };
    const props: ConfigProps = {
      androidPictureInPicture: true,
    };
    expect(() => withMainActivity(config, props)).toThrow();
  });

  describe('Kotlin MainActivity', () => {
    const KotlinMainActivity = `package io.getstream.expovideosample

import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;

    /**
     * Runs the plugin on a Kotlin MainActivity inside a throwaway app folder
     * that holds `files`. The folder is removed even when an assertion fails.
     */
    const runOnKotlinMainActivity = (files: Record<string, string>) => {
      const projectRoot = fs.mkdtempSync(path.join(tmpdir(), 'stream-plugin-'));
      try {
        for (const [relativePath, contents] of Object.entries(files)) {
          const target = path.join(projectRoot, relativePath);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, contents);
        }
        const config: CustomExpoConfig = {
          name: 'test-app',
          slug: 'test-app',
          modRequest: { projectRoot },
          modResults: { language: 'kt', contents: KotlinMainActivity },
        };
        const props: ConfigProps = { androidPictureInPicture: true };
        const updated = withMainActivity(config, props) as CustomExpoConfig;
        return updated.modResults.contents;
      } finally {
        fs.rmSync(projectRoot, { recursive: true, force: true });
      }
    };

    it('ends the active call through callingx when the PiP window is closed and callingx is installed', () => {
      const contents = runOnKotlinMainActivity({
        'package.json': JSON.stringify({
          dependencies: { '@stream-io/react-native-callingx': '^0.11.4' },
        }),
      });

      expect(contents).toMatch(/^import android\.content\.Intent$/m);
      expect(contents).toMatch(
        /^import io\.getstream\.rn\.callingx\.CallingxModuleImpl$/m,
      );
      expect(contents).toMatch(
        /^import io\.getstream\.rn\.callingx\.repo\.CallRepositoryFactory$/m,
      );
      expect(contents).toMatch(/CallRepositoryFactory\.getExisting\(\)/);
      expect(contents).toMatch(/Intent\(CallingxModuleImpl\.CALL_END_ACTION\)/);
      expect(contents).not.toMatch(/finishAndRemoveTask/);
    });

    it('removes the app from Recents when the PiP window is closed and callingx is not installed', () => {
      const contents = runOnKotlinMainActivity({ 'package.json': '{}' });

      expect(contents).not.toMatch(/io\.getstream\.rn\.callingx/);
      expect(contents).not.toMatch(/CallRepositoryFactory/);
      expect(contents).not.toMatch(/CallingxModuleImpl/);
      // returns right after finishing, so the SDK is not told about the PiP change, as before
      expect(contents).toMatch(/finishAndRemoveTask\(\)\s*\n\s*return\n/);
      // the PiP change is still passed to the SDK in every other case
      expect(contents).toMatch(
        /StreamVideoReactNative\.onPictureInPictureModeChanged\(isInPictureInPictureMode, newConfig\)/,
      );
    });
  });
});
