import type React from 'react';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from 'react-native';

import {
  type StreamVideoParticipant,
  type StreamVideoParticipantPatches,
  VisibilityState,
} from '@stream-io/video-client';
import { useCall } from '@stream-io/video-react-bindings';
import { ComponentTestIds } from '../../../constants/TestIds';
import {
  ParticipantView as DefaultParticipantView,
  type ParticipantViewComponentProps,
  type ParticipantViewProps,
} from '../../Participant/ParticipantView';
import type { CallContentProps } from '../CallContent';
import { useTheme } from '../../../contexts';
import {
  calculateParticipantViewSize,
  DEFAULT_NUMBER_OF_COLUMNS,
  getAutoNumberOfColumns,
} from './gridSizing';
import { useIsInPiPMode } from '../../../hooks/useIsInPiPMode';

type FlatListProps = React.ComponentProps<
  typeof FlatList<StreamVideoParticipant>
>;

const VIEWABILITY_CONFIG: FlatListProps['viewabilityConfig'] = {
  waitForInteraction: false,
  itemVisiblePercentThreshold: 60,
};

export type CallParticipantsListComponentProps =
  ParticipantViewComponentProps & {
    /**
     * Component to customize the participant view.
     */
    ParticipantView?: React.ComponentType<ParticipantViewProps> | null;
    /**
     * Forces a participant's video to be mirrored or unmirrored. By default, the video track
     * from the local participant is mirrored, and all other videos are not mirrored.
     */
    mirror?: boolean;
  };

/**
 * Props of the CallParticipantsList component
 */
export type CallParticipantsListProps = CallParticipantsListComponentProps &
  Pick<CallContentProps, 'supportedReactions'> & {
    /**
     * The list of participants to display in the list
     */
    participants: StreamVideoParticipant[];
    /**
     * The number of columns to display in the list of participants while in vertical or horizontal scrolling mode. This property is only used when there are more than 2 participants.
     * When omitted, vertical lists pick between 2 and 4 columns based on the size of the list's container (see `evenGridColumns`),
     * so wide containers (landscape, tablets, large foldable displays) don't stretch the tiles. Horizontal lists default to 2.
     */
    numberOfColumns?: number;
    /**
     * If true, the automatically picked number of columns is always even (2 or 4),
     * so the grid splits down the middle, where foldable devices have their hinge.
     * Ignored when `numberOfColumns` is set or in horizontal mode.
     */
    evenGridColumns?: boolean;
    /**
     * If true, the list will be displayed in horizontal scrolling mode
     */
    horizontal?: boolean;
    /**
     * Check if phone is in landscape mode.
     * This will apply the landscape mode styles to the component.
     */
    landscape?: boolean;
  };

/**
 * This component displays a list of participants in a FlatList.
 * You can use this component to display participants either in a vertical or horizontal scrolling mode.
 * NOTE: this component depends on a flex container to calculate the width and height of the participant view,
 * hence it should be used only in a flex parent container
 */
