// Swift Package Manager only: re-export the ObjC targets so `import stream_io_noise_cancellation_react_native`
// sees the same API as with CocoaPods (where the pod's public headers are part of the module).
#if canImport(NoiseCancellationReactNativeInterfaces)
@_exported import NoiseCancellationReactNativeInterfaces
@_exported import NoiseCancellationReactNativeObjC
#endif
