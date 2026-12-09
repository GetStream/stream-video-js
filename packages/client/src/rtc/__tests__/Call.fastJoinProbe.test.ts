import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../coordinator/connection/api-client';
import { StreamClient } from '../../coordinator/connection/client';
import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import {
  ClientDetails,
  WebsocketReconnectStrategy,
} from '../../gen/video/sfu/models/models';
import * as fastJoinHelpers from '../../helpers/fastJoin';
import * as sfuProber from '../../helpers/sfuProber';
import { Call } from '../../Call';
import { ClientEventReporter } from '../../reporting';
import { CallingState, ClientState } from '../../store';
import { ReconnectReason } from '../types';
import './mocks/webrtc.mocks';

const makeCall = () => {
  const streamClient = new StreamClient('test-key');
  const clientState = new ClientState();
  return new Call({
    type: 'default',
    id: 'probe-call',
    streamClient,
    videoApi: new VideoApi(new ApiClient(streamClient)),
    clientEventReporter: new ClientEventReporter({
      streamClient,
      enabled: false,
    }),
    clientState,
    ringing: false,
    watching: false,
  });
};

const candidates: fastJoinHelpers.FastJoinCandidate[] = [
  {
    server: {
      edge_name: 'sfu-0',
      url: 'https://sfu-0.test',
      ws_endpoint: 'wss://sfu-0.test/ws',
    },
    token: 't0',
    ice_servers: [],
    setup_grant: 'g0',
    selection_reason: 'geoip_nearest',
  },
  {
    server: {
      edge_name: 'sfu-1',
      url: 'https://sfu-1.test',
      ws_endpoint: 'wss://sfu-1.test/ws',
    },
    token: 't1',
    ice_servers: [],
    setup_grant: 'g1',
    selection_reason: 'diverse_provider',
  },
];

const clientDetails = ClientDetails.create({
  sdk: 'stream-video-js',
  sdkVersion: '2.0.0-test',
});

