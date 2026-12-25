#import "CallingxModule.h"

#if __has_include("Callingx-Swift.h")
#import "Callingx-Swift.h"
#else
#import <Callingx/Callingx-Swift.h>
#endif

@interface CallingxModule () <CallingxEventEmitter, VoipNotificationsEventEmitter>
@end

@implementation CallingxModule {
  CallingxImpl *_moduleImpl;
}

@synthesize moduleRegistry = _moduleRegistry;

#pragma mark - Singleton

+ (id)allocWithZone:(NSZone *)zone {
  static CallingxModule *sharedInstance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    sharedInstance = [super allocWithZone:zone];
  });
  return sharedInstance;
}

#pragma mark - Module Registration

+ (BOOL)requiresMainQueueSetup {
  return YES;
}

+ (NSString *)moduleName {
  return @"Callingx";
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeCallingxSpecJSI>(params);
}

#pragma mark - Instance Lifecycle

- (instancetype)init {
  if (self = [super init]) {
    _moduleImpl = [CallingxImpl getSharedInstance];
    _moduleImpl.eventEmitter = self;

    [VoipNotificationsManager shared].eventEmitter = self;
  }
  return self;
}

- (void)dealloc {
  _moduleImpl = nil;
}

#pragma mark - Event Emission

- (void)emitEvent:(NSDictionary *)dictionary {
  [self emitOnNewEvent:dictionary];
}

- (void)emitVoipEvent:(NSDictionary *)dictionary {
  [self emitOnNewVoipEvent:dictionary];
}

#pragma mark - Setup

- (NSNumber *)setupiOS:(JS::NativeCallingx::SpecSetupiOSOptions &)options {
  NSDictionary *optionsDict = @{
    @"supportsVideo" : @(options.supportsVideo()),
    @"maximumCallsPerCallGroup" : @(options.maximumCallsPerCallGroup()),
    @"maximumCallGroups" : @(options.maximumCallGroups()),
    @"handleType" : options.handleType(),
    // Nullable in the spec; a nil value in a dictionary literal throws.
    @"ringtoneSound" : options.sound() ?: @"",
    @"imageName" : options.imageName() ?: @"",
    @"includesCallsInRecents" : @(options.callsHistory()),
    @"displayCallTimeout" : @(options.displayCallTimeout()),
    @"skipIncomingPushInForeground" : @(options.skipIncomingPushInForeground()),
    @"useLiveCommunicationKit" : @(options.useLiveCommunicationKit())
  };

  [_moduleImpl setupWithOptions:optionsDict];
  // CallingxImpl reaches the AudioDeviceModule through WebRTCModule.
  _moduleImpl.webRTCModule = [self.moduleRegistry moduleForName:"WebRTCModule"];
  return @YES;
}

- (NSNumber *)setupAndroid:(JS::NativeCallingx::SpecSetupAndroidOptions &)options {
  // iOS only - leave empty
  return @YES;
}

#pragma mark - Audio

- (NSNumber *)setDefaultAudioDeviceEndpointType:(NSString *)endpointType {
  [_moduleImpl setDefaultAudioDeviceEndpointType:endpointType];
  return @YES;
}

- (NSString *)getAvailableAudioEndpoints:(NSString *)callId {
  return @"{\"endpoints\":[],\"currentEndpoint\":null}";
}

- (NSNumber *)requestAudioEndpointChange:(NSString *)callId
                              endpointId:(NSString *)endpointId {
  // Not implemented on iOS
  return @YES;
}

#pragma mark - Settings

- (NSNumber *)setShouldRejectCallWhenBusy:(BOOL)shouldReject {
  [Settings setShouldRejectCallWhenBusy:shouldReject];
  return @YES;
}

- (NSNumber *)canPostNotifications {
  return @YES;
}

- (NSNumber *)isTelecomBacked {
  // Android-only Telecom routing; iOS uses its own bypass instead.
  return @NO;
}

#pragma mark - Events

- (NSArray<NSDictionary *> *)getInitialEvents {
  return [_moduleImpl getInitialEvents];
}

- (NSArray<NSDictionary *> *)getInitialVoipEvents {
  return [[VoipNotificationsManager shared] getInitialEvents];
}

- (NSNumber *)registerVoipToken {
  [[VoipNotificationsManager shared] registerVoipToken];
  return @YES;
}

- (NSNumber *)setVoipTokenRegistered:(BOOL)registered {
  [Settings setVoipTokenRegistered:registered];
  return @YES;
}

#pragma mark - Call State

- (NSArray<NSString *> *)getRegisteredCallIds {
  return @[];
}

- (NSNumber *)isCallTracked:(NSString *)callId {
  return @([_moduleImpl isCallTracked:callId]);
}

- (NSString *)getRingId:(NSString *)callId {
  return [_moduleImpl getRingId:callId];
}

- (NSNumber *)clearRingId:(NSString *)callId ringId:(NSString *)ringId {
  return @([_moduleImpl clearRingId:callId ringId:ringId]);
}

- (NSNumber *)hasRegisteredCall {
  return @([CallingxImpl hasRegisteredCall]);
}

