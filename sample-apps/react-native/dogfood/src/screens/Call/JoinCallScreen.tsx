import { useCallback, useMemo, useState } from 'react';
import type { ViewStyle } from 'react-native';
import {
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useHeaderHeight } from '@react-navigation/elements';
import { useAppGlobalStoreValue } from '../../contexts/AppContext';
import type { MemberRequest } from '@stream-io/video-react-native-sdk';
import {
  useStreamVideoClient,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { TextInput } from '../../components/TextInput';
import { KnownUsers } from '../../constants/KnownUsers';
import { randomId } from '../../modules/helpers/randomId';
import { useOrientation } from '../../hooks/useOrientation';
import { getE2EESettingsOverride, isE2EEEnvironment } from '../../utils/e2ee';
import { E2EEKeyInput } from '../../components/E2EEKeyInput';
import { Button } from '@stream-io/video-react-native-sdk/src/components/utility/Button';
import { useAppI18n } from '../../hooks/useAppI18n';
import {
  ButtonTestIds,
  ComponentTestIds,
  InputTestIds,
} from '../../constants/TestIds';

const ENABLE_RING_PINNING = __DEV__;

const JoinCallScreen = () => {
  const allowEncryption = isE2EEEnvironment(
    useAppGlobalStoreValue((store) => store.appEnvironment),
  );
  const [ringingUserIdsText, setRingingUserIdsText] = useState<string>('');
  const [callType, setCallType] = useState<string>('default');
  const [pinnedCallId, setPinnedCallId] = useState<string>('');
  const userId = useAppGlobalStoreValue((store) => store.userId);
  const devMode = useAppGlobalStoreValue((store) => store.devMode);
  const [ringingUsers, setRingingUsers] = useState<string[]>([]);
  const videoClient = useStreamVideoClient();
  const { t } = useAppI18n();
  const orientation = useOrientation();
  const headerHeight = useHeaderHeight();
  const styles = useStyles();
  const [isLoading, setIsLoading] = useState(false);

  const startCallHandler = useCallback(async () => {
    Keyboard.dismiss();
    setIsLoading(true);
    let ringingUserIds = !ringingUserIdsText
      ? ringingUsers
      : ringingUserIdsText.split(',');

    // we also need to add our own user id in the members
    ringingUserIds = [...new Set([...ringingUserIds, userId])];

    try {
      const call = videoClient?.call(
        callType || 'default',
        pinnedCallId || randomId(),
      );
      await call?.getOrCreate({
        ring: true,
        video: true,
        data: {
          // more timeout to cancel the call automatically so that it works when callee's app is in quit state
          settings_override: {
            ring: {
              auto_cancel_timeout_ms: 30000,
              incoming_call_timeout_ms: 30000,
              missed_call_timeout_ms: 30000,
            },
            // Merged rather than assigned: the ring timeouts above are what make the
            // callee's quit-state case work, and encryption mode is frozen at
            // creation, so it has to be requested here or not at all.
            ...getE2EESettingsOverride(),
          },
          members: ringingUserIds.map<MemberRequest>((ringingUserId) => {
            return {
              user_id: ringingUserId,
            };
          }),
        },
      });
    } catch (error) {
      if (error instanceof Error) {
        Alert.alert('Error calling users', error.message);
      }
      console.log('Failed to createCall', error);
    } finally {
      setIsLoading(false);
    }
  }, [
    ringingUserIdsText,
    ringingUsers,
    videoClient,
    userId,
    callType,
    pinnedCallId,
  ]);

  const isRingingUserSelected = (userid: string) =>
    ringingUsers.find((ringingUser) => ringingUser === userid);

  const ringingUsersSetHandler = (userid: string) => {
    if (!isRingingUserSelected(userid)) {
      setRingingUsers((prevState) => [...prevState, userid]);
    } else {
      setRingingUsers(
        ringingUsers.filter((ringingUser) => ringingUser !== userid),
      );
    }
  };

  const landscapeStyles: ViewStyle = {
    flexDirection: orientation === 'landscape' ? 'row' : 'column',
  };

  const startCallDisabled =
    (ringingUserIdsText === '' && ringingUsers.length === 0) || isLoading;

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={headerHeight}
      >
        <ScrollView
          style={styles.container}
          testID={ComponentTestIds.RINGING_CALL_FORM}
          contentContainerStyle={[styles.scrollContent, landscapeStyles]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={true}
        >
          <View style={styles.topContainer}>
            <Text style={styles.headerText}>
              {t('joinCall.selectParticipants.title', 'Select Participants')}
            </Text>
            {KnownUsers.filter((user) => user.id !== userId).map((user) => {
              return (
                <Pressable
                  style={styles.participant}
                  key={user.id}
                  onPress={() => ringingUsersSetHandler(user.id)}
                >
                  <Image source={{ uri: user.image }} style={styles.avatar} />
                  <Text
                    style={[
                      styles.text,
                      isRingingUserSelected(user.id)
                        ? styles.selectedParticipant
                        : null,
                    ]}
                  >
                    {user.name + ' - id: ' + user.id}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.bottomContainer}>
            <View style={styles.orContainer}>
              <View style={styles.orSeparator} />
              <Text style={styles.orText}>{t('joinCall.or.label', 'OR')}</Text>
              <View style={styles.orSeparator} />
            </View>

            <View style={styles.inputContainer}>
              <TextInput
                testID={InputTestIds.RING_USER_IDS}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={t(
                  'joinCall.userIds.label',
                  'Enter comma separated User ids',
                )}
                value={ringingUserIdsText}
                onChangeText={(value) => {
                  setRingingUserIdsText(value);
                }}
                style={styles.textInputStyle}
              />
              <Button
                testID={ButtonTestIds.START_RINGING_CALL}
                text={
                  isLoading
                    ? t('joinCall.calling.label', 'Calling...')
                    : t('joinCall.startNewCall.label', 'Start a New Call')
                }
                disabled={startCallDisabled}
                onPress={startCallHandler}
                size="large"
              />
            </View>
            {allowEncryption && <E2EEKeyInput />}
            {(ENABLE_RING_PINNING || devMode) && (
              <View style={styles.pinningContainer}>
                <Text style={styles.pinningText}>
                  Pin the ring to one call instance (leave blank for a new one)
                </Text>
                <TextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={'Call type (default)'}
                  value={callType}
                  onChangeText={setCallType}
                  style={styles.textInputStyle}
                />
                <TextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={'Call ID (random when blank)'}
                  value={pinnedCallId}
                  onChangeText={setPinnedCallId}
                  style={styles.textInputStyle}
                />
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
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
          flex: 1,
          backgroundColor: semantics.backgroundCoreApp,
        },
        scrollContent: {
          flexGrow: 1,
          paddingHorizontal: primitives.spacingMd,
        },
        topContainer: {
          padding: primitives.spacingMd,
        },
        participant: {
          paddingVertical: primitives.spacingSm,
          borderBottomColor: 'gray',
          borderBottomWidth: 1,
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
        },
        selectedParticipant: {
          color: semantics.buttonPrimaryBg,
          fontWeight: 'bold',
        },
        headerText: {
          fontSize: 16,
          color: semantics.textPrimary,
          fontWeight: 'bold',
          marginBottom: primitives.spacingLg,
        },
        avatar: {
          height: 40,
          width: 40,
          borderRadius: 20,
        },
        inputContainer: {
          gap: primitives.spacingSm,
        },
        text: {
          color: semantics.textPrimary,
          marginLeft: primitives.spacingMd,
          fontSize: 16,
          fontWeight: '500',
        },
        bottomContainer: {
          paddingVertical: primitives.spacingLg,
          gap: primitives.spacingXl,
        },
        textInputStyle: {
          flex: 0,
        },
        orContainer: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: primitives.spacingSm,
        },
        orSeparator: {
          flex: 1,
          height: 1,
          backgroundColor: semantics.backgroundUtilityDisabled,
        },
        orText: {
          color: semantics.textDisabled,
          fontSize: primitives.typographyFontSizeXs,
          fontWeight: primitives.typographyFontWeightSemiBold,
        },
        pinningContainer: {
          marginTop: primitives.spacingLg,
        },
        pinningText: {
          color: semantics.textPrimary,
          fontSize: 13,
        },
      }),
    [primitives, semantics],
  );
};
export default JoinCallScreen;
