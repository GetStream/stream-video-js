import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  Button,
  useCall,
  useTheme,
  videoLoggerSystem,
} from '@stream-io/video-react-native-sdk';

export type JoinCallButtonProps = {
  /**
   * Called once the call has been joined.
   */
  onJoinCallHandler?: () => void;
};

/**
 * Joins (and creates, if needed) the call, showing a loading state meanwhile.
 */
export const JoinCallButton = ({ onJoinCallHandler }: JoinCallButtonProps) => {
  const call = useCall();
  const styles = useStyles();
  const [isJoining, setIsJoining] = useState(false);

  const onPress = async () => {
    setIsJoining(true);
    try {
      await call?.join({ create: true });
      onJoinCallHandler?.();
    } catch (error) {
      const logger = videoLoggerSystem.getLogger('JoinCallButton');
      logger.error('Error joining call:', error);
    } finally {
      setIsJoining(false);
    }
  };

  return (
    <View style={styles.container}>
      <Button
        onPress={onPress}
        size="large"
        disabled={isJoining}
        text={isJoining ? 'Joining...' : 'Join'}
      />
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { foundations },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          paddingTop: foundations.spacing.space32,
        },
      }),
    [foundations],
  );
};
