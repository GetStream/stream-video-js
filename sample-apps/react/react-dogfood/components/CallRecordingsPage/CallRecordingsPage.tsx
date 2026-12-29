import {
  CallRecordingListItem,
  LoadingIndicator,
  StreamVideo,
} from '@stream-io/video-react-sdk';
import { useState } from 'react';
import type { CallRecordingSearchResult } from './CallRecordingSearchForm';
import { CallRecordingSearchForm } from './CallRecordingSearchForm';
import type { ServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';
import { useSettings } from '../../context/SettingsContext';
import { appTranslations } from '../../translations';
import { DefaultAppHeader } from '../DefaultAppHeader';
import { useAppI18n } from '../../hooks/useAppI18n';
import { useVideoClient } from '../../hooks/useVideoClient';
import { ListErrorHint } from '../ListErrorHint';
import { TranscriptionDownloadList } from '../TranscriptionDownloadList';

export const CallRecordingsPage = (props: ServerSideCredentialsProps) => {
  const {
    settings: { language },
  } = useSettings();
  const [result, setResult] = useState<CallRecordingSearchResult | undefined>();
  const [error, setError] = useState<Error | undefined>();
  const [loading, setLoading] = useState(false);
  const { client, error: connectionError } = useVideoClient(props);

  if (connectionError) {
    return <div>Could not connect. Please reload the page.</div>;
  }
  if (!client) return null;

  return (
    <StreamVideo
      client={client}
      language={language}
      translations={appTranslations}
    >
      <DefaultAppHeader />
      <div className="rd__call-recordings-page">
        <div className="rd__call-recordings-page__container">
          <CallRecordingSearchForm
            setResult={setResult}
            setResultError={setError}
            setLoading={setLoading}
          />
          {loading ? (
            <LoadingIndicator />
          ) : error?.message ? (
            <div>{error.message}</div>
          ) : (
            result && <CallRecordingSearchResults result={result} />
          )}
        </div>
      </div>
    </StreamVideo>
  );
};

const CallRecordingSearchResults = ({
  result: { recordings, transcriptions, recordingsError, transcriptionsError },
}: {
  result: CallRecordingSearchResult;
}) => {
  const { t } = useAppI18n();
  return (
    <>
      <div className="rd__call-recordings-page__recordings-list">
        {recordings.length ? (
          recordings.map((recording) => (
            <CallRecordingListItem
              recording={recording}
              key={recording.filename}
            />
          ))
        ) : recordingsError ? (
          <ListErrorHint error={recordingsError} />
        ) : (
          'No recordings found for the call'
        )}
      </div>
      {(transcriptions.length > 0 || !!transcriptionsError) && (
        <>
          <h4>{t('recordings.transcriptions.title', 'Transcripts')}</h4>
          <div className="rd__call-recordings-page__recordings-list">
            {transcriptionsError ? (
              <ListErrorHint error={transcriptionsError} />
            ) : (
              <TranscriptionDownloadList transcriptions={transcriptions} />
            )}
          </div>
        </>
      )}
    </>
  );
};
