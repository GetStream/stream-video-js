import { distinctUntilChanged, map } from 'rxjs';
import { getCurrentValue, type Patch, setCurrentValue } from './rxUtils';
import { subject } from './subjects';
import type { Call } from '../Call';
import type { OwnUserResponse } from '../gen/coordinator';
import { videoLoggerSystem } from '../logger';

type CallEntry = {
  readonly call: Call;
  readonly registered: boolean;
};

/**
 * Holds the state of the client, and the calls it created or tracks.
 * You can subscribe to the exposed observables to get notified about changes.
 */
export class ClientState {
  readonly logger = videoLoggerSystem.getLogger('ClientState');

  private connectedUserSubject = subject<OwnUserResponse>();
  private readonly callsSubject = subject<Call[]>([]);

  private readonly callsByCid = new Map<string, CallEntry>();

  /** Data describing a user successfully connected over WS to the coordinator. */
  connectedUser$ = this.connectedUserSubject.asObservable();

  /** A list of {@link Call} objects created/tracked by this client. */
  calls$ = this.callsSubject.pipe(
    map(() => this.callsSubject.value),
    distinctUntilChanged(),
  );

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

  private setCall = (cid: string, entry?: CallEntry): void => {
    const previous = this.callsByCid.get(cid);
    if (entry) this.callsByCid.set(cid, entry);
    else this.callsByCid.delete(cid);

    if (!previous?.registered && !entry?.registered) return;

    const calls: Call[] = [];
    for (const { call, registered } of this.callsByCid.values()) {
      if (registered) calls.push(call);
    }
    this.callsSubject.next(calls);
  };

  /** Finds a registered call in the list exposed by calls$. */
  findCall = (type: string, id: string) => {
    const entry = this.callsByCid.get(`${type}:${id}`);
    return entry?.registered ? entry.call : undefined;
  };

  /** @internal Returns the current instance, including unloaded calls. */
  getCall = (cid: string) => {
    return this.callsByCid.get(cid)?.call;
  };

  /** @internal A CID belongs to the same instance until disposal. */
  addCall = (call: Call) => {
    if (this.callsByCid.has(call.cid)) return;
    this.setCall(call.cid, { call, registered: false });
  };

  /** @internal Publish the current instance once it is loaded. */
  registerCall = (call: Call): void => {
    const entry = this.callsByCid.get(call.cid);
    if (entry?.call !== call || entry.registered || call.isLeaving) return;
    this.setCall(call.cid, { call, registered: true });
  };

  /** @internal Publishes the list again so subscribers re-read a listed
   * call, e.g. when a lobby starts ringing. Changes no data. */
  updateCall = (call: Call): void => {
    const entry = this.callsByCid.get(call.cid);
    if (entry?.call !== call || !entry.registered || call.isLeaving) return;
    this.setCall(call.cid, entry);
  };

  /** @internal Hide a left call without releasing its identity. */
  unregisterCall = (call: Call): void => {
    const entry = this.callsByCid.get(call.cid);
    if (entry?.call === call && entry.registered) {
      this.setCall(call.cid, { call, registered: false });
    }
  };

  /** @internal Release only the instance being disposed. */
  removeCall = (call: Call): void => {
    if (this.callsByCid.get(call.cid)?.call === call) this.setCall(call.cid);
  };

  /** @internal Includes unloaded and previously left calls. */
  getAllCalls = () => Array.from(this.callsByCid.values(), ({ call }) => call);
}
