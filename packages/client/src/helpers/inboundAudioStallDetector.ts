import type { CallState } from '../store';
import { CallingState } from '../store';
import type { Subscriber } from '../rtc';
import type { Tracer } from '../stats';
import { hasAudio, hasScreenShareAudio } from './participantUtils';
import { videoLoggerSystem } from '../logger';

export type InboundAudioStallDetectorOptions = {
  state: CallState;
  subscriber: Subscriber;
  tracer: Tracer;
  /** How long no inbound audio packet may arrive before it's traced. */
  stallThresholdMs?: number;
  /**
   * How long a remote audio track may keep receiving packets without being
   * played out before {@link onPlayoutStalled} is called.
   */
  playoutStallThresholdMs?: number;
  pollingIntervalMs?: number;
  /**
   * Called with the ids of the remote audio tracks that receive packets but
   * are no longer played out. Called again for a track that stays stalled
   * for another `playoutStallThresholdMs`. `allStalled` is true when no
   * remote audio track is played out at all, which points at a dead audio
   * output rather than at the stalled tracks.
   */
  onPlayoutStalled?: (trackIds: string[], allStalled: boolean) => void;
  /**
   * Whether to read the stats on this poll. Lets a caller that only needs
   * the playout check skip it while nothing could be recovered.
   */
  shouldCheck?: () => boolean;
  /**
   * Whether remote audio is being played at all. While it isn't, e.g. while
   * the audio elements are detached on purpose, the playout history is
   * dropped, so a playout stall is only judged on the stats read after
   * playback started again.
   */
  canPlayOut?: () => boolean;
};

/** The counters of one inbound audio stream, keyed by its stats id. */
type StreamSample = {
  trackId: string;
  packets: number;
  samples: number;
};

/** The playout stall state of one remote audio track. */
type TrackPlayout = {
  stalledSince?: number;
  reported?: boolean;
};

/**
 * Traces "joined but silent": the call is joined and at least one remote
 * participant publishes audio, yet the subscriber hasn't received an audio
 * packet for `stallThresholdMs`. Unmuted senders keep sending packets
 * (DTX included), so silence alone doesn't trigger it, and calls where
 * everyone is muted are never checked.
 *
 * It also reports remote audio tracks whose packets keep arriving while
 * their decoded samples don't advance: the track isn't played out, e.g.
 * after an audio focus loss on Android left the element "playing" but
 * silent. Recovering those is up to `onPlayoutStalled`.
 *
 * @returns a function that stops the detector.
 */
