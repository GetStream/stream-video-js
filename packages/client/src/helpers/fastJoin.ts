import type { StreamClient } from '../coordinator/connection/client';
import { ErrorFromResponse } from '../coordinator/connection/types';
import type {
  Credentials,
  JoinCallRequest,
  JoinCallResponse,
} from '../gen/coordinator';
import type { FastJoinResponse } from '../gen/video/sfu/signal_rpc/signal';
import { ErrorCode } from '../gen/video/sfu/models/models';
import { sleep } from '../coordinator/connection/utils';

/**
 * One SFU offered by the coordinator's `fast_join`. The token (and optional
 * legacy setup grant) is valid for this SFU only.
 */
export type FastJoinCandidate = Credentials & {
  setup_grant?: string;
  selection_reason?: string;
};

export type SFUCandidateProbeFeedback = {
  sfu_id: string;
  datacenter_id?: string;
  provider?: string;
  candidate_rank: number;
  selection_reason?: string;
  connected: boolean;
  rtt_min_ms?: number;
  rtt_median_ms?: number;
  rtt_p95_ms?: number;
  rtt_mean_ms?: number;
  jitter_ms?: number;
  loss_rate: number;
  samples_sent: number;
  samples_succeeded: number;
  score?: number;
  error?: string;
};

export type ReportSFUProbeFeedbackRequest = {
  call_session_id?: string;
  connected_sfu_id?: string;
  best_sfu_id?: string;
  migrated: boolean;
  migration_reason?: string;
  sdk?: string;
  sdk_version?: string;
  network_type?: string;
  probes: SFUCandidateProbeFeedback[];
};

export type FastJoinCallResponse = Omit<JoinCallResponse, 'credentials'> & {
  candidates: FastJoinCandidate[];
};

export type FastJoinCallRequest = Omit<JoinCallRequest, 'location'> & {
  location?: string;
  user_details?: { id: string; name?: string };
};

/**
 * The coordinator or every SFU can't do a fast join; the caller joins
 * through the coordinator's `join` instead.
 */
export class FastJoinUnavailableError extends Error {
  name = 'FastJoinUnavailableError';
}

/**
 * How the caller handles one SFU's `FastJoin` result.
 * - `joined`: apply the response.
 * - `unavailable`: the SFU has no `FastJoin`; try the next candidate.
 * - `next`: try the next candidate.
 * - `legacy`: join through the coordinator's `join` at once.
 * - `refused`: the join fails, without the legacy join.
 */
export type FastJoinOutcome =
  'joined' | 'unavailable' | 'next' | 'legacy' | 'refused';

const MAX_SERVER_UNAVAILABLE_ATTEMPTS = 5;
const MAX_RETRYABLE_ATTEMPTS = 5;
const CODE_NO_SERVER_AVAILABLE = 101;
const CODE_FAST_JOIN_DISABLED = 143;
// Factory/3RTT coordinators returned 114 before fast_join reached master (where
// 114 is a chat code). Only read on 404 from the fast_join route.
const CODE_FAST_JOIN_DISABLED_LEGACY = 114;
const CODE_NOT_FOUND = 16;

/**
 * Whether a coordinator `fast_join` error means that this coordinator, edge
 * or app has no fast join, so the caller should use the legacy join.
 */
export const isFastJoinUnavailable = (err: unknown): boolean => {
  const status = getStatus(err);
  if (status !== 404) return false;
  if (!(err instanceof ErrorFromResponse)) return true; // not a JSON error
  if (
    err.code === CODE_FAST_JOIN_DISABLED ||
    err.code === CODE_FAST_JOIN_DISABLED_LEGACY ||
    !err.code
  ) {
    return true;
  }
  // with the handler name, the call or the user is gone: the join fails
  return (
    err.code === CODE_NOT_FOUND &&
    !err.message.includes('FastJoinCall failed with error:')
  );
};

const isUnknownUser = (err: unknown) =>
  err instanceof ErrorFromResponse &&
  getStatus(err) === 404 &&
  /the user .* does not exist/.test(err.message);

const getStatus = (err: unknown): number | undefined => {
  if (err instanceof ErrorFromResponse) return err.status;
  return (err as { response?: { status?: number } })?.response?.status;
};

const isRetryable = (err: unknown): boolean => {
  const status = getStatus(err);
  if (status === undefined) return true; // network error
  return status >= 500 || status === 429;
};

/**
 * Sends the coordinator `fast_join` request. Retries server errors and
 * network errors with a short backoff, and waits once for the coordinator
 * websocket when the coordinator doesn't know the user yet.
 *
 * It doesn't wait for the coordinator websocket otherwise.
 */
