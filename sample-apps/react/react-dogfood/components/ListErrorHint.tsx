import { useAppI18n } from '../hooks/useAppI18n';
import { isPermissionDenied } from '../helpers/listErrors';

/** Explains why the recordings or transcripts of a call can't be shown. */
export const ListErrorHint = ({ error }: { error: unknown }) => {
  const { t } = useAppI18n();
  return (
    <p className="rd__transcriptions__hint">
      {isPermissionDenied(error)
        ? t(
            'recordings.list.notAllowed.text',
            "You don't have permission to view these files.",
          )
        : t(
            'recordings.list.failed.text',
            "Couldn't load the files. Please try again later.",
          )}
    </p>
  );
};
