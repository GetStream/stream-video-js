#import "RTCViewPipManagerBase.h"

@implementation RTCViewPipManagerBase

@synthesize moduleRegistry = _moduleRegistry;
@synthesize viewRegistry_DEPRECATED = _viewRegistry_DEPRECATED;

// React Native builds a component's view config from its view manager's superclass: the
// superclass's module name becomes the component's `baseModuleName`, and JS merges the base
// view props (`pointerEvents` among them) from the module of that name. This class sits
// between RTCViewPipManager and RCTViewManager, so it reports RCTViewManager's name. Without
// it the lookup finds nothing, RTCViewPip loses the base props, and with `pointerEvents="none"`
// ignored the view swallows the touches meant for the call controls.
+ (NSString *)moduleName
{
  return @"RCTViewManager";
}

@end
