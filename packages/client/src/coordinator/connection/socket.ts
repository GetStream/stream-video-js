import type { CoordinatorSocket } from '@stream-io/ws';
import {
  API_ERROR_CODES,
  CoordinatorSocketError,
  type CoordinatorSocketState,
} from '@stream-io/ws';
import type { StreamVideoEvent } from './types';
import { getTimers } from '../../timers';

export type VideoCoordinatorSocket = CoordinatorSocket<StreamVideoEvent>;

/** How long a dropped connection may take to come back before it is reported offline. */
const OFFLINE_REPORT_DELAY_MS = 5000;

/**
 * Refusals that another attempt with the same credentials may get past:
 * - 4: an auth frame the coordinator could not read, also sent when it did not arrive in time;
 * - 41 and 42: a token that is not valid yet by the coordinator's clock, which catches up.
 */
const RETRYABLE_REFUSALS: ReadonlySet<number | undefined> = new Set([
  4,
  API_ERROR_CODES.TOKEN_NOT_VALID_YET,
  API_ERROR_CODES.TOKEN_USED_BEFORE_ISSUED_AT,
]);

/**
 * Reports the socket's connection as `connection.changed` events: `online: true` on every
 * connection, as each one has a new id and the calls watched on the previous one are lost;
 * `online: false` when the device goes offline, or when a dropped connection did not come back
 * within 5 s. `connection.recovered` follows every connection after the first one. Nothing is
 * reported when the socket is closed on purpose.
 *
 * @returns what stops reporting.
 */
export const reportConnectionChanges = (
  socket: VideoCoordinatorSocket,
  dispatch: (event: StreamVideoEvent) => void,
): (() => void) => {
  const timers = getTimers();
  let reportedOnline = false;
  let offlineTimer: number | undefined;

  const clearOfflineTimer = () => {
    timers.clearTimeout(offlineTimer);
    offlineTimer = undefined;
  };

  const reportOffline = () => {
    clearOfflineTimer();
    if (!reportedOnline) return;
    reportedOnline = false;
    dispatch({ type: 'connection.changed', online: false });
  };

  const unsubscribe = socket.state.subscribe(
    (state: CoordinatorSocketState, previous?: CoordinatorSocketState) => {
      if (state.kind === previous?.kind) return;
      switch (state.kind) {
        case 'connected':
          clearOfflineTimer();
          reportedOnline = true;
          dispatch({ type: 'connection.changed', online: true });
          if (state.resumed) dispatch({ type: 'connection.recovered' });
          return;
        case 'offline':
          reportOffline();
          return;
        case 'closed':
          if (state.reason === 'user') {
            clearOfflineTimer();
            reportedOnline = false;
            return;
          }
          break;
        case 'idle':
          return;
      }
      if (reportedOnline && offlineTimer === undefined) {
        offlineTimer = timers.setTimeout(
          reportOffline,
          OFFLINE_REPORT_DELAY_MS,
        );
      }
    },
  );

  return () => {
    unsubscribe();
    clearOfflineTimer();
  };
};

/**
 * Why `connectUser()` failed. `final` when the socket gave up for good: the coordinator refused
 * the credentials, or the token is not for the user, so another attempt with them fails the same way.
 */
export class CoordinatorConnectionError extends Error {
  readonly final: boolean;

  constructor(message: string, options: { cause: unknown; final: boolean }) {
    super(message, { cause: options.cause });
    this.final = options.final;
  }
}

/** Whether `connectUser()` failed for good, so that retrying it would only fail again. */
export const isFinalConnectionError = (error: unknown): boolean =>
  error instanceof CoordinatorConnectionError && error.final;

/**
 * The error `connectUser()` rejects with when the socket cannot connect: a JSON summary in the
 * message, as the SDK always reported it, and the socket's error as the `cause`.
 *
 * @param final - whether the socket closed for good.
 */
export const toConnectionError = (error: unknown, final = false): Error => {
  if (!(error instanceof CoordinatorSocketError)) return error as Error;
  if (error.kind === 'token-provider') {
    return new CoordinatorConnectionError(
      `Call to tokenProvider failed with message: ${error.cause ?? error.message}`,
      { cause: error, final },
    );
  }
  if (error.kind === 'token-mismatch') {
    return new CoordinatorConnectionError(
      'userToken does not have a user_id or is not matching with user.id',
      { cause: error, final },
    );
  }
  const reason =
    error.kind === 'handshake-timeout' &&
    error.cause instanceof CoordinatorSocketError
      ? error.cause
      : error;
  const refused = reason.kind === 'refused';
  return new CoordinatorConnectionError(
    JSON.stringify({
      code: refused ? reason.code : (reason.closeCode ?? ''),
      StatusCode: refused ? reason.statusCode : '',
      message: reason.message,
      isWSFailure: !refused,
    }),
    {
      cause: error,
      final: final && !(refused && RETRYABLE_REFUSALS.has(reason.code)),
    },
  );
};