export const requestFastJoin = async (
  streamClient: StreamClient,
  type: string,
  id: string,
  body: FastJoinCallRequest,
  isSuperseded: () => boolean,
  onBeforeWaitForUser?: () => void,
): Promise<FastJoinCallResponse | undefined> => {
  const url = `${streamClient.baseURL}/api/v2/video/call/${encodeURIComponent(type)}/${encodeURIComponent(id)}/fast_join`;
  let serverUnavailable = 0;
  let waitedForUser = false;
  for (let attempt = 0; ; attempt++) {
    if (isSuperseded()) return;
    try {
      await Promise.all([
        streamClient.tokenManager.tokenReady(),
        streamClient.guestUserCreatePromise,
      ]);
      const { data } = await streamClient.doAxiosRequest<
        FastJoinCallResponse,
        FastJoinCallRequest
      >('post', url, body, { publicEndpoint: true });
      if (!data.candidates?.length) {
        throw new FastJoinUnavailableError('fast_join returned no candidates');
      }
      return data;
    } catch (err) {
      if (isUnknownUser(err)) {
        if (waitedForUser) throw err;
        waitedForUser = true;
        onBeforeWaitForUser?.();
        await streamClient.connectionIdPromise?.catch(() => undefined);
        continue;
      }
      if (isFastJoinUnavailable(err)) {
        throw new FastJoinUnavailableError(
          `fast_join unavailable: ${(err as Error).message}`,
        );
      }
      if (
        err instanceof ErrorFromResponse &&
        err.code === CODE_NO_SERVER_AVAILABLE
      ) {
        if (++serverUnavailable >= MAX_SERVER_UNAVAILABLE_ATTEMPTS) throw err;
      } else if (!isRetryable(err) || attempt + 1 >= MAX_RETRYABLE_ATTEMPTS) {
        // the retry loop of Call.join takes over from here
        throw err;
      }
      await sleep(Math.min(100 * 2 ** attempt, 1200));
    }
  }
};

/**
 * Classifies the result of one SFU `FastJoin` request (guide section 1.12).
 */
export const classifyFastJoinResponse = (
  response: FastJoinResponse,
): FastJoinOutcome => {
  const { error } = response;
  if (!error) return 'joined';
  switch (error.code) {
    case ErrorCode.CALL_PARTICIPANT_LIMIT_REACHED:
    case ErrorCode.PERMISSION_DENIED:
      return 'refused';
    case ErrorCode.INTERNAL_SERVER_ERROR:
      return /join through the coordinator/i.test(error.message)
        ? 'legacy'
        : 'next';
    default:
      return 'next';
  }
};

/**
 * Classifies a Twirp or transport error of one SFU `FastJoin` request.
 */
export const classifyFastJoinError = (err: unknown): FastJoinOutcome => {
  const code = (err as { code?: string })?.code;
  return code === 'bad_route' || code === 'unimplemented'
    ? 'unavailable'
    : 'next';
};

/**
 * Joins a call pinned to a specific target SFU (used when migrating to a
 * substantially better SFU discovered during background candidate probing).
 */
export const requestPinnedJoin = async (
  streamClient: StreamClient,
  type: string,
  id: string,
  body: JoinCallRequest,
  targetSfuId: string,
): Promise<JoinCallResponse> => {
  await Promise.all([
    streamClient.tokenManager.tokenReady(),
    streamClient.guestUserCreatePromise,
  ]);
  const params = new URLSearchParams({ sfu_id: targetSfuId });
  const connectionId =
    streamClient._getConnectionID?.() ??
    (streamClient as { connectionId?: string }).connectionId;
  if (connectionId) {
    params.set('connection_id', connectionId);
  }
  const url = `${streamClient.baseURL}/api/v2/video/call/${encodeURIComponent(type)}/${encodeURIComponent(id)}/join?${params.toString()}`;
  const { data } = await streamClient.doAxiosRequest<
    JoinCallResponse,
    JoinCallRequest
  >('post', url, body);
  return data;
};

/**
 * Reports background SFU probe measurements and best-SFU selection feedback to
 * the coordinator (fire-and-forget safe; never throws on network/server errors
 * when called through `reportSfuProbeFeedback`).
 */
export const reportSfuProbeFeedback = async (
  streamClient: StreamClient,
  type: string,
  id: string,
  body: ReportSFUProbeFeedbackRequest,
): Promise<void> => {
  if (!body.probes.length) return;
  await Promise.all([
    streamClient.tokenManager.tokenReady(),
    streamClient.guestUserCreatePromise,
  ]);
  const url = `${streamClient.baseURL}/api/v2/video/call/${encodeURIComponent(type)}/${encodeURIComponent(id)}/sfu_probe_feedback`;
  await streamClient.doAxiosRequest<
    Record<string, never>,
    ReportSFUProbeFeedbackRequest
  >('post', url, body, { publicEndpoint: true });
};
