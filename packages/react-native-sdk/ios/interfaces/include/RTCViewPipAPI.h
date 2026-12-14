#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

@class WebRTCModule;

/// What `RTCViewPipComponentView.mm` uses of `RTCViewPip` (Swift `UIView`, `@objc(RTCViewPip)`).
/// The Objective-C++ caller redeclares the class with this protocol instead of importing the
/// generated Swift header, so the same code builds with CocoaPods and Swift Package Manager.
@protocol RTCViewPipAPI <NSObject>

@property (nonatomic, copy, nullable) WebRTCModule *_Nullable (^webRtcModuleProvider)(void);
@property (nonatomic, copy, nullable) void (^onPiPChange)(BOOL active);
@property (nonatomic, copy, nullable) void (^onPiPBoundsChange)(CGFloat width, CGFloat height);

@property (nonatomic, copy, nullable) NSString *participantName;
@property (nonatomic, copy, nullable) NSString *participantImageURL;
@property (nonatomic) BOOL isReconnecting;
@property (nonatomic) BOOL isScreenSharing;
@property (nonatomic) BOOL hasAudio;
@property (nonatomic) BOOL isTrackPaused;
@property (nonatomic) BOOL isPinned;
@property (nonatomic) BOOL isSpeaking;
@property (nonatomic) NSInteger connectionQuality;
@property (nonatomic) BOOL mirror;
@property (nonatomic, copy, nullable) NSString *streamURL;

- (void)onCallClosed;
- (void)setPreferredContentSize:(CGSize)size;

@end

NS_ASSUME_NONNULL_END
