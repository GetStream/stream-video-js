import {
  OwnCapability,
  SfuModels,
  useCallStatsReport,
  useOwnCapabilities,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAppI18n } from '../../hooks/useAppI18n';

/**
 * Shows whether a host that asked for transcode mode got it. The join
 * response doesn't say, so this reads the `transcode-call` capability and
 * counts the camera layers the publisher sends: one when transcode mode is
 * active, a simulcast ladder otherwise.
 */
export const TranscodeModeStatus = () => {
  const { t } = useAppI18n();
  const styles = useStyles();
  const ownCapabilities = useOwnCapabilities();
  const statsReport = useCallStatsReport();

  const hasCapability = !!ownCapabilities?.includes(
    OwnCapability.TRANSCODE_CALL,
  );
  const cameraLayers = statsReport?.publisherStats.rawReport.streams.filter(
    (stream) => stream.trackType === SfuModels.TrackType.VIDEO,
  ).length;

  return (
    <View style={styles.container}>
      <Text style={styles.text}>
        {t(
          'hostLivestream.transcodeStatus.text',
          'Transcode requested · capability: {{ capability }} · camera layers: {{ layers }}',
          {
            capability: hasCapability ? 'yes' : 'no',
            layers: cameraLayers || '-',
          },
        )}
      </Text>
    </View>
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
          alignSelf: 'center',
          marginTop: primitives.spacingXs,
          paddingHorizontal: primitives.spacingSm,
          paddingVertical: primitives.spacingXxs,
          borderRadius: primitives.radiusMd,
          backgroundColor: semantics.backgroundCoreElevation2,
        },
        text: {
          color: semantics.textSecondary,
          fontSize: 12,
        },
      }),
    [primitives, semantics],
  );
};
