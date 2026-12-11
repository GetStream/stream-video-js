/**
 * Interactive QA screen for the CocoaPods vs Swift Package Manager comparison (see SPM-QA.md).
 * Same JS in both modes: imports only the SDK, the Stream libs and the deps linked under SPM
 * (svg, netinfo, gesture-handler, reanimated, safe-area-context); never dogfood `src/` modules
 * that pull mmkv, navigation, chat, notifee or firebase.
 * Every action logs `STREAM_QA <feature> ok|fail <detail>` (see ./qaLog.js).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Spec as StreamVideoReactNativeSpec } from '@stream-io/video-react-native-sdk/src/native/NativeStreamVideoReactNative';
import {
  Button,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TurboModuleRegistry,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {
  BackgroundFiltersProvider,
  type Call,
  type CallContentProps,
  type StreamVideoClient,
  CallContent,
  CallingState,
  NoiseCancellationProvider,
  RingingCallContent,
  ScreenShareToggleButton,
  StreamCall,
  StreamVideo,
  callManager,
  useBackgroundFilters,
  useCall,
  useCallCallingState,
  useCalls,
  useIsInPiPMode,
  useNoiseCancellation,
  useStreamVideoClient,
} from '@stream-io/video-react-native-sdk';
import { CallingxModule } from '@stream-io/react-native-callingx';
import { qaLog, qaRun, stringify, useLastQaResult } from './qaLog';
import { QA_AUTOJOIN } from './qaConfig';
import {
  QA_ENVIRONMENT,
  clearStoredUserId,
  createClient,
  getStoredUserId,
  getUseLiveCommunicationKit,
  randomUserId,
  setUseLiveCommunicationKit,
} from './session';

const DEFAULT_CALL_ID = 'spm-qa';
const backgroundImage = require('../src/assets/backgrounds/amsterdam-1.jpg');

const newCallId = () => `spm-qa-${Math.random().toString(36).slice(2, 10)}`;

const getStreamVideoModule = () =>
  TurboModuleRegistry.get<StreamVideoReactNativeSpec>('StreamVideoReactNative');

const readThermalState = () => {
  const nativeModule = getStreamVideoModule();
  if (!nativeModule)
    throw new Error('StreamVideoReactNative is not registered');
  return nativeModule.currentThermalState();
};

const useThermalStateLog = () => {
  useEffect(() => {
    const nativeModule = getStreamVideoModule();
    if (typeof nativeModule?.onThermalStateChanged !== 'function') return;
    const subscription = nativeModule.onThermalStateChanged((state) =>
      qaLog('thermal', true, `changed ${state}`),
    );
    return () => subscription?.remove?.();
  }, []);
};

const LastResult = () => {
  const last = useLastQaResult();
  return (
    <Text style={styles.lastResult} numberOfLines={3} selectable>
      {last || 'No QA action yet'}
    </Text>
  );
};

const QaButton = ({
  title,
  onPress,
}: {
  title: string;
  onPress: () => void;
}) => (
  <View style={styles.button}>
    <Button title={title} onPress={onPress} />
  </View>
);

/** Audio routing, thermal state: usable in and out of a call. */
const DeviceButtons = () => (
  <>
    <QaButton
      title="Speaker on"
      onPress={() =>
        qaRun('audio-speaker', () =>
          callManager.speaker.setForceSpeakerphoneOn(true),
        )
      }
    />
    <QaButton
      title="Speaker off"
      onPress={() =>
        qaRun('audio-earpiece', () =>
          callManager.speaker.setForceSpeakerphoneOn(false),
        )
      }
    />
    <QaButton
      title="Route picker"
      onPress={() =>
        qaRun('audio-route-picker', () => callManager.ios.showDeviceSelector())
      }
    />
    <QaButton
      title="Audio status"
      onPress={() =>
        qaRun('audio-status', async () => {
          const status = await callManager.audioDevices.getStatus();
          return `${status.currentEndpointType} ${status.devices
            .map((d) => `${d.type}:${d.name}`)
            .join(',')}`;
        })
      }
    />
    <QaButton
      title="Thermal"
      onPress={() => qaRun('thermal', readThermalState)}
    />
  </>
);

