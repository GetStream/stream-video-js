import type {
  CallRecording,
  CallTranscription,
} from '@stream-io/video-react-sdk';
import { useStreamVideoClient } from '@stream-io/video-react-sdk';
import { useRouter } from 'next/router';
import type { ChangeEventHandler, FormEventHandler } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useAppI18n } from '../../hooks/useAppI18n';

export type CallRecordingSearchResult = {
  recordings: CallRecording[];
  transcriptions: CallTranscription[];
  recordingsError?: unknown;
  transcriptionsError?: unknown;
};

type CallRecordingSearchFormProps = {
  setLoading: (loading: boolean) => void;
  setResult: (result: CallRecordingSearchResult | undefined) => void;
  setResultError: (error: Error | undefined) => void;
};
export const CallRecordingSearchForm = ({
  setLoading,
  setResult,
  setResultError,
}: CallRecordingSearchFormProps) => {
  const router = useRouter();
  const videoClient = useStreamVideoClient();
  const { t } = useAppI18n();

  const [enabled, setEnabled] = useState(false);
  const [callIdInput, setCallIdInput] = useState<HTMLInputElement | null>(null);
  const [callTypeInput, setCallTypeInput] = useState<HTMLInputElement | null>(
    null,
  );

  const queryRecordings = useCallback(
    async (callType: string, callId: string) => {
      if (!videoClient) return;

      const call = videoClient.call(callType, callId);

      try {
        setLoading(true);
        setEnabled(false);
        const [recordingsResult, transcriptionsResult] = await Promise.all([
          call.listRecordings().catch((err) => {
            console.warn('Failed to list recordings', err);
            return { recordings: [], recordingsError: err };
          }),
          call.listTranscriptions().catch((err) => {
            console.warn('Failed to list transcriptions', err);
            return { transcriptions: [], transcriptionsError: err };
          }),
        ]);
        setResult({ ...recordingsResult, ...transcriptionsResult });
        setResultError(undefined);
      } catch (err) {
        setResultError(err as Error);
      } finally {
        setLoading(false);
      }
    },
    [setLoading, setResult, setResultError, setEnabled, videoClient],
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    async (e) => {
      e.preventDefault();
      const callId = callIdInput?.value.trim();
      const callType = callTypeInput?.value.trim();

      if (!(callId && callType)) return;

      await router.push(
        {
          pathname: '/call-recordings/[...callCid]',
          query: { callCid: [callType, callId] },
        },
        undefined,
        {
          shallow: true,
        },
      );
    },
    [callIdInput, callTypeInput, router],
  );

  const handleChange: ChangeEventHandler<HTMLInputElement> = useCallback(() => {
    setEnabled(!!(callTypeInput?.value && callIdInput?.value));
    setResult(undefined);
    setResultError(undefined);
  }, [callTypeInput, callIdInput, setResult, setResultError]);

  useEffect(() => {
    const { callCid } = router.query;

    if (callCid?.length && typeof callCid !== 'string') {
      const [callType, callId] = callCid;
      if (!(callId && callType && callIdInput && callTypeInput)) return;

      callTypeInput.value = callType as string;
      callIdInput.value = callId as string;
      queryRecordings(callType, callId).catch((err) => {
        console.error('Error querying recordings', err);
        setResultError(err as Error);
      });
    }
  }, [
    callIdInput,
    callTypeInput,
    router,
    router.query,
    queryRecordings,
    setResultError,
  ]);

  const formId = 'recording-search-form';
  return (
    <div className="rd__call-recordings-page-form">
      <form onSubmit={handleSubmit} id={formId}>
        <div className="rd__call-recordings-page-form__container">
          <div>
            <input
              form={formId}
              ref={setCallTypeInput}
              className="rd__input"
              type="text"
              onChange={handleChange}
              placeholder={t(
                'recordings.searchForm.callType.placeholder',
                'Call Type',
              )}
              defaultValue="default"
            />
          </div>
          <input
            form={formId}
            className="rd__input"
            type="text"
            onChange={handleChange}
            ref={setCallIdInput}
            placeholder={t('common.callId.placeholder', 'Call ID')}
          />
        </div>
        <button
          disabled={!enabled}
          className="rd__button rd__button--primary"
          type="submit"
        >
          {t('recordings.searchForm.search.label', 'Search')}
        </button>
      </form>
    </div>
  );
};
