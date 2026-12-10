#import <UIKit/UIKit.h>

// The Objective-C interface of the Swift classes behind the TurboModule and Fabric adapters
// (`StreamVideoReactNativeModule.mm`, `StreamInCallManagerModule.mm`, `RTCViewPipComponentView.mm`).
//
// The adapters are Objective-C++ and do not import the generated `stream_video_react_native-Swift.h`:
// under Swift Package Manager they are a separate target compiled without C++ modules (React's C++
// headers do not build as modules), so the Swift target's generated header is not reachable from them.
// Instead the Swift classes conform to these protocols, and the adapters create them by their
// Objective-C name (`StreamVideoReactNativeSwiftClass`). Keep both sides in sync: the Swift compiler
// checks the conformances.
//
// This header is public (CocoaPods puts it in the pod's umbrella header), so it imports no React header:
// with `use_frameworks!`, a public `#import <React/...>` fails the module build
// (-Werror=non-modular-include-in-framework-module) unless the app allows non-modular includes.

@class RCTViewRegistry;
@class WebRTCModule;

NS_ASSUME_NONNULL_BEGIN

/// Same signatures as React's `RCTPromiseResolveBlock` / `RCTPromiseRejectBlock` (see above for why they are not imported).
typedef void (^StreamVideoReactNativeResolveBlock)(id _Nullable result);
typedef void (^StreamVideoReactNativeRejectBlock)(NSString *_Nullable code, NSString *_Nullable message,
                                                  NSError *_Nullable error);

/// Returns the Swift class registered under `@objc(name)`; aborts if it is missing.
FOUNDATION_EXPORT Class StreamVideoReactNativeSwiftClass(NSString *name);

#pragma mark - StreamVideoReactNative

/// Implemented by the `StreamVideoReactNativeModule` TurboModule adapter.
@protocol StreamVideoReactNativeEventEmitter <NSObject>
- (void)emitScreenShareEvent:(NSDictionary<NSString *, id> *)payload;
- (void)emitLowPowerModeChanged:(BOOL)enabled;
- (void)emitThermalStateChanged:(NSString *)state;
- (void)emitChargingStateChanged:(NSDictionary<NSString *, id> *)payload;
@end

/// Implemented by the Swift `StreamVideoReactNativeImpl`.
@protocol StreamVideoReactNativeImplProtocol <NSObject>
@property (nonatomic, weak, nullable) id<StreamVideoReactNativeEventEmitter> eventEmitter;
@property (nonatomic, copy, nullable) RCTViewRegistry *_Nullable (^viewRegistryProvider)(void);
@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRTCModuleProvider)(void);
- (void)invalidate;
- (BOOL)isLowPowerModeEnabled;
- (NSString *)currentThermalState;
- (NSDictionary<NSString *, id> *)getBatteryState;
- (void)checkPermission:(NSString *)permission
                resolve:(StreamVideoReactNativeResolveBlock)resolve
                 reject:(StreamVideoReactNativeRejectBlock)reject;
- (void)captureRef:(NSNumber *)reactTag
           options:(NSDictionary<NSString *, id> *)options
           resolve:(StreamVideoReactNativeResolveBlock)resolve
            reject:(StreamVideoReactNativeRejectBlock)reject;
- (void)playBusyTone:(StreamVideoReactNativeResolveBlock)resolve
              reject:(StreamVideoReactNativeRejectBlock)reject NS_SWIFT_NAME(playBusyTone(resolve:reject:));
- (void)stopBusyTone:(StreamVideoReactNativeResolveBlock)resolve
              reject:(StreamVideoReactNativeRejectBlock)reject NS_SWIFT_NAME(stopBusyTone(resolve:reject:));
- (void)startInAppScreenCapture:(BOOL)includeAudio
                        resolve:(StreamVideoReactNativeResolveBlock)resolve
                         reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(startInAppScreenCapture(_:resolve:reject:));
- (void)stopInAppScreenCapture:(StreamVideoReactNativeResolveBlock)resolve
                        reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(stopInAppScreenCapture(resolve:reject:));
- (void)startScreenShareAudioMixing:(StreamVideoReactNativeResolveBlock)resolve
                             reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(startScreenShareAudioMixing(resolve:reject:));
- (void)stopScreenShareAudioMixing:(StreamVideoReactNativeResolveBlock)resolve
                            reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(stopScreenShareAudioMixing(resolve:reject:));
- (void)startTrackRecordingWithVideoTrackId:(nullable NSString *)videoTrackId
                              maxDurationMs:(NSInteger)maxDurationMs
                                targetWidth:(NSInteger)targetWidth
                               targetHeight:(NSInteger)targetHeight
                                    resolve:(StreamVideoReactNativeResolveBlock)resolve
                                     reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(startTrackRecording(videoTrackId:maxDurationMs:targetWidth:targetHeight:resolve:reject:));
