import Foundation
import StreamVideoNoiseCancellation
#if canImport(NoiseCancellationReactNativeInterfaces)
import NoiseCancellationReactNativeInterfaces
#endif

/// Implements `NoiseCancellationReactNativeImplAPI` (declared in Objective-C, see `ios/interfaces`).
/// The conformance is declared at the end of this file, under Swift Package Manager only: with
/// CocoaPods it would make the generated Swift header import the module's own umbrella header,
/// which CocoaPods names differently.
@objc(NoiseCancellationReactNativeImpl)
public final class NoiseCancellationReactNativeImpl: NSObject {

    @objc
    public func isEnabled() -> Bool {
        NoiseCancellationManager.getInstance().processingModule.activeAudioFilter != nil
    }

    /// Returns `false` when the noise cancellation filter has not been registered yet.
    @objc
    public func setEnabled(_ enabled: Bool) -> Bool {
        let manager = NoiseCancellationManager.getInstance()
        guard let filter = manager.noiseCancellationFilter else {
            return false
        }

        if enabled {
            manager.processingModule.setAudioFilter(filter)
        } else if manager.processingModule.activeAudioFilter != nil {
            manager.processingModule.setAudioFilter(nil)
        }

        return true
    }

    @objc
    public func deviceSupportsAdvancedAudioProcessing() -> Bool {
        neuralEngineExists
    }
}

// SPM-only conformance check (CocoaPods -Swift.h would self-import the pod module).
#if canImport(NoiseCancellationReactNativeInterfaces)
extension NoiseCancellationReactNativeImpl: NoiseCancellationReactNativeImplAPI {}
#endif
