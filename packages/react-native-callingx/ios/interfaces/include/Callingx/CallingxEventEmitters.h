#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Implemented by the TurboModule (`CallingxModule.mm`), which `CallingxImpl` (Swift) emits events
/// through.
@protocol CallingxEventEmitter <NSObject>

- (void)emitEvent:(NSDictionary<NSString *, id> *)dictionary;

@end

/// Implemented by the TurboModule (`CallingxModule.mm`), which `VoipNotificationsManager` (Swift)
/// emits VoIP push events through.
@protocol VoipNotificationsEventEmitter <NSObject>

- (void)emitVoipEvent:(NSDictionary<NSString *, id> *)dictionary;

@end

NS_ASSUME_NONNULL_END
