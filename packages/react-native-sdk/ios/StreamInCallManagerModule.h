#import <StreamVideoReactNativeSpec/StreamVideoReactNativeSpec.h>

@interface StreamInCallManagerModule : NativeStreamInCallManagerSpecBase <NativeStreamInCallManagerSpec>

- (void)setScreenShareAudioMixing:(BOOL)enabled source:(NSObject *)source;

@end
