import { useCallback, useEffect } from 'react';
import JoinCallScreen from '../screens/Call/JoinCallScreen';

import type { Call as StreamCallType } from '@stream-io/video-react-native-sdk';
import {
  CallingState,
  RingingCallContent,
  StreamCall,
  useCalls,
} from '@stream-io/video-react-native-sdk';
import { StyleSheet, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { CallStackParamList } from '../../types';
import { NavigationHeader } from '../components/NavigationHeader';
import { useOrientation } from '../hooks/useOrientation';
import { ActiveCall } from '../components/ActiveCall';
import { LayoutProvider } from '../contexts/LayoutContext';
import { RingStateDebugPane } from '../components/Ringing/RingStateDebugPane';
import { useAppGlobalStoreValue } from '../contexts/AppContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const CallStack = createNativeStackNavigator<CallStackParamList>();

const Calls = () => {
  const calls = useCalls().filter((c) => c.ringing);
  const orientation = useOrientation();
  const insets = useSafeAreaInsets();
  const devMode = useAppGlobalStoreValue((store) => store.devMode);
  const showRingStateDebugPane = useAppGlobalStoreValue(
    (store) => store.showRingStateDebugPane,
  );

  const firstCall = calls.at(-1);

  const customCallContent = useCallback(() => {
    return (
      <LayoutProvider>
        <ActiveCall
          onCallEnded={() => {}}
          onHangupCallHandler={() => firstCall?.leave()}
        />
      </LayoutProvider>
    );
  }, [firstCall]);

  if (!firstCall) {
    return null;
  }

  return (
    <StreamCall call={firstCall}>
      <CallLeaveOnUnmount call={firstCall} />
      <View style={StyleSheet.absoluteFill}>
        <RingingCallContent
          landscape={orientation === 'landscape'}
          CallContent={customCallContent}
          insets={insets}
        />
        {(__DEV__ || devMode) && showRingStateDebugPane && (
          <RingStateDebugPane />
        )}
      </View>
    </StreamCall>
  );
};

const CallLeaveOnUnmount = ({ call }: { call: StreamCallType }) => {
  useEffect(() => {
    return () => {
      if (call && call.state.callingState !== CallingState.LEFT) {
        call.leave();
      }
    };
  }, [call]);
  return null;
};

export const Call = () => {
  return (
    <>
      <CallStack.Navigator>
        <CallStack.Screen
          name="JoinCallScreen"
          component={JoinCallScreen}
          options={{ header: NavigationHeader }}
        />
      </CallStack.Navigator>
      <Calls />
    </>
  );
};