/** In-call debug panel: needs StreamCall + BackgroundFiltersProvider + NoiseCancellationProvider. */
const CallDebugPanel = () => {
  const call = useCall();
  const {
    isEnabled,
    isSupported,
    deviceSupportsAdvancedAudioProcessing,
    setEnabled,
  } = useNoiseCancellation();
  const {
    applyBackgroundBlurFilter,
    applyBackgroundImageFilter,
    disableAllFilters,
    currentBackgroundFilter,
    isSupported: filtersSupported,
  } = useBackgroundFilters();
  const isInPiPMode = useIsInPiPMode();

  const ncInitial = useRef(true);
  useEffect(() => {
    if (ncInitial.current) {
      ncInitial.current = false;
      return;
    }
    qaLog('nc', true, `enabled=${isEnabled}`);
  }, [isEnabled]);

  const filterInitial = useRef(true);
  useEffect(() => {
    if (filterInitial.current) {
      filterInitial.current = false;
      return;
    }
    qaLog(
      'filters',
      true,
      `current=${stringify(currentBackgroundFilter ?? null)}`,
    );
  }, [currentBackgroundFilter]);

  const pipInitial = useRef(true);
  useEffect(() => {
    if (pipInitial.current) {
      pipInitial.current = false;
      return;
    }
    qaLog('pip', true, isInPiPMode ? 'entered' : 'exited');
  }, [isInPiPMode]);

  return (
    <ScrollView
      style={styles.panel}
      contentContainerStyle={styles.panelContent}
    >
      <LastResult />
      <View style={styles.row}>
        <QaButton
          title={`NC ${isEnabled ? 'off' : 'on'}`}
          onPress={() => {
            if (!isSupported) {
              qaLog(
                'nc',
                false,
                `not supported (deviceSupportsAdvancedAudioProcessing=${deviceSupportsAdvancedAudioProcessing})`,
              );
              return;
            }
            qaRun('nc-toggle', () => setEnabled((value) => !value));
          }}
        />
        <QaButton
          title="Blur"
          onPress={() => {
            if (!filtersSupported)
              return qaLog('filters', false, 'not supported');
            qaRun('filters-blur', () => applyBackgroundBlurFilter('heavy'));
          }}
        />
        <QaButton
          title="Virtual bg"
          onPress={() => {
            if (!filtersSupported)
              return qaLog('filters', false, 'not supported');
            qaRun('filters-image', () =>
              applyBackgroundImageFilter(backgroundImage),
            );
          }}
        />
        <QaButton
          title="Filters off"
          onPress={() => qaRun('filters-off', () => disableAllFilters())}
        />
        <DeviceButtons />
        <QaButton
          title="Leave"
          onPress={() => qaRun('leave', () => call?.leave())}
        />
      </View>
      <View style={styles.row}>
        <Text>Screen share (broadcast + audio):</Text>
        <ScreenShareToggleButton
          screenShareOptions={{ type: 'broadcast', includeAudio: true }}
          onScreenShareStartedHandler={() =>
            qaLog('screenshare', true, 'started')
          }
          onScreenShareStoppedHandler={() =>
            qaLog('screenshare', true, 'stopped')
          }
        />
      </View>
      <Text>PiP: background the app during a call (auto-enters PiP).</Text>
    </ScrollView>
  );
};

/** Logs call events (except participant count updates) and each calling-state change of the call in context. */
const CallEventsLogger = () => {
  const call = useCall();
  const callingState = useCallCallingState();
  useEffect(() => {
    if (!call) return;
    return call.on('all', (event: { type: string }) => {
      // Sent on every SFU health check: too noisy for the QA log.
      if (event.type === 'call.session_participant_count_updated') return;
      qaLog('event', true, `${call.cid} ${event.type}`);
    });
  }, [call]);
  useEffect(() => {
    qaLog('calling-state', true, `${call?.cid} ${callingState}`);
  }, [call, callingState]);
  return null;
};

const InCallContent = (props: CallContentProps) => (
  <BackgroundFiltersProvider>
    <NoiseCancellationProvider>
      <View style={styles.flex}>
        <View style={styles.flex}>
          <CallContent {...props} />
        </View>
        <CallDebugPanel />
      </View>
    </NoiseCancellationProvider>
  </BackgroundFiltersProvider>
);

