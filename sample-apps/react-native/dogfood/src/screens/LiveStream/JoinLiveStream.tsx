import { useTheme } from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../../hooks/useAppI18n';
import { useMemo, useState } from 'react';
import type { ViewStyle } from 'react-native';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useAppGlobalStoreValue } from '../../contexts/AppContext';
import { TextInput } from '../../components/TextInput';
import { randomId } from '../../modules/helpers/randomId';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { LiveStreamParamList } from '../../../types';
import { useOrientation } from '../../hooks/useOrientation';
import QRCode from '../../assets/QRCode';
import { Button } from '@stream-io/video-react-native-sdk/src/components';

type JoinLiveStreamScreenProps = NativeStackScreenProps<
  LiveStreamParamList,
  'JoinLiveStream'
>;

export const JoinLiveStream = ({
  navigation,
  route,
}: JoinLiveStreamScreenProps) => {
  const styles = useStyles();
  const {
    theme: { semantics },
  } = useTheme();
  const userImageUrl = useAppGlobalStoreValue((store) => store.userImageUrl);
  const userId = useAppGlobalStoreValue((store) => store.userId);
  const userName = useAppGlobalStoreValue((store) => store.userName);
  const { t } = useAppI18n();
  const orientation = useOrientation();
  const {
    params: { mode, scannedCallId },
  } = route;
  const [callId, setCallId] = useState<string>(
    mode === 'host' ? randomId() : '',
  );
  const [enableHlsPlayback, setEnableHlsPlayback] = useState(false);
  const [transcodeMode, setTranscodeMode] = useState(false);

  const enterBackstageHandler = () => {
    navigation.navigate('HostLiveStream', { callId, transcodeMode });
  };

  const joinLiveStreamHandler = () => {
    navigation.navigate('ViewerLiveStream', { callId, enableHlsPlayback });
  };

  const openQRScanner = () => {
    navigation.navigate('QRScanner', {
      onScan: (id) => {
        setCallId(id);
      },
    });
  };

  if (callId !== scannedCallId && scannedCallId) {
    setCallId(scannedCallId);
  }

  const landscapeStyles: ViewStyle = {
    flexDirection: orientation === 'landscape' ? 'row' : 'column',
  };

  // Allows only alphabets, numbers, -(hyphen) and _(underscore)
  const callIdRegex = /^[A-Za-z0-9_-]*$/g;
  const isValidCallId = callId && callId.match(callIdRegex);
  const isHost = mode === 'host';

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[styles.container, landscapeStyles]}
    >
      <View style={styles.topContainer}>
        <Image source={{ uri: userImageUrl }} style={styles.logo} />
        <View>
          <Text style={styles.title}>
            {t('joinLivestream.greeting.title', 'Hello, {{ userName }}', {
              userName: userName || userId,
            })}
          </Text>
          <Text style={styles.subTitle}>
            {mode === 'host'
              ? t(
                  'joinLivestream.host.description',
                  'Start a livestream by entering the call ID.',
                )
              : t(
                  'joinLivestream.viewer.description',
                  'Join/View a live stream by entering the call ID.',
                )}
          </Text>
        </View>
      </View>
      <View style={styles.bottomContainer}>
        <View style={styles.createCall}>
          <View style={styles.inputContainer}>
            <TextInput
              placeholder={t('joinLivestream.callId.label', 'Livestream ID')}
              value={callId}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(text) => {
                setCallId(text.trim().split(' ').join('-'));
              }}
              style={styles.input}
            />
            {!isHost && (
              <TouchableOpacity
                onPress={openQRScanner}
                style={styles.qrIconButton}
              >
                <QRCode
                  width={20}
                  height={20}
                  fill={semantics.textPrimary?.toString()}
                />
              </TouchableOpacity>
            )}
          </View>
        </View>
        {isHost && (
          <View style={styles.toggle}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>
                {t('joinLivestream.transcode.label', 'Transcode mode')}
              </Text>
              <Text style={styles.toggleDescription}>
                {t(
                  'joinLivestream.transcode.description',
                  'Publish one high-quality layer; the server builds the quality ladder. Applies only when the call type allows it',
                )}
              </Text>
            </View>
            <Switch value={transcodeMode} onValueChange={setTranscodeMode} />
          </View>
        )}
        {!isHost && (
          <View style={styles.toggle}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>
                {t('joinLivestream.hls.label', 'Prefer HLS playback')}
              </Text>
              <Text style={styles.toggleDescription}>
                {t(
                  'joinLivestream.hls.description',
                  'The server decides at join time, from the call type settings',
                )}
              </Text>
            </View>
            <Switch
              value={enableHlsPlayback}
              onValueChange={setEnableHlsPlayback}
            />
          </View>
        )}
        <View style={styles.buttonContainer}>
          {isHost ? (
            <Button
              onPress={enterBackstageHandler}
              text={t('joinLivestream.start.label', 'Start Livestream')}
              size="large"
              disabled={!isValidCallId}
            />
          ) : (
            <Button
              onPress={joinLiveStreamHandler}
              text={t('joinLivestream.join.label', 'Join Livestream')}
              size="large"
              disabled={!isValidCallId}
            />
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
};

const useStyles = () => {
  const {
    theme: { semantics, primitives },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          padding: primitives.spacingLg,
          backgroundColor: semantics.backgroundCoreApp,
          flex: 1,
          justifyContent: 'space-evenly',
        },
        topContainer: {
          flex: 1,
          justifyContent: 'center',
        },
        logo: {
          height: 100,
          width: 100,
          borderRadius: 50,
          alignSelf: 'center',
        },
        title: {
          fontSize: 30,
          color: semantics.textPrimary,
          fontWeight: '500',
          textAlign: 'center',
          marginTop: primitives.spacingLg,
        },
        subTitle: {
          color: semantics.textSecondary,
          fontSize: 16,
          textAlign: 'center',
          marginHorizontal: primitives.spacingXl,
        },
        bottomContainer: {
          flex: 1,
          justifyContent: 'center',
        },
        createCall: {
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        },
        inputContainer: {
          flexDirection: 'row',
          alignItems: 'center',
          position: 'relative',
          flex: 1,
        },
        input: {
          paddingRight: 50,
        },
        qrIconButton: {
          position: 'absolute',
          right: 10,
          height: 35,
          width: 35,
          borderRadius: 8,
          justifyContent: 'center',
          alignItems: 'center',
        },
        buttonContainer: {
          marginTop: primitives.spacingMd,
        },
        toggle: {
          flexDirection: 'row',
          alignItems: 'center',
          marginTop: primitives.spacingMd,
        },
        toggleText: {
          flex: 1,
          marginRight: primitives.spacingMd,
        },
        toggleLabel: {
          color: semantics.textPrimary,
          fontSize: 16,
        },
        toggleDescription: {
          color: semantics.textSecondary,
          fontSize: 12,
        },
        noIdText: {
          color: semantics.textPrimary,
          marginTop: primitives.spacingLg,
          fontSize: 12,
          textAlign: 'left',
        },
      }),
    [primitives, semantics],
  );
};
