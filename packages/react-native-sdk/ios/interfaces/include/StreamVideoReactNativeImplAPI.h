#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@class RCTViewRegistry;
@class WebRTCModule;
@protocol StreamVideoReactNativeEventEmitter;

/// What `StreamVideoReactNativeModule.mm` calls on `StreamVideoReactNativeImpl` (Swift,
/// `@objc(StreamVideoReactNativeImpl)`). The Objective-C++ caller redeclares the class with this
/// protocol instead of importing the generated Swift header, so the same code builds with CocoaPods
/// and Swift Package Manager. The block parameters match React's `RCTPromiseResolveBlock` /
/// `RCTPromiseRejectBlock`.
@protocol StreamVideoReactNativeImplAPI <NSObject>

@property (nonatomic, weak, nullable) id<StreamVideoReactNativeEventEmitter> eventEmitter;
@property (nonatomic, copy, nullable) RCTViewRegistry *_Nullable (^viewRegistryProvider)(void);
@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRTCModuleProvider)(void);

- (void)invalidate;

- (BOOL)isLowPowerModeEnabled;
- (NSString *)currentThermalState;
- (NSDictionary<NSString *, id> *)getBatteryState;

- (void)checkPermission:(NSString *)permission
                resolve:(void (^)(id _Nullable result))resolve
                 reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                  NSError *_Nullable error))reject;
- (void)captureRef:(NSNumber *)reactTag
           options:(NSDictionary<NSString *, id> *)options
           resolve:(void (^)(id _Nullable result))resolve
            reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                             NSError *_Nullable error))reject;

- (void)playBusyTone:(void (^)(id _Nullable result))resolve
              reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                               NSError *_Nullable error))reject;
- (void)stopBusyTone:(void (^)(id _Nullable result))resolve
              reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                               NSError *_Nullable error))reject;

- (void)startInAppScreenCapture:(BOOL)includeAudio
                        resolve:(void (^)(id _Nullable result))resolve
                         reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                          NSError *_Nullable error))reject;
- (void)stopInAppScreenCapture:(void (^)(id _Nullable result))resolve
                        reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                         NSError *_Nullable error))reject;
- (void)startScreenShareAudioMixing:(void (^)(id _Nullable result))resolve
                             reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                              NSError *_Nullable error))reject;
- (void)stopScreenShareAudioMixing:(void (^)(id _Nullable result))resolve
                            reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                             NSError *_Nullable error))reject;

- (void)startTrackRecordingWithVideoTrackId:(NSString *_Nullable)videoTrackId
                              maxDurationMs:(NSInteger)maxDurationMs
                                targetWidth:(NSInteger)targetWidth
                               targetHeight:(NSInteger)targetHeight
                                    resolve:(void (^)(id _Nullable result))resolve
                                     reject:(void (^)(NSString *_Nullable code,
                                                      NSString *_Nullable message,
                                                      NSError *_Nullable error))reject;
- (void)stopTrackRecording:(void (^)(id _Nullable result))resolve
                    reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                     NSError *_Nullable error))reject;
- (void)clearStreamRecordings:(void (^)(id _Nullable result))resolve
                       reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                        NSError *_Nullable error))reject;
- (void)getStreamRecordings:(void (^)(id _Nullable result))resolve
                     reject:(void (^)(NSString *_Nullable code, NSString *_Nullable message,
                                      NSError *_Nullable error))reject;

@end

NS_ASSUME_NONNULL_END
