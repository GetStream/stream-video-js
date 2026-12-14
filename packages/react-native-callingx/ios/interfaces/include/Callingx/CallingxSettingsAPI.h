#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// What the Objective-C(++) sources call on `Settings` (Swift, `@objc(CallingxSettings)`).
@protocol CallingxSettingsAPI <NSObject>

+ (BOOL)getSkipIncomingPushInForeground;
+ (void)setShouldRejectCallWhenBusy:(BOOL)shouldReject;
+ (void)setVoipTokenRegistered:(BOOL)registered;

@end

NS_ASSUME_NONNULL_END
