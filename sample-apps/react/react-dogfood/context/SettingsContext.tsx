import type { PropsWithChildren } from 'react';
import { createContext, useContext, useState } from 'react';
import { StreamTheme } from '@stream-io/video-react-sdk';
import { useLanguage } from '../hooks/useLanguage';
import type { DeviceSelectionPreference } from '../hooks/useDeviceSelectionPreference';
import { useDeviceSelectionPreference } from '../hooks/useDeviceSelectionPreference';
import type { ThemeMode } from '../hooks/useThemeMode';
import { useThemeMode } from '../hooks/useThemeMode';
import { usePersistedChoice } from '../hooks/usePersistedChoice';
import type { NoiseCancellationModel } from '../helpers/noiseCancellation';
import { NOISE_CANCELLATION_MODELS } from '../helpers/noiseCancellation';

export type SegmentationModel =
  | 'selfie_segmenter_landscape'
  | 'selfie_multiclass_256x256'
  | 'selfie_segmenter';

const VALID_SEGMENTATION_MODELS: SegmentationModel[] = [
  'selfie_segmenter_landscape',
  'selfie_multiclass_256x256',
  'selfie_segmenter',
];

const defaultState: Settings = {
  deviceSelectionPreference: 'recent',
  setDeviceSelectionPreference: () => {},
  speakingDetectionEnabled: true,
  setSpeakingDetectionEnabled: () => {},
  segmentationModel: 'selfie_segmenter_landscape',
  setSegmentationModel: () => {},
  // our own denoiser; Krisp stays selectable in the settings
  noiseCancellationModel: 'fastenhancer-small',
  setNoiseCancellationModel: () => {},
  themeMode: 'dark',
  setThemeMode: () => {},
};

export type Settings = {
  language?: string;
  setLanguage?: (value: string) => void;
  deviceSelectionPreference: DeviceSelectionPreference;
  setDeviceSelectionPreference: (value: DeviceSelectionPreference) => void;
  speakingDetectionEnabled: boolean;
  setSpeakingDetectionEnabled: (value: boolean) => void;
  segmentationModel: SegmentationModel;
  setSegmentationModel: (value: SegmentationModel) => void;
  noiseCancellationModel: NoiseCancellationModel;
  setNoiseCancellationModel: (value: NoiseCancellationModel) => void;
  themeMode: ThemeMode;
  setThemeMode: (value: ThemeMode) => void;
};

export type SettingsContextValue = {
  settings: Settings;
};

const SettingsContext = createContext<SettingsContextValue>({
  settings: defaultState,
});

export const SettingsProvider = ({ children }: PropsWithChildren) => {
  const { language, setLanguage } = useLanguage();
  const { deviceSelectionPreference, setDeviceSelectionPreference } =
    useDeviceSelectionPreference();
  const [speakingDetectionEnabled, setSpeakingDetectionEnabled] = useState(
    defaultState.speakingDetectionEnabled,
  );
  const [noiseCancellationModel, setNoiseCancellationModel] =
    usePersistedChoice(
      '@pronto/noise-cancellation-model',
      NOISE_CANCELLATION_MODELS,
      defaultState.noiseCancellationModel,
    );
  const { themeMode, setThemeMode } = useThemeMode();

  const [segmentationModel, setSegmentationModel] = useState<SegmentationModel>(
    () => {
      try {
        const stored = JSON.parse(
          localStorage.getItem('@pronto/video-filter')!,
        );
        const model = stored?.segmentationModel;
        if (VALID_SEGMENTATION_MODELS.includes(model)) return model;
      } catch {}

      return defaultState.segmentationModel;
    },
  );

  const settings: Settings = {
    language,
    setLanguage,
    deviceSelectionPreference,
    setDeviceSelectionPreference,
    speakingDetectionEnabled,
    setSpeakingDetectionEnabled,
    segmentationModel,
    setSegmentationModel,
    noiseCancellationModel,
    setNoiseCancellationModel,
    themeMode,
    setThemeMode,
  };

  return (
    <SettingsContext.Provider
      value={{
        settings,
      }}
    >
      <StreamTheme theme={themeMode}>{children}</StreamTheme>
    </SettingsContext.Provider>
  );
};

export const useSettings = () => useContext(SettingsContext);
