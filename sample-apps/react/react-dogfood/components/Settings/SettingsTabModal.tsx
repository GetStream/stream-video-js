import type { PropsWithChildren, ReactElement } from 'react';
import { Children, forwardRef, useState } from 'react';
import clsx from 'clsx';

import type { ToggleMenuButtonProps } from '@stream-io/video-react-sdk';
import {
  CompositeButton,
  DeviceSelectorAudioInput,
  DeviceSelectorAudioOutput,
  DeviceSelectorVideo,
  DropDownSelect,
  DropDownSelectOption,
  Icon,
  IconButton,
  MenuToggle,
  MenuVisualType,
  useMenuContext,
  WithTooltip,
} from '@stream-io/video-react-sdk';

import { CallStats } from '../CallStats';
import type { LayoutSelectorProps } from '../LayoutSelector';
import { LayoutSelector } from '../LayoutSelector';
import { VideoEffectsSettings } from './VideoEffects';
import { TranscriptionSettings } from './Transcriptions';
import { LanguageMenu } from './LanguageMenu';
import { ThemeMenu } from './ThemeMenu';
import { CallRecordings } from '../CallRecordings';
import { useSettings } from '../../context/SettingsContext';
import { useAppEnvironment } from '../../context/AppEnvironmentContext';
import { IncomingVideoSettingsDropdown } from '../IncomingVideoSettings';
import { DeviceSelectionSettingsDropdown } from './DeviceSelection';
import { OnOffSettingsDropdown } from './OnOffSettingsDropdown';
import { useAppI18n } from '../../hooks/useAppI18n';
import type { NoiseCancellationModel } from '../../helpers/noiseCancellation';
import { NOISE_CANCELLATION_MODELS } from '../../helpers/noiseCancellation';

const NOISE_CANCELLATION_MODEL_LABELS: Record<NoiseCancellationModel, string> =
  {
    auto: 'Auto (call settings)',
    krisp: 'Krisp',
    'fastenhancer-tiny': 'FastEnhancer Tiny',
    'fastenhancer-base': 'FastEnhancer Base',
    'fastenhancer-small': 'FastEnhancer Small',
    sotto: 'Stream (Sotto)',
  };

type ToggleSettingsTabModalProps = {
  inMeeting: boolean;
  activeTab?: number;
};

type SettingsTabModalProps = {
  activeTab?: number;
  children: ReactElement<TabWrapperProps> | ReactElement<TabWrapperProps>[];
};

type TabProps = {
  active: boolean;
  setActive: () => void;
};

type TabWrapperProps = {
  icon: string;
  label: string;
  inMeeting?: boolean;
  hidden?: boolean;
};

const Tab = ({ children, active, setActive }: PropsWithChildren<TabProps>) => {
  return (
    <div
      className={clsx('rd__tab', {
        'rd__tab--active': active,
      })}
      onClick={setActive}
    >
      {children}
    </div>
  );
};

const TabPanel = ({ children }: PropsWithChildren) => {
  const { close } = useMenuContext();
  const { t } = useAppI18n();
  return (
    <div className="rd__tab-panel">
      <div className="rd__tab-panel__header">
        <h2 className="rd__tab-panel__heading">
          {t('settings.settings.title', 'Settings')}
        </h2>
        <IconButton
          className="rd__tab-panel__close"
          icon="close"
          onClick={close}
          size="sm"
          variant="secondary"
        />
      </div>
      <div className="rd__tab-panel__content">{children}</div>
    </div>
  );
};

const SettingsTabModal = ({
  children,
  activeTab = 0,
}: SettingsTabModalProps) => {
  const [active, setActive] = useState(activeTab);
  const { t } = useAppI18n();
  return (
    <div className="rd__tabmodal-container">
      <div className="rd__tabmodal-sidebar">
        <h2 className="rd__tabmodal-header">
          {t('settings.settings.title', 'Settings')}
        </h2>
        {Children.map(children, (child, index) => {
          if (!child || !child.props.inMeeting || child.props.hidden) {
            return null;
          }
          return (
            <Tab
              key={index}
              active={index === active}
              setActive={() => setActive(index)}
            >
              <Icon className="rd__tab-icon" icon={child.props.icon} />
              <span className="rd__tab-label">{child.props.label}</span>
            </Tab>
          );
        })}
      </div>
      <div className="rd__tabmodal-content">
        {Children.map(children, (child, index) => {
          if (index !== active) return null;
          return <TabPanel key={index}>{child}</TabPanel>;
        })}
      </div>
    </div>
  );
};

const TabWrapper = ({ children }: PropsWithChildren<TabWrapperProps>) => {
  return children;
};

