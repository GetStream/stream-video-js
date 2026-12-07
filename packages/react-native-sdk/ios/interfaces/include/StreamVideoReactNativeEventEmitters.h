#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Implemented by the `StreamVideoReactNativeModule` TurboModule adapter, which forwards to the
/// codegen `emitOn*` emitters. `StreamVideoReactNativeImpl` (Swift) emits events through it.
@protocol StreamVideoReactNativeEventEmitter <NSObject>

- (void)emitScreenShareEvent:(NSDictionary<NSString *, id> *)payload;
- (void)emitLowPowerModeChanged:(BOOL)enabled;
- (void)emitThermalStateChanged:(NSString *)state;
- (void)emitChargingStateChanged:(NSDictionary<NSString *, id> *)payload;

@end

/// Implemented by the `StreamInCallManagerModule` TurboModule adapter, which forwards to the
/// codegen `emitOn*` emitters. `StreamInCallManagerImpl` (Swift) emits events through it.
@protocol StreamInCallManagerEventEmitter <NSObject>

- (void)emitAudioDeviceChanged:(NSDictionary<NSString *, id> *)payload;
- (void)emitAudioInterruption:(NSDictionary<NSString *, id> *)payload;
- (void)emitAudioSessionDiagnostic:(NSDictionary<NSString *, id> *)payload;

@end

NS_ASSUME_NONNULL_END
