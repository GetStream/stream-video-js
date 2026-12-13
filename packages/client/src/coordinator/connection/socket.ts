import {
  CoordinatorSocket,
  CoordinatorSocketError,
  type CoordinatorSocketState,
} from '@stream-io/coordinator-socket';
import type { StreamVideoEvent } from './types';
import { getTimers } from '../../timers';

export type VideoCoordinatorSocket = CoordinatorSocket<StreamVideoEvent>;

/** How long a dropped connection may take to come back before it is reported offline. */
const OFFLINE_REPORT_DELAY_MS = 5000;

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
 * The error `connectUser()` rejects with when the socket cannot connect: a JSON summary in the
 * message, as the SDK always reported it, and the socket's error as the `cause`.
 */
export const toConnectionError = (error: unknown): Error => {
  if (!(error instanceof CoordinatorSocketError)) return error as Error;
  if (error.kind === 'token-provider') {
    return new Error(
      `Call to tokenProvider failed with message: ${error.cause ?? error.message}`,
      { cause: error },
    );
  }
  if (error.kind === 'token-mismatch') {
    return new Error(
      'userToken does not have a user_id or is not matching with user.id',
      { cause: error },
    );
  }
  const reason =
    error.kind === 'handshake-timeout' &&
    error.cause instanceof CoordinatorSocketError
      ? error.cause
      : error;
  const refused = reason.kind === 'refused';
  return new Error(
    JSON.stringify({
      code: refused ? reason.code : (reason.closeCode ?? ''),
      StatusCode: refused ? reason.statusCode : '',
      message: reason.message,
      isWSFailure: !refused,
    }),
    { cause: error },
  );
};