/** Incoming/outgoing ringing calls (in-app or accepted from CallKit / LiveCommunicationKit). */
const RingingCall = ({ call }: { call: Call }) => {
  const insets = useSafeAreaInsets();
  useEffect(() => {
    qaLog(
      'ring',
      true,
      `${call.isCreatedByMe ? 'outgoing' : 'incoming'} ${call.cid}`,
    );
    return () => {
      if (call.state.callingState !== CallingState.LEFT) {
        call.leave().catch(() => {});
      }
    };
  }, [call]);
  return (
    <StreamCall call={call}>
      <CallEventsLogger />
      <View style={StyleSheet.absoluteFill}>
        <RingingCallContent CallContent={InCallContent} insets={insets} />
      </View>
    </StreamCall>
  );
};

/** Joined (non-ringing) call: clears itself once the call is left. */
const ActiveCall = ({ call, onLeft }: { call: Call; onLeft: () => void }) => {
  const insets = useSafeAreaInsets();
  return (
    <StreamCall call={call}>
      <CallEventsLogger />
      <LeftWatcher onLeft={onLeft} />
      <View
        style={[
          styles.flex,
          { paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
      >
        <InCallContent onHangupCallHandler={onLeft} />
      </View>
    </StreamCall>
  );
};

const LeftWatcher = ({ onLeft }: { onLeft: () => void }) => {
  const callingState = useCallCallingState();
  useEffect(() => {
    if (callingState === CallingState.LEFT) onLeft();
  }, [callingState, onLeft]);
  return null;
};

/** iOS Recents (`callsHistory`): ring the original call's members again in a new call. */
const useCallBackRequested = () => {
  const client = useStreamVideoClient();
  useEffect(() => {
    if (!client) return;
    const subscription = CallingxModule.addEventListener(
      'callBackRequested',
      ({ callId, isVideo }) =>
        qaRun('callback', async () => {
          const [callType] = callId.split(':');
          const { calls } = await client.queryCalls({
            filter_conditions: { cid: callId },
            limit: 1,
            watch: false,
          });
          const [original] = calls;
          if (!original) throw new Error(`call not found ${callId}`);
          const members = original.state.members.map((m) => ({
            user_id: m.user_id,
          }));
          const call = client.call(callType, newCallId());
          await call.getOrCreate({
            ring: true,
            video: isVideo,
            data: { members },
          });
          return `${callId} -> ${call.cid}`;
        }),
    );
    return () => subscription.remove();
  }, [client]);
};

type LobbyProps = {
  userId: string;
  onJoin: (callId: string) => void;
  onDisconnect: () => void;
};

const Lobby = ({ userId, onJoin, onDisconnect }: LobbyProps) => {
  const client = useStreamVideoClient();
  const [callId, setCallId] = useState(DEFAULT_CALL_ID);
  const [ringUserId, setRingUserId] = useState('');
  const useLck = getUseLiveCommunicationKit();

  const ring = () =>
    qaRun('ring-start', async () => {
      if (!client) throw new Error('not connected');
      const callee = ringUserId.trim();
      if (!callee) throw new Error('enter a user id to ring');
      const call = client.call('default', newCallId());
      await call.getOrCreate({
        ring: true,
        video: true,
        data: { members: [{ user_id: userId }, { user_id: callee }] },
      });
      return `${call.cid} -> ${callee}`;
    });

  return (
    <ScrollView contentContainerStyle={styles.lobby}>
      <Text style={styles.title}>Stream QA ({QA_ENVIRONMENT})</Text>
      <Text selectable>User: {userId}</Text>
      <LastResult />
      <Text>Call id</Text>
      <TextInput
        style={styles.input}
        value={callId}
        onChangeText={setCallId}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <QaButton title="Join" onPress={() => onJoin(callId.trim())} />
      <Text>Ring user id</Text>
      <TextInput
        style={styles.input}
        value={ringUserId}
        onChangeText={setRingUserId}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <QaButton title="Ring user" onPress={ring} />
      <View style={styles.row}>
        <DeviceButtons />
      </View>
      <QaButton
        title={`Backend: ${useLck ? 'LiveCommunicationKit' : 'CallKit'} (switch, relaunch)`}
        onPress={() => {
          setUseLiveCommunicationKit(!useLck);
          qaLog(
            'backend',
            true,
            `${useLck ? 'callkit' : 'lck'} after relaunch`,
          );
        }}
      />
      <QaButton title="Disconnect" onPress={onDisconnect} />
    </ScrollView>
  );
};

const Main = ({
  userId,
  onDisconnect,
}: {
  userId: string;
  onDisconnect: () => void;
}) => {
  const client = useStreamVideoClient();
  const ringingCall = useCalls()
    .filter((c) => c.ringing)
    .at(-1);
  const [activeCall, setActiveCall] = useState<Call | undefined>(undefined);
  useCallBackRequested();
  useThermalStateLog();

  const join = useCallback(
    (callId: string, options?: { withoutDevices?: boolean }) =>
      qaRun('join', async () => {
        if (!client) throw new Error('not connected');
        const call = client.call('default', callId);
        if (options?.withoutDevices) {
          // Simulator auto-join: no camera, and the mic permission prompt would block the join's
          // device setup.
          await call.camera.disable();
          await call.microphone.disable();
        }
        await call.join({ create: true });
        setActiveCall(call);
        return call.cid;
      }),
    [client],
  );
  const onLeft = useCallback(() => setActiveCall(undefined), []);

  const autoJoined = useRef(false);
  useEffect(() => {
    if (!QA_AUTOJOIN || autoJoined.current) return;
    autoJoined.current = true;
    join(DEFAULT_CALL_ID, { withoutDevices: true });
  }, [join]);

  if (ringingCall) return <RingingCall call={ringingCall} />;
  if (activeCall) return <ActiveCall call={activeCall} onLeft={onLeft} />;
  return <Lobby userId={userId} onJoin={join} onDisconnect={onDisconnect} />;
};

const Connect = ({ onConnect }: { onConnect: (userId: string) => void }) => {
  const [userId, setUserId] = useState(randomUserId);
  return (
    <View style={styles.lobby}>
      <Text style={styles.title}>Stream QA ({QA_ENVIRONMENT})</Text>
      <LastResult />
      <Text>User id</Text>
      <TextInput
        style={styles.input}
        value={userId}
        onChangeText={setUserId}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <QaButton title="Connect" onPress={() => onConnect(userId.trim())} />
    </View>
  );
};

const QAScreen = () => {
  const [session, setSession] = useState<
    { client: StreamVideoClient; userId: string } | undefined
  >(undefined);

  const connect = useCallback(
    (userId: string) =>
      qaRun('connect', async () => {
        if (!userId) throw new Error('enter a user id');
        const client = await createClient(userId);
        setSession({ client, userId });
        return userId;
      }),
    [],
  );

  const disconnect = useCallback(() => {
    clearStoredUserId();
    qaRun('disconnect', () => session?.client.disconnectUser());
    setSession(undefined);
  }, [session]);

  // Reconnect the remembered user (push cold start), or auto-connect a fresh one for QA_AUTOJOIN.
  useEffect(() => {
    const storedUserId = getStoredUserId();
    if (storedUserId) connect(storedUserId);
    else if (QA_AUTOJOIN) connect(randomUserId());
  }, [connect]);

  if (!session) return <Connect onConnect={connect} />;
  return (
    <StreamVideo client={session.client}>
      <Main userId={session.userId} onDisconnect={disconnect} />
    </StreamVideo>
  );
};

export const QAApp = () => (
  <SafeAreaProvider>
    <QAScreen />
  </SafeAreaProvider>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  lobby: { padding: 16, paddingTop: 64, gap: 8 },
  title: { fontSize: 20, fontWeight: '600' },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#888',
    borderRadius: 6,
    padding: 8,
    // Explicit colors: in iOS dark mode the default TextInput text color is white.
    color: '#000',
    backgroundColor: '#fff',
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  button: { margin: 2 },
  panel: { maxHeight: '40%', backgroundColor: '#f2f2f2' },
  panelContent: { padding: 8 },
  lastResult: { fontFamily: 'Menlo', fontSize: 11, color: '#333' },
});
