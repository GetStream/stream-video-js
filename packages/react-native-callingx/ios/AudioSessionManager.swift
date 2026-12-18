import Foundation
import AVFoundation
import stream_react_native_webrtc

enum DefaultAudioDevice {
    case speaker
    case earpiece
}

@objcMembers public class AudioSessionManager: NSObject {

    public static let shared = AudioSessionManager()

    /// Guards the `defaultAudioDevice` cache. Strictly an in-memory state queue
    private let stateQueue = DispatchQueue(label: "io.getstream.callingx.audioSessionManager")
    /// The pre-join default endpoint (from `setPushConfig` / `start()`).
    private var defaultAudioDevice: DefaultAudioDevice = .speaker

    /// Serializes callingx's session writes (system call callbacks and the engine willEnable
    /// hook) in arrival order. Never calls `AudioDeviceModule` APIs, so the hook may `.sync` onto
    /// it from the WebRTC worker thread. The `RTCAudioSession` lock itself is taken only via
    /// `AudioSessionConfigLock`.
    private let audioSessionQueue = DispatchQueue(label: "io.getstream.callingx.audioSession")

    // Guarded by audioSessionQueue. A new system call starts without screen-share audio.
    private var systemCallUUID: UUID?
    private var screenShareAudioSource: NSObject?

    /// Whether the AVAudioSession route-change observer is registered.
    private var hasRouteObserver = false

    /// Sets the pre-join default endpoint (from `setPushConfig` / `start()`). Pure cache —
    /// `createAudioSessionIfNeeded` applies it when the call's session is established.
    public func setDefaultAudioDeviceEndpointType(_ endpointType: String) {
        let next: DefaultAudioDevice = endpointType.lowercased() == "earpiece" ? .earpiece : .speaker
        stateQueue.async { self.defaultAudioDevice = next }
    }

    /// Applies category/mode/options on the calling thread, blocking until complete.
    /// Serializes with `applyConfigurationForEngineEnable` via `audioSessionQueue`. Does not call
    /// `setActive` — the system call backend (CallKit/LiveCommunicationKit) owns activation.
    ///
    /// Call sites:
    /// - `StartConversationAction` / `JoinConversationAction` (before `fulfill`)
    /// - `conversationManager(_:didActivate:)` (after the system activates, before the engine starts)
    public func applySystemCallConfigurationSync() {
        applySystemCallConfigurationSync(for: nil)
    }

    @nonobjc func applySystemCallConfigurationSync(for callUUID: UUID?) {
        audioSessionQueue.sync {
            if let callUUID, self.systemCallUUID != callUUID {
                self.systemCallUUID = callUUID
                self.screenShareAudioSource = nil
            }
            _ = self.applySystemCallConfiguration(isRecordingEnabled: false, skipIfUnchanged: false)
        }
        startRouteObserver()
    }

    @nonobjc func setScreenShareAudioMixing(_ enabled: Bool, source: NSObject) {
        audioSessionQueue.async {
            guard self.systemCallUUID != nil, CallingxSessionOwnership.callingxOwnsSession else { return }
            if enabled {
                guard self.screenShareAudioSource !== source else { return }
                self.screenShareAudioSource = source
            } else {
                guard self.screenShareAudioSource === source else { return }
                self.screenShareAudioSource = nil
            }
            self.refreshScreenShareAudioConfiguration()
        }
    }

    @nonobjc func endScreenShareAudio(for callUUID: UUID? = nil) {
        audioSessionQueue.sync {
            guard callUUID == nil || self.systemCallUUID == callUUID else { return }
            self.systemCallUUID = nil
            guard self.screenShareAudioSource != nil else { return }
            self.screenShareAudioSource = nil
            self.refreshScreenShareAudioConfiguration()
        }
    }

