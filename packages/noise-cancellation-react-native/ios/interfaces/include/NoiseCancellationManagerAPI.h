#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// What `NoiseCancellationManagerObjc.m` calls on `NoiseCancellationManager` (Swift), which conforms
/// to it.
@protocol NoiseCancellationManagerAPI <NSObject>

+ (instancetype)getInstance;
- (void)registerProcessor;

@end

NS_ASSUME_NONNULL_END
