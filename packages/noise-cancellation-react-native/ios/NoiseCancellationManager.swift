import Foundation
import StreamVideoNoiseCancellation
import stream_react_native_webrtc
#if canImport(NoiseCancellationReactNativeInterfaces)
import NoiseCancellationReactNativeInterfaces
#endif

/// Implements `NoiseCancellationManagerAPI` (declared in Objective-C, see `ios/interfaces`); as with
/// `NoiseCancellationReactNativeImpl`, the conformance is stated on the Objective-C side only.
@objc(NoiseCancellationManager)
public final class NoiseCancellationManager: NSObject {
    // MARK: - Singleton Instance
    private static let _sharedInstance = NoiseCancellationManager()

    // Public static method to get the instance
    @objc
    public static func getInstance() -> NoiseCancellationManager {
        return _sharedInstance
    }

    // MARK: - Properties
    public let processingModule = StreamAudioFilterProcessingModule()
    public var noiseCancellationFilter: NoiseCancellationFilter!
    public var noiseCancellationProcessor: NoiseCancellationProcessor!

    // Private initializer to enforce the singleton pattern
    private override init() {}

    // MARK: - Processor Registration
    @objc
    public func registerProcessor() {
        // Initialize the noise cancellation processor and filter
        noiseCancellationProcessor = NoiseCancellationProcessor()
        noiseCancellationFilter = NoiseCancellationFilter(
            name: "noise-cancellation",
            initialize: noiseCancellationProcessor.initialize,
            process: noiseCancellationProcessor.process,
            release: noiseCancellationProcessor.release)
        
        AudioManager.sharedInstance().audioProcessingModule = processingModule

        // Set up the audio processing module with AudioManager
        let options = WebRTCModuleOptions.sharedInstance()
        
        options.audioProcessingModule = AudioManager.sharedInstance().audioProcessingModule
    }
} 

// Compile-time selector check in SPM builds only (CocoaPods self-imports the pod module in -Swift.h).
#if canImport(NoiseCancellationReactNativeInterfaces)
extension NoiseCancellationManager: NoiseCancellationManagerAPI {}
#endif
