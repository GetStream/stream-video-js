import type { Dispatch, PropsWithChildren, SetStateAction } from 'react';
import { createContext, useContext, useMemo, useState } from 'react';
import type {
  LogLevel,
  ParticipantFilter,
  StreamVideoParticipant,
} from '@stream-io/video-react-sdk';

import type { Layout, ScreenshareLayout } from './components/layouts';
import type { CustomActions } from './components/CustomActionsContext';

const DEFAULT_USER_ID = 'egress';
const DEFAULT_CALL_TYPE = 'default';

type HorizontalPosition = 'center' | 'right' | 'left';
type VerticalPosition = 'center' | 'top' | 'bottom';
type ObjectFit = 'fit' | 'fill';

export const positionMap: {
  vertical: Record<VerticalPosition, string>;
  horizontal: Record<HorizontalPosition, string>;
} = {
  vertical: {
    center: 'center',
    top: 'start',
    bottom: 'end',
  },
  horizontal: {
    center: 'center',
    right: 'end',
    left: 'start',
  },
};

export const objectFitMap: Record<ObjectFit, string> = {
  fit: 'contain',
  fill: 'cover',
};

export type ConfigurationValue = {
  base_url?: string;

  api_key: string;
  call_type: string;
  call_id: string;
  token: string;
  user_id: string; // pulled from the token payload
  log_level?: LogLevel; // default: 'debug'

  ext_css?: string;

  layout?: Layout;
  screenshare_layout?: ScreenshareLayout;

  test_environment?: {
    participants?: Partial<StreamVideoParticipant>[];
  };

  options: {
    // ✅
    'video.background_color'?: string;
    'video.scale_mode'?: ObjectFit;
    'video.screenshare_scale_mode'?: ObjectFit;

    // ✅
    'logo.image_url'?: string;
    'logo.width'?: string;
    'logo.height'?: string;
    'logo.horizontal_position'?: HorizontalPosition;
    'logo.vertical_position'?: VerticalPosition;
    'logo.margin_inline'?: string;
    'logo.margin_block'?: string;

    // ✅
    'title.text'?: string;
    'title.font_size'?: string;
    'title.color'?: string;
    'title.horizontal_position'?: HorizontalPosition;
    'title.vertical_position'?: VerticalPosition;
    'title.margin_block'?: string | number;
    'title.margin_inline'?: string | number;

    // ✅
    'participant.aspect_ratio'?: string; // '16 / 9', '4 / 3', '1 / 1', '9 / 16'
    'participant.outline_color'?: string;
    'participant.outline_width'?: string;
    'participant.border_radius'?: string | number;
    'participant.placeholder_background_color'?: string;
    'participant.filter'?: ParticipantFilter;

    // ✅
    'participant_label.display'?: boolean;
    'participant_label.text_color'?: string;
    'participant_label.background_color'?: string;
    'participant_label.border_width'?: string;
    'participant_label.border_radius'?: string | number;
    'participant_label.border_color'?: string;
    'participant_label.horizontal_position'?: HorizontalPosition;
    'participant_label.vertical_position'?: VerticalPosition;
    'participant_label.margin_inline'?: string;
    'participant_label.margin_block'?: string;

    // used with any layout
    'layout.size_percentage'?: number; // ❌
    'layout.background_color'?: string; // ✅
    'layout.background_image'?: string; // ✅
    'layout.background_size'?: string; // ✅
    'layout.background_position'?: string; // ✅
    'layout.background_repeat'?: string; // ✅
    'layout.forceMirrorParticipants'?: boolean; // ✅

    // grid-specific
    'layout.grid.gap'?: string | number; // ❌
    'layout.grid.page_size'?: number; // ✅
    'layout.grid.expand_tiles'?: boolean; // ✅

    // dominant_speaker-specific (single-participant)
    'layout.single-participant.mode'?: 'shuffle' | 'default'; // ✅
    'layout.single-participant.shuffle_delay'?: number; // ✅
    'layout.single-participant.padding_inline'?: string; // ✅
    'layout.single-participant.padding_block'?: string | number; // ✅
    'layout.single-participant.presenter_visible'?: boolean; // ✅
    // who appears in the camera overlay during a screen share:
    // "presenter" (default) or "dominant-speaker" (who the layout shows without a screen share;
    // like there, pinned participants come first and `participant.filter` applies)
    'layout.single-participant.screenshare_overlay'?:
      'presenter' | 'dominant-speaker'; // ✅

    // spotlight-specific
    'layout.spotlight.participants_bar_position'?: Exclude<
      VerticalPosition | HorizontalPosition,
      'center'
    >; // ✅
    'layout.spotlight.participants_bar_limit'?: 'dynamic' | number; // ✅

    custom_actions?: CustomActions;
    // used for customer-specific layouts that aren't yet available for
    // selection through our dashboard UI. In this case, customers can enable
    // them by specifying their identifier in call recording's advanced options.
    custom_layout_override?: Layout;
    custom_screen_share_layout_override?: ScreenshareLayout;

    // for debugging purposes, will render a high-precision timestamp overlay
    // over the video element. Useful for measuring the time between video frames.
    'debug.show_timestamp'?: boolean;
  };
} & {
  setOptionsOverride: Dispatch<
    SetStateAction<ConfigurationValue['options'] | undefined>
  >;
};

export const ConfigurationContext = createContext<ConfigurationValue>(
  {} as ConfigurationValue,
);

export const ConfigurationContextProvider = ({
  value,
  children,
}: PropsWithChildren<{
  value: Omit<ConfigurationValue, 'setOptionsOverride'>;
}>) => {
  const [optionsOverride, setOptionsOverride] = useState<
    ConfigurationValue['options'] | undefined
  >(undefined);

  const merged = useMemo(() => {
    return {
      ...value,
      setOptionsOverride,
      options: { ...value.options, ...optionsOverride },
    } satisfies ConfigurationValue;
  }, [value, optionsOverride]);

  return (
    <ConfigurationContext.Provider value={merged}>
      {children}
    </ConfigurationContext.Provider>
  );
};

export const extractPayloadFromToken = (
  token: string,
): Record<string, string | undefined> => {
  const [, payload] = token.split('.');

  if (!payload) throw new Error('Malformed token, missing payload');

  try {
    return JSON.parse(atob(payload)) ?? {};
  } catch (e) {
    console.log('Error parsing token payload', e);
    return {};
  }
};

export const useConfigurationContext = () => useContext(ConfigurationContext);

export const applyConfigurationDefaults = (
  configuration: ConfigurationValue,
) => {
  const {
    // apply defaults
    api_key = import.meta.env.VITE_STREAM_API_KEY as string,
    token = import.meta.env.VITE_STREAM_USER_TOKEN as string,
    user_id = extractPayloadFromToken(token)['user_id'] ?? DEFAULT_USER_ID,
    call_type = DEFAULT_CALL_TYPE,
    options = {},
    ...rest
  } = configuration;

  // apply overrides
  rest.layout = options.custom_layout_override ?? rest.layout;
  rest.screenshare_layout =
    options.custom_screen_share_layout_override ?? rest.screenshare_layout;

  return {
    api_key,
    token,
    user_id,
    call_type,
    options,
    ...rest,
  };
};
