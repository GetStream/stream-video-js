import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  CallContent,
  CallingState,
  NoiseCancellationProvider,
  BackgroundFiltersProvider,
  useCall,
  useCallCallingState,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { AuthProgressLoader } from './AuthProgressLoader';
import { CallControlsComponent } from './CallControlsComponent';
import { CallId } from './CallId';
import { Lobby } from './Lobby';
import { SafeAreaView } from 'react-native-safe-area-context';

export const MeetingUI = () => {
  const callingState = useCallCallingState();

  const call = useCall();

  const {
    theme: { semantics },
  } = useTheme();

  // Leave the call if the call is not left and the component is unmounted.
  useEffect(() => {
    return () => {
      if (call && call.state.callingState !== CallingState.LEFT) {
        call.leave();
      }
    };
  }, [call]);

  if (callingState === CallingState.IDLE) {
    return <Lobby />;
  } else if (callingState === CallingState.JOINING) {
    return <AuthProgressLoader />;
  }
  return (
    <NoiseCancellationProvider>
      <BackgroundFiltersProvider>
        <SafeAreaView
          style={[
            styles.container,
            { backgroundColor: semantics.backgroundCoreApp },
          ]}
        >
          <CallContent
            CallControls={CallControlsComponent}
            iOSPiPIncludeLocalParticipantVideo={true}
          />
          <CallId />
        </SafeAreaView>
      </BackgroundFiltersProvider>
    </NoiseCancellationProvider>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