#pragma mark - Call Controls

- (void)displayIncomingCall:(NSString *)callId
                phoneNumber:(NSString *)phoneNumber
                 callerName:(NSString *)callerName
                   hasVideo:(BOOL)hasVideo
             displayOptions:(JS::NativeCallingx::SpecDisplayIncomingCallDisplayOptions &)displayOptions
                    resolve:(RCTPromiseResolveBlock)resolve
                     reject:(RCTPromiseRejectBlock)reject {
  [_moduleImpl displayIncomingCallWithCallId:callId
                                 phoneNumber:phoneNumber
                                  callerName:callerName
                                    hasVideo:hasVideo
                                     resolve:^(id value) { resolve(@YES); }
                                      reject:reject
  ];
}

- (void)startCall:(NSString *)callId
      phoneNumber:(NSString *)phoneNumber
       callerName:(NSString *)callerName
         hasVideo:(BOOL)hasVideo
   displayOptions:(JS::NativeCallingx::SpecStartCallDisplayOptions &)displayOptions
          resolve:(RCTPromiseResolveBlock)resolve
           reject:(RCTPromiseRejectBlock)reject {
  [_moduleImpl startCallWithCallId:callId
                 phoneNumber:phoneNumber
                  callerName:callerName
                    hasVideo:hasVideo];
  resolve(@YES);
}

- (void)registerIOSCall:(NSString *)callId
           phoneNumber:(NSString *)phoneNumber
            callerName:(NSString *)callerName
              hasVideo:(BOOL)hasVideo
              incoming:(BOOL)incoming
               resolve:(RCTPromiseResolveBlock)resolve
                reject:(RCTPromiseRejectBlock)reject {
  if (incoming) {
    [_moduleImpl displayIncomingCallWithCallId:callId
                                   phoneNumber:phoneNumber
                                    callerName:callerName
                                      hasVideo:hasVideo
                                       resolve:resolve
                                        reject:reject];
  } else {
    [_moduleImpl startCallWithCallId:callId
                         phoneNumber:phoneNumber
                          callerName:callerName
                            hasVideo:hasVideo
                             resolve:resolve];
  }
}

- (NSNumber *)answerIncomingCall:(NSString *)callId {
  return @([_moduleImpl answerIncomingCall:callId]);
}

- (void)answerRegistration:(NSString *)registrationId
                   resolve:(RCTPromiseResolveBlock)resolve
                    reject:(RCTPromiseRejectBlock)reject {
  [_moduleImpl answerRegistration:registrationId resolve:resolve];
}

- (NSNumber *)endRegistration:(NSString *)registrationId reason:(double)reason {
  return @([_moduleImpl endRegistration:registrationId reason:(NSInteger)reason]);
}

- (NSNumber *)setCurrentCallActive:(NSString *)callId {
  return @([_moduleImpl setCurrentCallActive:callId]);
}

- (NSNumber *)updateDisplay:(NSString *)callId
                phoneNumber:(NSString *)phoneNumber
                 callerName:(NSString *)callerName
             displayOptions:(JS::NativeCallingx::SpecUpdateDisplayDisplayOptions &)displayOptions {
  return @([_moduleImpl updateDisplayWithCallId:callId
                                    phoneNumber:phoneNumber
                                     callerName:callerName]);
}

- (NSNumber *)endCallWithReason:(NSString *)callId
                         reason:(double)reason {
  [CallingxImpl endCall:callId reason:(int)reason];
  return @YES;
}

- (NSNumber *)endCall:(NSString *)callId {
  return @([_moduleImpl endCall:callId]);
}

- (NSNumber *)setMutedCall:(NSString *)callId
                   isMuted:(BOOL)isMuted {
  return @([_moduleImpl setMutedCall:callId isMuted:isMuted]);
}

- (NSNumber *)setOnHoldCall:(NSString *)callId
                   isOnHold:(BOOL)isOnHold {
  return @([_moduleImpl setOnHoldCall:callId isOnHold:isOnHold]);
}

- (void)fulfillAnswerCallAction:(NSString *)callId
                              didFail:(BOOL)didFail {
  [_moduleImpl fulfillAnswerCallAction:callId didFail:didFail];
}

- (void)fulfillEndCallAction:(NSString *)callId
                           didFail:(BOOL)didFail {
  [_moduleImpl fulfillEndCallAction:callId didFail:didFail];
}

- (void)getFcmToken:(RCTPromiseResolveBlock)resolve
             reject:(RCTPromiseRejectBlock)reject {
  // Android-only feature; iOS uses VoIP push and has no FCM token to return.
  resolve(@"");
}

#pragma mark - Background Tasks and Service

- (NSNumber *)startBackgroundTask {
  // Not implemented on iOS
  return @YES;
}

- (void)stopService {
  // Not implemented on iOS
}

- (void)terminateClient:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject {
  // Android owns CallingxClient. Preserve the iOS backend and its app-level setup.
  resolve(nil);
}

#pragma mark - Logging

- (void)log:(NSString *)message
            level:(NSString *)level {
  [CallingxLogBridge js:message level:level];
}

@end
