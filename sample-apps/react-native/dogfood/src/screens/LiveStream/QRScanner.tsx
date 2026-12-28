import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '@stream-io/video-react-native-sdk';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { LiveStreamParamList } from '../../../types';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
  useCodeScanner,
} from 'react-native-vision-camera';
import { useAppI18n } from '../../hooks/useAppI18n';

type QRScannerScreenProps = NativeStackScreenProps<
  LiveStreamParamList,
  'QRScanner'
>;

export const QRScanner = ({ navigation, route }: QRScannerScreenProps) => {
  const { t } = useAppI18n();
  const { onScan } = route.params;
  const [hasScanned, setHasScanned] = useState(false);
  const { hasPermission, requestPermission } = useCameraPermission();
  const device = useCameraDevice('back');
  const styles = useStyles();

  const codeScanner = useCodeScanner({
    codeTypes: ['qr'],
    onCodeScanned: (codes) => {
      if (hasScanned || !codes.length) {
        return;
      }
      setHasScanned(true);

      const qrData = codes[0].value;
      if (qrData) {
        try {
          const url = new URL(qrData);
          const id = url.searchParams.get('id');
          if (id) {
            onScan(id);
            safeGoBack(id);
          }
        } catch {
          // If not a valid URL, pass the raw QR data
          onScan(qrData);
          safeGoBack(qrData);
        }
      }
    },
  });

  const safeGoBack = (callId: string) => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('JoinLiveStream', {
        mode: 'viewer',
        scannedCallId: callId,
      });
    }
  };

  const requestCameraPermission = useCallback(async () => {
    await requestPermission();
  }, [requestPermission]);

  if (!hasPermission) {
    return (
      <View style={styles.container}>
        <Text style={styles.text}>
          {t(
            'qrScanner.permissionRequired.text',
            'Camera permission is required',
          )}
        </Text>
        <TouchableOpacity
          style={styles.button}
          onPress={requestCameraPermission}
        >
          <Text style={styles.buttonText}>
            {t('qrScanner.grantPermission.label', 'Grant Permission')}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={styles.container}>
        <Text style={styles.text}>
          {t('qrScanner.noDevice.text', 'No camera device available')}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Camera
        style={styles.camera}
        device={device}
        isActive={true}
        codeScanner={codeScanner}
      />
      <View style={styles.overlay}>
        <Text style={styles.scanText}>
          {t(
            'qrScanner.instructions.text',
            'Scan a QR code to get the call ID',
          )}
        </Text>
        <TouchableOpacity
          style={styles.closeButton}
          onPress={() => navigation.goBack()}
        >
          <Text style={styles.buttonText}>
            {t('qrScanner.cancel.label', 'Cancel')}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { primitives, semantics },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: semantics.backgroundCoreApp,
          justifyContent: 'center',
          alignItems: 'center',
        },
        camera: {
          flex: 1,
          width: '100%',
        },
        text: {
          color: semantics.textPrimary,
          fontSize: 16,
          marginBottom: 20,
        },
        scanText: {
          color: semantics.textPrimary,
          fontSize: 16,
          backgroundColor: 'rgba(0,0,0,0.6)',
          padding: 16,
          borderRadius: 8,
          overflow: 'hidden',
        },
        button: {
          backgroundColor: semantics.accentPrimary,
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: 8,
        },
        buttonText: {
          color: semantics.textPrimary,
          fontWeight: '500',
        },
        overlay: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          justifyContent: 'center',
          alignItems: 'center',
        },
        closeButton: {
          position: 'absolute',
          bottom: 50,
          backgroundColor: semantics.accentPrimary,
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: 8,
        },
      }),
    [semantics],
  );
};
