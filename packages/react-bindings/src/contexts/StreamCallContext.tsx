import type { PropsWithChildren } from 'react';
import { createContext, useContext } from 'react';
import type { Call } from '@stream-io/video-client';
import { SdkErrorObserver } from './SdkErrorObserver';

const StreamCallContext = createContext<Call | undefined>(undefined);

/**
 * The props for the StreamCallProvider component.
 */
export interface StreamCallProviderProps {
  /**
   * The call instance to provide to the component tree.
   */
  call?: Call;
}

/**
 * A provider for the call object.
 */
export const StreamCallProvider = (
  props: PropsWithChildren<StreamCallProviderProps>,
) => {
  const { call, children } = props;
  return (
    <StreamCallContext.Provider value={call}>
      <SdkErrorObserver call={call}>{children}</SdkErrorObserver>
    </StreamCallContext.Provider>
  );
};

/**
 * A hook to get the call object from the closest provider.
 */
export const useCall = () => {
  return useContext(StreamCallContext);
};
