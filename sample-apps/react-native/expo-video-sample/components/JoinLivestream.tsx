import React, { useState } from 'react';
import {
  Button,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router } from 'expo-router';

/**
 * Joins a livestream as a viewer. With HLS on, the server may send the viewer
 * to HLS (depending on the call type settings), which this app plays with
 * expo-video.
 */
export default function JoinLivestream() {
  const [callId, setCallId] = useState<string>('');
  const [enableHlsPlayback, setEnableHlsPlayback] = useState(true);

  const joinHandler = () => {
    router.push({
      pathname: '/livestream',
      params: { callId, hls: String(enableHlsPlayback) },
    });
  };

  return (
    <View style={styles.container}>
      <Text style={styles.headerText}>{'Livestream - Watch as a viewer'}</Text>
      <TextInput
        style={styles.textInput}
        placeholder={'Type the livestream call ID here...'}
        placeholderTextColor={'#8C8C8CFF'}
        value={callId}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={(text) => setCallId(text.trim().split(' ').join('-'))}
      />
      <View style={styles.switchContainer}>
        <Text style={styles.switchText}>{'Prefer HLS playback'}</Text>
        <Switch
          onValueChange={setEnableHlsPlayback}
          value={enableHlsPlayback}
        />
      </View>
      <Button
        title={'Watch livestream: ' + callId}
        color="blue"
        disabled={!callId}
        onPress={joinHandler}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 24,
    paddingTop: 16,
    borderTopWidth: 2,
  },
  headerText: {
    color: 'black',
    fontSize: 20,
  },
  textInput: {
    color: '#000',
    height: 40,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'gray',
    paddingLeft: 10,
    marginVertical: 8,
  },
  switchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
  },
  switchText: {
    color: 'black',
    flex: 1,
    fontSize: 16,
  },
});
