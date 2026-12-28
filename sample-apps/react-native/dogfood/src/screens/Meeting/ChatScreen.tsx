import { useEffect, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Channel,
  MessageComposer,
  MessageList,
  useChatContext,
} from 'stream-chat-react-native';
import { AuthenticationProgress } from '../../components/AuthenticatingProgress';
import type { Channel as ChannelType } from 'stream-chat';
import type { MeetingStackParamList } from '../../../types';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useHeaderHeight } from '@react-navigation/elements';
import { useTheme } from '@stream-io/video-react-native-sdk';
import {
  useAppGlobalStoreSetState,
  useAppGlobalStoreValue,
} from '../../contexts/AppContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type ChatScreenProps = NativeStackScreenProps<
  MeetingStackParamList,
  'ChatScreen'
>;

const ChannelHeader = () => {
  const styles = useStyles();
  const chatLabelNoted = useAppGlobalStoreValue(
    (store) => store.chatLabelNoted,
  );
  const appStoreSetState = useAppGlobalStoreSetState();
  const [isNoted, setIsNoted] = useState<boolean>(!!chatLabelNoted);

  if (isNoted) {
    return null;
  }

  return (
    <View style={styles.header}>
      <Text style={styles.headerText}>
        ℹ️ Messages are currently visible to anyone with the link and valid
        session.
      </Text>
      <Pressable
        style={styles.notedButton}
        onPress={() => {
          setIsNoted(true);
          appStoreSetState({ chatLabelNoted: true });
        }}
      >
        <Text style={styles.notedButtonText}>Noted</Text>
      </Pressable>
    </View>
  );
};

export const ChatScreen = ({ route }: ChatScreenProps) => {
  const styles = useStyles();
  const [channel, setChannel] = useState<ChannelType>();
  const { client } = useChatContext();
  const headerHeight = useHeaderHeight();
  const { bottom } = useSafeAreaInsets();

  const topInset =
    Platform.OS === 'android' ? bottom + headerHeight : headerHeight;

  const {
    params: { callId },
  } = route;
  const CHANNEL_TYPE = 'videocall';

  useEffect(() => {
    const newChannel = client.channel(CHANNEL_TYPE, callId);
    setChannel(newChannel);
  }, [client, callId]);

  if (!channel) {
    return <AuthenticationProgress />;
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="default" />
      <Channel
        channel={channel}
        keyboardVerticalOffset={topInset}
        topInset={topInset}
      >
        <ChannelHeader />
        <MessageList />
        <MessageComposer />
      </Channel>
    </View>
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
          backgroundColor: semantics.backgroundCoreElevation2,
        },
        header: {
          padding: 10,
          flexDirection: 'row',
          backgroundColor: 'black',
        },
        headerText: { flex: 1, color: 'white' },
        notedButton: {
          backgroundColor: semantics.buttonPrimaryBg,
          justifyContent: 'center',
          padding: 10,
          borderRadius: 10,
          marginLeft: 10,
        },
        notedButtonText: {
          color: 'white',
          fontWeight: '500',
        },
      }),
    [semantics],
  );
};
