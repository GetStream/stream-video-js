#import <Foundation/Foundation.h>
#import <PushKit/PushKit.h>

NS_ASSUME_NONNULL_BEGIN

@protocol VoipNotificationsEventEmitter;

/// What `VoipPushHandler.m` and `CallingxModule.mm` call on `VoipNotificationsManager` (Swift,
/// `@objc(VoipNotificationsManager)`).
@protocol VoipNotificationsManagerAPI <NSObject>

+ (instancetype)shared;
+ (void)didUpdatePushCredentials:(PKPushCredentials *)credentials forType:(NSString *)type;
+ (void)didReceiveIncomingPushWithPayload:(PKPushPayload *)payload forType:(NSString *)type;

@property (nonatomic, weak, nullable) id<VoipNotificationsEventEmitter> eventEmitter;

- (NSArray<NSDictionary<NSString *, id> *> *)getInitialEvents;
- (void)registerVoipToken;

@end

NS_ASSUME_NONNULL_END
