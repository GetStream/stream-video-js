import type { ComponentType, PropsWithChildren } from 'react';
import type { StreamCallProviderProps } from '@stream-io/video-react-bindings';
import { StreamCallProvider } from '@stream-io/video-react-bindings';

// re-exporting the StreamCallProvider as StreamCall
export const StreamCall: ComponentType<
  PropsWithChildren<StreamCallProviderProps>
> = StreamCallProvider;

StreamCall.displayName = 'StreamCall';
