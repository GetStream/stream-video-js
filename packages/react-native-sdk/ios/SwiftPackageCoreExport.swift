// Swift Package Manager only: `StreamVideoReactNative` (Objective-C) is the separate
// `StreamVideoReactNativeCore` target there (see Package.swift). Re-exported so that apps keep
// `import stream_video_react_native` to reach it, as with CocoaPods, where it is in the same module.
#if canImport(StreamVideoReactNativeCore)
@_exported import StreamVideoReactNativeCore
#endif
