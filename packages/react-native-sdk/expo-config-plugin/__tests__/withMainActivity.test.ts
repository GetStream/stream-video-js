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

  it.each([
    { language: 'java', contents: ExpoModulesMainActivity },
    { language: 'kt', contents: 'class MainActivity : ReactActivity() {\n}' },
  ])(
    'tells the SDK that the PiP window was closed instead of removing the app ($language)',
    (modResults) => {
      const config: CustomExpoConfig = {
        name: 'test-app',
        slug: 'test-app',
        modResults,
      };

      const { contents } = (
        withMainActivity(config, {
          androidPictureInPicture: true,
        }) as CustomExpoConfig
      ).modResults;

      expect(contents).toContain(
        'StreamVideoReactNative.onPictureInPictureClosed()',
      );
      expect(contents).not.toContain('finishAndRemoveTask');
    },
  );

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
});
