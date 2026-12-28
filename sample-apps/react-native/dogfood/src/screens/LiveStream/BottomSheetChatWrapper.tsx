import {
  FollowerCount,
  LiveIndicator,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import type React from 'react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import {
  BottomSheetModal,
  BottomSheetModalProvider,
  BottomSheetView,
  useBottomSheetInternal,
} from '@gorhom/bottom-sheet';
import {
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {
  Channel,
  MessageComposer,
  MessageList,
  useChatContext,
} from 'stream-chat-react-native';
import type { Channel as ChannelType } from 'stream-chat';
import { Cross } from '../../assets/Cross';
import { FlatList as GestureHandlerFlatlist } from 'react-native-gesture-handler';

/**
 * Patch the safe area insets to have a default bottom value if the bottom insets are not provided.
 */
const patchSafeAreaInsets = (insets: { top: number; bottom: number }) => {
  return {
    top: insets.top,
    bottom: insets.bottom ? insets.bottom : 8,
  };
};

const BottomSheetHandleComponent = ({ onClose }: { onClose: () => void }) => {
  const styles = useStyles();
  return (
    <View style={styles.handleContainer}>
      <Text style={styles.handleText}>Live Chat</Text>
      <View style={styles.liveContainer}>
        <LiveIndicator isLive={true} />
        <FollowerCount />
      </View>
      <TouchableOpacity onPress={onClose}>
        <Cross color={styles.icon.color} style={styles.handleCloseButton} />
      </TouchableOpacity>
    </View>
  );
};

type Props = React.PropsWithChildren<{
  onBottomSheetClose: () => void;
  onBottomSheetOpen: () => void;
  callId: string;
  ref?: React.Ref<BottomSheetWrapperMethods>;
}>;

export type BottomSheetWrapperMethods = {
  open: () => void;
  close: () => void;
};

/**
 * A common wrapper component that wraps the chat component in a bottom sheet.
 * This component is used in both the host and viewer live stream screens.
 */
const BottomSheetChatWrapper = (props: Props) => {
  const { onBottomSheetClose, onBottomSheetOpen, callId, children, ref } =
    props;
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const safeAreaInsets = patchSafeAreaInsets(useSafeAreaInsets());
  const { client: chatClient } = useChatContext();
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const styles = useStyles();

  const snapPoints = useMemo(() => {
    if (windowHeight >= windowWidth) {
      return ['50%'];
    } else {
      return ['75%'];
    }
  }, [windowHeight, windowWidth]);
  const sheetHeight = windowHeight - safeAreaInsets.top - safeAreaInsets.bottom;
  const currentPosition = useSharedValue(sheetHeight);

  const animatedStyles = useAnimatedStyle(() => {
    return {
      height: currentPosition.value,
    };
  });

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index === -1) {
        onBottomSheetClose();
        currentPosition.value = withTiming(sheetHeight);
      } else {
        onBottomSheetOpen();
        currentPosition.value = withTiming(sheetHeight * 0.5);
      }
    },
    [currentPosition, sheetHeight, onBottomSheetClose, onBottomSheetOpen],
  );

  // on portrait and landscape mode switch, close the bottom sheet if it was open
  useEffect(() => {
    bottomSheetModalRef.current?.forceClose();
    setTimeout(() => {
      // also reset the height, small delay added to wait for close to happen
      currentPosition.value = withTiming(sheetHeight);
    }, 1000);
  }, [currentPosition, sheetHeight]);

  const chatChannel = useMemo(() => {
    return chatClient.channel('livestream', callId);
  }, [callId, chatClient]);

  // This function is to bring back the bottom sheet to the initial snap point for iOS when the focus is outside message input
  const focusOutsideMessageInput = () => {
    bottomSheetModalRef.current?.snapToIndex(0);
  };

  useImperativeHandle(ref, () => ({
    open: () => {
      bottomSheetModalRef.current?.present();
    },
    close: () => {
      bottomSheetModalRef.current?.close();
    },
  }));

  const CustomBottomSheetHandleComponent = useCallback(() => {
    return (
      <BottomSheetHandleComponent
        onClose={() => {
          // close the bottom sheet
          bottomSheetModalRef.current?.close();
        }}
      />
    );
  }, []);

  return (
    <BottomSheetModalProvider>
      <View
        style={[
          styles.container,
          {
            paddingTop: safeAreaInsets.top,
            paddingBottom: safeAreaInsets.bottom,
          },
        ]}
      >
        <Animated.View style={animatedStyles}>{children}</Animated.View>
      </View>
      <BottomSheetModal
        enablePanDownToClose={true}
        handleComponent={CustomBottomSheetHandleComponent}
        ref={bottomSheetModalRef}
        snapPoints={snapPoints}
        onChange={handleSheetChanges}
      >
        <BottomSheetView
          style={[
            styles.chatBottomSheetContainer,
            { paddingBottom: safeAreaInsets.bottom },
          ]}
        >
          <LivestreamChat
            channel={chatChannel}
            focusOutsideMessageInput={focusOutsideMessageInput}
          />
        </BottomSheetView>
      </BottomSheetModal>
    </BottomSheetModalProvider>
  );
};

