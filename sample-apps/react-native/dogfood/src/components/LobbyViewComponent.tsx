import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useTheme } from '@stream-io/video-react-native-sdk';
import React, { useMemo } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { MeetingStackParamList } from '../../types';
import { useOrientation } from '../hooks/useOrientation';
import { NavigationHeader } from './NavigationHeader';
import { Lobby } from './Lobby';

type LobbyViewComponentType = NativeStackScreenProps<
  MeetingStackParamList,
  'MeetingScreen' | 'GuestMeetingScreen'
> & {
  callId: string;
  onJoinCallHandler: () => void;
  onCloseHandler: () => void;
};

export const LobbyViewComponent = ({
  onJoinCallHandler,
  route,
  navigation,
}: LobbyViewComponentType) => {
  const orientation = useOrientation();
  const styles = useStyles();

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <NavigationHeader route={route} navigation={navigation} options={{}} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Lobby
          style={styles.lobby}
          onJoinCallHandler={onJoinCallHandler}
          landscape={orientation === 'landscape'}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const useStyles = () => {
  const {
    theme: { semantics },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: semantics.backgroundCoreApp,
        },
        content: {
          flexGrow: 1,
        },
        lobby: {
          paddingHorizontal: 16,
        },
      }),
    [semantics],
  );
};
