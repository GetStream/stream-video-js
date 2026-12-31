import Foundation
import AVFoundation
import stream_react_native_webrtc

public enum CallAudioRole {
    case listener
    case communicator
}

public enum DefaultAudioDevice {
    case speaker
    case earpiece

    public init(endpointType: String) {
        self = endpointType.lowercased() == "earpiece" ? .earpiece : .speaker
    }
}

public struct StreamAudioSessionInputs {
    public var role: CallAudioRole
    public var defaultDevice: DefaultAudioDevice
    /// Also allow Bluetooth A2DP outputs (system calls; `false` for regular calls).
    public var allowsBluetoothA2DP: Bool

    public init(role: CallAudioRole, defaultDevice: DefaultAudioDevice, allowsBluetoothA2DP: Bool) {
        self.role = role
        self.defaultDevice = defaultDevice
        self.allowsBluetoothA2DP = allowsBluetoothA2DP
    }

    /// A system (CallKit / LiveCommunicationKit) call: communicator, A2DP allowed.
    public static func systemCall(defaultDevice: DefaultAudioDevice) -> StreamAudioSessionInputs {
        StreamAudioSessionInputs(role: .communicator, defaultDevice: defaultDevice, allowsBluetoothA2DP: true)
    }
}

/// An explicit output route chosen via the device picker.
///
/// No pick means the call uses the category-driven default (`.defaultToSpeaker` when the default
/// device is the speaker), which keeps the default route headphone-aware. Once the user picks a
/// device the route is driven explicitly instead.
enum AudioOutputRoute: Equatable {
    case speaker
    /// Built-in earpiece (the built-in mic uid), wired headset, or Bluetooth — all reached via
    /// `overrideOutputAudioPort(.none)` + `setPreferredInput(port)`.
    case input(uid: String)
}

/// The audio session configuration rules shared by both call paths, and the output routing.
/// Stateless: callers pass every input, so it can run on any thread, including the WebRTC worker
/// thread inside an engine hook. Callers hold `AudioSessionConfigLock` (not taken here: it is not
/// reentrant, and callers pair the configuration with a route change under the same lock).
enum StreamAudioSessionConfiguration {

    /// Builds the configuration from `inputs` and `route`, sets it as WebRTC's default (keeps
    /// WebRTC's internal state consistent during interruptions/route changes) and applies it.
    /// - Parameters:
    ///   - route: the call's output pick; an earpiece pick drops `.defaultToSpeaker`, otherwise
    ///     `overrideOutputAudioPort(.none)` resolves back to the speaker.
    ///   - isRecordingEnabled: whether the engine being enabled records (`false` outside the hook).
    ///   - onlyIfChanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: the configuration and whether category/mode/options differed from the session's.
    @discardableResult
    static func apply(
        _ inputs: StreamAudioSessionInputs,
        route: AudioOutputRoute?,
        to session: RTCAudioSession,
        isRecordingEnabled: Bool = false,
        onlyIfChanged: Bool = false
    ) throws -> (config: RTCAudioSessionConfiguration, changed: Bool) {
        let rtcConfig = make(
            inputs,
            prefersEarpiece: prefersEarpiece(route),
            isRecordingEnabled: isRecordingEnabled,
            currentCategory: session.category
        )
        let changed = session.category != rtcConfig.category
            || session.mode != rtcConfig.mode
            || session.categoryOptions != rtcConfig.categoryOptions
        if changed || !onlyIfChanged {
            try session.setConfiguration(rtcConfig)
        }
        return (rtcConfig, changed)
    }

    /// Drives the output route. Throws if a session command fails, so callers can commit the pick
    /// only once the route is applied. A pick whose input is gone is skipped (no error).
    static func applyOutputRoute(_ route: AudioOutputRoute, to session: RTCAudioSession) throws {
        let availableInputs = AVAudioSession.sharedInstance().availableInputs
        switch route {
        case .speaker:
            if let builtInMic = availableInputs?.first(where: { $0.portType == .builtInMic }) {
                try session.setPreferredInput(builtInMic)
            }
            try session.overrideOutputAudioPort(.speaker)
        case .input(let uid):
            try session.overrideOutputAudioPort(.none)
            if let port = availableInputs?.first(where: { $0.uid == uid }) {
                try session.setPreferredInput(port)
            }
        }
    }

