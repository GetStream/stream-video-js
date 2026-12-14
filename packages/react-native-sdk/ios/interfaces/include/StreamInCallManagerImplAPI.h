#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@class WebRTCModule;
@protocol StreamInCallManagerEventEmitter;

/// What `StreamInCallManagerModule.mm` calls on `StreamInCallManagerImpl` (Swift,
/// `@objc(StreamInCallManagerImpl)`). The Objective-C++ caller redeclares the class with this
/// protocol instead of importing the generated Swift header, so the same code builds with CocoaPods
/// and Swift Package Manager.
@protocol StreamInCallManagerImplAPI <NSObject>

@property (nonatomic, weak, nullable) id<StreamInCallManagerEventEmitter> eventEmitter;
@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRTCModuleProvider)(void);

- (void)initialize;
- (void)invalidate;

- (void)setAudioRole:(NSString *)audioRole;
- (void)setDefaultAudioDeviceEndpointType:(NSString *)endpointType;
- (void)setEnableStereoAudioOutput:(BOOL)enabled;
- (void)setMuteMode:(NSInteger)mode;
- (void)setRecordingAlwaysPreparedMode:(BOOL)enabled;

- (void)start;
- (void)stop;
- (void)reactivateAudioSessionWithResolve:(void (^)(BOOL isActive))resolve
                                   reject:(void (^)(NSError *error))reject;

- (void)showAudioRoutePicker;
- (void)getAudioDeviceStatus:(void (^)(NSDictionary<NSString *, id> *status))resolve;
- (void)chooseAudioDeviceEndpoint:(NSString *)deviceId;
- (void)reapplyAudioRoute;
- (void)setForceSpeakerphoneOn:(BOOL)enable;

- (void)logAudioState;
- (NSString *)getAudioStateLog;
- (NSDictionary<NSString *, id> *)getAudioSessionState;

- (void)playSound:(NSString *_Nullable)soundName playIfMuted:(BOOL)playIfMuted;
- (void)stopSound;
- (void)muteAudioOutput;
- (void)unmuteAudioOutput;

@end

NS_ASSUME_NONNULL_END
