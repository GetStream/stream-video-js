#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// What `NoiseCancellationReactNative.mm` calls on `NoiseCancellationReactNativeImpl` (Swift), which
/// conforms to it.
@protocol NoiseCancellationReactNativeImplAPI <NSObject>

- (BOOL)isEnabled;
/// Returns `NO` when the noise cancellation filter has not been registered yet.
- (BOOL)setEnabled:(BOOL)enabled;
- (BOOL)deviceSupportsAdvancedAudioProcessing;

@end

NS_ASSUME_NONNULL_END
