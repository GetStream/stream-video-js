/**
 * Type representing a video track generator that can be either the native
 * MediaStreamTrackGenerator or the fallback implementation.
 */
export interface MediaStreamTrackGenerator<T> extends MediaStreamTrack {
  writable: WritableStream<T>;
}

/**
 * Configuration options for creating a track generator.
 */
export interface TrackGeneratorOptions {
  readonly kind: 'video';
  readonly signalTarget?: MediaStreamTrack;
}

/**
 * Fallback video processor for browsers that do not support MediaStreamTrackGenerator.
 *
 * Produces a video MediaStreamTrack sourced from a canvas and exposes
 * a WritableStream<VideoFrame> on track.writable for writing frames.
 */
class FallbackGenerator {
  constructor({ kind, signalTarget }: TrackGeneratorOptions) {
    if (kind !== 'video') {
      throw new Error('Only video tracks are supported');
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { desynchronized: true });
    if (!ctx) {
      throw new Error('Failed to get 2D context from canvas');
    }

    const mediaStream = canvas.captureStream();
    const track =
      mediaStream.getVideoTracks()[0] as MediaStreamTrackGenerator<VideoFrame>;

    const height = signalTarget?.getSettings().height;
    const width = signalTarget?.getSettings().width;
    if (height && width) {
      canvas.height = height;
      canvas.width = width;
    }

    if (!track) {
      throw new Error('Failed to create canvas track');
    }

    if (signalTarget) {
      signalTarget.addEventListener('ended', () => {
        track.stop();
      });
    }

    track.writable = new WritableStream({
      write: (frame: VideoFrame) => {
        if (
          canvas.width !== frame.displayWidth ||
          canvas.height !== frame.displayHeight
        ) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }

        ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
        frame.close();
      },
      abort: () => {
        track.stop();
      },
      close: () => {
        track.stop();
      },
    });

    return track as MediaStreamTrackGenerator<VideoFrame>;
  }
}

type VideoTrackGeneratorConstructor = new (
  options: TrackGeneratorOptions,
) => MediaStreamTrackGenerator<VideoFrame>;

/**
 * The generator of the mediacapture-transform spec (Safari 18+, workers only).
 * Unlike MediaStreamTrackGenerator it is not a track itself.
 */
declare class VideoTrackGenerator {
  readonly track: MediaStreamVideoTrack;
  readonly writable: WritableStream<VideoFrame>;
  muted: boolean;
}

/**
 * Restarts the generator's source once its track is listening.
 *
 * WebKit starts the source before the track observes it, so the track keeps
 * reporting that no data is produced (https://bugs.webkit.org/show_bug.cgi?id=332973).
 * A <video> playing the track then stops updating the frame it hands out:
 * drawImage() and texImage2D() return the first frame forever, while the
 * element itself keeps playing. Unmuting starts the source again, and this
 * time the track hears it. The unmute has to happen in a later task: WebKit
 * coalesces mute changes made in the same task, and the source then never
 * sees one.
 */
const restartSource = (generator: VideoTrackGenerator) => {
  generator.muted = true;
  setTimeout(() => {
    generator.muted = false;
  });
};

/**
 * Adapts VideoTrackGenerator to the MediaStreamTrackGenerator shape.
 */
class SpecTrackGenerator {
  constructor({ signalTarget }: TrackGeneratorOptions) {
    const generator = new VideoTrackGenerator();
    restartSource(generator);
    const track = generator.track as MediaStreamTrackGenerator<VideoFrame>;
    track.writable = generator.writable;
    signalTarget?.addEventListener('ended', () => track.stop());
    return track;
  }
}

const TrackGenerator: VideoTrackGeneratorConstructor =
  typeof MediaStreamTrackGenerator !== 'undefined'
    ? (MediaStreamTrackGenerator as unknown as VideoTrackGeneratorConstructor)
    : typeof VideoTrackGenerator !== 'undefined'
      ? (SpecTrackGenerator as unknown as VideoTrackGeneratorConstructor)
      : (FallbackGenerator as unknown as VideoTrackGeneratorConstructor);

export { TrackGenerator };