export const SettingsTabModalMenu = (props: {
  tabModalProps: ToggleSettingsTabModalProps;
  layoutProps: LayoutSelectorProps;
}) => {
  const {
    settings: {
      language,
      setLanguage,
      speakingDetectionEnabled,
      setSpeakingDetectionEnabled,
      noiseCancellationModel,
      setNoiseCancellationModel,
    },
  } = useSettings();
  const { t } = useAppI18n();

  const { tabModalProps, layoutProps } = props;
  const appEnvironment = useAppEnvironment();
  const showTranscriptions =
    appEnvironment === 'pronto' || appEnvironment === 'pronto-sales';

  return (
    <SettingsTabModal {...tabModalProps}>
      <TabWrapper
        icon="device-settings"
        label={t('settings.deviceSettings.label', 'Device settings')}
        inMeeting
      >
        <DeviceSelectorVideo
          visualType="dropdown"
          title={t('deviceSettings.selectCamera.title', 'Select a Camera')}
        />
        <DeviceSelectorAudioInput
          visualType="dropdown"
          volumeIndicatorVisible={speakingDetectionEnabled}
          title={t('deviceSettings.selectMic.title', 'Select a Mic')}
        />
        <DeviceSelectorAudioOutput
          visualType="dropdown"
          title={t(
            'settings.deviceSettings.selectSpeaker.title',
            'Select a Speaker',
          )}
        />
        <IncomingVideoSettingsDropdown
          title={t(
            'settings.incomingVideoQuality.title',
            'Incoming video quality',
          )}
        />
        <div className="rd__tab-panel__note">
          {t(
            'settings.incomingVideoQuality.description',
            'Actual incoming video quality depends on a number of factors, such as the quality of the source video, and network conditions.',
          )}
        </div>
        <DeviceSelectionSettingsDropdown
          title={t(
            'settings.deviceSelection.title',
            'Default device preference',
          )}
        />
        <OnOffSettingsDropdown
          title={t('settings.speakingDetection.title', 'Speaking detection')}
          enabled={speakingDetectionEnabled}
          setEnabled={setSpeakingDetectionEnabled}
        />
        <div className="rd__tab-panel__note">
          {t(
            'settings.speakingDetection.description',
            'Listens to your microphone to show level meters and the lobby speaking indicator, and warn you when you speak while muted. Turn it off if your audio device misbehaves.',
          )}
        </div>
        <div className="str-video__device-settings__device-kind">
          <div className="str-video__device-settings__device-selector-title">
            {t(
              'settings.noiseCancellationModel.title',
              'Noise cancellation model',
            )}
          </div>
          <DropDownSelect
            selectedIndex={NOISE_CANCELLATION_MODELS.indexOf(
              noiseCancellationModel,
            )}
            selectedLabel={
              NOISE_CANCELLATION_MODEL_LABELS[noiseCancellationModel]
            }
            handleSelect={(index) => {
              const option = NOISE_CANCELLATION_MODELS[index];
              if (option) setNoiseCancellationModel(option);
            }}
          >
            {NOISE_CANCELLATION_MODELS.map((option) => (
              <DropDownSelectOption
                key={option}
                label={NOISE_CANCELLATION_MODEL_LABELS[option]}
                selected={option === noiseCancellationModel}
              />
            ))}
          </DropDownSelect>
        </div>
        <div className="rd__tab-panel__note">
          {t(
            'settings.noiseCancellationModel.description',
            'Applies the next time you join a call.',
          )}
        </div>
      </TabWrapper>
      <TabWrapper
        icon="video-effects"
        label={t('settings.effects.label', 'Effects')}
        inMeeting
      >
        <VideoEffectsSettings />
      </TabWrapper>
      <TabWrapper
        icon="grid"
        label={t('settings.layout.label', 'Layout')}
        inMeeting
      >
        <LayoutSelector
          onMenuItemClick={layoutProps.onMenuItemClick}
          selectedLayout={layoutProps.selectedLayout}
        />
      </TabWrapper>
      <TabWrapper
        icon="stats"
        label={t('callControls.callStatsButton.statistics.title', 'Statistics')}
        inMeeting={tabModalProps.inMeeting}
      >
        <CallStats />
      </TabWrapper>

      <TabWrapper
        icon="transcriptions"
        label={t('settings.transcriptions.label', 'Transcriptions')}
        inMeeting
        hidden={!showTranscriptions}
      >
        <TranscriptionSettings />
      </TabWrapper>

      <TabWrapper
        icon="language"
        label={t('common.language.label', 'Language')}
        inMeeting
      >
        <LanguageMenu language={language} setLanguage={setLanguage!} />
      </TabWrapper>

      <TabWrapper
        icon="theme"
        label={t('settings.theme.label', 'Theme')}
        inMeeting
      >
        <ThemeMenu />
      </TabWrapper>

      <TabWrapper
        icon="film-roll"
        label={t('settings.recordingLibrary.label', 'Recording library')}
        inMeeting={tabModalProps.inMeeting}
      >
        <CallRecordings />
      </TabWrapper>
    </SettingsTabModal>
  );
};

const ToggleSettingsMenuButton = forwardRef<
  HTMLDivElement,
  ToggleMenuButtonProps
>(function ToggleSettingsMenuButtonRender(props, ref) {
  const { t } = useAppI18n();
  return (
    <WithTooltip title={t('settings.settings.title', 'Settings')}>
      <CompositeButton ref={ref} active={props.menuShown}>
        <Icon icon="device-settings" />
      </CompositeButton>
    </WithTooltip>
  );
});

export const ToggleSettingsTabModal = (props: {
  tabModalProps: ToggleSettingsTabModalProps;
  layoutProps: LayoutSelectorProps;
}) => {
  return (
    <MenuToggle
      placement="top-start"
      ToggleButton={ToggleSettingsMenuButton}
      visualType={MenuVisualType.PORTAL}
    >
      <SettingsTabModalMenu {...props} />
    </MenuToggle>
  );
};
