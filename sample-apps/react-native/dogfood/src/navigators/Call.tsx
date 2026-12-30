import { useCallback, useEffect, useState } from 'react';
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

  // Switching the displayed call runs its leave cleanup. Keep it selected
  // while another incoming call is waiting, regardless of list order.
  const [selected, setSelected] = useState<StreamCallType>();
  const currentCall =
    selected && calls.includes(selected) ? selected : calls[0];
  if (selected !== currentCall) setSelected(currentCall);

  const customCallContent = useCallback(() => {
    return (
      <LayoutProvider>
        <ActiveCall
          onCallEnded={() => {}}
          onHangupCallHandler={() => currentCall?.leave()}
        />
      </LayoutProvider>
    );
  }, [currentCall]);

  if (!currentCall) {
    return null;
  }

  return (
    <StreamCall call={currentCall}>
      <CallLeaveOnUnmount call={currentCall} />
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
