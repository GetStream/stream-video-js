#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// What the Objective-C(++) sources call on `CallingxLogBridge` (Swift, `@objc(CallingxLogBridge)`).
@protocol CallingxLogBridgeAPI <NSObject>

+ (void)pushDebug:(NSString *)message;
+ (void)pushError:(NSString *)message;
+ (void)js:(NSString *)message level:(NSString *)level;

@end

NS_ASSUME_NONNULL_END