export const createInboundAudioStallDetector = ({
  state,
  subscriber,
  tracer,
  stallThresholdMs = 5000,
  playoutStallThresholdMs = 4000,
  pollingIntervalMs = 2000,
  onPlayoutStalled,
  shouldCheck = () => true,
  canPlayOut = () => true,
}: InboundAudioStallDetectorOptions) => {
  const logger = videoLoggerSystem.getLogger('InboundAudioStallDetector');
  let lastPackets: number | undefined;
  let lastProgressAt = Date.now();
  let stalledSince: number | undefined;
  let stopped = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let streams = new Map<string, StreamSample>();
  let tracks = new Map<string, TrackPlayout>();
  const clearPlayout = () => {
    streams.clear();
    tracks.clear();
  };

  const reset = (now: number) => {
    lastPackets = undefined;
    lastProgressAt = now;
  };

  const check = async () => {
    const now = Date.now();
    const senders =
      state.callingState === CallingState.JOINED
        ? state.remoteParticipants.filter(
            (p) => hasAudio(p) || hasScreenShareAudio(p),
          )
        : [];
    if (senders.length > 0 && !shouldCheck()) {
      reset(now);
      clearPlayout();
      return;
    }
    if (senders.length === 0) {
      if (stalledSince !== undefined) {
        tracer.trace('inboundAudio.stallEnded', {
          stalledForMs: now - stalledSince,
          reason: 'no_remote_audio_expected',
        });
        stalledSince = undefined;
      }
      reset(now);
      clearPlayout();
      return;
    }

    const report = await subscriber.getStats();
    // stopped while reading, e.g. the subscriber was replaced: these stats
    // are stale and must not trace or trigger a recovery
    if (stopped) return;
    let packets = 0;
    const current = new Map<string, StreamSample>();
    report.forEach((s) => {
      if (s.type !== 'inbound-rtp' || s.kind !== 'audio') return;
      packets += s.packetsReceived ?? 0;
      const { id, trackIdentifier, totalSamplesReceived } = s;
      if (!trackIdentifier || totalSamplesReceived === undefined) return;
      current.set(id, {
        trackId: trackIdentifier,
        packets: s.packetsReceived ?? 0,
        samples: totalSamplesReceived,
      });
    });

    checkPackets(packets, senders.length, now);
    if (canPlayOut()) {
      checkPlayout(current, now);
    } else {
      clearPlayout();
    }
  };

  /**
   * Traces "joined but silent" from the total of the received audio packets.
   */
  const checkPackets = (packets: number, senders: number, now: number) => {
    if (lastPackets === undefined || packets < lastPackets) {
      // first sample, or the receivers changed: start a new baseline
      lastPackets = packets;
      lastProgressAt = now;
      return;
    }
    if (packets > lastPackets) {
      lastPackets = packets;
      lastProgressAt = now;
      if (stalledSince !== undefined) {
        tracer.trace('inboundAudio.stallEnded', {
          stalledForMs: now - stalledSince,
          reason: 'packets_resumed',
        });
        stalledSince = undefined;
      }
    }
    if (
      stalledSince === undefined &&
      now - lastProgressAt >= stallThresholdMs
    ) {
      stalledSince = lastProgressAt;
      tracer.trace('inboundAudio.stalled', {
        noPacketsForMs: now - lastProgressAt,
        remoteAudioSenders: senders,
      });
    }
  };

  /**
   * Tracks the decoded samples of each remote audio track. A track whose
   * packets advance while its samples don't is stalled; samples that
   * advance, or packets that stop (a muted sender), end the stall.
   *
   * Each stream is compared with its own previous reading, by stats id,
   * before the streams of a track are combined: a receiver may still list
   * the stream of a retired SSRC, whose frozen counters must not hide what
   * the active stream does.
   */
  const checkPlayout = (current: Map<string, StreamSample>, now: number) => {
    const progress = new Map<string, { flowing: boolean; playing: boolean }>();
    current.forEach(({ trackId, packets, samples }, id) => {
      const previous = streams.get(id);
      const track = progress.get(trackId) ?? { flowing: false, playing: false };
      progress.set(trackId, track);
      if (!previous) return;
      if (packets > previous.packets) track.flowing = true;
      if (samples > previous.samples) track.playing = true;
    });
    streams = current;

    const next = new Map<string, TrackPlayout>();
    const stalled: string[] = [];
    const newlyStalled: string[] = [];
    // samples of any track that advance show the audio output still works
    let anyPlaying = false;
    progress.forEach(({ flowing, playing }, trackId) => {
      const playout: TrackPlayout = {};
      next.set(trackId, playout);
      if (playing) anyPlaying = true;
      if (!flowing || playing) return;
      const previous = tracks.get(trackId);
      playout.stalledSince = previous?.stalledSince ?? now;
      playout.reported = previous?.reported;
      if (now - playout.stalledSince < playoutStallThresholdMs) return;
      stalled.push(trackId);
      if (!playout.reported) newlyStalled.push(trackId);
      playout.stalledSince = now;
      playout.reported = true;
    });
    tracks = next;
    if (stalled.length === 0) return;
    if (newlyStalled.length > 0) {
      tracer.trace('inboundAudio.playoutStalled', { trackIds: newlyStalled });
    }
    try {
      onPlayoutStalled?.(stalled, !anyPlaying);
    } catch (err) {
      logger.warn('Failed to recover stalled audio playout', err);
    }
  };

  const loop = async () => {
    await check().catch(() => {});
    if (!stopped) timeoutId = setTimeout(loop, pollingIntervalMs);
  };
  timeoutId = setTimeout(loop, pollingIntervalMs);

  return () => {
    stopped = true;
    clearTimeout(timeoutId);
  };
};
