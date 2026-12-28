import type React from 'react';
import { useCallback, useMemo, useState } from 'react';
import type { StreamVideoParticipant } from '@stream-io/video-react-native-sdk';
import {
  Avatar,
  hasAudio,
  hasScreenShare,
  hasVideo,
  OwnCapability,
  Restricted,
  useCall,
  useConnectedUser,
  useParticipants,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../hooks/useAppI18n';
import { useLobbyE2EE } from '../contexts/LobbyE2EEContext';
import { getInviteUrl } from '../utils/inviteLink';
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Cross } from '../assets/Cross';
import { MicOff } from '../assets/MicOff';
import { ScreenShare } from '../assets/ScreenShare';
import { VideoSlash } from '../assets/VideoSlash';
import { ArrowRight } from '../assets/ArrowRight';
import { ParticipantActions } from './ParticipantActions';
import { generateParticipantTitle } from '../utils';
import { Z_INDEX } from '../constants';
import { ButtonTestIds } from '../constants/TestIds';
import { useAppGlobalStoreValue } from '../contexts/AppContext';
import { SafeAreaView } from 'react-native-safe-area-context';

interface ParticipantsInfoListProps {
  /**
   * Boolean that decides whether the CallParticipantsInfo modal should be open or not.
   */
  isCallParticipantsInfoVisible: boolean;
  /**
   * SetState function to set the value of the boolean field `isCallParticipantsVisible` depending upon whether the CallParticipantsInfo modal should be open or not.
   */
  setIsCallParticipantsInfoVisible: React.Dispatch<
    React.SetStateAction<boolean>
  >;
}

/**
 * A component that shows a list of participants in the call and their information.
 * their mute states, video states, screen share states, etc.
 * Mute all participants, invite participants, etc.
 **/
export const ParticipantsInfoListModal = ({
  isCallParticipantsInfoVisible,
  setIsCallParticipantsInfoVisible,
}: ParticipantsInfoListProps) => {
  const styles = useStyles();
  const {
    theme: { semantics },
  } = useTheme();
  const participants = useParticipants();
  const { t } = useAppI18n();
  const [selectedParticipant, setSelectedParticipant] = useState<
    StreamVideoParticipant | undefined
  >(undefined);
  const call = useCall();

  const environment = useAppGlobalStoreValue((store) => store.appEnvironment);
  const e2ee = useLobbyE2EE();

  const inviteHandler = async () => {
    if (!call) {
      throw new Error('Call not found');
    }
    try {
      // The key rides along, like the web invite panel, so the invitee's lobby
      // can decrypt without typing it in.
      const url = getInviteUrl(environment, call.id, e2ee?.encryptionKey);
      await Share.share({
        url,
        title: 'Stream Calls | Join Call',
        message: `Join me on the call using this link ${url}`,
      });
    } catch (error: any) {
      console.log(error.message);
    }
  };

  const muteAllParticipantsHandler = async () => {
    try {
      await call?.muteAllUsers('audio');
      Alert.alert('Users Muted Successfully');
    } catch (error) {
      console.log('Error muting users', error);
    }
  };

  const onCloseCallParticipantsVisible = () => {
    setIsCallParticipantsInfoVisible(false);
  };

  const renderItem = useCallback(
    ({ item }: { item: StreamVideoParticipant }) => {
      return (
        <ParticipantInfoItem
          key={item.sessionId}
          participant={item}
          setSelectedParticipant={setSelectedParticipant}
        />
      );
    },
    [],
  );

  return (
    <Modal
      animationType="fade"
      transparent
      visible={isCallParticipantsInfoVisible}
      onRequestClose={onCloseCallParticipantsVisible}
      supportedOrientations={['portrait', 'landscape']}
    >
      <>
        {/*independent background, needed due to desired opacity only
         on background, exc. modal content*/}
        <SafeAreaView
          style={[StyleSheet.absoluteFill, styles.backDropBackground]}
        >
          <View style={styles.content}>
            <View style={styles.header}>
              <View style={styles.leftHeaderElement} />
              <Text style={styles.headerText}>
                {t(
                  'participantsInfo.header.title',
                  'Participants ({{ numberOfParticipants }})',
                  { numberOfParticipants: participants.length },
                )}
              </Text>
              <Pressable
                onPress={onCloseCallParticipantsVisible}
                style={styles.closePressable}
                testID={ButtonTestIds.EXIT_PARTICIPANTS_INFO}
              >
                <Cross color={semantics.textPrimary} style={styles.crossIcon} />
              </Pressable>
            </View>
            <FlatList data={participants} renderItem={renderItem} />
            <View style={styles.buttonGroup}>
              <Pressable style={styles.inviteButton} onPress={inviteHandler}>
                <Text style={[styles.buttonText, styles.inviteButtonText]}>
                  {t('participantsInfo.invite.label', 'Invite')}
                </Text>
              </Pressable>
              <Restricted requiredGrants={[OwnCapability.MUTE_USERS]}>
                <Pressable
                  style={styles.button}
                  onPress={muteAllParticipantsHandler}
                >
                  <Text style={styles.buttonText}>
                    {t('participantsInfo.muteAll.label', 'Mute All')}
                  </Text>
                </Pressable>
              </Restricted>
            </View>
          </View>
        </SafeAreaView>

        <Modal
          animationType="fade"
          transparent
          visible={!!selectedParticipant}
          onRequestClose={() => setSelectedParticipant(undefined)}
          supportedOrientations={['portrait', 'landscape']}
        >
          <>
            {/*independent background, needed due to desired opacity only
         on background, exc. modal content*/}
            <View style={styles.backDropBackground} />
            <ParticipantActions
              participant={selectedParticipant}
              setSelectedParticipant={setSelectedParticipant}
            />
          </>
        </Modal>
      </>
    </Modal>
  );
};