- (void)stopTrackRecording:(StreamVideoReactNativeResolveBlock)resolve
                    reject:(StreamVideoReactNativeRejectBlock)reject NS_SWIFT_NAME(stopTrackRecording(resolve:reject:));
- (void)clearStreamRecordings:(StreamVideoReactNativeResolveBlock)resolve
                       reject:(StreamVideoReactNativeRejectBlock)reject
    NS_SWIFT_NAME(clearStreamRecordings(resolve:reject:));
- (void)getStreamRecordings:(StreamVideoReactNativeResolveBlock)resolve
                     reject:(StreamVideoReactNativeRejectBlock)reject NS_SWIFT_NAME(getStreamRecordings(resolve:reject:));
@end

#pragma mark - StreamInCallManager

/// Implemented by the `StreamInCallManagerModule` TurboModule adapter.
@protocol StreamInCallManagerEventEmitter <NSObject>
- (void)emitAudioDeviceChanged:(NSDictionary<NSString *, id> *)payload;
- (void)emitAudioInterruption:(NSDictionary<NSString *, id> *)payload;
- (void)emitAudioSessionDiagnostic:(NSDictionary<NSString *, id> *)payload;
@end

/// Implemented by the Swift `StreamInCallManagerImpl`.
@protocol StreamInCallManagerImplProtocol <NSObject>
@property (nonatomic, weak, nullable) id<StreamInCallManagerEventEmitter> eventEmitter;
@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRTCModuleProvider)(void);
- (void)initialize;
- (void)invalidate;
- (void)setAudioRole:(NSString *)audioRole NS_SWIFT_NAME(setAudioRole(audioRole:));
- (void)setDefaultAudioDeviceEndpointType:(NSString *)endpointType
    NS_SWIFT_NAME(setDefaultAudioDeviceEndpointType(endpointType:));
- (void)setEnableStereoAudioOutput:(BOOL)enabled NS_SWIFT_NAME(setEnableStereoAudioOutput(enabled:));
- (void)setMuteMode:(NSInteger)mode NS_SWIFT_NAME(setMuteMode(mode:));
- (void)setRecordingAlwaysPreparedMode:(BOOL)enabled NS_SWIFT_NAME(setRecordingAlwaysPreparedMode(enabled:));
- (void)reactivateAudioSessionWithResolve:(void (^)(BOOL))resolve
                                   reject:(void (^)(NSError *))reject
    NS_SWIFT_NAME(reactivateAudioSession(resolve:reject:));
- (void)start;
- (void)stop;
- (void)showAudioRoutePicker;
- (void)setForceSpeakerphoneOn:(BOOL)enable NS_SWIFT_NAME(setForceSpeakerphoneOn(enable:));
- (void)getAudioDeviceStatus:(void (^)(NSDictionary<NSString *, id> *))resolve
    NS_SWIFT_NAME(getAudioDeviceStatus(resolve:));
- (void)chooseAudioDeviceEndpoint:(NSString *)id NS_SWIFT_NAME(chooseAudioDeviceEndpoint(id:));
- (void)reapplyAudioRoute;
- (NSDictionary<NSString *, id> *)getAudioSessionState;
- (void)logAudioState;
- (NSString *)getAudioStateLog;
- (void)muteAudioOutput;
- (void)unmuteAudioOutput;
- (void)playSound:(nullable NSString *)soundName
      playIfMuted:(BOOL)playIfMuted NS_SWIFT_NAME(playSound(soundName:playIfMuted:));
- (void)stopSound;
@end

#pragma mark - RTCViewPip

/// Implemented by the Swift `RTCViewPip` (a `UIView`), hosted by `RTCViewPipComponentView`.
@protocol RTCViewPipProtocol <NSObject>
@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRtcModuleProvider)(void);
@property (nonatomic, copy, nullable) void (^onPiPChange)(BOOL);
@property (nonatomic, copy, nullable) void (^onPiPBoundsChange)(CGFloat, CGFloat);
@property (nonatomic, copy, nullable) NSString *participantName;
@property (nonatomic, copy, nullable) NSString *participantImageURL;
@property (nonatomic) BOOL isReconnecting;
@property (nonatomic) BOOL isScreenSharing;
@property (nonatomic) BOOL hasAudio;
@property (nonatomic) BOOL isTrackPaused;
@property (nonatomic) BOOL isPinned;
@property (nonatomic) BOOL isSpeaking;
@property (nonatomic) NSInteger connectionQuality;
@property (nonatomic) BOOL mirror;
@property (nonatomic, copy, nullable) NSString *streamURL;
- (void)onCallClosed;
- (void)setPreferredContentSize:(CGSize)size;
@end

NS_ASSUME_NONNULL_END
