import './mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { anyString } from 'vitest-mock-extended';
import { fromPartial } from '@total-typescript/shoehorn';
import { NegotiationError } from '../NegotiationError';
import { Publisher } from '../Publisher';
import { ReconnectReason } from '../types';
import { CallState } from '../../store';
import { StreamSfuClient } from '../../StreamSfuClient';
import { DispatchableMessage, Dispatcher } from '../Dispatcher';
import {
  DegradationPreference,
  ErrorCode,
  PeerType,
  PublishOption,
  TrackInfo,
  TrackType,
  WebsocketReconnectStrategy,
} from '../../gen/video/sfu/models/models';
import { SetPublisherResponse } from '../../gen/video/sfu/signal_rpc/signal';
import { SfuEvent } from '../../gen/video/sfu/event/events';
import { IceTrickleBuffer } from '../IceTrickleBuffer';
import { StreamClient } from '../../coordinator/connection/client';
import { TransceiverCache } from '../TransceiverCache';
import { promiseWithResolvers } from '../../helpers/promise';
import { settled, withoutConcurrency } from '../../helpers/concurrency';
import { isFirefox } from '../../helpers/browsers';
import { isReactNative } from '../../helpers/platforms';

vi.mock('../../StreamSfuClient', () => {
  console.log('MOCKING StreamSfuClient');
  return {
    StreamSfuClient: vi.fn(),
  };
});

vi.mock('../../helpers/browsers', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../helpers/browsers')>();
  return { ...actual, isFirefox: vi.fn().mockReturnValue(false) };
});

vi.mock('../../helpers/platforms', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../helpers/platforms')>();
  return { ...actual, isReactNative: vi.fn().mockReturnValue(false) };
});

