import { getFixture } from '../fixtures/index';
import withMainActivity from '../src/withMainActivity';
import type { ExpoConfig } from '@expo/config-types';
import type { ConfigProps } from '../src/common/types';

// Define a custom type that extends ExpoConfig
interface CustomExpoConfig extends ExpoConfig {
  modResults: {
    language: string;
    contents: string;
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

const ExpoModulesMainActivity = getFixture('MainActivity.kt');

describe('withStreamVideoReactNativeSDKMainActivity', () => {
  it('should modify config as per props', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'kt',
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
        language: 'kt',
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
      /StreamVideoReactNative.canAutoEnterPictureInPictureMode/,
      /options.enableMediaProjectionService = true/,
      /StreamVideoReactNative.setupCallActivity/,
    ];

    commonAssertions.forEach((regex) => {
      expect(updatedConfig.modResults.contents).toMatch(regex);
      expect(updatedConfig2.modResults.contents).not.toMatch(regex);
    });
  });

  it('ends the call and keeps the app open when PiP is closed', () => {
    const config = {
      name: 'test-app',
      slug: 'test-app',
      modResults: { language: 'kt', contents: ExpoModulesMainActivity },
    } as CustomExpoConfig;
    const { contents } = (withMainActivity(config, {}) as CustomExpoConfig)
      .modResults;
    expect(contents).toContain(
      'StreamVideoReactNative.onPictureInPictureClosed()',
    );
    expect(contents).not.toContain('finishAndRemoveTask');
  });

  it('should throw a descriptive error for a Java MainActivity', () => {
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'java',
        contents: ExpoModulesMainActivity,
      },
    };
    expect(() => withMainActivity(config, {})).toThrow(/Kotlin/);
  });

  it('should throw error for malformed main activity', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'kt',
        // malformed contents
        contents: 'blabla',
      },
    };
    const props: ConfigProps = {
      androidPictureInPicture: true,
    };
    expect(() => withMainActivity(config, props)).toThrow();
  });
});
