// Swift Package Manager only: the Objective-C API (`Callingx`, `VoipPushHandler`) lives in the
// `CallingxInterfaces` target; re-export it so `import Callingx` sees the same API as with
// CocoaPods, where the pod's public headers are part of the `Callingx` module.
#if canImport(CallingxInterfaces)
@_exported import CallingxInterfaces
#endif
