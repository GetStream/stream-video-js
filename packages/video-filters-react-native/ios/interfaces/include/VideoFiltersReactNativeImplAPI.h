#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// What `VideoFiltersReactNative.mm` calls on `VideoFiltersReactNativeImpl` (Swift), which conforms to it.
@protocol VideoFiltersReactNativeImplAPI <NSObject>

- (void)registerBackgroundBlurVideoFilters;
- (void)registerVirtualBackgroundFilter:(NSString *)backgroundImageUrlString;
- (void)registerBlurVideoFilters;
- (void)unregisterAllFilters;

@end

NS_ASSUME_NONNULL_END
