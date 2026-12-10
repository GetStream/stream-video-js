import {
  BACKGROUND_BLUR_MAP,
  BackgroundEffectOptions,
  BackgroundOptions,
  BackgroundProcessor,
  SegmenterOptions,
  VideoTrackProcessorHooks,
} from './types';
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { WebGLRenderer } from './WebGLRenderer';
import { packageName, version } from './version';
import { BaseVideoProcessor } from './BaseVideoProcessor';

/**
 * Wraps a video MediaStreamTrack in a real-time processing pipeline.
 * Incoming frames are processed through a transformer and re-emitted
 * on a new MediaStreamVideoTrack for downstream consumption.
 */
export class VirtualBackground
  extends BaseVideoProcessor
  implements BackgroundProcessor
{
  private segmenter: ImageSegmenter | null = null;
  private isSegmenterReady = false;
  private webGlRenderer!: WebGLRenderer;

  private opts!: SegmenterOptions;

  private lastFrameTime = -1;
  private lastSegmentationTime = -1;

  constructor(
    track: MediaStreamVideoTrack,
    private options: BackgroundOptions = {},
    hooks: VideoTrackProcessorHooks = {},
  ) {
    super(track, hooks);
  }

  async updateOptions(options: BackgroundEffectOptions): Promise<void> {
    const { basePath, modelPath } = this.options;
    const previous = this.options;
    const next = { basePath, modelPath, ...options };
    this.options = next;
    try {
      const opts = await this.initializeSegmenterOptions();
      if (this.options === next) {
        const previousMedia = this.opts?.backgroundSource?.media;
        this.opts = opts;
        if (
          previousMedia instanceof ImageBitmap &&
          previousMedia !== opts.backgroundSource?.media
        ) {
          previousMedia.close();
        }
      }
    } catch (error) {
      if (this.options === next) this.options = previous;
      throw error;
    }
  }

  protected async initialize(): Promise<void> {
    this.webGlRenderer = new WebGLRenderer(this.canvas);

    await this.initializeSegmenter();
  }

  private async initializeSegmenter() {
    try {
      this.opts = await this.initializeSegmenterOptions();

      const basePath =
        this.options.basePath ||
        `https://unpkg.com/${packageName}@${version}/mediapipe`;

      const model =
        this.options.modelPath ||
        `${basePath}/models/selfie_segmenter_landscape.tflite`;

      const fileset = await FilesetResolver.forVisionTasks(`${basePath}/wasm`);
      if (this.abortController.signal.aborted) return;

      const segmenter = await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: model, delegate: 'GPU' },
        runningMode: 'VIDEO',
        outputCategoryMask: true,
        outputConfidenceMasks: true,
        canvas: this.canvas,
      });

      // stop() ran while the segmenter was loading and has already cleaned up.
      if (this.abortController.signal.aborted) {
        segmenter.close();
        return;
      }

      this.segmenter = segmenter;
      this.isSegmenterReady = true;
    } catch (error) {
      this.isSegmenterReady = false;
      // Failures after stop() come from the released context, not a real fault.
      if (this.abortController.signal.aborted) return;
      this.hooks.onError?.(error);
      throw error;
    }
  }

  protected async transform(frame: VideoFrame): Promise<VideoFrame> {
    const currentTime = frame.timestamp;
    // A repeated frame (same timestamp) isn't segmented again. Sources that
    // don't timestamp their frames at all (every frame 0) are processed.
    const hasNewFrame = currentTime === 0 || currentTime !== this.lastFrameTime;
    this.lastFrameTime = currentTime;

    if (hasNewFrame && this.isSegmenterReady && this.segmenter) {
      const start = performance.now();
      await this.segmentAndRender(frame);
      this.updateStats(performance.now() - start);
    }

    return new VideoFrame(this.canvas, { timestamp: frame.timestamp });
  }

  /**
   * Segments the frame and renders it with the resulting masks. The render
   * happens inside the MediaPipe callback: the mask textures belong to the
   * segmenter and are only valid until the callback returns.
   */
  private segmentAndRender(frame: VideoFrame): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // MediaPipe requires strictly increasing timestamps; two frames in the
      // same millisecond would otherwise kill the graph.
      const timestamp = Math.max(
        Math.floor(performance.now()),
        this.lastSegmentationTime + 1,
      );
      this.lastSegmentationTime = timestamp;
      try {
        this.segmenter!.segmentForVideo(frame, timestamp, (result) => {
          try {
            this.webGlRenderer.render(
              frame,
              this.opts,
              result.categoryMask?.getAsWebGLTexture(),
              result.confidenceMasks?.[0]?.getAsWebGLTexture(),
            );
          } catch (err) {
            console.error('[virtual-background] segmentation error:', err);
            this.hooks.onError?.(err);
          } finally {
            result.close();
            resolve();
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  private async initializeSegmenterOptions(): Promise<SegmenterOptions> {
    const isSelfieMode = this.options.modelPath
      ? this.options.modelPath.includes('selfie_segmenter')
      : true;

    if (this.options.backgroundFilter === 'image') {
      const source = await this.loadBackground(this.options.backgroundImage);
      return {
        backgroundSource: source,
        bgBlur: 0,
        bgBlurRadius: 0,
        isSelfieMode,
        segmentationOptions: this.options.segmentationOptions,
      };
    }

    const blurLevel = this.options.backgroundBlurLevel;
    const strength =
      typeof blurLevel === 'string'
        ? BACKGROUND_BLUR_MAP[blurLevel]
        : Math.round(blurLevel ?? 5);

    return {
      backgroundSource: undefined,
      bgBlur: Math.min(strength * 1.5, 20),
      bgBlurRadius: Math.min(strength, 10),
      isSelfieMode,
      segmentationOptions: this.options.segmentationOptions,
    };
  }

  private async loadBackground(url?: string) {
    if (!url) return null;

    const current = this.opts?.backgroundSource;
    if (current?.url === url) return current;

    const result = await fetch(url, { signal: this.abortController.signal });
    if (!result.ok) {
      throw new Error(
        `[virtual-background] Failed to load background image: ${result.status} ${result.statusText}`,
      );
    }

    return {
      type: 'image',
      media: await createImageBitmap(await result.blob()),
      url,
    };
  }

  protected onStop(): void {
    this.destroySegmenter();
    this.webGlRenderer?.close();
  }

  private destroySegmenter() {
    this.segmenter?.close();
    this.segmenter = null;
    this.isSegmenterReady = false;
  }

  protected get processorName() {
    return 'background-processor';
  }
}