type ParticipantInfoType = {
  participant: StreamVideoParticipant;
  setSelectedParticipant: React.Dispatch<
    React.SetStateAction<StreamVideoParticipant | undefined>
  >;
};

const ParticipantInfoItem = (props: ParticipantInfoType) => {
  const {
    theme: { semantics },
  } = useTheme();
  const styles = useStyles();
  const { participant, setSelectedParticipant } = props;
  const connectedUser = useConnectedUser();
  const participantIsLocalParticipant =
    participant.userId === connectedUser?.id;

  const optionsOpenHandler = useCallback(() => {
    if (!participantIsLocalParticipant) {
      setSelectedParticipant(participant);
    }
  }, [participant, setSelectedParticipant, participantIsLocalParticipant]);

  if (!participant) {
    return null;
  }
  const isAudioMuted = !hasAudio(participant);
  const isVideoMuted = !hasVideo(participant);
  const isScreenSharing = hasScreenShare(participant);

  return (
    <Pressable style={styles.participant} onPress={optionsOpenHandler}>
      <View style={styles.participantInfo}>
        <Avatar size={'xl'} user={participant} />

        <Text style={styles.name} numberOfLines={1}>
          {(participant.name || generateParticipantTitle(participant.userId)) +
            (participantIsLocalParticipant ? ' (You)' : '')}
        </Text>
      </View>

      <View style={styles.icons}>
        {isScreenSharing && (
          <View
            style={[styles.svgContainerStyle, styles.screenShareIconContainer]}
          >
            <ScreenShare color={semantics.textPrimary} />
          </View>
        )}
        {isAudioMuted && (
          <View style={[styles.svgContainerStyle, styles.genericIconContainer]}>
            <MicOff color={semantics.textPrimary} />
          </View>
        )}
        {isVideoMuted && (
          <View style={[styles.svgContainerStyle, styles.genericIconContainer]}>
            <VideoSlash color={semantics.textPrimary} />
          </View>
        )}
        {!participantIsLocalParticipant && (
          <View style={[styles.svgContainerStyle, styles.genericIconContainer]}>
            <ArrowRight color={semantics.textPrimary} />
          </View>
        )}
      </View>
    </Pressable>
  );
};

const useStyles = () => {
  const {
    theme: { semantics },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        backDropBackground: {
          zIndex: Z_INDEX.IN_BACK,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
        },
        content: {
          zIndex: Z_INDEX.IN_FRONT,
          backgroundColor: semantics.backgroundCoreApp,
          borderRadius: 15,
          marginHorizontal: 16,
          marginTop: 65,
          flexShrink: 1,
        },
        header: {
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingVertical: 12,
        },
        leftHeaderElement: {
          marginLeft: 16,
        },
        headerText: {
          fontSize: 16,
          fontWeight: '600',
          color: semantics.textPrimary,
        },
        closePressable: {
          padding: 8,
          borderRadius: 15,
          marginRight: 16,
          backgroundColor: semantics.buttonSecondaryBg,
        },
        buttonGroup: {
          flexDirection: 'row',
          justifyContent: 'space-between',
          paddingVertical: 12,
          paddingHorizontal: 4,
        },
        screenShareIconContainer: {
          height: 25,
          width: 25,
        },
        genericIconContainer: {
          height: 20,
          width: 20,
        },
        crossIcon: {
          height: 15,
          width: 15,
        },
        button: {
          flex: 1,
          borderRadius: 24,
          padding: 8,
          marginHorizontal: 8,
          borderColor: semantics.buttonSecondaryBg,
          borderWidth: 2,
        },
        inviteButton: {
          flex: 1,
          backgroundColor: semantics.buttonPrimaryBg,
          borderRadius: 24,
          padding: 8,
          marginHorizontal: 8,
        },
        buttonText: {
          textAlign: 'center',
          color: semantics.textPrimary,
          fontSize: 16,
          fontWeight: '500',
        },
        inviteButtonText: {
          color: semantics.textOnAccent,
        },
        participant: {
          paddingHorizontal: 8,
          paddingVertical: 4,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottomColor: semantics.backgroundCoreElevation2,
          borderBottomWidth: 1,
        },
        participantInfo: {
          flexDirection: 'row',
          alignItems: 'center',
          flexShrink: 1,
        },
        name: {
          marginLeft: 8,
          color: semantics.textPrimary,
          flexShrink: 1,
          fontSize: 16,
          fontWeight: '500',
        },
        icons: {
          flexDirection: 'row',
        },
        svgContainerStyle: {
          marginLeft: 8,
        },
        modal: {
          alignItems: 'center',
          justifyContent: 'center',
        },
      }),
    [semantics],
  );
};
