import { ComponentPropsWithoutRef, useLayoutEffect, useState } from 'react';
import clsx from 'clsx';
import { type HlsPlayback, videoLoggerSystem } from '@stream-io/video-client';
import { useCall, useCallStateHooks } from '@stream-io/video-react-bindings';

/**
 * @beta
 */
export type HlsVideoProps = ComponentPropsWithoutRef<'video'> & {
  refs?: {
    setVideoElement?: (element: HTMLVideoElement | null) => void;
  };
};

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
    let playback: HlsPlayback | undefined;

    import('hls.js')
      .then(({ default: Hls }) => {
        if (cancelled) return;
        playback = call.registerHlsPlayer(Hls, videoElement);
      })
      .catch((err) => {
        videoLoggerSystem
          .getLogger('HlsVideo')
          .error('Failed to start HLS playback', err);
      });

    return () => {
      cancelled = true;
      playback?.unregister();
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
