import React from 'react';
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import { LobbyHeader } from './LobbyHeader';
import { LobbyContent } from './LobbyContent';
import { LobbyControls } from './LobbyControls';
import { LobbyJoinSection } from './LobbyJoinSection';

export type LobbyProps = {
  /**
   * Lays the preview and the controls out side by side.
   */
  landscape?: boolean;
  /**
   * Starts joining the call.
   */
  onJoinCallHandler: () => void;
  /**
   * Style applied to the lobby container.
   */
  style?: StyleProp<ViewStyle>;
};

/**
 * The pre-join screen: a local camera preview, microphone and camera toggles,
 * and the Join button.
 *
 * Everything here runs before the call is joined. The SDK pieces it builds on
 * (`CameraPreviewView`, `ToggleAudioPreviewButton`, `ToggleVideoPreviewButton`)
 * work on the *intended* device state, which the SDK applies when the call is
 * joined.
 */
export const Lobby = ({
  landscape = false,
  onJoinCallHandler,
  style,
}: LobbyProps) => {
  if (landscape) {
    return (
      <View style={[styles.landscapeContainer, style]}>
        <LobbyContent landscape />
        <View style={styles.landscapeControlsContainer}>
          <LobbyHeader />
          <LobbyControls />
          <LobbyJoinSection onJoinCallHandler={onJoinCallHandler} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.container, style]}>
      <LobbyHeader />
      <LobbyContent />
      <LobbyControls />
      <LobbyJoinSection onJoinCallHandler={onJoinCallHandler} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    flexDirection: 'column',
  },
  landscapeContainer: {
    flex: 1,
    justifyContent: 'flex-start',
    flexDirection: 'row',
  },
  landscapeControlsContainer: {
    flex: 1,
    flexDirection: 'column',
    paddingHorizontal: 16,
  },
});
