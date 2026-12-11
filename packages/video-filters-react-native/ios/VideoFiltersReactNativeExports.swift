// Swift Package Manager only: re-export the ObjC interfaces so `import stream_io_video_filters_react_native`
// sees the same API as with CocoaPods (where the pod's public headers are part of the module).
#if canImport(VideoFiltersReactNativeInterfaces)
@_exported import VideoFiltersReactNativeInterfaces
#endif
