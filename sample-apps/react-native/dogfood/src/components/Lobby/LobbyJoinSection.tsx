import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  Button,
  useCallSettings,
  useParticipantCount,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { MeetingStackParamList } from '../../../types';
import { isCallEncrypted } from '../../utils/e2ee';
import { useLobbyE2EE } from '../../contexts/LobbyE2EEContext';
import { LobbyEncryption } from '../LobbyEncryption';
import { useAppI18n } from '../../hooks/useAppI18n';
import { ButtonTestIds, ComponentTestIds } from '../../constants/TestIds';

type LobbyScreenProps = NativeStackScreenProps<
  MeetingStackParamList,
  'MeetingScreen' | 'GuestMeetingScreen'
>;

export type LobbyJoinSectionProps = {
  /**
   * Starts joining the call. The screen owning the call does the join, so the
   * lobby is unmounted once joining starts.
   */
  onJoinCallHandler: () => void;
};

/**
 * The lobby's Join area: the (key-gated) Join button, the number of people
 * already on the call, the encryption control and the guest escape hatch.
 */
export const LobbyJoinSection = ({
  onJoinCallHandler,
}: LobbyJoinSectionProps) => {
  const { t } = useAppI18n();
  const navigation = useNavigation<LobbyScreenProps['navigation']>();
  const route = useRoute<LobbyScreenProps['route']>();
  const settings = useCallSettings();
  const participantCount = useParticipantCount();
  const e2ee = useLobbyE2EE();
  const styles = useStyles();
  const [isJoining, setIsJoining] = useState(false);

  // An `auto-on` call requires E2EE of every participant, so the backend rejects
  // a non-e2ee join: gate the Join button until a key is provided.
  const needsEncryptionKey =
    isCallEncrypted(settings) && !e2ee?.encryptionKey?.trim();

  const onJoinPress = () => {
    setIsJoining(true);
    onJoinCallHandler();
  };

  return (
    <View style={styles.container}>
      {needsEncryptionKey ? (
        <Button
          disabled
          text={t(
            'lobby.enterEncryptionKey.text',
            'Enter the shared encryption key to join',
          )}
        />
      ) : (
        <Button
          onPress={onJoinPress}
          size="large"
          testID={ButtonTestIds.JOIN_CALL}
          disabled={isJoining}
          text={
            isJoining
              ? t('lobby.joining.text', 'Joining...')
              : t('lobby.join.label', 'Join')
          }
        />
      )}
      <Text
        style={[
          styles.participantsCountText,
          { opacity: participantCount > 0 ? 1 : 0 },
        ]}
        testID={`${ComponentTestIds.LOBBY_PARTICIPANTS_COUNT}-${participantCount}`}
      >
        {t('lobbyView.participantsOnCall.text', '{{ count }} on the call', {
          count: participantCount,
        })}
      </Text>
      <LobbyEncryption />
      {route.name !== 'MeetingScreen' && (
        <Pressable
          style={styles.anonymousButton}
          onPress={() => {
            navigation.navigate('MeetingScreen', {
              callId: route.params.callId,
              encryptionKey: e2ee?.encryptionKey,
            });
          }}
        >
          <Text style={styles.anonymousButtonText}>
            {t(
              'lobbyView.joinWithAccount.label',
              'Join with your Stream Account',
            )}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { foundations, semantics, primitives },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          paddingTop: foundations.spacing.space32,
        },
        participantsCountText: {
          marginTop: primitives.spacingXs,
          fontSize: primitives.typographyFontSizeSm,
          color: semantics.textSecondary,
          textAlign: 'center',
        },
        anonymousButton: {
          marginTop: 8,
        },
        anonymousButtonText: {
          fontSize: 20,
          fontWeight: '500',
          color: semantics.buttonPrimaryText,
          textAlign: 'center',
        },
      }),
    [foundations, semantics, primitives],
  );
};
