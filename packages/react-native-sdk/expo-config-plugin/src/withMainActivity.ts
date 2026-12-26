import { type ConfigPlugin, withMainActivity } from '@expo/config-plugins';
import {
  addImports,
  appendContentsInsideDeclarationBlock,
} from '@expo/config-plugins/build/android/codeMod';
import { type ConfigProps } from './common/types';
import addNewLinesToMainActivity from './common/addNewLinesToMainActivity';
import { isPackageUsedByApp } from './withAndroidMessagingService';

const withStreamVideoReactNativeSDKMainActivity: ConfigPlugin<ConfigProps> = (
  configuration,
  props,
) => {
  return withMainActivity(configuration, (config) => {
    const isMainActivityJava = config.modResults.language === 'java';
    // callingx is an optional dependency. The code that ends the call when the user closes the
    // PiP window imports callingx classes, so add it only when the app has callingx installed.
    // Otherwise MainActivity.kt would not compile.
    const useCallingx =
      !isMainActivityJava &&
      isPackageUsedByApp(
        '@stream-io/react-native-callingx',
        config.modRequest.projectRoot,
      );

    config.modResults.contents = addImports(
      config.modResults.contents,
      [
        'com.streamvideo.reactnative.StreamVideoReactNative',
        'android.os.Build',
        'android.content.res.Configuration',
        'androidx.lifecycle.Lifecycle',
        'com.oney.WebRTCModule.WebRTCModuleOptions',
        // Kotlin MainActivity with callingx installed: used to end the active call when the user closes the PiP window
        ...(useCallingx
          ? [
              'android.content.Intent',
              'io.getstream.rn.callingx.CallingxModuleImpl',
              'io.getstream.rn.callingx.repo.CallRepositoryFactory',
            ]
          : []),
      ],
      isMainActivityJava,
    );
    config.modResults.contents = addOnPictureInPictureModeChanged(
      config.modResults.contents,
      isMainActivityJava,
      useCallingx,
    );
    if (props?.androidPictureInPicture) {
      config.modResults.contents = addOnUserLeaveHint(
        config.modResults.contents,
        isMainActivityJava,
      );
    }
    if (props?.enableScreenshare) {
      config.modResults.contents = addInsideOnCreateScreenshare(
        config.modResults.contents,
        isMainActivityJava,
      );
    }

    if (props?.ringing) {
      config.modResults.contents = addInsideOnCreateLockscreen(
        config.modResults.contents,
        isMainActivityJava,
      );
    }

    return config;
  });
};

function addOnPictureInPictureModeChanged(
  contents: string,
  isJava: boolean,
  useCallingx: boolean,
) {
  if (
    !contents.includes(
      'StreamVideoReactNative.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)',
    )
  ) {
    let statementToInsert = '';

    if (isJava) {
      statementToInsert = `
      @Override
      public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
          super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
          if (isFinishing()) {
            return;
          }
          if (lifecycleOwner.getLifecycle().getCurrentState() == Lifecycle.State.CREATED) {
              // When user clicks on Close button of PIP
              finishAndRemoveTask();
          } else {
              StreamVideoReactNative.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
          }
      }`;
    } else {
      // Kotlin
      // When the user closes the PiP window, end the active callingx call the same way the
      // notification's hang-up button does: the SDK then leaves the call.
      // With callingx, we don't call finishAndRemoveTask(), so the app stays in Recents.
      const onClose = useCallingx
        ? `val activeCall = CallRepositoryFactory.getExisting()?.calls?.value?.values?.firstOrNull { it.isActive }
            activeCall?.id?.let { callId ->
                sendBroadcast(
                    Intent(CallingxModuleImpl.CALL_END_ACTION)
                        .setPackage(packageName)
                        .putExtra(CallingxModuleImpl.EXTRA_CALL_ID, callId)
                        .putExtra(CallingxModuleImpl.EXTRA_SOURCE, "sys")
                        .putExtra(CallingxModuleImpl.EXTRA_DISCONNECT_CAUSE, "local")
                )
            }`
        : `// Without callingx, keep the old behaviour: finish the activity, which ends the call,
            // and remove the app from Recents. As before, don't tell the SDK about the PiP change.
            // We will remove this soon.
            finishAndRemoveTask()
            return`;
      statementToInsert = `         
      override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode)
        if (isFinishing) {
          return
        }
        if (lifecycle.currentState === Lifecycle.State.CREATED) {
            // when user clicks on Close button of PIP
            ${onClose}
        }
        StreamVideoReactNative.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
      }`;
    }

    contents = addNewLinesToMainActivity(
      contents,
      statementToInsert.trim().split('\n'),
    );
  }
  return contents;
}

function addOnUserLeaveHint(contents: string, isJava: boolean) {
  let statementToInsert = '';

  if (isJava) {
    if (
      !contents.includes(
        'StreamVideoReactNative.Companion.getCanAutoEnterPictureInPictureMode',
      )
    ) {
      statementToInsert = `
      @Override
      protected void onUserLeaveHint() {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
              Build.VERSION.SDK_INT < Build.VERSION_CODES.S &&
              StreamVideoReactNative.Companion.getCanAutoEnterPictureInPictureMode()) {
              Configuration config = getResources().getConfiguration();
              onPictureInPictureModeChanged(true, config);
          }
      }`;
    }
  } else {
    if (
      !contents.includes(
        'StreamVideoReactNative.canAutoEnterPictureInPictureMode',
      )
    ) {
      statementToInsert = `           
      override fun onUserLeaveHint() {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
              Build.VERSION.SDK_INT < Build.VERSION_CODES.S &&
              StreamVideoReactNative.canAutoEnterPictureInPictureMode) {
              val config = resources.configuration
              onPictureInPictureModeChanged(true,  config)
          }
      }`;
    }
  }

  if (statementToInsert) {
    contents = addNewLinesToMainActivity(
      contents,
      statementToInsert.trim().split('\n'),
    );
  }

  return contents;
}

function addInsideOnCreateScreenshare(contents: string, isJava: boolean) {
  const addScreenShareServiceEnablerBlock = isJava
    ? `WebRTCModuleOptions options = WebRTCModuleOptions.getInstance();
    options.enableMediaProjectionService = true;
`
    : `val options: WebRTCModuleOptions = WebRTCModuleOptions.getInstance()
    options.enableMediaProjectionService = true
`;
  if (!contents.includes('options.enableMediaProjectionService = true')) {
    contents = appendContentsInsideDeclarationBlock(
      contents,
      'onCreate',
      addScreenShareServiceEnablerBlock,
    );
  }
  return contents;
}

function addInsideOnCreateLockscreen(contents: string, isJava: boolean) {
  const addLockscreenServiceEnablerBlock = isJava
    ? `StreamVideoReactNative.setupCallActivity(this);`
    : `StreamVideoReactNative.setupCallActivity(this)`;
  if (!contents.includes('StreamVideoReactNative.setupCallActivity')) {
    contents = appendContentsInsideDeclarationBlock(
      contents,
      'onCreate',
      addLockscreenServiceEnablerBlock,
    );
  }
  return contents;
}
export default withStreamVideoReactNativeSDKMainActivity;
