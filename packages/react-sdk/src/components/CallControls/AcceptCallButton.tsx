import type { MouseEventHandler } from 'react';
import { useCallback } from 'react';
import { IconButton } from '../Button';
import { useCall } from '@stream-io/video-react-bindings';
import { useI18n } from '../../i18n';

export type AcceptCallButtonProps = {
  disabled?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  onAccept?: (err?: Error) => void;
};

export const AcceptCallButton = ({
  disabled,
  onAccept,
  onClick,
}: AcceptCallButtonProps) => {
  const call = useCall();
  const { t } = useI18n();
  const handleClick: MouseEventHandler<HTMLButtonElement> = useCallback(
    async (e) => {
      if (onClick) {
        onClick(e);
      } else if (call) {
        try {
          await call.join();
          onAccept?.();
        } catch (err) {
          console.error(`Failed to accept call`, err);
          onAccept?.(err as Error);
        }
      }
    },
    [onClick, onAccept, call],
  );
  return (
    <IconButton
      className="str-video__accept-call-button"
      size="sm"
      disabled={disabled}
      icon="call-accept"
      variant="secondary"
      aria-label={t(
        'callControls.acceptCallButton.acceptCall.ariaLabel',
        'Accept call',
      )}
      data-testid="accept-call-button"
      onClick={handleClick}
    />
  );
};
