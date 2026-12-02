/// <reference lib="webworker" />
/**
 * Worker entry for the background effect. It runs as a classic worker
 * because tasks-vision loads its WASM with importScripts(). Safari exposes
 * MediaStreamTrackProcessor inside workers, so the regular VirtualBackground
 * pipeline runs here. The processed frames go back to the main thread one by
 * one rather than as a VideoTrackGenerator track: Safari keeps showing the
 * frames of such a track in a <video> element, but drawing that element on a
 * canvas returns its first frame forever.
 */
import { VirtualBackground } from '../VirtualBackground';
import type { FromWorkerMessage, ToWorkerMessage } from './protocol';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: FromWorkerMessage, transfer: Transferable[] = []) =>
  scope.postMessage(message, transfer);

const hasTrackApis = () => typeof MediaStreamTrackProcessor !== 'undefined';

/**
 * How many frames may wait on the main thread. Newer frames are dropped
 * until it reports one done, so a busy main thread does not pile them up.
 */
const maxFramesInFlight = 2;
let framesInFlight = 0;

/** Sends each frame written to it to the main thread. */
const framesToMainThread = () =>
  new WritableStream<VideoFrame>({
    write: (frame) => {
      if (framesInFlight >= maxFramesInFlight) {
        frame.close();
        return;
      }
      framesInFlight++;
      post({ type: 'frame', frame }, [frame as unknown as Transferable]);
    },
  });

let processor: VirtualBackground | undefined;
let input: MediaStreamTrack | undefined;

scope.onmessage = async (e: MessageEvent<ToWorkerMessage>) => {
  const message = e.data;
  switch (message.type) {
    case 'start': {
      input = message.track;
      framesInFlight = 0;
      if (!hasTrackApis()) {
        input.stop();
        post({
          type: 'error',
          message: 'MediaStreamTrackProcessor unavailable in workers',
        });
        break;
      }
      try {
        processor = new VirtualBackground(
          input as MediaStreamVideoTrack,
          message.options,
          {
            onStats: (stats) => post({ type: 'stats', stats }),
            onError: (error) =>
              post({ type: 'error', message: messageOf(error) }),
          },
        );
        await processor.startInto(framesToMainThread());
        post({ type: 'started' });
      } catch (error) {
        post({ type: 'error', message: messageOf(error) });
      }
      break;
    }
    case 'update': {
      const { id } = message;
      (processor?.updateOptions(message.options) ?? Promise.resolve()).then(
        () => post({ type: 'updated', id }),
        (error) => post({ type: 'updateError', id, message: messageOf(error) }),
      );
      break;
    }
    case 'frameDone': {
      framesInFlight = Math.max(0, framesInFlight - 1);
      break;
    }
    case 'stop': {
      processor?.stop();
      input?.stop();
      processor = undefined;
      input = undefined;
      post({ type: 'stopped' });
      break;
    }
  }
};
