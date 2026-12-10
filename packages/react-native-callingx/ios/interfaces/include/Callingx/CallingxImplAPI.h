#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@protocol CallingxEventEmitter;
@class WebRTCModule;

/// What `Callingx.mm` and `CallingxModule.mm` call on `CallingxImpl` (Swift, `@objc(CallingxImpl)`).
/// The Objective-C(++) callers redeclare the class with this protocol instead of importing the
/// generated Swift header, so the same code builds with CocoaPods and Swift Package Manager.
/// The block parameters match React's `RCTPromiseResolveBlock` / `RCTPromiseRejectBlock`.
@protocol CallingxImplAPI <NSObject>

+ (instancetype)getSharedInstance;

+ (void)reportNewIncomingCallWithCallId:(NSString *)callId
                                 handle:(NSString *)handle
                             handleType:(NSString *)handleType
                               hasVideo:(BOOL)hasVideo
                    localizedCallerName:(NSString *_Nullable)localizedCallerName
                        supportsHolding:(BOOL)supportsHolding
                           supportsDTMF:(BOOL)supportsDTMF
                       supportsGrouping:(BOOL)supportsGrouping
                     supportsUngrouping:(BOOL)supportsUngrouping
                                payload:(NSDictionary *_Nullable)payload
                             completion:(void (^_Nullable)(void))completion
                                resolve:(void (^_Nullable)(id _Nullable result))resolve
                                 reject:(void (^_Nullable)(NSString *_Nullable code,
                                                           NSString *_Nullable message,
                                                           NSError *_Nullable error))reject;
+ (BOOL)canRegisterCall;
+ (BOOL)hasRegisteredCall;
+ (BOOL)hasAnyActiveCall;
+ (void)endCall:(NSString *)callId reason:(NSInteger)reason;
+ (BOOL)handleUserActivity:(NSUserActivity *)userActivity;

@property (nonatomic, weak, nullable) id<CallingxEventEmitter> eventEmitter;
/// The `WebRTCModule` instance.
@property (nonatomic, weak, nullable) WebRTCModule *webRTCModule;

- (void)setupWithOptions:(NSDictionary<NSString *, id> *)options;
- (void)setDefaultAudioDeviceEndpointType:(NSString *)endpointType;
- (NSArray<NSDictionary<NSString *, id> *> *)getInitialEvents;
- (BOOL)isCallTracked:(NSString *)callId;
- (void)displayIncomingCallWithCallId:(NSString *)callId
                          phoneNumber:(NSString *)phoneNumber
                           callerName:(NSString *)callerName
                             hasVideo:(BOOL)hasVideo
                              resolve:(void (^)(id _Nullable result))resolve
                               reject:(void (^)(NSString *_Nullable code,
                                                NSString *_Nullable message,
                                                NSError *_Nullable error))reject;
- (void)startCallWithCallId:(NSString *)callId
                phoneNumber:(NSString *)phoneNumber
                 callerName:(NSString *)callerName
                   hasVideo:(BOOL)hasVideo;
- (BOOL)answerIncomingCall:(NSString *)callId;
- (BOOL)setCurrentCallActive:(NSString *)callId;
- (BOOL)updateDisplayWithCallId:(NSString *)callId
                    phoneNumber:(NSString *)phoneNumber
                     callerName:(NSString *)callerName;
- (BOOL)endCall:(NSString *)callId;
- (BOOL)setMutedCall:(NSString *)callId isMuted:(BOOL)isMuted;
- (BOOL)setOnHoldCall:(NSString *)callId isOnHold:(BOOL)isOnHold;
- (void)fulfillAnswerCallAction:(NSString *)callId didFail:(BOOL)didFail;
- (void)fulfillEndCallAction:(NSString *)callId didFail:(BOOL)didFail;

@end

NS_ASSUME_NONNULL_END
