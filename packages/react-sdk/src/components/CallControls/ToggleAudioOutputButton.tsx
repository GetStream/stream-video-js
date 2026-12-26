import type { CompositeButtonProps } from '../Button';
import { CompositeButton } from '../Button';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { DeviceSelectorAudioOutput } from '../DeviceSettings';
import { WithTooltip } from '../Tooltip';
import { useState } from 'react';

export type ToggleAudioOutputButtonProps = Pick<
  CompositeButtonProps,
  'caption' | 'Menu' | 'menuPlacement' | 'onMenuToggle'
>;

export const ToggleAudioOutputButton = (
  props: ToggleAudioOutputButtonProps,
) => {
  const { t } = useI18n();
  const {
    caption,
    Menu = DeviceSelectorAudioOutput,
    menuPlacement = 'top',
    onMenuToggle,
  } = props;
  const [tooltipDisabled, setTooltipDisabled] = useState(false);
  const title =
    caption ||
    t('callControls.toggleAudioOutputButton.speakers.title', 'Speakers');

  return (
    <WithTooltip title={title} tooltipDisabled={tooltipDisabled}>
      <CompositeButton
        Menu={Menu}
        menuPlacement={menuPlacement}
        caption={caption}
        aria-label={title}
        data-testid="audio-output-button"
        onMenuToggle={(shown) => {
          setTooltipDisabled(shown);
          onMenuToggle?.(shown);
        }}
      >
        <Icon icon="speaker" />
      </CompositeButton>
    </WithTooltip>
  );
};
