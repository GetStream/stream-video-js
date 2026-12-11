import { ComponentPropsWithoutRef, useLayoutEffect, useState } from 'react';
import clsx from 'clsx';
import { videoLoggerSystem } from '@stream-io/video-client';
import { useCall, useCallStateHooks } from '@stream-io/video-react-bindings';

export type HlsVideoProps = ComponentPropsWithoutRef<'video'> & {
  refs?: {
    setVideoElement?: (element: HTMLVideoElement | null) => void;
  };
};

/**
 * Renders the call's HLS stream, when the backend sent this viewer to HLS at
 * join time. The playlist comes from the call, not from props.
 *
 * Render one `<HlsVideo />` per call: one element plays the stream at a
 * time, so rendering another restarts playback in it and stops the previous
 * one. See `call.bindHlsVideoElement()`.
 *
 * The stream keeps playing when headphones are taken out or a media key
 * pauses it, except with `controls` or in Picture-in-Picture.
 */
export const HlsVideo = ({ className, refs, ...rest }: HlsVideoProps) => {
  const call = useCall();
  const { usePlaybackType } = useCallStateHooks();
  const isHls = usePlaybackType().type === 'hls';
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!call || !videoElement || !isHls) return;

    let cancelled = false;
    let unbind: (() => void) | undefined;

    import('hls.js')
      .then(({ default: Hls }) => {
        if (cancelled) return;
        unbind = call.bindHlsVideoElement(videoElement, Hls);
      })
      .catch((err) => {
        videoLoggerSystem
          .getLogger('HlsVideo')
          .error('Failed to start HLS playback', err);
      });

    return () => {
      cancelled = true;
      unbind?.();
    };
  }, [call, videoElement, isHls]);

  return (
    <video
      playsInline
      {...rest}
      className={clsx('str-video__hls-video', className)}
      ref={(element) => {
        setVideoElement(element);
        refs?.setVideoElement?.(element);
      }}
    />
  );
};