    /// `AudioDeviceModule` willEnable hook body (see `CallingxImpl`), run synchronously on the
    /// WebRTC worker thread on an enable edge only (input or output being enabled: initial enable,
    /// voice-processing retries, speaker-only fallback), so that engine starts with the callingx
    /// category/mode. Not run for rebuilds without an enable edge (device change, stop recording
    /// with playout on, interruption-end restart). The system call backend owns activation, so we
    /// never call `setActive`.
    /// Cheap when nothing changed: `setConfiguration` is skipped.
    /// - Returns: `0`, or `-4100` when `setConfiguration` throws (WebRTC rolls the enable back).
    public func applyConfigurationForEngineEnable(isRecordingEnabled: Bool) -> Int {
        let applied = audioSessionQueue.sync {
            guard CallingxSessionOwnership.callingxOwnsSession else { return true }
            return self.applySystemCallConfiguration(isRecordingEnabled: isRecordingEnabled, skipIfUnchanged: true)
        }
        return applied ? 0 : -4100
    }

    // MARK: - Route-change observer

    /// Registers the AVAudioSession route-change observer for the current call.
    /// the change is sent to the JS side.
    public func startRouteObserver() {
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.hasRouteObserver else { return }
            self.hasRouteObserver = true
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(self.handleRouteChange(_:)),
                name: AVAudioSession.routeChangeNotification,
                object: nil
            )
        }
    }

    /// Removes the route-change observer. Called on end-of-call / provider reset.
    public func stopRouteObserver() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.hasRouteObserver else { return }
            self.hasRouteObserver = false
            NotificationCenter.default.removeObserver(self, name: AVAudioSession.routeChangeNotification, object: nil)
        }
    }

    @objc private func handleRouteChange(_ notification: Notification) {
        // Defensive: a stray notification after ownership is released must not emit.
        // Read-only — emits a bare signal; JS re-fetches the device status from the SDK.
        guard CallingxSessionOwnership.callingxOwnsSession else { return }
        CallingxImpl.sharedInstance?.sendEvent(CallingxEvents.didChangeAudioRoute, body: nil)
    }

    // MARK: - Private

    private func refreshScreenShareAudioConfiguration() {
        guard CallingxSessionOwnership.callingxOwnsSession else { return }
        _ = applySystemCallConfiguration(isRecordingEnabled: false, skipIfUnchanged: true, screenShareAudioUpdate: true)
    }

    /// - Parameters:
    ///   - isRecordingEnabled: whether the engine being enabled records (`false` outside the hook).
    ///   - skipIfUnchanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: `false` if `setConfiguration` threw.
    private func applySystemCallConfiguration(
        isRecordingEnabled: Bool,
        skipIfUnchanged: Bool,
        screenShareAudioUpdate: Bool = false
    ) -> Bool {
        let currentDevice = stateQueue.sync { defaultAudioDevice }
        do {
            let result = try AudioSessionConfigLock.run { session -> (RTCAudioSessionConfiguration, Bool)? in
                // Leave playback alone. A later recording enable will pick up the current flag.
                if screenShareAudioUpdate && session.category != AVAudioSession.Category.playAndRecord.rawValue {
                    return nil
                }
                let rtcConfig = makeConfiguration(
                    device: currentDevice,
                    isRecordingEnabled: isRecordingEnabled,
                    currentCategory: session.category,
                    routeOptions: screenShareAudioUpdate ? session.categoryOptions : nil
                )
                let changed = session.category != rtcConfig.category
                    || session.mode != rtcConfig.mode
                    || session.categoryOptions != rtcConfig.categoryOptions
                // During an interruption, save the configuration for the next activation.
                if (changed || !skipIfUnchanged) && (!screenShareAudioUpdate || session.isActive) {
                    // The SDK speaker picker sets the built-in mic and a temporary speaker
                    // override. Changing category options can drop that override.
                    let keepSpeaker = screenShareAudioUpdate
                        && AVAudioSession.sharedInstance().preferredInput?.portType == .builtInMic
                        && session.currentRoute.outputs.first?.portType == .builtInSpeaker
                    try session.setConfiguration(rtcConfig)
                    if keepSpeaker {
                        try session.overrideOutputAudioPort(.speaker)
                    }
                }
                return (rtcConfig, changed)
            }
            if let (rtcConfig, changed) = result {
                CallingxLog.audio.debugPublic("[applySystemCallConfiguration] category=\(rtcConfig.category) mode=\(rtcConfig.mode) changed=\(changed) recording=\(isRecordingEnabled)")
            }
            return true
        } catch {
            CallingxLog.audio.errorPublic("[applySystemCallConfiguration] Error: \(error)")
            return false
        }
    }

    /// Builds the callingx audio config and sets it as WebRTC's default.
    private func makeConfiguration(
        device: DefaultAudioDevice,
        isRecordingEnabled: Bool,
        currentCategory: String,
        routeOptions: AVAudioSession.CategoryOptions?
    ) -> RTCAudioSessionConfiguration {
        // Same rule as StreamInCallManager: .playAndRecord when the engine records, the mic
        // permission is granted, or the session is already .playAndRecord.
        let wantsPlayAndRecord = isRecordingEnabled
            || micPermissionGranted()
            || currentCategory == AVAudioSession.Category.playAndRecord.rawValue

        // webRTC() singleton hardcodes sampleRate=48000 / ioBufferDuration=0.02 — keep those.
        let rtcConfig = RTCAudioSessionConfiguration.webRTC()
        if !wantsPlayAndRecord {
            // No mic permission (denied or not yet asked) and nothing recording yet: an output-only
            // engine under .playAndRecord/.voiceChat (VPIO) can render no remote audio. With the mic
            // permission the SDK keeps the input chain prepared (always-prepared mode); without it
            // that's impossible, so a pure-output, no-VPIO .playback session keeps remote audio
            // audible. Not self-healing on its own: a later recording enable (mic published after
            // the grant) runs the willEnable hook with isRecordingEnabled=true, which upgrades to
            // .playAndRecord before the engine starts. Once in .playAndRecord we stay there: the
            // speaker-only fallback enables with isRecordingEnabled=false and must not downgrade the
            // session mid-call.
            // Known gap: .playback can't route to the receiver (earpiece) — that route
            // only exists under .playAndRecord.
            rtcConfig.category = AVAudioSession.Category.playback.rawValue
            rtcConfig.mode = AVAudioSession.Mode.spokenAudio.rawValue
            rtcConfig.categoryOptions = [.mixWithOthers]
        } else {
            // XCode 16 and older don't expose .allowBluetoothHFP
            // https://forums.swift.org/t/xcode-26-avaudiosession-categoryoptions-allowbluetooth-deprecated/80956
            #if compiler(>=6.2) // For Xcode 26.0+
                let bluetoothOption: AVAudioSession.CategoryOptions = .allowBluetoothHFP
            #else
                let bluetoothOption: AVAudioSession.CategoryOptions = .allowBluetooth
            #endif

            // The SDK picker may have changed the route since the call started.
            // A share toggle must only change mixing, never restore the join-time default.
            var categoryOptions: AVAudioSession.CategoryOptions = routeOptions ?? [bluetoothOption, .allowBluetoothA2DP]
            if routeOptions == nil, device == .speaker {
                categoryOptions.insert(.defaultToSpeaker)
            }
            if screenShareAudioSource != nil {
                categoryOptions.insert(.mixWithOthers)
            } else {
                categoryOptions.remove(.mixWithOthers)
            }

            rtcConfig.category = AVAudioSession.Category.playAndRecord.rawValue
            rtcConfig.mode = AVAudioSession.Mode.voiceChat.rawValue
            rtcConfig.categoryOptions = categoryOptions
        }
        RTCAudioSessionConfiguration.setWebRTC(rtcConfig)
        return rtcConfig
    }

    private func micPermissionGranted() -> Bool {
        if #available(iOS 17.0, *) {
            return AVAudioApplication.shared.recordPermission == .granted
        } else {
            return AVAudioSession.sharedInstance().recordPermission == .granted
        }
    }
}
