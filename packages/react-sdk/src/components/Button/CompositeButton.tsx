import clsx from 'clsx';
import type { ToggleMenuButtonProps } from '../Menu';
import { MenuToggle } from '../Menu';
import type {
  ComponentProps,
  ComponentType,
  PropsWithChildren,
  ReactElement,
} from 'react';
import { forwardRef } from 'react';
import type { Placement } from '@floating-ui/react';
import { useI18n } from '../../i18n';

import type { ButtonAppearance, ButtonSize, ButtonVariant } from './Button';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { isComponentType } from '../../utilities';

export type CompositeButtonProps<E extends HTMLElement = HTMLButtonElement> =
  PropsWithChildren<{
    active?: boolean;
    Menu?: ComponentType | ReactElement | null;
    caption?: string;
    className?: string;
    menuPlacement?: Placement;
    menuOffset?: number;
    ToggleMenuButton?: ComponentType<ToggleMenuButtonProps<E>>;
    variant?: ButtonVariant;
    appearance?: ButtonAppearance;
    size?: Exclude<ButtonSize, 'xs'>;
    onMenuToggle?: (menuShown: boolean) => void;
  }> &
    ComponentProps<'button'>;

export const CompositeButton = forwardRef<HTMLDivElement, CompositeButtonProps>(
  function CompositeButtonRender(
    {
      appearance,
      caption,
      children,
      className,
      disabled,
      Menu,
      menuOffset,
      menuPlacement,
      onMenuToggle,
      active,
      size = 'md',
      title,
      ToggleMenuButton = CompositeCaret,
      variant = 'secondary',
      ...buttonProps
    },
    ref,
  ) {
    return (
      <div
        ref={ref}
        title={title}
        className={clsx(
          'str-video__composite-button',
          `str-video__composite-button--${variant}`,
          `str-video__composite-button--size-${size}`,
          `str-video__composite-button--${appearance ?? 'solid'}`,
          Menu && 'str-video__composite-button--menu',
          className,
        )}
      >
        <div className="str-video__composite-button__group">
          <Button
            variant={variant}
            appearance={appearance}
            size={size}
            disabled={disabled}
            active={active}
            className="str-video__composite-button__action str-video__button--icon-only"
            {...buttonProps}
          >
            {children}
          </Button>
          {Menu &&
            (disabled ? (
              <CompositeCaret menuShown={false} disabled />
            ) : (
              <MenuToggle
                offset={menuOffset}
                placement={menuPlacement}
                ToggleButton={ToggleMenuButton}
                onToggle={onMenuToggle}
              >
                {isComponentType(Menu) ? <Menu /> : Menu}
              </MenuToggle>
            ))}
        </div>
        {caption && (
          <span className="str-video__composite-button__caption">
            {caption}
          </span>
        )}
      </div>
    );
  },
);

const CompositeCaret = forwardRef<
  HTMLButtonElement,
  { menuShown: boolean; disabled?: boolean }
>(function CompositeCaretRender({ menuShown, disabled }, ref) {
  const { t } = useI18n();

  return (
    <IconButton
      className="str-video__composite-button__caret"
      size="xs"
      appearance="ghost"
      disabled={disabled}
      aria-label={t('common.toggleMenu.ariaLabel', 'Toggle menu')}
      aria-haspopup="menu"
      aria-expanded={menuShown}
      icon={menuShown ? 'caret-down' : 'caret-up'}
      ref={ref}
    />
  );
});
