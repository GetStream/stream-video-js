import { getCurrentValue, type Patch, setCurrentValue } from './rxUtils';
import { subject } from './subjects';
import type { Call } from '../Call';
import type { OwnUserResponse } from '../gen/coordinator';
import { videoLoggerSystem } from '../logger';

/**
 * Holds the state of the client, and the calls it created or tracks.
 * You can subscribe to the exposed observables to get notified about changes.
 */
export class ClientState {
  readonly logger = videoLoggerSystem.getLogger('ClientState');

  private connectedUserSubject = subject<OwnUserResponse>();
  private callsSubject = subject<Call[]>([]);

  /**
   * The {@link Call} object of every call that is in use, by its `cid`:
   * everyone who asks for a call gets the same object, until it is left.
   * Unlike `calls`, it also knows calls that weren't loaded yet.
   */
  private callsByCid = new Map<string, Call>();

  /**
   * The calls that were left, but whose state still follows the backend
   * because a watch was requested for them.
   */
  private watchedAfterLeave = new Set<Call>();

  /** Data describing a user successfully connected over WS to the coordinator. */
  connectedUser$ = this.connectedUserSubject.asObservable();

  /** A list of {@link Call} objects created/tracked by this client. */
  calls$ = this.callsSubject.asObservable();

  /** The currently connected user. */
  get connectedUser() {
    return getCurrentValue(this.connectedUserSubject);
  }

  /** A list of {@link Call} objects created/tracked by this client. */
  get calls() {
    return getCurrentValue(this.callsSubject);
  }

  /**
   * Sets the currently connected user.
   *
   * @internal
   * @param user the user to set as connected.
   */
  setConnectedUser = (user: Patch<OwnUserResponse | undefined>) => {
    return setCurrentValue(this.connectedUserSubject, user);
  };

  /**
   * Sets the list of {@link Call} objects created/tracked by this client.
   *
   * @internal
   * @param calls the calls to set.
   */
  setCalls = (calls: Patch<Call[]>) => {
    return setCurrentValue(this.callsSubject, calls);
  };

  /**
   * Adds a {@link Call} object to the list of calls tracked by this client.
   *
   * @internal
   * @param call the call to add.
   */
  registerCall = (call: Call) => {
    if (!this.calls.find((c) => c.cid === call.cid)) {
      this.setCalls((calls) => [...calls, call]);
    }
  };

  /**
   * Registers a {@link Call} object if it doesn't exist, otherwise updates it.
   *
   * @internal
   * @param call the call to register or update.
   */
  registerOrUpdateCall = (call: Call) => {
    if (this.calls.find((c) => c.cid === call.cid)) {
      return this.setCalls((calls) =>
        calls.map((c) => (c.cid === call.cid ? call : c)),
      );
    } else {
      return this.registerCall(call);
    }
  };

  /**
   * Removes a {@link Call} object from the list of calls tracked by this client.
   *
   * @internal
   * @param call the call to remove.
   */
  unregisterCall = (call: Call) => {
    this.logger.trace(`Unregistering call: ${call.cid}`);
    return this.setCalls((calls) => calls.filter((c) => c !== call));
  };

  /**
   * Finds a {@link Call} object in the list of calls tracked by this client.
   *
   * @param type the type of call to find.
   * @param id the id of the call to find.
   */
  findCall = (type: string, id: string) => {
    return this.calls.find((c) => c.type === type && c.id === id);
  };

  /**
   * Returns the {@link Call} object that is in use for the given `cid`.
   *
   * @internal
   * @param cid the cid of the call.
   */
  getCall = (cid: string) => {
    return this.callsByCid.get(cid);
  };

  /**
   * Makes the given {@link Call} the object in use for its `cid`.
   * Does nothing when another one is in use for it already.
   *
   * @internal
   * @param call the call to add.
   */
  addCall = (call: Call) => {
    if (!this.callsByCid.has(call.cid)) this.callsByCid.set(call.cid, call);
  };

  /**
   * The given {@link Call} stops being the object in use for its `cid`:
   * whoever asks for that call next gets a new object.
   *
   * @internal
   * @param call the call to remove.
   */
  removeCall = (call: Call) => {
    if (this.callsByCid.get(call.cid) === call) {
      this.callsByCid.delete(call.cid);
    }
  };

  /**
   * Every {@link Call} object this client still has to take care of:
   * the calls in use, and the ones that are watched after they were left.
   *
   * @internal
   */
  getAllCalls = () => {
    return [
      ...new Set([
        ...this.calls,
        ...this.callsByCid.values(),
        ...this.watchedAfterLeave,
      ]),
    ];
  };

  /**
   * The calls that were left and are still watched.
   *
   * @internal
   */
  getCallsWatchedAfterLeave = () => {
    return [...this.watchedAfterLeave];
  };

  /**
   * Keeps track of a {@link Call} that was left and is still watched.
   *
   * @internal
   * @param call the call.
   */
  addCallWatchedAfterLeave = (call: Call) => {
    this.watchedAfterLeave.add(call);
  };

  /**
   * Stops keeping track of a {@link Call} that was watched after it was left.
   *
   * @internal
   * @param call the call.
   */
  removeCallWatchedAfterLeave = (call: Call) => {
    this.watchedAfterLeave.delete(call);
  };
}
