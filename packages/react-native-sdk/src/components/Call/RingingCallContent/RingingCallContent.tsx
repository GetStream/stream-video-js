import { CallingState } from '@stream-io/video-client';
import { useCall, useCallCallingState } from '@stream-io/video-react-bindings';
import type React from 'react';
import { useRef } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import {
  type CallContentProps,
  CallContent as DefaultCallContent,
} from '../CallContent';
import {
  IncomingCall as DefaultIncomingCall,
  type IncomingCallProps,
} from './IncomingCall';
import {
  OutgoingCall as DefaultOutgoingCall,
  type OutgoingCallProps,
} from './OutgoingCall';
import {
  type CallLeftIndicatorProps,
  CallLeftIndicator as DefaultCallLeftIndicator,
} from './CallLeftIndicator';
import {
  type CallPreparingIndicatorProps,
  CallPreparingIndicator as DefaultCallPreparingIndicator,
} from './CallPreparingIndicator';
import { useTheme } from '../../../contexts';
import type { Insets } from '../../../theme/types';

/**
 * Props for the RingingCallContent component
 */
export type RingingCallContentProps = {
  /**
   * Prop to customize the IncomingCall component in the RingingCallContent.
   */
  IncomingCall?: React.ComponentType<IncomingCallProps> | null;
  /**
   * Prop to customize the OutgoingCall component in the RingingCallContent.
   */
  OutgoingCall?: React.ComponentType<OutgoingCallProps> | null;
  /**
   * Prop to customize the accepted CallContent component in the RingingCallContent. This is shown after the call is accepted.
   */
  CallContent?: React.ComponentType<CallContentProps> | null;
  /**
   * Prop to override the component shown when the call is left.
   */
  CallLeftIndicator?: React.ComponentType<CallLeftIndicatorProps> | null;
  /**
   * Prop to override the component shown while the call is being created.
   */
  CallPreparingIndicator?: React.ComponentType<CallPreparingIndicatorProps> | null;
  /**
   * Check if device is in landscape mode.
   * This will apply the landscape mode styles to the component.
   */
  landscape?: boolean;
  /**
   * Callback to handle the back icon press event
   * in CallLeftIndicator component.
   */
  onBackPress?: () => void;
  /**
   * Safe-area insets, applied as padding to whichever ringing screen is
   * showing.
   */
  insets?: Insets;
};

const RingingCallPanel = ({
  IncomingCall = DefaultIncomingCall,
  OutgoingCall = DefaultOutgoingCall,
  CallContent = DefaultCallContent,
  CallLeftIndicator = DefaultCallLeftIndicator,
  CallPreparingIndicator = DefaultCallPreparingIndicator,
  landscape,
  onBackPress,
  insets,
  callingState,
}: RingingCallContentProps & { callingState: CallingState }) => {
  const insetStyle: ViewStyle | undefined = insets && {
    paddingTop: insets.top,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };

  const hasJoinedRef = useRef(false);
  const call = useCall();
  const isCallCreatedByMe = call?.isCreatedByMe;

  if (callingState === CallingState.JOINED) {
    hasJoinedRef.current = true;
  }

  if (callingState === CallingState.IDLE) {
    return (
      CallPreparingIndicator && (
        <CallPreparingIndicator onBackPress={onBackPress} style={insetStyle} />
      )
    );
  }

  const isPreJoin =
    callingState === CallingState.RINGING ||
    (callingState === CallingState.JOINING && !hasJoinedRef.current);

  if (isPreJoin) {
    return isCallCreatedByMe
      ? OutgoingCall && <OutgoingCall style={insetStyle} />
      : IncomingCall && (
          <IncomingCall
            landscape={landscape}
            isConnecting={callingState === CallingState.JOINING}
            style={insetStyle}
          />
        );
  }

  if (callingState === CallingState.LEFT) {
    return (
      CallLeftIndicator && (
        <CallLeftIndicator onBackPress={onBackPress} style={insetStyle} />
      )
    );
  }

  return CallContent && <CallContent landscape={landscape} />;
};

/**
 * Component to show the Incoming, Outgoing and CalContent component depending upon the Call states when the call is in ringing mode.
 */
export const RingingCallContent = (props: RingingCallContentProps) => {
  const {
    theme: { ringingCallContent },
  } = useTheme();
  const callingState = useCallCallingState();

  return (
    <View style={[StyleSheet.absoluteFill, ringingCallContent?.container]}>
      <RingingCallPanel {...props} callingState={callingState} />
    </View>
  );
};
