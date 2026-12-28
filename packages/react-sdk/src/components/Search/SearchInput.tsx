import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { useEffectEvent } from '@stream-io/video-react-bindings';
import clsx from 'clsx';
import { useI18n } from '../../i18n';

type SearchInputProps = ComponentProps<'input'> & {
  /**
   * Resets the search to its initial state.
   * The function is called when Esc key or inputs clear button are pressed
   */
  exitSearch: () => void;
  /**
   * Flag to signal, whether search input elements should be rendered as active
   */
  isActive: boolean;
};
export const SearchInput = ({
  exitSearch,
  isActive,
  ...rest
}: SearchInputProps) => {
  const { t } = useI18n();
  const [inputElement, setInputElement] = useState<HTMLInputElement | null>(
    null,
  );
  const onExitSearch = useEffectEvent(exitSearch);
  useEffect(() => {
    if (!inputElement) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'escape') onExitSearch();
    };

    inputElement.addEventListener('keydown', handleKeyDown);

    return () => {
      inputElement.removeEventListener('keydown', handleKeyDown);
    };
  }, [inputElement]);

  return (
    <div
      className={clsx('str-video__search-input__container', {
        'str-video__search-input__container--active': isActive,
      })}
    >
      <span className="str-video__search-input__icon" />
      <input placeholder="Search" {...rest} ref={setInputElement} />
      {isActive && (
        <button
          className="str-video__search-input__clear-btn"
          onClick={exitSearch}
          aria-label={t('search.clear.ariaLabel', 'Clear search')}
        >
          <span className="str-video__search-input__icon--active" />
        </button>
      )}
    </div>
  );
};