BottomSheetChatWrapper.displayName = 'BottomSheetChatWrapper';

type LivestreamChatProps = {
  channel: ChannelType;
  focusOutsideMessageInput: () => void;
};

const LivestreamChat = ({
  channel,
  focusOutsideMessageInput,
}: LivestreamChatProps) => {
  const { animatedKeyboardState, textInputNodesRef } = useBottomSheetInternal();
  const styles = useStyles();

  /**
   * Mirrors the focus/blur handling of the library's own BottomSheetTextInput
   * (https://github.com/gorhom/react-native-bottom-sheet/blob/master/src/components/bottomSheetTextInput/BottomSheetTextInput.tsx)
   * by driving the sheet's keyboard target, so the keyboard does not hide the
   * chat input inside the bottom sheet.
   * The tip in https://ui.gorhom.dev/components/bottom-sheet/keyboard-handling/ is followed.
   */
  useEffect(() => {
    return () => {
      animatedKeyboardState.set((state) => ({ ...state, target: undefined }));
    };
  }, [animatedKeyboardState]);

  return (
    <View style={styles.chatContainer}>
      <Channel
        // On Android, the default behaviour is as expected so we do not need to apply the fix to the text input to work with keyboard.
        additionalTextInputProps={
          Platform.OS === 'ios'
            ? {
                onBlur: (e) => {
                  const target = e.nativeEvent.target;
                  if (target != null) {
                    textInputNodesRef.current.delete(target);
                  }
                  animatedKeyboardState.set((state) => ({
                    ...state,
                    target: undefined,
                  }));
                  focusOutsideMessageInput();
                },
                onFocus: (e) => {
                  const target = e.nativeEvent.target;
                  if (target != null) {
                    textInputNodesRef.current.add(target);
                    animatedKeyboardState.set((state) => ({
                      ...state,
                      target,
                    }));
                  }
                },
              }
            : {}
        }
        // Hides the sticky date header component on the top of the MessageList
        hideStickyDateHeader={true}
        channel={channel}
        onLongPressMessage={() => null}
      >
        {/**
         * GestureHandler FlatList needs to be passed for scrolling to work inside bottom sheet
         * ref: https://ui.gorhom.dev/components/bottom-sheet/troubleshooting/#adding-horizontal-flatlist-or-scrollview-is-not-working-properly-on-android
         */}
        {/* @ts-expect-error typing error is expected and can be ignored */}
        <MessageList FlatList={GestureHandlerFlatlist} />
        <MessageComposer />
      </Channel>
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { semantics },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: semantics.backgroundCoreApp,
        },
        chatBottomSheetContainer: {
          flex: 1,
          alignItems: 'center',
          backgroundColor: semantics.backgroundCoreApp,
        },
        chatContainer: {
          width: '100%',
        },
        handleContainer: {
          flexDirection: 'row',
          flex: 1,
          paddingHorizontal: 10,
          paddingVertical: 5,
          justifyContent: 'space-between',
          alignItems: 'center',
          backgroundColor: semantics.backgroundCoreApp,
        },
        handleCloseButton: {
          height: 16,
          width: 16,
        },
        handleText: {
          fontSize: 16,
          fontWeight: 'bold',
          color: semantics.textPrimary,
        },
        liveContainer: {
          flexDirection: 'row',
        },
        icon: {
          color: semantics.textPrimary,
        },
      }),
    [semantics],
  );
};

export default BottomSheetChatWrapper;
