import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@stream-io/video-react-native-sdk';
import { Language } from '../../assets/Language';
import { useAppI18n } from '../../hooks/useAppI18n';

export const LobbyHeader = () => {
  const { t } = useAppI18n();
  const styles = useStyles();
  const {
    theme: { semantics },
  } = useTheme();

  return (
    <View style={styles.container}>
      <Language color={semantics.accentPrimary} size={24} />
      <Text style={styles.title}>
        {t('lobby.setUpCall.title', 'Set up your call')}
      </Text>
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
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: foundations.spacing.space12,
          paddingBottom: foundations.spacing.space32,
        },
        title: {
          fontSize: primitives.typographyFontSizeXl,
          fontWeight: primitives.typographyFontWeightSemiBold,
          color: semantics.textPrimary,
        },
      }),
    [foundations, semantics, primitives],
  );
};
