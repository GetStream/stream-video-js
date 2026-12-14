#import <React/RCTViewManager.h>

/**
 * Obj-C base class of `RTCViewPipManager` that synthesizes the registries
 * React Native injects into a module.
 *
 * They can't be declared from Swift: an override has to repeat the exact
 * optionality of the property it overrides, and React Native 0.89 changed
 * `moduleRegistry` and `viewRegistry_DEPRECATED` from unannotated
 * (`RCTModuleRegistry!` in Swift) to `nullable` (`RCTModuleRegistry?`), so no
 * single Swift declaration compiles against both. `@synthesize` has no such
 * constraint.
 */
@interface RTCViewPipManagerBase : RCTViewManager

@end
