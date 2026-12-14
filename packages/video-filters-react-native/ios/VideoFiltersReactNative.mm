#import "VideoFiltersReactNative.h"

#import "VideoFiltersReactNativeImplAPI.h"

// Implemented in VideoFiltersReactNativeImpl.swift.
@interface VideoFiltersReactNativeImpl : NSObject <VideoFiltersReactNativeImplAPI>
@end

@implementation VideoFiltersReactNative {
  VideoFiltersReactNativeImpl *_impl;
}

- (instancetype)init
{
  if (self = [super init]) {
    _impl = [VideoFiltersReactNativeImpl new];
  }
  return self;
}

- (NSNumber *)registerBackgroundBlurVideoFilters
{
  [_impl registerBackgroundBlurVideoFilters];
  return @YES;
}

- (NSNumber *)registerVirtualBackgroundFilter:(NSString *)backgroundImageUrlString
{
  [_impl registerVirtualBackgroundFilter:backgroundImageUrlString];
  return @YES;
}

- (NSNumber *)registerBlurVideoFilters
{
  [_impl registerBlurVideoFilters];
  return @YES;
}

- (NSNumber *)unregisterAllFilters
{
  [_impl unregisterAllFilters];
  return @YES;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeVideoFiltersReactNativeSpecJSI>(params);
}

+ (NSString *)moduleName
{
  return @"VideoFiltersReactNative";
}

@end
