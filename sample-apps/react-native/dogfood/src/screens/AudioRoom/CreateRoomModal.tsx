import type {
  Call,
  GetOrCreateCallRequest,
} from '@stream-io/video-react-native-sdk';
import {
  useStreamVideoClient,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { useMemo, useState } from 'react';
import {
  Button,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useAppGlobalStoreValue } from '../../contexts/AppContext';
import { useAppI18n } from '../../hooks/useAppI18n';

const generateRoomId = () => Math.random().toString(36).substring(2, 12);
const generateRoomPayload = ({
  user,
  title,
  description,
}: {
  user: { id: string; name: string; image: string | undefined };
  description?: string;
  title?: string;
}): GetOrCreateCallRequest => {
  return {
    data: {
      members: [{ user_id: user.id, role: 'admin' }],
      custom: {
        title: title || `${user.name}'s Room`,
        description: description || `Room created by ${user.name}.`,
        hosts: [user],
      },
    },
  };
};

type Props = {
  modalVisible: boolean;
  setCall: (call: Call) => void;
  onClose: () => void;
};

export default function CreateRoomModal(props: Props) {
  const client = useStreamVideoClient();
  const { t } = useAppI18n();
  const styles = useStyles();

  const [title, setTitle] = useState<string>();
  const [description, setDescription] = useState<string>();
  const userImageUrl = useAppGlobalStoreValue((store) => store.userImageUrl);
  const userId = useAppGlobalStoreValue((store) => store.userId);
  const userName = useAppGlobalStoreValue((store) => store.userName);

  const createRoom = () => {
    if (!client) {
      return;
    }
    const user = {
      id: userId,
      name: userName,
      image: userImageUrl,
    };
    const call = client.call('audio_room', generateRoomId());
    call.getOrCreate(generateRoomPayload({ user, title, description }));
    props.setCall(call);
  };

  return (
    <Modal
      animationType="fade"
      transparent={true}
      visible={props.modalVisible}
      onRequestClose={props.onClose}
      supportedOrientations={['portrait', 'landscape']}
    >
      <Pressable style={styles.centeredView} onPress={props.onClose}>
        <View style={styles.modalView}>
          <TextInput
            placeholder={t(
              'createRoom.title.label',
              'Type the title of the room',
            )}
            value={title}
            style={styles.textInputTitle}
            autoCorrect={false}
            placeholderTextColor="#808080"
            //To remove underline in Android
            underlineColorAndroid="transparent"
            onChangeText={setTitle}
          />
          <TextInput
            placeholder={t(
              'createRoom.description.label',
              'Type the description of the room',
            )}
            value={description}
            multiline={true}
            autoCorrect={false}
            placeholderTextColor="#808080"
            //To remove underline in Android
            underlineColorAndroid="transparent"
            style={styles.textInputDescription}
            onChangeText={setDescription}
          />
          <Button
            onPress={createRoom}
            title={t('createRoom.submit.label', 'Create')}
          />
        </View>
      </Pressable>
    </Modal>
  );
}

const useStyles = () => {
  const {
    theme: { primitives },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        centeredView: {
          flex: 1,
          paddingTop: 100,
          backgroundColor: 'rgba(0,0,0,0.8)',
        },
        modalView: {
          marginHorizontal: 16,
          backgroundColor: 'white',
          borderRadius: 8,
          paddingHorizontal: 8,
          paddingVertical: 16,
          shadowColor: '#000',
          shadowOffset: {
            width: 0,
            height: 2,
          },
          shadowOpacity: 0.25,
          shadowRadius: 4,
          elevation: 5,
        },
        container: {
          padding: primitives.spacingLg,
          backgroundColor: 'white',
        },
        textInputTitle: {
          flex: 0,
          padding: 4,
          color: 'black',
          backgroundColor: '#d6d6d6',
          height: 40,
        },
        textInputDescription: {
          marginVertical: 8,
          padding: 4,
          color: 'black',
          backgroundColor: '#d6d6d6',
          height: 60,
        },
      }),
    [primitives],
  );
};