describe('Call fast_join background SFU probing & migration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('migrates via MIGRATE strategy to a substantially better SFU and reports feedback', async () => {
    const call = makeCall();
    call.state.setCallingState(CallingState.JOINED);

    const probes: fastJoinHelpers.SFUCandidateProbeFeedback[] = [
      {
        sfu_id: 'sfu-0',
        candidate_rank: 0,
        selection_reason: 'geoip_nearest',
        connected: true,
        rtt_median_ms: 130,
        jitter_ms: 6,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 140,
      },
      {
        sfu_id: 'sfu-1',
        candidate_rank: 1,
        selection_reason: 'diverse_provider',
        connected: false,
        rtt_median_ms: 20,
        jitter_ms: 2,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 23,
      },
    ];

    vi.spyOn(sfuProber, 'probeFastJoinCandidates').mockResolvedValue(probes);
    const reportSpy = vi
      .spyOn(fastJoinHelpers, 'reportSfuProbeFeedback')
      .mockResolvedValue(undefined);
    const reconnectSpy = vi
      .spyOn(
        call as unknown as { reconnect: (...args: unknown[]) => Promise<void> },
        'reconnect',
      )
      .mockResolvedValue(undefined);

    await (
      call as unknown as {
        probeFastJoinCandidatesInBackground: (
          c: fastJoinHelpers.FastJoinCandidate[],
          connectedSfuId: string | undefined,
          gen: number,
          cd: ClientDetails,
        ) => Promise<void>;
      }
    ).probeFastJoinCandidatesInBackground(
      candidates,
      'sfu-0',
      0,
      clientDetails,
    );

    expect(reportSpy).toHaveBeenCalledWith(
      expect.anything(),
      'default',
      'probe-call',
      expect.objectContaining({
        connected_sfu_id: 'sfu-0',
        best_sfu_id: 'sfu-1',
        migrated: true,
        migration_reason: 'rtt_improvement',
        probes,
      }),
    );

    expect(reconnectSpy).toHaveBeenCalledWith(
      WebsocketReconnectStrategy.MIGRATE,
      ReconnectReason.BETTER_SFU,
      'sfu-1',
    );
  });

  it('reports feedback WITHOUT migrating when improvement is not substantial', async () => {
    const call = makeCall();
    call.state.setCallingState(CallingState.JOINED);

    const probes: fastJoinHelpers.SFUCandidateProbeFeedback[] = [
      {
        sfu_id: 'sfu-0',
        candidate_rank: 0,
        connected: true,
        rtt_median_ms: 55,
        jitter_ms: 3,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 60,
      },
      {
        sfu_id: 'sfu-1',
        candidate_rank: 1,
        connected: false,
        rtt_median_ms: 48,
        jitter_ms: 2,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 51,
      },
    ];

    vi.spyOn(sfuProber, 'probeFastJoinCandidates').mockResolvedValue(probes);
    const reportSpy = vi
      .spyOn(fastJoinHelpers, 'reportSfuProbeFeedback')
      .mockResolvedValue(undefined);
    const reconnectSpy = vi
      .spyOn(
        call as unknown as { reconnect: (...args: unknown[]) => Promise<void> },
        'reconnect',
      )
      .mockResolvedValue(undefined);

    await (
      call as unknown as {
        probeFastJoinCandidatesInBackground: (
          c: fastJoinHelpers.FastJoinCandidate[],
          connectedSfuId: string | undefined,
          gen: number,
          cd: ClientDetails,
        ) => Promise<void>;
      }
    ).probeFastJoinCandidatesInBackground(
      candidates,
      'sfu-0',
      0,
      clientDetails,
    );

    expect(reportSpy).toHaveBeenCalledWith(
      expect.anything(),
      'default',
      'probe-call',
      expect.objectContaining({
        connected_sfu_id: 'sfu-0',
        best_sfu_id: 'sfu-1',
        migrated: false,
        migration_reason: 'below_threshold',
      }),
    );
    expect(reconnectSpy).not.toHaveBeenCalled();
  });

  it('still reports best SFU feedback even when client failed to connect', async () => {
    const call = makeCall();
    call.state.setCallingState(CallingState.JOINING);

    const probes: fastJoinHelpers.SFUCandidateProbeFeedback[] = [
      {
        sfu_id: 'sfu-0',
        candidate_rank: 0,
        connected: false,
        loss_rate: 1,
        samples_sent: 5,
        samples_succeeded: 0,
      },
      {
        sfu_id: 'sfu-1',
        candidate_rank: 1,
        connected: false,
        rtt_median_ms: 24,
        jitter_ms: 2,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 27,
      },
    ];

    vi.spyOn(sfuProber, 'probeFastJoinCandidates').mockResolvedValue(probes);
    const reportSpy = vi
      .spyOn(fastJoinHelpers, 'reportSfuProbeFeedback')
      .mockResolvedValue(undefined);
    const reconnectSpy = vi
      .spyOn(
        call as unknown as { reconnect: (...args: unknown[]) => Promise<void> },
        'reconnect',
      )
      .mockResolvedValue(undefined);

    await (
      call as unknown as {
        probeFastJoinCandidatesInBackground: (
          c: fastJoinHelpers.FastJoinCandidate[],
          connectedSfuId: string | undefined,
          gen: number,
          cd: ClientDetails,
        ) => Promise<void>;
      }
    ).probeFastJoinCandidatesInBackground(
      candidates,
      undefined,
      0,
      clientDetails,
    );

    expect(reportSpy).toHaveBeenCalledWith(
      expect.anything(),
      'default',
      'probe-call',
      expect.objectContaining({
        connected_sfu_id: '',
        best_sfu_id: 'sfu-1',
        migrated: false,
        migration_reason: 'connection_failed',
      }),
    );
    expect(reconnectSpy).not.toHaveBeenCalled();
  });

  it('skips proactive migration when FastJoin WebSocket fails to attach', async () => {
    const call = makeCall();
    call.state.setCallingState(CallingState.JOINED);
    (
      call as unknown as {
        sfuClient: { waitForFastJoinAttach: () => Promise<boolean> };
      }
    ).sfuClient = {
      waitForFastJoinAttach: vi.fn().mockResolvedValue(false),
    };

    const probes: fastJoinHelpers.SFUCandidateProbeFeedback[] = [
      {
        sfu_id: 'sfu-0',
        candidate_rank: 0,
        connected: true,
        rtt_median_ms: 140,
        jitter_ms: 5,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 148,
      },
      {
        sfu_id: 'sfu-1',
        candidate_rank: 1,
        connected: false,
        rtt_median_ms: 20,
        jitter_ms: 2,
        loss_rate: 0,
        samples_sent: 5,
        samples_succeeded: 5,
        score: 23,
      },
    ];

    vi.spyOn(sfuProber, 'probeFastJoinCandidates').mockResolvedValue(probes);
    vi.spyOn(fastJoinHelpers, 'reportSfuProbeFeedback').mockResolvedValue(
      undefined,
    );
    const reconnectSpy = vi
      .spyOn(
        call as unknown as { reconnect: (...args: unknown[]) => Promise<void> },
        'reconnect',
      )
      .mockResolvedValue(undefined);

    await (
      call as unknown as {
        probeFastJoinCandidatesInBackground: (
          c: fastJoinHelpers.FastJoinCandidate[],
          connectedSfuId: string | undefined,
          gen: number,
          cd: ClientDetails,
        ) => Promise<void>;
      }
    ).probeFastJoinCandidatesInBackground(
      candidates,
      'sfu-0',
      0,
      clientDetails,
    );

    expect(reconnectSpy).not.toHaveBeenCalled();
  });

  it('does not mark warm clients as watching on fast_join coordinator response so WS subscription still runs', async () => {
    const call = makeCall();
    vi.spyOn(call['streamClient'], '_hasConnectionID').mockReturnValue(true);
    vi.spyOn(call.state, 'updateFromCallResponse').mockImplementation(() => {});

    await (
      call as unknown as {
        applyCoordinatorJoinResponse: (
          res: { call: unknown; members: unknown[]; own_capabilities: [] },
          data: undefined,
          opts?: { subscribedToCall?: boolean },
        ) => Promise<void>;
      }
    ).applyCoordinatorJoinResponse(
      {
        call: { id: 'probe-call', type: 'default', cid: 'default:probe-call' },
        members: [],
        own_capabilities: [],
      },
      undefined,
      { subscribedToCall: false },
    );

    expect(call['watching']).toBe(false);
  });

  it('bypasses fastJoin and releases held coordinator WS when enableHlsPlayback is true or doFastJoin falls back', async () => {
    const call = makeCall();
    const doFastJoinSpy = vi
      .spyOn(
        call as unknown as { doFastJoin: () => Promise<boolean> },
        'doFastJoin',
      )
      .mockResolvedValue(false);
    vi.spyOn(call, 'ensureMediaFactory').mockResolvedValue({} as never);
    const releaseCoordWs = vi.fn();
    (
      call as unknown as {
        fastJoinRequested: boolean;
        enableHlsPlayback: boolean;
        pendingFastJoinCoordWsRelease?: () => void;
        doJoinRequest: () => Promise<never>;
      }
    ).fastJoinRequested = true;
    (call as unknown as { enableHlsPlayback: boolean }).enableHlsPlayback =
      true;
    vi.spyOn(
      call as unknown as { doJoinRequest: () => Promise<never> },
      'doJoinRequest',
    ).mockRejectedValue(new Error('stop-before-sfu'));

    await expect(
      (call as unknown as { performJoin: () => Promise<void> }).performJoin(),
    ).rejects.toThrow('stop-before-sfu');
    expect(doFastJoinSpy).not.toHaveBeenCalled();

    // Now test fallback release when fastJoin returns false.
    (call as unknown as { enableHlsPlayback: boolean }).enableHlsPlayback =
      false;
    (call as unknown as { fastJoinRequested: boolean }).fastJoinRequested =
      true;
    (
      call as unknown as { pendingFastJoinCoordWsRelease?: () => void }
    ).pendingFastJoinCoordWsRelease = releaseCoordWs;

    await expect(
      (call as unknown as { performJoin: () => Promise<void> }).performJoin(),
    ).rejects.toThrow('stop-before-sfu');
    expect(doFastJoinSpy).toHaveBeenCalledTimes(1);
    expect(releaseCoordWs).toHaveBeenCalledTimes(1);
  });
});
