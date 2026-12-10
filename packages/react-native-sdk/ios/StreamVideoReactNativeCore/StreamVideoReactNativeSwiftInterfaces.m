#import "StreamVideoReactNativeSwiftInterfaces.h"

Class StreamVideoReactNativeSwiftClass(NSString *name) {
  Class cls = NSClassFromString(name);
  if (cls == nil) {
    [NSException raise:NSInternalInconsistencyException
                format:@"stream-video-react-native: Swift class %@ is missing; was it renamed without updating "
                       @"its @objc name?",
                       name];
  }
  return cls;
}
