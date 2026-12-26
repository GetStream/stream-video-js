import type {
  BackgroundBlurLevel,
  BackgroundFilter,
  PlatformSupportFlags,
  SegmentationOptions,
} from '@stream-io/video-filters-web';

export type BackgroundFiltersProps = PlatformSupportFlags & {
  /**
   * A list of URLs to use as background images.
   */
  backgroundImages?: string[];

  /**
   * The background filter to apply to the video (by default).
   * @default undefined no filter applied
   */
  backgroundFilter?: BackgroundFilter;

  /**
   * The URL of the image to use as the background (by default).
   */
  backgroundImage?: string;

  /**
   * The level of blur to apply to the background (by default).
   * @default 'high'.
   */
  backgroundBlurLevel?: BackgroundBlurLevel;

  /**
   * The base path for the MediaPipe files.
   * @default 'https://unpkg.com/@stream-io/video-filters-web/mediapipe'.
   */
  basePath?: string;

  /**
   * The path to the MediaPipe model file.
   * Override this prop to use a custom path to the MediaPipe model file
   * (e.g., if you choose to host it yourself).
   */
  modelFilePath?: string;

  /**
   * When a started filter encounters an error, this callback will be executed.
   * The default behavior (not overridable) is unregistering a failed filter.
   * Use this callback to display UI error message, disable the corresponding stream,
   * or to try registering the filter again.
   */
  onError?: (error: any) => void;

  /**
   * Options for controlling the segmentation mask smoothing in the WebGL shader.
   * Use this to tune the trade-off between mask responsiveness and visual stability.
   */
  segmentationOptions?: SegmentationOptions;
};

/**
 * Represents the possible reasons for background filter performance degradation.
 */
export type PerformanceDegradationReason = 'frame-drop' | 'cpu-throttling';

/**
 * Performance degradation information for background filters.
 *
 * Performance is calculated from a smoothed processed/source FPS ratio to
 * provide stable performance warnings.
 */
export type BackgroundFiltersPerformance = {
  /**
   * Whether performance is currently degraded.
   */
  degraded: boolean;
  /**
   * Reasons for performance degradation.
   */
  reason?: Array<PerformanceDegradationReason>;
};

export type BackgroundFiltersAPI = {
  /**
   * Whether the current platform supports the background filters.
   */
  isSupported: boolean;

  /**
   * Indicates whether the background filters engine is loaded and ready.
   */
  isReady: boolean;

  /**
   * Indicates whether a background filter is applied but not yet active on
   * the camera. Becomes `false` once the filter is registered (or the
   * registration fails).
   */
  isLoading: boolean;

  /**
   * Performance information for background filters.
   */
  performance: BackgroundFiltersPerformance;

  /**
   * Disables all background filters applied to the video.
   */
  disableBackgroundFilter: () => void;

  /**
   * Applies a background blur filter to the video.
   *
   * @param blurLevel the level of blur to apply to the background.
   */
  applyBackgroundBlurFilter: (blurLevel: BackgroundBlurLevel) => void;

  /**
   * Applies a background image filter to the video.
   *
   * @param imageUrl the URL of the image to use as the background.
   */
  applyBackgroundImageFilter: (imageUrl: string) => void;
};

/**
 * The context value for the background filters context.
 */
export type BackgroundFiltersContextValue = BackgroundFiltersProps &
  BackgroundFiltersAPI;
