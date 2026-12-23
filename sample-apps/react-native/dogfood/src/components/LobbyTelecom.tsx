import React from 'react';
import {
  Alert,
  DevSettings,
  Platform,
  Pressable,
  Switch,
  Text,
  View,
} from 'react-native';
import {
  useAppGlobalStoreSetState,
  useAppGlobalStoreValue,
} from '../contexts/AppContext';
import { useAppI18n } from '../hooks/useAppI18n';
import { useStyles } from './LobbyHiFiAudio';

/**
 * Lobby switch for Android Telecom (`enableOngoingCalls`): whether the system
 * calling service handles calls that don't ring. Ringing calls always use it.
 *
 * The SDK reads this once, when the app starts (`setPushConfig`), so the choice
 * is saved and applies after a restart.
 */
export const LobbyTelecom = () => {
  const { t } = useAppI18n();
  const styles = useStyles();
  const telecomOn = !useAppGlobalStoreValue((store) => store.disableTelecom);
  const setState = useAppGlobalStoreSetState();

  if (Platform.OS !== 'android') return null;

  const toggle = () => {
    setState({ disableTelecom: telecomOn });
    Alert.alert(
      t('lobby.telecom.restart.title', 'Restart the app'),
      t(
        'lobby.telecom.restart.description',
        'The Telecom choice is saved. It applies after the app restarts.',
      ),
      __DEV__
        ? [
            { text: t('lobby.telecom.restart.later', 'Later') },
            {
              text: t('lobby.telecom.restart.now', 'Restart now'),
              onPress: () => DevSettings.reload(),
            },
          ]
        : undefined,
    );
  };

  return (
    <Pressable
      style={[styles.container, telecomOn && styles.containerOn]}
      onPress={toggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: telecomOn }}
      testID="lobby-telecom-toggle"
    >
      <View style={styles.text}>
        <Text style={styles.title}>{t('lobby.telecom.title', 'Telecom')}</Text>
        <Text style={styles.subtitle}>
          {telecomOn
            ? t(
                'lobby.telecom.on.description',
                'Android handles the call. HiFi and stereo may not work',
              )
            : t('lobby.telecom.off.description', 'The app handles the call')}
        </Text>
      </View>
      <Switch
        value={telecomOn}
        onValueChange={toggle}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </Pressable>
  );
};