    /// Back to the category-driven default route.
    static func clearOutputRoute(on session: RTCAudioSession) throws {
        try session.overrideOutputAudioPort(.none)
        try AVAudioSession.sharedInstance().setPreferredInput(nil)
    }

    /// Whether `route` is the built-in earpiece (the built-in mic uid, in the picker's id scheme).
    private static func prefersEarpiece(_ route: AudioOutputRoute?) -> Bool {
        guard case .input(let uid) = route else { return false }
        return AVAudioSession.sharedInstance().availableInputs?
            .contains { $0.uid == uid && $0.portType == .builtInMic } ?? false
    }

    /// The configuration rules shared by both paths; sets the result as WebRTC's default.
    /// - Parameter currentCategory: the live `RTCAudioSession.category`, so an output-only enable
    ///   never downgrades a `.playAndRecord` session.
    private static func make(
        _ inputs: StreamAudioSessionInputs,
        prefersEarpiece: Bool,
        isRecordingEnabled: Bool,
        currentCategory: String
    ) -> RTCAudioSessionConfiguration {
        // .playAndRecord when the engine records, the mic permission is granted, or the session is
        // already .playAndRecord.
        let wantsPlayAndRecord = isRecordingEnabled
            || micPermissionGranted()
            || currentCategory == AVAudioSession.Category.playAndRecord.rawValue

        // webRTC() singleton hardcodes sampleRate=48000 / ioBufferDuration=0.02 — keep those.
        let rtcConfig = RTCAudioSessionConfiguration.webRTC()
        if inputs.role == .listener {
            // High quality audio playback, microphone disabled. .spokenAudio + .mixWithOthers: the
            // listener flow is passive spoken-audio playback, so other apps' audio keeps playing
            // under it and the system handles ducking for spoken content.
            // TODO: for stereo we should disallow BluetoothHFP and allow only allowBluetoothA2DP
            // note: this is the behaviour of iOS native SDK, but fails here with (OSStatus error -50.)
            rtcConfig.category = AVAudioSession.Category.playback.rawValue
            rtcConfig.mode = AVAudioSession.Mode.spokenAudio.rawValue
            rtcConfig.categoryOptions = [.mixWithOthers]
        } else if !wantsPlayAndRecord {
            // Communicator without mic permission (denied or not yet asked) and nothing recording
            // yet: an output-only engine under .playAndRecord/.voiceChat (VPIO) can render no
            // remote audio. With the mic permission the SDK keeps the input chain prepared
            // (always-prepared mode); without it that's impossible, so a pure-output, no-VPIO
            // .playback session keeps remote audio audible. Not self-healing on its own: a later
            // recording enable (mic published after the grant) runs the willEnable hook with
            // isRecordingEnabled=true, which upgrades to .playAndRecord before the engine starts.
            // Once in .playAndRecord we stay there: the speaker-only fallback enables with
            // isRecordingEnabled=false and must not downgrade the session mid-call.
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

            var categoryOptions: AVAudioSession.CategoryOptions = [bluetoothOption, .mixWithOthers]
            if inputs.allowsBluetoothA2DP {
                categoryOptions.insert(.allowBluetoothA2DP)
            }
            if inputs.defaultDevice == .speaker && !prefersEarpiece {
                categoryOptions.insert(.defaultToSpeaker)
            }

            rtcConfig.category = AVAudioSession.Category.playAndRecord.rawValue
            rtcConfig.mode = AVAudioSession.Mode.voiceChat.rawValue
            rtcConfig.categoryOptions = categoryOptions
        }
        RTCAudioSessionConfiguration.setWebRTC(rtcConfig)
        return rtcConfig
    }

    private static func micPermissionGranted() -> Bool {
        if #available(iOS 17.0, *) {
            return AVAudioApplication.shared.recordPermission == .granted
        } else {
            return AVAudioSession.sharedInstance().recordPermission == .granted
        }
    }
}
