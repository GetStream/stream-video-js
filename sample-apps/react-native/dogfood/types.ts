export type GuestMeetingScreenParams = {
  guestUserId: string;
  callId: string;
  mode: 'guest' | 'anonymous';
  encryptionKey?: string;
};

export type LoginStackParamList = {
  LoginScreen: undefined;
};

export type MeetingStackParamList = {
  JoinMeetingScreen: undefined;
  MeetingScreen: { callId: string; encryptionKey?: string };
  GuestModeScreen: { callId: string; encryptionKey?: string };
  GuestMeetingScreen: GuestMeetingScreenParams;
  ChatScreen: { callId: string };
};

export type TestRecordingStackParamList = {
  TestRecordingScreen: undefined;
  TestRecordingResults: { uri: string };
};

export type CallStackParamList = {
  JoinCallScreen: undefined;
};

export type LiveStreamParamList = {
  LiveStreamChoose: undefined;
  JoinLiveStream: { mode: 'host' | 'viewer'; scannedCallId?: string };
  HostLiveStream: { callId: string; transcodeMode?: boolean };
  ViewerLiveStream: { callId: string; enableHlsPlayback?: boolean };
  QRScanner: { onScan: (callId: string) => void };
};

export type AppModeParamList = {
  ChooseAppModeScreen: undefined;
};

export type RootStackParamList = {
  Meeting: undefined;
  Call: undefined;
  AudioRoom: undefined;
  ChooseAppMode: undefined;
  LiveStream: undefined;
  TestRecording: undefined;
};

export type ScreenTypes =
  'lobby' | 'error-join' | 'error-leave' | 'active-call' | 'loading';