export const CallParticipantsList = ({
  numberOfColumns: numberOfColumnsProp,
  evenGridColumns,
  horizontal,
  participants,
  ParticipantView = DefaultParticipantView,
  ParticipantLabel,
  ParticipantNetworkQualityIndicator,
  ParticipantReaction,
  ParticipantVideoFallback,
  VideoRenderer,
  supportedReactions,
  landscape,
  mirror,
}: CallParticipantsListProps) => {
  const {
    theme: { callParticipantsList },
  } = useTheme();
  const isInPiPMode = useIsInPiPMode();
  const [containerLayout, setContainerLayout] = useState({
    width: 0,
    height: 0,
  });

  // we use a HashSet to track the currently viewable participants
  // and a separate force update state to rerender the component to inform that the HashSet has changed
  // NOTE: we use set instead of array or object for O(1) lookup, add and delete
  // Lazy ref init: avoids recreating instances on every render (useRef doesn't support initializer fns)
  const viewableParticipantSessionIds = useRef<Set<string>>(null!);
  if (!viewableParticipantSessionIds.current) {
    viewableParticipantSessionIds.current = new Set();
  }
  // Debounced force re-render: coalesces rapid viewability changes into a single
  // re-render 500ms after the last change (drives the FlatList `extraData` below).
  const [forceUpdateValue, forceRender] = useReducer((v: number) => v + 1, 0);
  const forceUpdateTimeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const forceUpdate = useCallback(() => {
    clearTimeout(forceUpdateTimeout.current);
    forceUpdateTimeout.current = setTimeout(forceRender, 500);
  }, []);
  useEffect(() => () => clearTimeout(forceUpdateTimeout.current), []);

  // we use a ref to store the active call object
  // so that it can be used in the onViewableItemsChanged callback
  const activeCall = useCall();
  const activeCallRef = useRef(activeCall);
  activeCallRef.current = activeCall;
  // This is the function that gets called when the user scrolls the list of participants.
  // It updates viewableParticipantSessionIds HashSet with the session IDs
  // of the participants that are currently visible.
  const onViewableItemsChanged = useCallback<
    NonNullable<FlatListProps['onViewableItemsChanged']>
  >(
    ({ viewableItems }) => {
      const participantPatches: StreamVideoParticipantPatches = {};
      let mustUpdate = false;
      const newVisibleParticipantSessionIds = new Set<string>(
        viewableItems.map((v) => v.key),
      );
      const oldVisibleParticipantSessionIds =
        viewableParticipantSessionIds.current;
      const visibilityPatch = (
        videoTrack: VisibilityState,
      ): StreamVideoParticipantPatches[string] => ({
        viewportVisibilityState: {
          videoTrack,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });
      newVisibleParticipantSessionIds.forEach((key) => {
        if (!oldVisibleParticipantSessionIds.has(key)) {
          mustUpdate = true;
          participantPatches[key] = visibilityPatch(VisibilityState.VISIBLE);
        }
      });
      oldVisibleParticipantSessionIds.forEach((key) => {
        if (!newVisibleParticipantSessionIds.has(key)) {
          mustUpdate = true;
          participantPatches[key] = visibilityPatch(VisibilityState.INVISIBLE);
        }
      });
      viewableParticipantSessionIds.current = newVisibleParticipantSessionIds;
      if (mustUpdate) {
        activeCallRef.current?.state.updateParticipants(participantPatches);
        forceUpdate();
      }
    },
    [forceUpdate],
  );

  // NOTE: key must be sessionId always as it is used to track viewable participants
  const keyExtractor = useCallback<NonNullable<FlatListProps['keyExtractor']>>(
    (item) => item.sessionId,
    [],
  );

  const onLayout = useCallback<NonNullable<FlatListProps['onLayout']>>(
    (event) => {
      const { height, width } = event.nativeEvent.layout;
      setContainerLayout((prev) => {
        if (prev.height === height && prev.width === width) {
          return prev;
        }
        return { height, width };
      });
    },
    [],
  );

  // onLayout reports the FlatList's outer width, but the tiles are laid out
  // inside the content container, so its horizontal padding is not available
  const { participantWrapperHorizontal, container } = callParticipantsList;
  const contentHorizontalPadding = Number(container.paddingHorizontal ?? 0) * 2;
  const contentWidth = Math.max(
    0,
    containerLayout.width - contentHorizontalPadding,
  );

  const numberOfColumns =
    numberOfColumnsProp ??
    (horizontal
      ? DEFAULT_NUMBER_OF_COLUMNS
      : getAutoNumberOfColumns({
          containerHeight: containerLayout.height,
          containerWidth: contentWidth,
          participantsLength: participants.length,
          evenGridColumns,
        }));

  const { itemHeight, itemWidth } = calculateParticipantViewSize({
    containerHeight: containerLayout.height,
    containerWidth: contentWidth,
    participantsLength: participants.length,
    numberOfColumns,
    horizontal,
    margin: Number(callParticipantsList.participant.margin ?? 0),
    horizontalMargin: Number(
      participantWrapperHorizontal.marginHorizontal ?? 0,
    ),
  });

  const itemContainerStyle = useMemo<StyleProp<ViewStyle>>(() => {
    const style = {
      width: itemWidth,
      height: itemHeight,
      ...callParticipantsList.participant,
    };
    if (horizontal) {
      return [callParticipantsList.participantWrapperHorizontal, style];
    }
    if (landscape) {
      return [style];
    }
    return style;
  }, [
    itemWidth,
    itemHeight,
    horizontal,
    landscape,
    callParticipantsList.participant,
    callParticipantsList.participantWrapperHorizontal,
  ]);

  const participantProps = useMemo<ParticipantViewComponentProps>(
    () => ({
      ParticipantLabel,
      ParticipantNetworkQualityIndicator,
      ParticipantReaction,
      ParticipantVideoFallback,
      VideoRenderer,
    }),
    [
      ParticipantLabel,
      ParticipantNetworkQualityIndicator,
      ParticipantReaction,
      ParticipantVideoFallback,
      VideoRenderer,
    ],
  );

  const renderItem = useCallback<NonNullable<FlatListProps['renderItem']>>(
    ({ item: participant }) => {
      const isVisible = viewableParticipantSessionIds.current.has(
        participant.sessionId,
      );
      return (
        <>
          {ParticipantView && (
            <ParticipantView
              participant={participant}
              style={itemContainerStyle}
              trackType="videoTrack"
              isVisible={isVisible}
              supportedReactions={supportedReactions}
              mirror={mirror}
              {...participantProps}
            />
          )}
        </>
      );
    },
    [
      ParticipantView,
      itemContainerStyle,
      participantProps,
      supportedReactions,
      mirror,
    ],
  );

  // in vertical mode, only when there are more than 2 participants in a call, the participants should be displayed in a grid
  // else we display them both in a stretched row on the screen
  const shouldWrapByColumns = !!horizontal || participants.length > 2;

  if (!shouldWrapByColumns) {
    return (
      <>
        {participants.map((participant, index) => {
          return (
            ParticipantView && (
              <ParticipantView
                participant={participant}
                style={[
                  styles.flexed,
                  isInPiPMode ? null : callParticipantsList.participantNoGrid,
                ]}
                trackType="videoTrack"
                key={keyExtractor(participant, index)}
                supportedReactions={supportedReactions}
                mirror={mirror}
                {...participantProps}
              />
            )
          );
        })}
      </>
    );
  }

  return (
    <FlatList
      contentContainerStyle={callParticipantsList.container}
      onLayout={onLayout}
      key={!horizontal ? numberOfColumns : undefined} // setting numColumns as key is a strict requirement of react-native to support changing numColumns on the fly
      data={participants}
      keyExtractor={keyExtractor}
      viewabilityConfig={VIEWABILITY_CONFIG}
      onViewableItemsChanged={onViewableItemsChanged}
      renderItem={renderItem}
      numColumns={!horizontal ? numberOfColumns : undefined}
      horizontal={horizontal}
      showsHorizontalScrollIndicator={false}
      extraData={`${forceUpdateValue}`} // this is important to force re-render when visibility changes
      testID={ComponentTestIds.CALL_PARTICIPANTS_LIST}
    />
  );
};

const styles = StyleSheet.create({
  flexed: {
    flex: 1,
  },
});
