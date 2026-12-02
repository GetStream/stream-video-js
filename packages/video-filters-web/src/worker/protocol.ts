import type {
  BackgroundEffectOptions,
  BackgroundOptions,
  PerformanceStats,
} from '../types';

/**
 * Messages from the main thread to the worker.
 * The input track is transferred with `start`, and `frameDone` follows each
 * `frame` once the main thread is done with it.
 */
export type ToWorkerMessage =
  | { type: 'start'; track: MediaStreamTrack; options: BackgroundOptions }
  | { type: 'update'; id: number; options: BackgroundEffectOptions }
  | { type: 'frameDone' }
  | { type: 'stop' };

/**
 * Messages from the worker to the main thread.
 * Each processed frame is transferred with `frame`.
 */
export type FromWorkerMessage =
  | { type: 'started' }
  | { type: 'frame'; frame: VideoFrame }
  | { type: 'stats'; stats: PerformanceStats }
  | { type: 'error'; message: string }
  | { type: 'updated'; id: number }
  | { type: 'updateError'; id: number; message: string }
  | { type: 'stopped' };
