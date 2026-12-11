// Swift Package Manager only: the Objective-C API (`StreamVideoReactNative`) lives in the
// `StreamVideoReactNativeInterfaces` target; re-export it so `import stream_video_react_native` sees
// the same API as with CocoaPods, where the pod's public headers are part of the module.
#if canImport(StreamVideoReactNativeInterfaces)
@_exported import StreamVideoReactNativeInterfaces
#endif
