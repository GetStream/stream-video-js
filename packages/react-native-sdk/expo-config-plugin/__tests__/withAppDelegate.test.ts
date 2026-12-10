import * as fs from 'fs';
import { getFixture } from '../fixtures/index';
import withAppDelegate from '../src/withAppDelegate';
import { ExpoConfig } from '@expo/config-types';
import { ConfigProps } from '../src/common/types';

// Define a custom type that extends ExpoConfig
interface CustomExpoConfig extends ExpoConfig {
  modResults: {
    language: string;
    contents: string;
  };
  modRequest: {
    projectRoot: string;
  };
}

// the real withAppDelegate doesnt return the updated config
// so we mock it to return the updated config using the callback we pass in the actual implementation
jest.mock('@expo/config-plugins', () => {
  const originalModule = jest.requireActual('@expo/config-plugins');
  return {
    ...originalModule,
    withAppDelegate: jest.fn((config, callback) => {
      const updatedConfig: CustomExpoConfig = callback(
        config as CustomExpoConfig,
      );
      return updatedConfig;
    }),
  };
});

const ExpoModulesAppDelegateSwift = getFixture('AppDelegate.swift');

describe('withStreamVideoReactNativeSDKAppDelegate', () => {
  it('swift - should not modify config if push is not enabled', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'swift',
        contents: ExpoModulesAppDelegateSwift,
      },
      modRequest: {
        projectRoot: '.',
      },
    };

    const props: ConfigProps = {};
    const updatedConfig = withAppDelegate(config, props) as CustomExpoConfig;

    expect(
      updatedConfig.modResults.contents === config.modResults.contents,
    ).toBeTruthy();
  });

  let modifiedConfigSwift: CustomExpoConfig | undefined;
  it('swift - should modify config as per props', () => {
    // Prepare a mock config
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'swift',
        contents: ExpoModulesAppDelegateSwift,
      },
      modRequest: {
        projectRoot: '.',
      },
    };

    const props: ConfigProps = {
      iOSEnableMultitaskingCameraAccess: true,
      addNoiseCancellation: true,
      ringing: true,
    };

    const updatedConfig = withAppDelegate(config, props) as CustomExpoConfig;

    // Check Swift imports
    expect(updatedConfig.modResults.contents).toMatch(
      /^import stream_io_noise_cancellation_react_native/m,
    );
    expect(updatedConfig.modResults.contents).toMatch(
      /NoiseCancellationManager.getInstance/,
    );
    // Swift module imports (CocoaPods + SPM) instead of bridging-header imports
    expect(updatedConfig.modResults.contents).toMatch(
      /^import stream_react_native_webrtc$/m,
    );
    expect(updatedConfig.modResults.contents).toMatch(/^import WebRTC$/m);
    expect(updatedConfig.modResults.contents).toMatch(
      /^import stream_video_react_native/m,
    );
    // Check Swift implementation
    expect(updatedConfig.modResults.contents).toMatch(
      /options.enableMultitaskingCameraAccess = true/,
    );

    // Managed-mode VoIP registration: the SDK owns the PKPushRegistry delegate
    // internally, so the AppDelegate shouldn't have PushKit imports,
    // PKPushRegistryDelegate conformance, or any pushRegistry(...) methods.
    expect(updatedConfig.modResults.contents).toMatch(
      /StreamVideoReactNative\.voipRegistration\(\)/,
    );
    // CallKit Recents call-backs are forwarded from the continue-user-activity method.
    expect(updatedConfig.modResults.contents).toMatch(
      /continue userActivity: NSUserActivity,[\s\S]*?_ = StreamVideoReactNative\.handle\(userActivity\)/,
    );
    expect(updatedConfig.modResults.contents).not.toMatch(/^import PushKit/m);
    expect(updatedConfig.modResults.contents).not.toContain(
      'PKPushRegistryDelegate',
    );
    expect(updatedConfig.modResults.contents).not.toContain(
      'func pushRegistry(',
    );

    modifiedConfigSwift = updatedConfig;
  });

  it('swift - should not modify config if already added', () => {
    const props: ConfigProps = {
      iOSEnableMultitaskingCameraAccess: true,
      ringing: true,
    };

    const updatedConfig = withAppDelegate(
      modifiedConfigSwift!,
      props,
    ) as CustomExpoConfig;

    expect(
      modifiedConfigSwift!.modResults.contents ===
        updatedConfig.modResults.contents,
    ).toBeTruthy();
  });

  it('swift - imports only the modules the generated code uses', () => {
    const run = (props: ConfigProps) => {
      const config: CustomExpoConfig = {
        name: 'test-app',
        slug: 'test-app',
        modResults: {
          language: 'swift',
          contents: ExpoModulesAppDelegateSwift,
        },
        modRequest: {
          projectRoot: '.',
        },
      };
      return (withAppDelegate(config, props) as CustomExpoConfig).modResults
        .contents;
    };

    const ringingOnly = run({ ringing: true });
    expect(ringingOnly).toMatch(/^import WebRTC$/m);
    expect(ringingOnly).toMatch(/^import stream_video_react_native$/m);
    expect(ringingOnly).not.toMatch(/^import stream_react_native_webrtc$/m);
    expect(ringingOnly).not.toMatch(/WebRTCModuleOptions/);

    const multitaskingOnly = run({ iOSEnableMultitaskingCameraAccess: true });
    expect(multitaskingOnly).toMatch(/^import WebRTC$/m);
    expect(multitaskingOnly).toMatch(/^import stream_react_native_webrtc$/m);
    expect(multitaskingOnly).toMatch(/WebRTCModuleOptions\.sharedInstance\(\)/);
    expect(multitaskingOnly).not.toMatch(/^import stream_video_react_native$/m);
    expect(multitaskingOnly).not.toMatch(/StreamVideoReactNative\./);
  });

  it('swift - always imports WebRTC once when the AppDelegate is modified', () => {
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'swift',
        contents: ExpoModulesAppDelegateSwift,
      },
      modRequest: {
        projectRoot: '.',
      },
    };
    const contents = (
      withAppDelegate(config, {
        addNoiseCancellation: true,
      }) as CustomExpoConfig
    ).modResults.contents;
    expect(contents.match(/^import WebRTC$/gm)).toHaveLength(1);
  });

  it('swift - does not write to the Swift bridging header', () => {
    const writeFileSync = jest.spyOn(fs, 'writeFileSync');
    const writeFile = jest.spyOn(fs.promises, 'writeFile');
    try {
      const config: CustomExpoConfig = {
        name: 'test-app',
        slug: 'test-app',
        modResults: {
          language: 'swift',
          contents: ExpoModulesAppDelegateSwift,
        },
        modRequest: {
          projectRoot: '.',
        },
      };
      withAppDelegate(config, {
        iOSEnableMultitaskingCameraAccess: true,
        addNoiseCancellation: true,
        ringing: true,
      });
      expect(writeFileSync).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      writeFileSync.mockRestore();
      writeFile.mockRestore();
    }
  });

  it('swift - adds the continue user activity method when the template has none', () => {
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'swift',
        contents: getFixture('AppDelegateSceneLifecycle.swift'),
      },
      modRequest: {
        projectRoot: '.',
      },
    };

    const updated = (
      withAppDelegate(config, { ringing: true }) as CustomExpoConfig
    ).modResults.contents;

    // added inside AppDelegate, after didFinishLaunchingWithOptions
    expect(updated).toMatch(
      /didFinishLaunchingWithOptions: launchOptions\)\n {2}\}\n\n {2}public override func application\(\n {4}_ application: UIApplication,\n {4}continue userActivity: NSUserActivity,[\s\S]*?_ = StreamVideoReactNative\.handle\(userActivity\)\n {4}return super\.application\(application, continue: userActivity, restorationHandler: restorationHandler\)\n {2}\}\n\}\n\nclass ReactNativeDelegate/,
    );
    expect(updated).not.toContain('extension AppDelegate');
    expect(updated.match(/continue userActivity/g)).toHaveLength(1);
  });

  it('should throw a descriptive error for an Objective-C AppDelegate', () => {
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'objcpp',
        contents: '@implementation AppDelegate\n@end',
      },
      modRequest: {
        projectRoot: '.',
      },
    };
    expect(() => withAppDelegate(config, { ringing: true })).toThrow(/Swift/);
  });

  it('swift - should throw error for a malformed AppDelegate', () => {
    const config: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: {
        language: 'swift',
        // malformed contents
        contents: 'blabla',
      },
      modRequest: {
        projectRoot: '.',
      },
    };
    expect(() => withAppDelegate(config, { ringing: true })).toThrow();
  });
});