describe('Publisher', () => {
  const sessionId = 'session-id-test';
  let publisher: Publisher;
  let sfuClient: StreamSfuClient;
  let state: CallState;
  let dispatcher: Dispatcher;

  beforeEach(() => {
    dispatcher = new Dispatcher();
    sfuClient = new StreamSfuClient({
      dispatcher,
      sessionId: 'session-id-test',
      streamClient: new StreamClient('abc'),
      cid: 'test:123',
      credentials: {
        server: {
          url: 'https://getstream.io/',
          ws_endpoint: 'https://getstream.io/ws',
          edge_name: 'sfu-1',
        },
        token: 'token',
        ice_servers: [],
      },
      tag: 'test',
      enableTracing: true,
    });

    // @ts-expect-error readonly field
    sfuClient.iceTrickleBuffer = new IceTrickleBuffer();

    // @ts-expect-error private field
    sfuClient['sessionId'] = sessionId;

    state = new CallState();
    publisher = new Publisher(
      {
        sfuClient,
        dispatcher,
        state,
        tag: 'test',
        enableTracing: false,
      },
      [
        {
          id: 1,
          trackType: TrackType.VIDEO,
          bitrate: 1000,
          // @ts-expect-error - incomplete data
          codec: { name: 'vp9' },
          fps: 30,
          maxTemporalLayers: 3,
          maxSpatialLayers: 3,
          degradationPreference: DegradationPreference.UNSPECIFIED,
        },
      ],
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.resetModules();
    await publisher.dispose();
  });

  describe('Publishing', () => {
    describe('E2EE initialization failures', () => {
      afterEach(() => {
        vi.mocked(isReactNative).mockReturnValue(false);
      });

      const setup = async () => {
        await publisher.dispose();
        const e2ee = { encrypt: vi.fn(), decrypt: vi.fn() };
        publisher = new Publisher(
          {
            sfuClient,
            dispatcher,
            state,
            tag: 'test',
            enableTracing: false,
            e2ee,
          },
          [
            fromPartial<PublishOption>({
              id: 1,
              trackType: TrackType.VIDEO,
              codec: { name: 'vp9' },
            }),
          ],
        );
        const transceivers: RTCRtpTransceiver[] = [];
        vi.mocked(publisher['pc'].addTransceiver).mockImplementation((kind) => {
          expect(kind).toBe('video');
          const transceiver = new RTCRtpTransceiver();
          vi.mocked(transceiver.sender.replaceTrack).mockImplementation(
            async (track) => {
              expect(e2ee.encrypt).toHaveBeenCalledWith(
                transceiver.sender,
                'vp9',
                'VIDEO',
              );
              Object.assign(transceiver.sender, { track });
            },
          );
          transceivers.push(transceiver);
          return transceiver;
        });
        const track = new MediaStreamTrack();
        vi.mocked(track.clone).mockImplementation(() => new MediaStreamTrack());
        const realNegotiate = publisher['negotiate'];
        const negotiate = vi.fn<Publisher['negotiate']>().mockResolvedValue();
        publisher['negotiate'] = negotiate;
        return { e2ee, transceivers, track, negotiate, realNegotiate };
      };

      it.each([
        'encrypt',
        'getParameters',
        'setParameters',
        'replaceTrack',
      ] as const)(
        'retires the sender after %s fails and attaches encryption on retry',
        async (failurePoint) => {
          const { e2ee, transceivers, track, negotiate } = await setup();
          const error = new Error('initialization failed');
          e2ee.encrypt.mockImplementationOnce((sender: RTCRtpSender) => {
            expect(sender.track).toBeNull();
            if (failurePoint === 'encrypt') throw error;
            if (failurePoint === 'getParameters') {
              vi.mocked(sender.getParameters).mockImplementationOnce(() => {
                throw error;
              });
            } else {
              vi.mocked(sender[failurePoint]).mockRejectedValueOnce(error);
            }
          });
          await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
            error,
          );
          const failed = transceivers[0];
          expect(failed.sender.track).toBeNull();
          expect(failed.stop).toHaveBeenCalledOnce();
          expect(publisher['transceiverCache'].items()).toHaveLength(0);
          expect(publisher['clonedTracks'].size).toBe(0);
          expect(negotiate).not.toHaveBeenCalled();

          await publisher.publish(track, TrackType.VIDEO);
          expect(transceivers).toHaveLength(2);
          expect(e2ee.encrypt).toHaveBeenLastCalledWith(
            transceivers[1].sender,
            'vp9',
            'VIDEO',
          );
          expect(transceivers[1].sender.track).not.toBeNull();
          expect(publisher['transceiverCache'].indexOf(failed)).toBe(-1);
          expect(publisher['transceiverCache'].indexOf(transceivers[1])).toBe(
            0,
          );
          expect(negotiate).toHaveBeenCalledOnce();
        },
      );

      it('keeps the mid index of a retired sender that reached an m-section', async () => {
        const { e2ee, transceivers, track } = await setup();
        const error = new Error('initialization failed');
        e2ee.encrypt.mockImplementationOnce((sender: RTCRtpSender) => {
          Object.assign(transceivers[0], { mid: '0' });
          vi.mocked(sender.replaceTrack).mockRejectedValueOnce(error);
        });
        await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
          error,
        );
        expect(publisher['transceiverCache'].items()).toHaveLength(0);
        expect(publisher['transceiverCache'].indexOf(transceivers[0])).toBe(0);

        await publisher.publish(track, TrackType.VIDEO);
        expect(publisher['transceiverCache'].indexOf(transceivers[1])).toBe(1);
      });

      it('reports the initialization failure even when cleanup throws', async () => {
        const { e2ee, transceivers, track } = await setup();
        const error = new Error('initialization failed');
        e2ee.encrypt.mockImplementationOnce(() => {
          vi.mocked(transceivers[0].stop).mockImplementationOnce(() => {
            throw new Error('peer connection is closed');
          });
          throw error;
        });
        await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
          error,
        );
        expect(publisher['transceiverCache'].items()).toHaveLength(0);
        expect(publisher['clonedTracks'].size).toBe(0);
      });

      it('leaves the cloned track alone on React Native', async () => {
        vi.mocked(isReactNative).mockReturnValue(true);
        const { e2ee, transceivers, track } = await setup();
        const error = new Error('initialization failed');
        e2ee.encrypt.mockImplementationOnce(() => {
          throw error;
        });
        await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
          error,
        );
        const [clone] = publisher['clonedTracks'];
        expect(clone.stop).not.toHaveBeenCalled();
        expect(transceivers[0].stop).toHaveBeenCalledOnce();
        expect(publisher['transceiverCache'].items()).toHaveLength(0);
      });

      it('reuses an encrypted sender when only negotiation failed', async () => {
        const { e2ee, transceivers, track, negotiate } = await setup();
        const error = new Error('negotiation failed');
        negotiate.mockRejectedValueOnce(error);
        await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
          error,
        );
        expect(transceivers[0].sender.track).not.toBeNull();
        expect(transceivers[0].stop).not.toHaveBeenCalled();
        await publisher.publish(track, TrackType.VIDEO);
        expect(transceivers).toHaveLength(1);
        expect(e2ee.encrypt).toHaveBeenCalledOnce();
        expect(negotiate).toHaveBeenCalledTimes(2);
      });

      it('has no media to expose if ICE restart negotiates during parameter setup', async () => {
        const { e2ee, transceivers, track, negotiate, realNegotiate } =
          await setup();
        negotiate.mockImplementation(realNegotiate);
        publisher['publishOptions'].push(
          fromPartial<PublishOption>({
            id: 2,
            trackType: TrackType.VIDEO,
            codec: { name: 'vp9' },
          }),
        );
        sfuClient.setPublisher = vi
          .fn()
          .mockResolvedValue({ response: { sdp: 'answer-sdp' } });
        const parameters = promiseWithResolvers<void>();
        e2ee.encrypt
          .mockImplementationOnce(() => {})
          .mockImplementationOnce((sender: RTCRtpSender) => {
            vi.mocked(sender.setParameters).mockReturnValueOnce(
              parameters.promise,
            );
          });
        const publish = publisher.publish(track, TrackType.VIDEO);
        await vi.waitFor(() => expect(e2ee.encrypt).toHaveBeenCalledTimes(2));
        const [published, pending] = transceivers;
        expect(pending.sender.track).toBeNull();
        expect(pending.sender.replaceTrack).not.toHaveBeenCalled();

        await publisher.restartIce();
        const restart = vi.mocked(sfuClient.setPublisher).mock.calls[1][0];
        expect(restart.tracks.map((t) => t.trackId)).toEqual([
          published.sender.track!.id,
        ]);

        parameters.resolve();
        await publish;
        expect(pending.sender.track).not.toBeNull();
        expect(sfuClient.setPublisher).toHaveBeenCalledTimes(3);
      });
    });

    it('should throw when publishing ended tracks', async () => {
      const track = new MediaStreamTrack();
      // @ts-expect-error readonly field
      track.readyState = 'ended';
      await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toThrow();
    });

    it('should throw when attempting to publish a track that has no publish options', async () => {
      const track = new MediaStreamTrack();
      await expect(publisher.publish(track, TrackType.AUDIO)).rejects.toThrow();
    });

    it('should add a transceiver for new tracks', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      // @ts-expect-error - private method
      const negotiateSpy = vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      await publisher.publish(track, TrackType.VIDEO);

      expect(track.clone).toHaveBeenCalled();
      expect(publisher['pc'].addTransceiver).toHaveBeenCalledWith(clone, {
        direction: 'sendonly',
        sendEncodings: [
          {
            rid: 'q',
            active: true,
            maxBitrate: 1000,
            height: 720,
            width: 1280,
            maxFramerate: 30,
            scalabilityMode: 'L3T3_KEY',
          },
        ],
      });
      expect(publisher['clonedTracks'].size).toBe(1);
      expect(negotiateSpy).toHaveBeenCalled();
    });

    it('should set the sender priority on the first encoding only', async () => {
      publisher.dispose();
      publisher = new Publisher(
        { sfuClient, dispatcher, state, tag: 'test', enableTracing: false },
        [
          // @ts-expect-error - incomplete data
          { id: 1, trackType: TrackType.AUDIO, codec: { name: 'opus' } },
          {
            id: 2,
            trackType: TrackType.SCREEN_SHARE,
            bitrate: 3_000_000,
            // @ts-expect-error - incomplete data
            codec: { name: 'vp8' },
            fps: 30,
            videoDimension: { width: 2560, height: 1440 },
          },
          // @ts-expect-error - incomplete data
          {
            id: 3,
            trackType: TrackType.SCREEN_SHARE_AUDIO,
            codec: { name: 'opus' },
          },
        ],
      );
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      const encodingsOf = async (trackType: TrackType) => {
        vi.mocked(publisher['pc'].addTransceiver).mockClear();
        const track = new MediaStreamTrack();
        vi.spyOn(track, 'clone').mockReturnValue(new MediaStreamTrack());
        await publisher.publish(track, trackType);
        const [, init] = vi.mocked(publisher['pc'].addTransceiver).mock
          .calls[0];
        return init!.sendEncodings!;
      };

      const [audio] = await encodingsOf(TrackType.AUDIO);
      expect(audio.priority).toBe('high');
      expect(audio.networkPriority).toBeUndefined();

      const [screenShareAudio] = await encodingsOf(
        TrackType.SCREEN_SHARE_AUDIO,
      );
      expect(screenShareAudio.priority).toBe('high');

      const [first, ...rest] = await encodingsOf(TrackType.SCREEN_SHARE);
      expect(first.priority).toBe('medium');
      expect(first.networkPriority).toBeUndefined();
      expect(rest.length).toBeGreaterThan(0);
      for (const encoding of rest) expect(encoding.priority).toBeUndefined();
    });

    it('should attach an encryptor when E2EE manager is provided', async () => {
      const e2eeMock = {
        encrypt: vi.fn(),
        decrypt: vi.fn(),
      };
      publisher.dispose();
      publisher = new Publisher(
        {
          sfuClient,
          dispatcher,
          state,
          tag: 'test',
          enableTracing: false,
          e2ee: e2eeMock,
        },
        [
          {
            id: 1,
            trackType: TrackType.VIDEO,
            bitrate: 1000,
            // @ts-expect-error - incomplete data
            codec: { name: 'vp9' },
            fps: 30,
            maxTemporalLayers: 3,
            maxSpatialLayers: 3,
          },
        ],
      );

      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      // @ts-expect-error - private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      await publisher.publish(track, TrackType.VIDEO);

      expect(e2eeMock.encrypt).toHaveBeenCalledWith(
        expect.anything(), // sender
        'vp9',
        'VIDEO',
      );
    });

    it('should update an existing transceiver for a new track', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);

      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: true,
      });

      await publisher.publish(track, TrackType.VIDEO);

      expect(track.clone).toHaveBeenCalled();
      expect(publisher['pc'].addTransceiver).not.toHaveBeenCalled();
      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(track.stop).toHaveBeenCalled();
    });

    it('stops the clone when publishing a new track fails', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      const error = new Error('negotiation failed');
      // @ts-expect-error - private method
      vi.spyOn(publisher, 'negotiate').mockRejectedValue(error);

      await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
        error,
      );

      expect(clone.stop).toHaveBeenCalled();
      expect(track.stop).not.toHaveBeenCalled();
      expect(publisher['clonedTracks'].size).toBe(0);
    });

    it('keeps the published track when replacing it fails', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      const previousTrack = new MediaStreamTrack();
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = previousTrack;
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: true,
      });
      const error = new Error('replaceTrack failed');
      vi.mocked(transceiver.sender.replaceTrack).mockRejectedValueOnce(error);

      await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
        error,
      );

      expect(clone.stop).toHaveBeenCalled();
      expect(previousTrack.stop).not.toHaveBeenCalled();
    });

    it('stops the replaced track when the update fails after replacing it', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      const previousTrack = new MediaStreamTrack();
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = previousTrack;
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: false,
      });
      vi.mocked(transceiver.sender.replaceTrack).mockImplementationOnce(
        async (t) => {
          Object.assign(transceiver.sender, { track: t });
        },
      );
      const error = new Error('negotiation failed');
      // @ts-expect-error - private method
      vi.spyOn(publisher, 'negotiate').mockRejectedValue(error);

      await expect(publisher.publish(track, TrackType.VIDEO)).rejects.toBe(
        error,
      );

      expect(clone.stop).toHaveBeenCalled();
      expect(previousTrack.stop).toHaveBeenCalled();
      expect(publisher['clonedTracks'].size).toBe(0);
    });

    it('leaves the clone of a failed publish to the caller on React Native', async () => {
      vi.mocked(isReactNative).mockReturnValue(true);
      try {
        const track = new MediaStreamTrack();
        const clone = new MediaStreamTrack();
        vi.spyOn(track, 'clone').mockReturnValue(clone);
        // @ts-expect-error - private method
        vi.spyOn(publisher, 'negotiate').mockRejectedValue(new Error('failed'));

        await expect(
          publisher.publish(track, TrackType.VIDEO),
        ).rejects.toThrow();

        expect(clone.stop).not.toHaveBeenCalled();
      } finally {
        vi.mocked(isReactNative).mockReturnValue(false);
      }
    });

    it('should not renegotiate when reusing an already-negotiated transceiver', async () => {
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);

      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: true,
      });

      // @ts-expect-error - private method
      const negotiateSpy = vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      await publisher.publish(track, TrackType.VIDEO);

      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(negotiateSpy).not.toHaveBeenCalled();
    });

    it('should renegotiate on republish when a previous negotiation never reached the SFU (SetPublisher timeout)', async () => {
      const track = new MediaStreamTrack();
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;
      const bundle = {
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: false,
      };
      publisher['transceiverCache'].add(bundle);

      vi.spyOn(publisher['pc'], 'createOffer')
        // @ts-expect-error TS picks up the wrong overload
        .mockResolvedValue({ sdp: 'offer-sdp', type: 'offer' });
      vi.spyOn(publisher['pc'], 'setLocalDescription').mockResolvedValue();
      vi.spyOn(publisher['pc'], 'setRemoteDescription').mockResolvedValue();
      vi.spyOn(publisher, 'getAnnouncedTracks').mockReturnValue([
        // @ts-expect-error incomplete data
        { trackId: '123' },
      ]);

      sfuClient.setPublisher = vi
        .fn()
        .mockRejectedValue(new Error('SetPublisherTimeout'));
      await expect(publisher['negotiate']()).rejects.toThrow(
        'SetPublisherTimeout',
      );
      expect(bundle.negotiated).toBe(false);

      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);
      sfuClient.setPublisher = vi
        .fn()
        .mockResolvedValue({ response: { sdp: 'answer-sdp' } });

      await publisher.publish(track, TrackType.VIDEO);

      expect(publisher['pc'].addTransceiver).not.toHaveBeenCalled();
      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(sfuClient.setPublisher).toHaveBeenCalled();
      expect(bundle.negotiated).toBe(true);
    });
  });

  describe('content hint', () => {
    const setup = async (e2ee?: { encrypt: Mock; decrypt: Mock }) => {
      await publisher.dispose();
      publisher = new Publisher(
        {
          sfuClient,
          dispatcher,
          state,
          tag: 'test',
          enableTracing: false,
          e2ee,
        },
        [
          fromPartial<PublishOption>({
            id: 1,
            trackType: TrackType.SCREEN_SHARE,
            bitrate: 3_000_000,
            codec: { name: 'vp8' },
            fps: 30,
            videoDimension: { width: 1920, height: 1080 },
            degradationPreference: DegradationPreference.MAINTAIN_RESOLUTION,
          }),
        ],
      );
      // @ts-expect-error - private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();
      const transceiver = new RTCRtpTransceiver();
      vi.mocked(publisher['pc'].addTransceiver).mockReturnValue(transceiver);
      const track = new MediaStreamTrack();
      vi.mocked(track.clone).mockImplementation(() => new MediaStreamTrack());
      const { sender } = transceiver;
      const appliedPreferences = () =>
        vi
          .mocked(sender.setParameters)
          .mock.calls.map(([params]) => params.degradationPreference);
      return { transceiver, track, appliedPreferences };
    };

    it.each([
      ['motion', 'maintain-framerate'],
      ['detail', 'maintain-resolution'],
      ['text', 'maintain-resolution'],
      [undefined, 'maintain-resolution'],
    ] as const)(
      'applies "%s" as %s when adding the transceiver',
      async (contentHint, expected) => {
        const { track, appliedPreferences } = await setup();
        await publisher.publish(track, TrackType.SCREEN_SHARE, {
          contentHint,
        });
        expect(appliedPreferences()).toEqual([expected]);
      },
    );

    it('applies the hint before attaching the track to an E2EE sender', async () => {
      const e2ee = { encrypt: vi.fn(), decrypt: vi.fn() };
      const { transceiver, track, appliedPreferences } = await setup(e2ee);
      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'motion',
      });
      const { sender } = transceiver;
      expect(appliedPreferences()).toEqual(['maintain-framerate']);
      expect(
        vi.mocked(sender.setParameters).mock.invocationCallOrder[0],
      ).toBeLessThan(
        vi.mocked(sender.replaceTrack).mock.invocationCallOrder[0],
      );
    });

    it('ignores the hint on the screen share audio sender', async () => {
      await publisher.dispose();
      publisher = new Publisher(
        { sfuClient, dispatcher, state, tag: 'test', enableTracing: false },
        [
          fromPartial<PublishOption>({
            id: 1,
            trackType: TrackType.SCREEN_SHARE_AUDIO,
            codec: { name: 'opus' },
          }),
        ],
      );
      // @ts-expect-error - private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();
      const transceiver = new RTCRtpTransceiver();
      vi.mocked(publisher['pc'].addTransceiver).mockReturnValue(transceiver);
      const track = new MediaStreamTrack();
      vi.mocked(track.clone).mockImplementation(() => new MediaStreamTrack());

      await publisher.publish(track, TrackType.SCREEN_SHARE_AUDIO, {
        contentHint: 'text',
      });

      expect(
        vi.mocked(transceiver.sender.setParameters).mock.calls[0][0]
          .degradationPreference,
      ).toBe('maintain-framerate');
    });

    it('applies a changed hint before attaching the new track', async () => {
      const { transceiver, track } = await setup();
      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'motion',
      });
      const { sender } = transceiver;
      vi.mocked(sender.setParameters).mockClear();
      vi.mocked(sender.replaceTrack).mockClear();

      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'text',
      });

      expect(
        vi.mocked(sender.setParameters).mock.invocationCallOrder[0],
      ).toBeLessThan(
        vi.mocked(sender.replaceTrack).mock.invocationCallOrder[0],
      );
    });

    it('waits for a pending changePublishQuality before updating the sender', async () => {
      const { transceiver, track, appliedPreferences } = await setup();
      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'motion',
      });
      vi.mocked(transceiver.sender.setParameters).mockClear();

      const pending = promiseWithResolvers<void>();
      const held = withoutConcurrency(
        publisher['eventLockKey']('changePublishQuality'),
        () => pending.promise,
      );
      const publishing = publisher.publish(track, TrackType.SCREEN_SHARE, {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(appliedPreferences()).toEqual([]);

      pending.resolve();
      await Promise.all([held, publishing]);
      expect(appliedPreferences()).toEqual(['maintain-resolution']);
    });

    it('re-applies the preference only when a republish changes the hint', async () => {
      const { transceiver, track, appliedPreferences } = await setup();
      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'motion',
      });
      vi.mocked(transceiver.sender.setParameters).mockClear();

      await publisher.publish(track, TrackType.SCREEN_SHARE, {});
      expect(appliedPreferences()).toEqual(['maintain-resolution']);
      vi.mocked(transceiver.sender.setParameters).mockClear();

      await publisher.publish(track, TrackType.SCREEN_SHARE, {});
      expect(appliedPreferences()).toEqual([]);
    });

    it('leaves the hinted preference alone on SFU quality events', async () => {
      const { transceiver, track } = await setup();
      await publisher.publish(track, TrackType.SCREEN_SHARE, {
        contentHint: 'motion',
      });
      const { sender } = transceiver;
      vi.mocked(sender.setParameters).mockClear();
      // Firefox doesn't report degradationPreference
      vi.mocked(sender.getParameters).mockReturnValue(
        fromPartial<RTCRtpSendParameters>({
          encodings: [{ rid: 'q', active: true }],
        }),
      );

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.SCREEN_SHARE,
          degradationPreference: DegradationPreference.MAINTAIN_RESOLUTION,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 0,
              scaleResolutionDownBy: 0,
              maxFramerate: 0,
              scalabilityMode: '',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.SCREEN_SHARE),
      );

      expect(sender.setParameters).not.toHaveBeenCalled();
    });
  });

  describe('E2EE peer connection config', () => {
    const e2ee = { encrypt: vi.fn(), decrypt: vi.fn() };

    /**
     * Build a publisher and return the RTCConfiguration it constructed its peer
     * connection with. The publisher from the outer `beforeEach` already
     * consumed a call, hence the last one rather than the first.
     */
    const configOf = async (opts: { e2ee?: typeof e2ee }) => {
      await publisher.dispose();
      publisher = new Publisher(
        {
          sfuClient,
          dispatcher,
          state,
          tag: 'test',
          enableTracing: false,
          ...opts,
        },
        [],
      );
      const calls = vi.mocked(globalThis.RTCPeerConnection).mock.calls;
      return calls[calls.length - 1][0] as Record<string, unknown> | undefined;
    };

    const withInsertableStreams = (available: boolean) => {
      if (available) {
        Object.assign(RTCRtpSender.prototype, {
          createEncodedStreams: vi.fn(),
        });
      } else {
        // @ts-expect-error - non-standard property from the mock prototype
        delete RTCRtpSender.prototype.createEncodedStreams;
      }
    };

    afterEach(() => withInsertableStreams(false));

    it('enables encodedInsertableStreams when a manager is attached', async () => {
      withInsertableStreams(true);
      const config = await configOf({ e2ee });
      expect(config?.encodedInsertableStreams).toBe(true);
    });

    it('leaves the flag off when no manager is attached', async () => {
      withInsertableStreams(true);
      const config = await configOf({});
      expect(config?.encodedInsertableStreams).toBeUndefined();
    });

    it('leaves the flag off on browsers without Insertable Streams', async () => {
      withInsertableStreams(false);
      const config = await configOf({ e2ee });
      expect(config?.encodedInsertableStreams).toBeUndefined();
    });
  });

  describe('Event Handling', () => {
    it('handles changePublishQuality events', () => {
      publisher['changePublishQuality'] = vi.fn();
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishQuality',
            changePublishQuality: {
              audioSenders: [],
              videoSenders: [
                fromPartial({
                  publishOptionId: 1,
                  trackType: TrackType.VIDEO,
                  layers: [],
                  degradationPreference: DegradationPreference.BALANCED,
                }),
                fromPartial({
                  publishOptionId: 2,
                  trackType: TrackType.SCREEN_SHARE,
                  layers: [],
                  degradationPreference:
                    DegradationPreference.MAINTAIN_RESOLUTION,
                }),
              ],
            },
          },
        }) as DispatchableMessage<'changePublishQuality'>,
        'test',
      );
      expect(publisher['changePublishQuality']).toHaveBeenCalled();
    });

    it('handles changePublishOptions events', () => {
      publisher['syncPublishOptions'] = vi.fn();
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishOptions',
            changePublishOptions: { publishOptions: [], reason: 'test' },
          },
        }) as DispatchableMessage<'changePublishOptions'>,
        'test',
      );
      expect(publisher['syncPublishOptions']).toHaveBeenCalled();
    });
  });

  describe('dispose', () => {
    /**
     * Publishes a video sender whose setParameters() never settles, as
     * Chromium does for one still pending when its peer connection closes,
     * and leaves a changePublishQuality handler stuck on it.
     */
    const stallQualityChange = () => {
      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      vi.spyOn(transceiver.sender, 'getParameters').mockReturnValue(
        fromPartial({ codecs: [], encodings: [{ rid: 'q', active: true }] }),
      );
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockReturnValue(new Promise(() => {}));
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishQuality',
            changePublishQuality: {
              audioSenders: [],
              videoSenders: [
                fromPartial({
                  publishOptionId: 1,
                  trackType: TrackType.VIDEO,
                  layers: [],
                }),
              ],
            },
          },
        }) as DispatchableMessage<'changePublishQuality'>,
        'test',
      );
      expect(setParametersSpy).toHaveBeenCalled();
      return track;
    };

    it('does not wait for a changePublishQuality handler stuck in setParameters', async () => {
      const track = stallQualityChange();
      const trackStopSpy = vi.spyOn(track, 'stop');

      await publisher.dispose();

      expect(trackStopSpy).toHaveBeenCalled();
    });

    it('releases a stopTracks() queued behind a stuck changePublishQuality handler', async () => {
      const track = stallQualityChange();
      const trackStopSpy = vi.spyOn(track, 'stop');
      const stopping = publisher.stopTracks(TrackType.VIDEO);

      await publisher.dispose();
      await stopping;

      expect(trackStopSpy).toHaveBeenCalled();
    });

    it('does not wait for the stuck lock when stopTracks() runs after dispose', async () => {
      stallQualityChange();
      await publisher.dispose();

      await publisher.stopTracks(TrackType.VIDEO);
    });

    it('stops the remaining tracks when one of them fails to stop', async () => {
      const failing = new MediaStreamTrack();
      vi.spyOn(failing, 'stop').mockImplementation(() => {
        throw new Error('already released');
      });
      const healthy = new MediaStreamTrack();
      const healthyStopSpy = vi.spyOn(healthy, 'stop');
      publisher['clonedTracks'].add(failing);
      publisher['clonedTracks'].add(healthy);

      await publisher.dispose();

      expect(healthyStopSpy).toHaveBeenCalled();
      expect(publisher['clonedTracks'].size).toBe(0);
    });
  });

  describe('Publisher ICE Restart', () => {
    it('should perform ICE restart when iceRestart event is received', () => {
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'iceRestart',
            iceRestart: {
              peerType: PeerType.PUBLISHER_UNSPECIFIED,
            },
          },
        }) as DispatchableMessage<'iceRestart'>,
        'test',
      );
      expect(publisher.restartIce).toHaveBeenCalled();
    });

    it('should not perform ICE restart when iceRestart event is received for a different peer type', () => {
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'iceRestart',
            iceRestart: {
              peerType: PeerType.SUBSCRIBER,
            },
          },
        }) as DispatchableMessage<'iceRestart'>,
      );
      expect(publisher.restartIce).not.toHaveBeenCalled();
    });

    it(`should drop consequent ICE restart requests`, async () => {
      // @ts-expect-error private method
      publisher['pc'].signalingState = 'have-local-offer';
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      await publisher.restartIce();
      expect(publisher['negotiate']).not.toHaveBeenCalled();
    });

    it('should initiate new negotiation when ICE restart is requested', async () => {
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      await publisher.restartIce();
      expect(publisher['negotiate']).toHaveBeenCalled();
    });

    const simulatePriorIceConnected = () => {
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();
    };

    it(`should perform ICE restart when connection state changes to 'failed'`, () => {
      simulatePriorIceConnected();
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();
      expect(publisher.restartIce).toHaveBeenCalled();
    });

    it(`should perform rejoin when ICE restart fails after connection state changes to 'failed'`, async () => {
      simulatePriorIceConnected();
      const { promise: lock, resolve: unlock } = promiseWithResolvers<void>();
      publisher['onReconnectionNeeded'] = vi
        .fn()
        .mockImplementation(() => unlock());
      vi.spyOn(publisher, 'restartIce').mockRejectedValue('ICE restart failed');
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();

      await lock;
      expect(publisher.restartIce).toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalled();
    });

    it(`should perform fast reconnect when ICE restart fails with SIGNAL_LOST error`, async () => {
      simulatePriorIceConnected();
      const { promise: lock, resolve: unlock } = promiseWithResolvers<void>();
      publisher['onReconnectionNeeded'] = vi
        .fn()
        .mockImplementation(() => unlock());
      publisher.getAnnouncedTracks = vi
        .fn()
        .mockReturnValue([
          { trackId: '123', trackType: TrackType.VIDEO, mid: '0' },
        ]);

      // @ts-expect-error private api
      vi.spyOn(publisher, 'negotiate');
      vi.spyOn(publisher, 'restartIce');

      const pc = publisher['pc'];

      sfuClient.setPublisher = vi.fn().mockImplementation(() => {
        // @ts-expect-error private api
        pc.signalingState = 'have-local-offer';
        return {
          response: {
            error: {
              code: ErrorCode.PARTICIPANT_SIGNAL_LOST,
              message: 'Signal lost',
              shouldRetry: true,
            },
          } as SetPublisherResponse,
        };
      });

      // @ts-expect-error private api
      pc.iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();

      await lock;
      expect(publisher.restartIce).toHaveBeenCalled();
      expect(publisher['negotiate']).toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.FAST,
        anyString(),
        PeerType.PUBLISHER_UNSPECIFIED,
      );

      expect(pc.setLocalDescription).toHaveBeenCalledTimes(2);
      expect(pc.setLocalDescription).toHaveBeenLastCalledWith({
        type: 'rollback',
      });
      expect(pc.setRemoteDescription).not.toHaveBeenCalled();
    });

    it(`should perform REJOIN reconnect when ICE restart fails with any other error code`, async () => {
      simulatePriorIceConnected();
      const { promise: lock, resolve: unlock } = promiseWithResolvers<void>();
      publisher['onReconnectionNeeded'] = vi
        .fn()
        .mockImplementation(() => unlock());
      publisher.getAnnouncedTracks = vi
        .fn()
        .mockReturnValue([
          { trackId: '123', trackType: TrackType.VIDEO, mid: '0' },
        ]);

      // @ts-expect-error private api
      vi.spyOn(publisher, 'negotiate');
      vi.spyOn(publisher, 'restartIce');

      sfuClient.setPublisher = vi.fn().mockResolvedValue({
        response: {
          error: {
            code: ErrorCode.PARTICIPANT_NOT_FOUND,
            message: 'participant not found',
            shouldRetry: true,
          },
        } as SetPublisherResponse,
      });

      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();

      await lock;
      expect(publisher.restartIce).toHaveBeenCalled();
      expect(publisher['negotiate']).toHaveBeenCalled();
      await expect(publisher.restartIce).rejects.toThrowError(NegotiationError);
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        anyString(),
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it(`should schedule ICE restart when connection state changes to 'disconnected'`, () => {
      simulatePriorIceConnected();
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      vi.useFakeTimers();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();

      vi.runOnlyPendingTimers();
      expect(publisher.restartIce).toHaveBeenCalled();
    });

    it(`should perform rejoin when scheduled ICE restart fails`, async () => {
      simulatePriorIceConnected();
      vi.spyOn(publisher, 'restartIce').mockRejectedValue('ICE restart failed');
      const { promise: lock, resolve } = promiseWithResolvers<void>();
      publisher['onReconnectionNeeded'] = vi
        .fn()
        .mockImplementation(() => resolve());
      vi.useFakeTimers();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();

      vi.runOnlyPendingTimers();

      await lock;
      expect(publisher.restartIce).toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalled();
    });

    it(`iceHasEverConnected is false before any connected state is observed`, () => {
      expect(publisher['iceHasEverConnected']).toBe(false);
    });

    it(`iceHasEverConnected becomes true after 'connected' ICE state`, () => {
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();
      expect(publisher['iceHasEverConnected']).toBe(true);
    });

    it(`iceHasEverConnected also flips on 'completed' ICE state`, () => {
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'completed';
      publisher['onIceConnectionStateChange']();
      expect(publisher['iceHasEverConnected']).toBe(true);
    });

    it(`does NOT call restartIce when ICE never connected and state goes to 'failed' — emits REJOIN with 'ice_never_connected'`, () => {
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();
      expect(publisher.restartIce).not.toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it(`pre-connect 'disconnected' does not restart or escalate immediately`, () => {
      // ICE has never reached `connected`. A `disconnected` transition at
      // this point is just the browser's checking phase wobbling; the
      // browser may yet move back to checking/connected. The SDK should
      // wait it out — no synchronous restart, no synchronous REJOIN. Only
      // a terminal `failed` before connect, or the pre-connect watchdog
      // expiring, should escalate via `ICE_NEVER_CONNECTED`.
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      expect(publisher.restartIce).not.toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalled();
    });

    it(`pre-connect 'disconnected' watchdog escalates to REJOIN if state stays stuck`, () => {
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      publisher['onReconnectionNeeded'] = vi.fn();
      vi.useFakeTimers();
      const watchdogMs = publisher['iceRestartDelay'] * 2;

      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      // before the watchdog fires, no escalation
      vi.advanceTimersByTime(watchdogMs - 1);
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalled();

      // watchdog fires; still stuck in disconnected → escalate
      vi.advanceTimersByTime(2);
      expect(publisher.restartIce).not.toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it(`pre-connect 'disconnected' watchdog is canceled when ICE recovers to 'connected'`, () => {
      publisher['onReconnectionNeeded'] = vi.fn();
      vi.useFakeTimers();
      const watchdogMs = publisher['iceRestartDelay'] * 2;

      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      // recover before the watchdog window expires
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();

      // advance past the original watchdog window — must NOT fire now
      vi.advanceTimersByTime(watchdogMs + 100);

      expect(publisher['iceHasEverConnected']).toBe(true);
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalled();
    });

    it(`pre-connect 'disconnected' that recovers to 'connected' continues normally`, () => {
      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      // browser now reaches connected — the normal connected branch runs
      // and `iceHasEverConnected` flips to true.
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();
      expect(publisher['iceHasEverConnected']).toBe(true);
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalled();
    });

    it(`after connected→disconnected→connected cycle, subsequent 'failed' DOES trigger ICE restart (flag stays true)`, () => {
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();

      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();
      expect(publisher.restartIce).toHaveBeenCalled();
      // the reason here is the regular restart path, NOT 'ice_never_connected'
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it.each(['checking', 'failed'] as const)(
      `connection-state 'failed' before ICE connects emits ICE_NEVER_CONNECTED when ICE is '%s'`,
      async (iceState) => {
        vi.spyOn(publisher, 'restartIce').mockResolvedValue();
        publisher['onReconnectionNeeded'] = vi.fn();
        // @ts-expect-error readonly field
        publisher['pc'].iceConnectionState = iceState;
        // @ts-expect-error readonly field
        publisher['pc'].connectionState = 'failed';

        // No ICE state-change event precedes the aggregate failure.
        await publisher['onConnectionStateChange']();

        expect(publisher.restartIce).not.toHaveBeenCalled();
        expect(
          publisher['onReconnectionNeeded'],
        ).toHaveBeenCalledExactlyOnceWith(
          WebsocketReconnectStrategy.REJOIN,
          ReconnectReason.ICE_NEVER_CONNECTED,
          PeerType.PUBLISHER_UNSPECIFIED,
        );
      },
    );

    it(`connection-state 'failed' cancels the pre-connect watchdog`, async () => {
      vi.useFakeTimers();
      publisher['onReconnectionNeeded'] = vi.fn();
      const watchdogMs = publisher['iceRestartDelay'] * 2;

      // @ts-expect-error readonly field
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();
      expect(publisher['preConnectStuckTimeout']).toBeDefined();
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalled();

      // Keep ICE disconnected so an uncanceled watchdog would reconnect again.
      // @ts-expect-error readonly field
      publisher['pc'].connectionState = 'failed';
      await publisher['onConnectionStateChange']();

      expect(publisher['preConnectStuckTimeout']).toBeUndefined();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledExactlyOnceWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
      await vi.advanceTimersByTimeAsync(watchdogMs + 100);
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledTimes(1);
    });

    it(`connection-state 'failed' (distinct from ICE state) still fires REJOIN even after ICE was connected`, () => {
      // mark ICE as connected first
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();

      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].connectionState = 'failed';
      publisher['onConnectionStateChange']();
      expect(publisher['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.CONNECTION_FAILED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it(`'completed' state is treated as connectivity — subsequent 'failed' DOES trigger ICE restart`, () => {
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'completed';
      publisher['onIceConnectionStateChange']();

      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      publisher['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'failed';
      publisher['onIceConnectionStateChange']();
      expect(publisher.restartIce).toHaveBeenCalled();
      expect(publisher['onReconnectionNeeded']).not.toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.PUBLISHER_UNSPECIFIED,
      );
    });

    it(`should schedule ICE restart but cancel it if connection recovers in the meantime`, () => {
      vi.spyOn(publisher, 'restartIce').mockResolvedValue();
      vi.useFakeTimers();
      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'disconnected';
      publisher['onIceConnectionStateChange']();

      // @ts-expect-error private api
      publisher['pc'].iceConnectionState = 'connected';
      publisher['onIceConnectionStateChange']();

      vi.runOnlyPendingTimers();
      expect(publisher.restartIce).not.toHaveBeenCalled();
      expect(publisher['iceRestartTimeout']).toBeUndefined();
    });
  });

  describe('changePublishQuality', () => {
    it('can dynamically activate/deactivate simulcast layers', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      const getParametersSpy = vi
        .spyOn(transceiver.sender, 'getParameters')
        .mockReturnValue({
          codecs: [
            // @ts-expect-error incomplete data
            { mimeType: 'video/VP8' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/VP9' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/H264' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/AV1' },
          ],
          encodings: [
            { rid: 'q', active: true },
            { rid: 'h', active: true },
            { rid: 'f', active: true },
          ],
        });

      // inject the transceiver
      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.UNSPECIFIED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 100,
              scaleResolutionDownBy: 4,
              maxFramerate: 30,
              scalabilityMode: '',
            },
            {
              name: 'h',
              active: false,
              maxBitrate: 150,
              scaleResolutionDownBy: 2,
              maxFramerate: 30,
              scalabilityMode: '',
            },
            {
              name: 'f',
              active: true,
              maxBitrate: 200,
              scaleResolutionDownBy: 1,
              maxFramerate: 30,
              scalabilityMode: '',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(getParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        {
          rid: 'q',
          active: true,
          maxBitrate: 100,
          scaleResolutionDownBy: 4,
          maxFramerate: 30,
        },
        {
          rid: 'h',
          active: false,
        },
        {
          rid: 'f',
          active: true,
          maxBitrate: 200,
          scaleResolutionDownBy: 1,
          maxFramerate: 30,
        },
      ]);
    });

    it('can dynamically activate/deactivate simulcast layers when rid is missing', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      const getParametersSpy = vi
        .spyOn(transceiver.sender, 'getParameters')
        .mockReturnValue({
          // @ts-expect-error incomplete data
          codecs: [{ mimeType: 'video/VP8' }],
          encodings: [{ active: false }],
        });

      // inject the transceiver
      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.UNSPECIFIED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 100,
              scaleResolutionDownBy: 4,
              maxFramerate: 30,
              scalabilityMode: '',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(getParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        {
          active: true,
          maxBitrate: 100,
          scaleResolutionDownBy: 4,
          maxFramerate: 30,
        },
      ]);
    });

    it('can dynamically update scalability mode in SVC', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      const getParametersSpy = vi
        .spyOn(transceiver.sender, 'getParameters')
        .mockReturnValue({
          codecs: [
            // @ts-expect-error incomplete data
            { mimeType: 'video/VP9' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/AV1' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/VP8' },
            // @ts-expect-error incomplete data
            { mimeType: 'video/H264' },
          ],
          encodings: [
            {
              rid: 'q',
              active: true,
              maxBitrate: 100,
              // @ts-expect-error not in the standard lib yet
              scalabilityMode: 'L3T3_KEY',
            },
          ],
        });

      // inject the transceiver
      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });
      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.UNSPECIFIED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 50,
              scaleResolutionDownBy: 1,
              maxFramerate: 30,
              scalabilityMode: 'L1T3',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(getParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        {
          rid: 'q',
          active: true,
          maxBitrate: 50,
          scaleResolutionDownBy: 1,
          maxFramerate: 30,
          scalabilityMode: 'L1T3',
        },
      ]);
    });

    it('supports empty rid in SVC', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      const getParametersSpy = vi
        .spyOn(transceiver.sender, 'getParameters')
        .mockReturnValue({
          codecs: [
            // @ts-expect-error incomplete data
            { mimeType: 'video/VP9' },
          ],
          encodings: [
            {
              rid: undefined, // empty rid
              active: true,
              // @ts-expect-error not in the standard lib yet
              scalabilityMode: 'L3T3_KEY',
            },
          ],
        });

      // inject the transceiver
      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.UNSPECIFIED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 50,
              scaleResolutionDownBy: 1,
              maxFramerate: 30,
              scalabilityMode: 'L1T3',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(getParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        {
          active: true,
          maxBitrate: 50,
          scaleResolutionDownBy: 1,
          maxFramerate: 30,
          scalabilityMode: 'L1T3',
        },
      ]);
    });

    it('applies degradationPreference from the SFU event', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      vi.spyOn(transceiver.sender, 'getParameters').mockReturnValue({
        // @ts-expect-error incomplete data
        codecs: [{ mimeType: 'video/VP8' }],
        encodings: [{ rid: 'q', active: true }],
        degradationPreference: 'maintain-framerate',
      });

      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.BALANCED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 100,
              scaleResolutionDownBy: 1,
              maxFramerate: 30,
              scalabilityMode: '',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(setParametersSpy).toHaveBeenCalled();
      expect(setParametersSpy.mock.calls[0][0].degradationPreference).toBe(
        'balanced',
      );
    });

    it('does not call setParameters when nothing changes and degradationPreference is UNSPECIFIED', async () => {
      const transceiver = new RTCRtpTransceiver();
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      vi.spyOn(transceiver.sender, 'getParameters').mockReturnValue({
        // @ts-expect-error incomplete data
        codecs: [{ mimeType: 'video/VP8' }],
        encodings: [
          {
            rid: 'q',
            active: true,
            maxBitrate: 100,
            scaleResolutionDownBy: 1,
            maxFramerate: 30,
          },
        ],
        degradationPreference: 'maintain-framerate',
      });

      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver,
        options: {},
      });

      await publisher['changePublishQuality'](
        {
          publishOptionId: 1,
          trackType: TrackType.VIDEO,
          degradationPreference: DegradationPreference.UNSPECIFIED,
          layers: [
            {
              name: 'q',
              active: true,
              maxBitrate: 100,
              scaleResolutionDownBy: 1,
              maxFramerate: 30,
              scalabilityMode: '',
            },
          ],
        },
        publisher['transceiverCache'].getBy(1, TrackType.VIDEO),
      );

      expect(setParametersSpy).not.toHaveBeenCalled();
    });
  });

  describe('changePublishOptions', () => {
    it('adds missing transceivers', async () => {
      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      vi.spyOn(track, 'clone').mockReturnValue(track);
      // @ts-expect-error private method
      vi.spyOn(publisher, 'addTransceiver');
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();

      publisher['publishOptions'] = [
        {
          trackType: TrackType.VIDEO,
          id: 0,
          // @ts-expect-error incomplete data
          codec: { name: 'vp8' },
          degradationPreference: DegradationPreference.UNSPECIFIED,
        },
        {
          trackType: TrackType.VIDEO,
          id: 1,
          // @ts-expect-error incomplete data
          codec: { name: 'av1' },
          degradationPreference: DegradationPreference.UNSPECIFIED,
        },
        {
          trackType: TrackType.VIDEO,
          id: 2,
          // @ts-expect-error incomplete data
          codec: { name: 'vp9' },
          degradationPreference: DegradationPreference.UNSPECIFIED,
        },
      ];

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      vi.spyOn(publisher, 'isPublishing').mockReturnValue(true);

      // enable av1 and vp9
      await publisher['syncPublishOptions']();

      expect(publisher['transceiverCache'].items().length).toBe(3);
      expect(publisher['addTransceiver']).toHaveBeenCalledTimes(2);
      expect(publisher['addTransceiver']).toHaveBeenCalledWith(
        track,
        expect.objectContaining({
          trackType: TrackType.VIDEO,
          id: 1,
          codec: { name: 'av1' },
        }),
        {},
      );
      expect(publisher['addTransceiver']).toHaveBeenCalledWith(
        track,
        expect.objectContaining({
          trackType: TrackType.VIDEO,
          id: 2,
          codec: { name: 'vp9' },
        }),
        {},
      );
      expect(publisher['negotiate']).toHaveBeenCalledTimes(2);
    });

    it('disables extra transceivers', async () => {
      const publishOptions: PublishOption[] = [
        // @ts-expect-error incomplete data
        { trackType: TrackType.VIDEO, id: 0, codec: { name: 'vp8' } },
        // @ts-expect-error incomplete data
        { trackType: TrackType.VIDEO, id: 1, codec: { name: 'av1' } },
        // @ts-expect-error incomplete data
        { trackType: TrackType.VIDEO, id: 2, codec: { name: 'vp9' } },
      ];

      const track = new MediaStreamTrack();
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;

      publisher['transceiverCache'].add({
        publishOption: publishOptions[0],
        transceiver,
        options: {},
      });
      publisher['transceiverCache'].add({
        publishOption: publishOptions[1],
        transceiver,
        options: {},
      });
      publisher['transceiverCache'].add({
        publishOption: publishOptions[2],
        transceiver,
        options: {},
      });

      vi.spyOn(publisher, 'isPublishing').mockReturnValue(true);
      // disable av1
      publisher['publishOptions'] = publishOptions.filter(
        (o) => o.codec?.name !== 'av1',
      );

      await publisher['syncPublishOptions']();

      expect(publisher['transceiverCache'].items().length).toBe(3);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(transceiver.sender.replaceTrack).toHaveBeenCalledOnce();
      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(null);
    });
  });

  describe('negotiation and track management', () => {
    let cache: TransceiverCache;

    beforeEach(() => {
      cache = publisher['transceiverCache'];
      const videoTransceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(track, 'enabled', 'get').mockReturnValue(true);
      vi.spyOn(videoTransceiver.sender, 'track', 'get').mockReturnValue(track);

      const inactiveTransceiver = new RTCRtpTransceiver();
      const inactiveTrack = new MediaStreamTrack();
      vi.spyOn(inactiveTrack, 'enabled', 'get').mockReturnValue(false);
      vi.spyOn(inactiveTransceiver.sender, 'track', 'get').mockReturnValue(
        inactiveTrack,
      );
      vi.spyOn(inactiveTrack, 'readyState', 'get').mockReturnValue('ended');

      const audioTransceiver = new RTCRtpTransceiver();
      const audioTrack = new MediaStreamTrack();
      vi.spyOn(audioTrack, 'kind', 'get').mockReturnValue('audio');
      vi.spyOn(audioTrack, 'enabled', 'get').mockReturnValue(true);
      vi.spyOn(audioTransceiver.sender, 'track', 'get').mockReturnValue(
        audioTrack,
      );

      cache.add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 1 },
        transceiver: videoTransceiver,
        options: {},
      });
      cache.add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.VIDEO, id: 2 },
        transceiver: inactiveTransceiver,
        options: {},
      });
      cache.add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.AUDIO, id: 3 },
        transceiver: audioTransceiver,
        options: {},
      });

      publisher['clonedTracks'].add(track).add(inactiveTrack).add(audioTrack);
      publisher['trackIdToTrackType']
        .set(track.id, TrackType.VIDEO)
        .set(inactiveTrack.id, TrackType.VIDEO)
        .set(audioTrack.id, TrackType.AUDIO);
    });

    it('negotiate should set up the local and remote descriptions', async () => {
      const spyOffer: RTCSessionDescriptionInit = {
        sdp: 'offer-sdp',
        type: 'offer',
      };
      const createOfferSpy = vi
        .spyOn(publisher['pc'], 'createOffer')
        // @ts-expect-error TS picks up the wrong overload
        .mockResolvedValue(spyOffer);

      const setLocalDescriptionSpy = vi
        .spyOn(publisher['pc'], 'setLocalDescription')
        .mockResolvedValue();

      const setRemoteDescriptionSpy = vi
        .spyOn(publisher['pc'], 'setRemoteDescription')
        .mockResolvedValue();

      const addIceCandidateSpy = vi
        .spyOn(publisher['pc'], 'addIceCandidate')
        .mockResolvedValue();

      sfuClient.setPublisher = vi.fn().mockResolvedValue({
        response: {
          sdp: 'answer-sdp',
        },
      });

      // @ts-expect-error incomplete data
      const trackInfosMock: TrackInfo[] = [{ trackId: '123' }];
      vi.spyOn(publisher, 'getAnnouncedTracks').mockReturnValue(trackInfosMock);

      sfuClient['iceTrickleBuffer'].push({
        peerType: PeerType.PUBLISHER_UNSPECIFIED,
        iceCandidate: '{ "ufrag": "test", "candidate": "test" }',
      });

      await publisher['negotiate']();

      expect(sfuClient.setPublisher).toHaveBeenCalledWith({
        sdp: 'offer-sdp',
        tracks: trackInfosMock,
      });
      expect(createOfferSpy).toHaveBeenCalled();
      expect(setLocalDescriptionSpy).toHaveBeenCalledWith(spyOffer);
      expect(setRemoteDescriptionSpy).toHaveBeenCalledWith({
        sdp: 'answer-sdp',
        type: 'answer',
      });
      expect(addIceCandidateSpy).toHaveBeenCalledWith({
        ufrag: 'test',
        candidate: 'test',
      });
    });

    it('getPublishedTracks returns the published tracks', () => {
      const tracks = publisher.getPublishedTracks();
      expect(tracks).toHaveLength(2);
      expect(tracks[0].readyState).toBe('live');
    });

    it('getAnnouncedTracks should return all tracks', () => {
      const trackInfos = publisher.getAnnouncedTracks('');
      expect(trackInfos).toHaveLength(3);
      expect(trackInfos[0].muted).toBe(false);
      expect(trackInfos[0].mid).toBe('0');
      expect(trackInfos[1].muted).toBe(true);
      expect(trackInfos[1].mid).toBe('1');
    });

    it('getAnnouncedTracksForReconnect should return only the active tracks', () => {
      const trackInfos = publisher.getAnnouncedTracksForReconnect();
      expect(trackInfos).toHaveLength(1);
      expect(trackInfos[0].muted).toBe(false);
      expect(trackInfos[0].mid).toBe('0');
    });

    it('isPublishing should return true if there are active tracks', () => {
      expect(publisher.isPublishing(TrackType.VIDEO)).toBe(true);
      expect(publisher.isPublishing(TrackType.SCREEN_SHARE_AUDIO)).toBe(false);
      expect(publisher.isPublishing()).toBe(true);
    });

    it('getTrackType should return the track type', () => {
      expect(
        publisher.getTrackType(cache['cache'][0].transceiver.sender.track!.id),
      ).toBe(TrackType.VIDEO);
      expect(publisher.getTrackType('unknown')).toBeUndefined();
    });

    it('stopTracks should stop tracks', async () => {
      const track = cache['cache'][0].transceiver.sender.track!;
      vi.spyOn(track, 'stop');
      expect(publisher['clonedTracks'].size).toBe(3);
      await publisher.stopTracks(TrackType.VIDEO);
      expect(track!.stop).toHaveBeenCalled();
      expect(publisher['clonedTracks'].size).toBe(1);
    });

    it('detachTracks should take the tracks off their senders without stopping them', async () => {
      const { sender } = cache['cache'][0].transceiver;
      const track = sender.track!;
      vi.spyOn(track, 'stop');
      vi.mocked(sender.replaceTrack).mockImplementation(async (t) => {
        vi.spyOn(sender, 'track', 'get').mockReturnValue(t);
      });

      await publisher.detachTracks(TrackType.VIDEO);

      expect(sender.replaceTrack).toHaveBeenCalledWith(null);
      expect(track.stop).not.toHaveBeenCalled();
      expect(publisher.isPublishing(TrackType.VIDEO)).toBe(false);
      expect(publisher.isPublishing(TrackType.AUDIO)).toBe(true);
      expect(publisher.getTrackType(track.id)).toBeUndefined();
      expect(
        publisher
          .getAnnouncedTracksForReconnect()
          .some((t) => t.trackType === TrackType.VIDEO),
      ).toBe(false);
    });

    it('stopAllTracks should stop all tracks', async () => {
      const track = cache['cache'][0].transceiver.sender.track!;
      vi.spyOn(track, 'stop');
      expect(publisher['clonedTracks'].size).toBe(3);
      publisher.stopAllTracks();
      expect(track!.stop).toHaveBeenCalled();
      expect(publisher['clonedTracks'].size).toBe(0);
    });
  });

  describe('mid assignment during negotiation', () => {
    const sdpWith = (
      sections: Array<{ mid: string; trackId?: string; port: number }>,
    ) =>
      [
        'v=0',
        'o=- 0 0 IN IP4 127.0.0.1',
        's=-',
        't=0 0',
        ...sections.flatMap((s) => [
          `m=video ${s.port} UDP/TLS/RTP/SAVPF 96`,
          'c=IN IP4 0.0.0.0',
          `a=mid:${s.mid}`,
          ...(s.trackId
            ? [`a=msid:stream-id ${s.trackId}`, 'a=sendonly']
            : ['a=inactive']),
        ]),
        '',
      ].join('\r\n');

    it('announces the mid the browser assigned, not the one guessed from the pending offer', async () => {
      const track = new MediaStreamTrack();
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;
      // @ts-expect-error readonly field
      transceiver.mid = null;

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: false,
      });

      const firstOffer = {
        type: 'offer',
        sdp: sdpWith([{ mid: '0', trackId: track.id, port: 9 }]),
      };
      const secondOffer = {
        type: 'offer',
        sdp: sdpWith([
          { mid: '0', port: 0 },
          { mid: '1', trackId: track.id, port: 9 },
        ]),
      };

      const pc = publisher['pc'];
      vi.spyOn(pc, 'createOffer')
        // @ts-expect-error TS picks up the wrong overload
        .mockResolvedValueOnce(firstOffer)
        // @ts-expect-error TS picks up the wrong overload
        .mockResolvedValueOnce(secondOffer);

      vi.spyOn(pc, 'setLocalDescription').mockImplementation(async (desc) => {
        // @ts-expect-error readonly field
        transceiver.mid =
          desc?.sdp === firstOffer.sdp
            ? '0'
            : desc?.sdp === secondOffer.sdp
              ? '1'
              : null; // rollback reverts the mid of a never-negotiated transceiver
        // @ts-expect-error readonly field
        pc.signalingState =
          desc?.type === 'rollback' ? 'stable' : 'have-local-offer';
      });
      vi.spyOn(pc, 'setRemoteDescription').mockResolvedValue();

      sfuClient.setPublisher = vi
        .fn()
        .mockRejectedValueOnce(new Error('SetPublisherTimeout'));
      await expect(publisher['negotiate']()).rejects.toThrow(
        'SetPublisherTimeout',
      );
      expect(pc.setLocalDescription).toHaveBeenLastCalledWith({
        type: 'rollback',
      });
      expect(transceiver.mid).toBeNull();

      sfuClient.setPublisher = vi
        .fn()
        .mockResolvedValue({ response: { sdp: 'answer-sdp' } });
      await publisher['negotiate']();

      expect(sfuClient.setPublisher).toHaveBeenCalledWith({
        sdp: secondOffer.sdp,
        tracks: [expect.objectContaining({ trackId: track.id, mid: '1' })],
      });
    });
  });

  describe('Firefox unpublish workaround', () => {
    const mockSenderParams = (
      transceiver: RTCRtpTransceiver,
      encodings: RTCRtpEncodingParameters[],
    ) => {
      const getParametersSpy = vi
        .spyOn(transceiver.sender, 'getParameters')
        .mockReturnValue(fromPartial({ codecs: [], encodings }));
      const setParametersSpy = vi
        .spyOn(transceiver.sender, 'setParameters')
        .mockResolvedValue();
      return { getParametersSpy, setParametersSpy };
    };

    afterEach(() => {
      vi.mocked(isFirefox).mockReturnValue(false);
    });

    it('on Firefox, stopTracks deactivates video sender encodings before stopping the track', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      const trackStopSpy = vi.spyOn(track, 'stop');
      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: true },
        { rid: 'h', active: true },
        { rid: 'f', active: true },
      ]);

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      await publisher.stopTracks(TrackType.VIDEO);

      expect(setParametersSpy).toHaveBeenCalledTimes(1);
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        { rid: 'q', active: false },
        { rid: 'h', active: false },
        { rid: 'f', active: false },
      ]);
      // setParameters({active: false}) must run before track.stop() so the
      // encoder is paused before the local track ends
      expect(setParametersSpy.mock.invocationCallOrder[0]).toBeLessThan(
        trackStopSpy.mock.invocationCallOrder[0],
      );
      expect(trackStopSpy).toHaveBeenCalled();
    });

    it('on Firefox, stopTracks clears audio senders via replaceTrack(null), not setParameters', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const audioTransceiver = new RTCRtpTransceiver();
      const audioTrack = new MediaStreamTrack();
      vi.spyOn(audioTransceiver.sender, 'track', 'get').mockReturnValue(
        audioTrack,
      );
      const trackStopSpy = vi.spyOn(audioTrack, 'stop');
      const replaceTrackSpy = vi
        .spyOn(audioTransceiver.sender, 'replaceTrack')
        .mockResolvedValue();
      const setParametersSpy = vi.spyOn(
        audioTransceiver.sender,
        'setParameters',
      );

      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.AUDIO, id: 99 },
        transceiver: audioTransceiver,
        options: {},
      });

      await publisher.stopTracks(TrackType.AUDIO);

      // setParameters({encodings:[...active:false]}) does NOT stop the
      // Opus encoder on Firefox; replaceTrack(null) is the only reliable
      // wire silencer for audio.
      expect(setParametersSpy).not.toHaveBeenCalled();
      expect(replaceTrackSpy).toHaveBeenCalledWith(null);
      expect(replaceTrackSpy.mock.invocationCallOrder[0]).toBeLessThan(
        trackStopSpy.mock.invocationCallOrder[0],
      );
      expect(trackStopSpy).toHaveBeenCalled();
    });

    it('on Firefox, stopTracks leaves senders for other track types alone', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const videoTransceiver = new RTCRtpTransceiver();
      vi.spyOn(videoTransceiver.sender, 'track', 'get').mockReturnValue(
        new MediaStreamTrack(),
      );
      const { setParametersSpy: videoSetParams } = mockSenderParams(
        videoTransceiver,
        [{ rid: 'q', active: true }],
      );

      const audioTransceiver = new RTCRtpTransceiver();
      vi.spyOn(audioTransceiver.sender, 'track', 'get').mockReturnValue(
        new MediaStreamTrack(),
      );
      const audioReplaceTrack = vi
        .spyOn(audioTransceiver.sender, 'replaceTrack')
        .mockResolvedValue();

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver: videoTransceiver,
        options: {},
      });
      publisher['transceiverCache'].add({
        // @ts-expect-error incomplete data
        publishOption: { trackType: TrackType.AUDIO, id: 99 },
        transceiver: audioTransceiver,
        options: {},
      });

      await publisher.stopTracks(TrackType.VIDEO);

      expect(videoSetParams).toHaveBeenCalledTimes(1);
      expect(audioReplaceTrack).not.toHaveBeenCalled();
    });

    it('on non-Firefox, stopTracks does not call setParameters or replaceTrack and still stops the track', async () => {
      // default: isFirefox() === false
      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      const trackStopSpy = vi.spyOn(track, 'stop');
      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: true },
      ]);
      const replaceTrackSpy = vi.spyOn(transceiver.sender, 'replaceTrack');

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      await publisher.stopTracks(TrackType.VIDEO);

      expect(setParametersSpy).not.toHaveBeenCalled();
      expect(replaceTrackSpy).not.toHaveBeenCalled();
      expect(trackStopSpy).toHaveBeenCalled();
    });

    it('on Firefox, re-publishing a video track on an existing transceiver re-activates encodings', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const transceiver = new RTCRtpTransceiver();
      const initialTrack = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(
        initialTrack,
      );
      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: true },
        { rid: 'h', active: true },
        { rid: 'f', active: true },
      ]);

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
        negotiated: true,
      });

      // stopping seeds the bundle's videoSender from the current encoder
      // state and flips encodings to active=false
      await publisher.stopTracks(TrackType.VIDEO);
      expect(setParametersSpy).toHaveBeenCalledTimes(1);
      expect(setParametersSpy.mock.calls[0][0].encodings).toEqual([
        { rid: 'q', active: false },
        { rid: 'h', active: false },
        { rid: 'f', active: false },
      ]);

      // re-publishing reads the cached snapshot and restores active=true
      const newTrack = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(newTrack, 'clone').mockReturnValue(clone);

      await publisher.publish(newTrack, TrackType.VIDEO);

      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(setParametersSpy).toHaveBeenCalledTimes(2);
      expect(setParametersSpy.mock.calls[1][0].encodings).toEqual([
        { rid: 'q', active: true },
        { rid: 'h', active: true },
        { rid: 'f', active: true },
      ]);
    });

    it('on Firefox, restores each video publishOption independently across multiple codecs', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      publisher['publishOptions'] = [
        // @ts-expect-error incomplete data
        { trackType: TrackType.VIDEO, id: 10, codec: { name: 'vp8' } },
        // @ts-expect-error incomplete data
        { trackType: TrackType.VIDEO, id: 11, codec: { name: 'vp9' } },
      ];

      const vp8Transceiver = new RTCRtpTransceiver();
      vi.spyOn(vp8Transceiver.sender, 'track', 'get').mockReturnValue(
        new MediaStreamTrack(),
      );
      const { setParametersSpy: vp8Spy } = mockSenderParams(vp8Transceiver, [
        { rid: 'q', active: true },
      ]);

      const vp9Transceiver = new RTCRtpTransceiver();
      vi.spyOn(vp9Transceiver.sender, 'track', 'get').mockReturnValue(
        new MediaStreamTrack(),
      );
      const { setParametersSpy: vp9Spy } = mockSenderParams(vp9Transceiver, [
        { rid: 'q', active: true },
      ]);

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver: vp8Transceiver,
        options: {},
        negotiated: true,
      });
      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][1],
        transceiver: vp9Transceiver,
        options: {},
        negotiated: true,
      });

      await publisher.stopTracks(TrackType.VIDEO);
      expect(vp8Spy).toHaveBeenCalledTimes(1);
      expect(vp9Spy).toHaveBeenCalledTimes(1);

      const vp8Bundle = publisher['transceiverCache'].get(
        publisher['publishOptions'][0],
      );
      const vp9Bundle = publisher['transceiverCache'].get(
        publisher['publishOptions'][1],
      );
      expect(vp8Bundle?.videoSender).toMatchObject({ publishOptionId: 10 });
      expect(vp9Bundle?.videoSender).toMatchObject({ publishOptionId: 11 });

      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);

      await publisher.publish(track, TrackType.VIDEO);

      expect(vp8Transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(vp9Transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(vp8Spy).toHaveBeenCalledTimes(2);
      expect(vp9Spy).toHaveBeenCalledTimes(2);
      expect(vp8Spy.mock.calls[1][0].encodings).toEqual([
        { rid: 'q', active: true },
      ]);
      expect(vp9Spy.mock.calls[1][0].encodings).toEqual([
        { rid: 'q', active: true },
      ]);
    });

    it('on Firefox, the video path is a no-op when the sender has no encodings', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const transceiver = new RTCRtpTransceiver();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(
        new MediaStreamTrack(),
      );
      // default mock getParameters returns {}, no encodings field
      const setParametersSpy = vi.spyOn(transceiver.sender, 'setParameters');

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      await expect(
        publisher.stopTracks(TrackType.VIDEO),
      ).resolves.toBeUndefined();
      expect(setParametersSpy).not.toHaveBeenCalled();
    });

    it('on Firefox, defers changePublishQuality while not publishing and applies on next publish', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      // transceiver exists but has no track attached: isPublishing → false
      const transceiver = new RTCRtpTransceiver();
      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: false },
      ]);

      const publishOption = publisher['publishOptions'][0];
      publisher['transceiverCache'].add({
        publishOption,
        transceiver,
        options: {},
        negotiated: true,
      });

      // SFU sends a changePublishQuality while we are not publishing.
      // On Firefox this should be cached but not applied.
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishQuality',
            changePublishQuality: {
              audioSenders: [],
              videoSenders: [
                {
                  publishOptionId: publishOption.id,
                  trackType: TrackType.VIDEO,
                  degradationPreference: DegradationPreference.UNSPECIFIED,
                  layers: [
                    {
                      name: 'q',
                      active: true,
                      maxBitrate: 1_000_000,
                      scaleResolutionDownBy: 1,
                      maxFramerate: 30,
                      scalabilityMode: 'L1T3',
                    },
                  ],
                },
              ],
            },
          },
        }) as DispatchableMessage<'changePublishQuality'>,
        'test',
      );

      // cache populated immediately on the matching bundle, no setParameters
      // call yet
      expect(
        publisher['transceiverCache'].get(publishOption)?.videoSender,
      ).toMatchObject({
        publishOptionId: publishOption.id,
        trackType: TrackType.VIDEO,
        layers: [{ name: 'q', active: true, maxBitrate: 1_000_000 }],
      });
      expect(setParametersSpy).not.toHaveBeenCalled();

      // Now publish: updateTransceiver should pull from cache and apply
      const track = new MediaStreamTrack();
      const clone = new MediaStreamTrack();
      vi.spyOn(track, 'clone').mockReturnValue(clone);

      await publisher.publish(track, TrackType.VIDEO);

      expect(transceiver.sender.replaceTrack).toHaveBeenCalledWith(clone);
      expect(setParametersSpy).toHaveBeenCalledTimes(1);
      expect(setParametersSpy.mock.calls[0][0].encodings[0]).toMatchObject({
        rid: 'q',
        active: true,
        maxBitrate: 1_000_000,
        maxFramerate: 30,
        scaleResolutionDownBy: 1,
      });
    });

    it('on Firefox, serializes stopTracks against changePublishQuality so an inbound event cannot reactivate the encoder mid-stop', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      // make track.stop() actually flip readyState, matching real browser
      // semantics - isPublishing relies on it
      const trackStopSpy = vi.spyOn(track, 'stop').mockImplementation(() => {
        // @ts-expect-error readonly field
        track.readyState = 'ended';
      });

      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: true },
      ]);
      // hold setParameters open so we can race a quality event during the
      // disable phase
      const { promise: setParamsPromise, resolve: resolveSetParams } =
        promiseWithResolvers<void>();
      setParametersSpy.mockReturnValue(setParamsPromise);

      const publishOption = publisher['publishOptions'][0];
      publisher['transceiverCache'].add({
        publishOption,
        transceiver,
        options: {},
      });

      // kick off stopTracks but don't await it yet
      const stopPromise = publisher.stopTracks(TrackType.VIDEO);

      // give the loop a microtask to start the await on setParameters
      await Promise.resolve();
      await Promise.resolve();

      // mid-stop: SFU dispatches a quality event
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishQuality',
            changePublishQuality: {
              audioSenders: [],
              videoSenders: [
                {
                  publishOptionId: publishOption.id,
                  trackType: TrackType.VIDEO,
                  degradationPreference: DegradationPreference.UNSPECIFIED,
                  layers: [
                    {
                      name: 'q',
                      active: true,
                      maxBitrate: 1_000_000,
                      scaleResolutionDownBy: 1,
                      maxFramerate: 30,
                      scalabilityMode: 'L1T3',
                    },
                  ],
                },
              ],
            },
          },
        }) as DispatchableMessage<'changePublishQuality'>,
        'test',
      );

      // event handler is blocked behind stopTracks' lock - setParameters
      // has only been called once (from disableAllEncodings) and the track
      // has not been stopped yet
      expect(setParametersSpy).toHaveBeenCalledTimes(1);
      expect(trackStopSpy).not.toHaveBeenCalled();

      // release setParameters; stopTracks finishes, lock released, the
      // queued quality event handler then runs
      resolveSetParams();
      await stopPromise;
      await new Promise<void>((r) => setTimeout(r, 0));

      // track was stopped, and the queued quality event was deferred:
      // setParameters was NOT called a second time (track ended → not publishing)
      expect(trackStopSpy).toHaveBeenCalled();
      expect(setParametersSpy).toHaveBeenCalledTimes(1);

      // but the SFU's intent is cached on the bundle for the next publish
      expect(
        publisher['transceiverCache'].get(publishOption)?.videoSender,
      ).toMatchObject({
        publishOptionId: publishOption.id,
        layers: [{ name: 'q', active: true, maxBitrate: 1_000_000 }],
      });
    });

    it('on Firefox, helper is a no-op once the publisher is disposed', async () => {
      vi.mocked(isFirefox).mockReturnValue(true);

      const transceiver = new RTCRtpTransceiver();
      const track = new MediaStreamTrack();
      vi.spyOn(transceiver.sender, 'track', 'get').mockReturnValue(track);
      const trackStopSpy = vi.spyOn(track, 'stop');
      const { setParametersSpy } = mockSenderParams(transceiver, [
        { rid: 'q', active: true },
      ]);

      publisher['transceiverCache'].add({
        publishOption: publisher['publishOptions'][0],
        transceiver,
        options: {},
      });

      // simulates the state after super.dispose() has run inside dispose()
      publisher['isDisposed'] = true;

      await publisher.stopTracks(TrackType.VIDEO);

      // setParameters is skipped because the PC is being torn down
      expect(setParametersSpy).not.toHaveBeenCalled();
      // track.stop() still runs so local resources are released
      expect(trackStopSpy).toHaveBeenCalled();
    });
  });

  describe('concurrent transceiver management', () => {
    const videoOption = (id: number, codecName: string): PublishOption =>
      fromPartial({
        id,
        trackType: TrackType.VIDEO,
        bitrate: 1000,
        codec: { name: codecName },
        fps: 30,
        maxTemporalLayers: 3,
        maxSpatialLayers: 3,
        degradationPreference: DegradationPreference.UNSPECIFIED,
      });

    const makeTrack = (): MediaStreamTrack => {
      const track = new MediaStreamTrack();
      // @ts-expect-error readonly field
      track.id = crypto.randomUUID();
      vi.spyOn(track, 'clone').mockImplementation(() => makeTrack());
      return track;
    };

    const makeTransceiver = (track: MediaStreamTrack) => {
      const transceiver = new RTCRtpTransceiver();
      // @ts-expect-error test setup
      transceiver.sender.track = track;
      transceiver.sender.replaceTrack = vi.fn(async (next) => {
        // @ts-expect-error test setup
        transceiver.sender.track = next;
      });
      return transceiver;
    };

    /**
     * The shared mock returns the same transceiver for every call, which would
     * hide duplicates. Give every `addTransceiver` call its own transceiver,
     * with the track bound to the sender like the browser does.
     */
    const withDistinctTransceivers = (
      decorate: (transceiver: RTCRtpTransceiver) => void = () => {},
    ) => {
      vi.spyOn(publisher['pc'], 'addTransceiver').mockImplementation(
        // @ts-expect-error the mock only implements what the Publisher uses
        (track: MediaStreamTrack) => {
          const transceiver = makeTransceiver(track);
          decorate(transceiver);
          return transceiver;
        },
      );
    };

    const announcedKeys = () =>
      publisher
        .getAnnouncedTracks(undefined)
        .map((track) => `${track.trackType}:${track.publishOptionId}`);

    beforeEach(() => {
      withDistinctTransceivers();
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockResolvedValue();
    });

    it('announces one track per publish option when publish() runs concurrently', async () => {
      await Promise.all([
        publisher.publish(makeTrack(), TrackType.VIDEO),
        publisher.publish(makeTrack(), TrackType.VIDEO),
      ]);

      expect(publisher['transceiverCache'].items()).toHaveLength(1);
      expect(announcedKeys()).toEqual([`${TrackType.VIDEO}:1`]);
    });

    it('announces one track per publish option when publish() runs during a codec switch', async () => {
      const track = makeTrack();
      await publisher.publish(track, TrackType.VIDEO);

      // stall the first await inside addTransceiver, so the codec switch is
      // still in-flight when the next publish() looks up the cache
      let releaseCodecSwitch!: () => void;
      const codecSwitch = new Promise<void>((resolve) => {
        releaseCodecSwitch = resolve;
      });
      withDistinctTransceivers((transceiver) => {
        transceiver.sender.setParameters = vi.fn(() => codecSwitch);
      });

      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishOptions',
            changePublishOptions: {
              publishOptions: [videoOption(1, 'vp9'), videoOption(2, 'av1')],
              reason: 'test',
            },
          },
        }) as DispatchableMessage<'changePublishOptions'>,
        'test',
      );
      await vi.waitFor(() =>
        expect(publisher['pc'].addTransceiver).toHaveBeenCalled(),
      );

      const publishTask = publisher.publish(track, TrackType.VIDEO);
      // a macrotask boundary drains the pending microtasks, which is as far
      // as an unserialized publish() can get: up to the cache lookup for the
      // new publish option. It cannot resolve earlier under load, so this
      // does not depend on wall-clock timing.
      await new Promise((resolve) => setTimeout(resolve, 0));
      releaseCodecSwitch();
      await publishTask;
      await settled(publisher['eventLockKey']('changePublishOptions'));

      expect(announcedKeys()).toEqual([
        `${TrackType.VIDEO}:1`,
        `${TrackType.VIDEO}:2`,
      ]);
    });

    it('rejects a queued publish whose publish options were retired', async () => {
      // stall the first negotiation, so the next publish() has to queue
      const firstNegotiation = promiseWithResolvers<void>();
      let negotiations = 0;
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockImplementation(() =>
        ++negotiations === 1 ? firstNegotiation.promise : Promise.resolve(),
      );

      const firstPublish = publisher.publish(makeTrack(), TrackType.VIDEO);
      await vi.waitFor(() => expect(negotiations).toBe(1));

      const queuedPublish = publisher.publish(makeTrack(), TrackType.VIDEO);
      // video is retired while the second publish waits for the lock
      publisher['publishOptions'] = [];

      firstNegotiation.resolve();
      await firstPublish;

      // it must not report success without having published anything
      await expect(queuedPublish).rejects.toThrow(
        'No publish options found for VIDEO',
      );
      expect(publisher['pc'].addTransceiver).toHaveBeenCalledTimes(1);
    });

    it('does not keep publishing with an option retired mid-publish', async () => {
      publisher['publishOptions'] = [
        videoOption(1, 'vp9'),
        videoOption(2, 'av1'),
      ];

      // stall the first negotiation, so publish() is suspended in its loop
      // after option 1 was added but before option 2 is reached
      const firstNegotiation = promiseWithResolvers<void>();
      let negotiations = 0;
      // @ts-expect-error private method
      vi.spyOn(publisher, 'negotiate').mockImplementation(() =>
        ++negotiations === 1 ? firstNegotiation.promise : Promise.resolve(),
      );

      const publishTask = publisher.publish(makeTrack(), TrackType.VIDEO);
      await vi.waitFor(() => expect(negotiations).toBe(1));

      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'changePublishOptions',
            changePublishOptions: {
              publishOptions: [videoOption(1, 'vp9')],
              reason: 'test',
            },
          },
        }) as DispatchableMessage<'changePublishOptions'>,
        'test',
      );
      // the handler runs synchronously, so the retired options are in place
      // and syncPublishOptions is already queued behind this publish
      expect(publisher['publishOptions']).toHaveLength(1);

      firstNegotiation.resolve();
      await publishTask;
      await settled(publisher['eventLockKey']('changePublishOptions'));

      expect(announcedKeys()).toEqual([`${TrackType.VIDEO}:1`]);
    });

    it('reuses the transceiver on republish after setParameters failed', async () => {
      withDistinctTransceivers((transceiver) => {
        transceiver.sender.setParameters = vi
          .fn()
          .mockRejectedValueOnce(new Error('InvalidModificationError'));
      });

      await expect(
        publisher.publish(makeTrack(), TrackType.VIDEO),
      ).rejects.toThrow('InvalidModificationError');

      // the transceiver the browser created is tracked, so the republish
      // reuses it instead of adding a second one for the same publish option
      await publisher.publish(makeTrack(), TrackType.VIDEO);

      expect(publisher['pc'].addTransceiver).toHaveBeenCalledTimes(1);
      expect(publisher['transceiverCache'].items()).toHaveLength(1);
      expect(announcedKeys()).toEqual([`${TrackType.VIDEO}:1`]);
    });
  });

  describe('single-layer video start bitrate cap', () => {
    it('caps single-layer answer x-google-start-bitrate at 1200 kbps for immediate 720p', async () => {
      const answerSdp = [
        'v=0',
        'o=- 0 2 IN IP4 127.0.0.1',
        's=-',
        't=0 0',
        'm=video 9 UDP/TLS/RTP/SAVPF 96',
        'a=mid:0',
        'a=rtpmap:96 VP9/90000',
        'a=fmtp:96 profile-id=0',
        '',
      ].join('\r\n');

      const track = fromPartial<MediaStreamTrack>({
        id: 'video-track-1',
        kind: 'video',
        readyState: 'live',
        clone: vi.fn(),
        stop: vi.fn(),
        getSettings: vi.fn().mockReturnValue({ width: 1280, height: 720 }),
      });
      vi.mocked(track.clone).mockReturnValue(track);
      const transceiver = fromPartial<RTCRtpTransceiver>({
        mid: '0',
        sender: fromPartial<RTCRtpSender>({
          track,
          getParameters: vi.fn().mockReturnValue({ encodings: [{}] }),
          setParameters: vi.fn().mockResolvedValue(undefined),
        }),
      });
      publisher['pc'].addTransceiver = vi.fn().mockReturnValue(transceiver);
      publisher['pc'].getTransceivers = vi.fn().mockReturnValue([transceiver]);
      publisher['pc'].createOffer = vi
        .fn()
        .mockResolvedValue({ type: 'offer', sdp: answerSdp });
      publisher['pc'].setLocalDescription = vi
        .fn()
        .mockResolvedValue(undefined);
      const setRemoteDescription = vi.fn().mockResolvedValue(undefined);
      publisher['pc'].setRemoteDescription = setRemoteDescription;
      sfuClient.setPublisher = vi.fn().mockResolvedValue({
        response: { sdp: answerSdp },
      });

      publisher['publishOptions'] = [
        fromPartial({
          trackType: TrackType.VIDEO,
          codec: 'vp9',
          bitrate: 2_500_000,
          useSingleLayer: true,
          videoDimension: { width: 1280, height: 720 },
          fps: 30,
        }),
      ];

      await publisher.publish(track, TrackType.VIDEO);

      expect(setRemoteDescription).toHaveBeenCalledTimes(1);
      const appliedAnswer = setRemoteDescription.mock.calls[0][0];
      expect(appliedAnswer.sdp).toContain('x-google-start-bitrate=1200');
    });
  });
});
