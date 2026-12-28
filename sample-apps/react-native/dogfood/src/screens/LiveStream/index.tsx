import { useTheme } from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../../hooks/useAppI18n';
import { useMemo } from 'react';
import type { ViewStyle } from 'react-native';
import { Image, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { LiveStreamParamList } from '../../../types';
import { useOrientation } from '../../hooks/useOrientation';
import { Button } from '@stream-io/video-react-native-sdk/src/components';

type LiveStreamScreenProps = NativeStackScreenProps<
  LiveStreamParamList,
  'LiveStreamChoose'
>;

export const LiveStreamChooseScreen = ({
  navigation,
}: LiveStreamScreenProps) => {
  const { t } = useAppI18n();
  const orientation = useOrientation();
  const styles = useStyles();

  const onHostViewSelect = () => {
    navigation.navigate('JoinLiveStream', { mode: 'host' });
  };

  const onViewerViewSelect = () => {
    navigation.navigate('JoinLiveStream', { mode: 'viewer' });
  };

  const landscapeStyles: ViewStyle = {
    flexDirection: orientation === 'landscape' ? 'row' : 'column',
  };

  return (
    <View style={[styles.container, landscapeStyles]}>
      <View style={styles.topContainer}>
        <Image source={require('../../assets/Logo.png')} style={styles.logo} />
        <View>
          <Text style={styles.title}>
            {t('livestreamChoose.appName.title', 'Stream Livestream App')}
          </Text>
          <Text style={styles.subTitle}>
            {t('livestreamChoose.chooseMode.description', 'Choose the Mode')}
          </Text>
        </View>
      </View>
      <View style={styles.bottomContainer}>
        <Button
          text={t('livestreamChoose.hosts.label', 'Hosts')}
          onPress={onHostViewSelect}
        />
        <Button
          text={t('livestreamChoose.viewers.label', 'Viewers')}
          onPress={onViewerViewSelect}
        />
      </View>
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
          flex: 1,
          justifyContent: 'space-evenly',
          backgroundColor: semantics.backgroundCoreApp,
          padding: primitives.spacingLg,
        },
        topContainer: {
          flex: 1,
          justifyContent: 'center',
        },
        logo: {
          height: 100,
          width: 100,
          borderRadius: 20,
          alignSelf: 'center',
        },
        bottomContainer: {
          flex: 1,
          justifyContent: 'center',
          gap: primitives.spacingSm,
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
      }),
    [primitives, semantics],
  );
};
