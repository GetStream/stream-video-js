import Foundation
import AVFoundation
import stream_react_native_webrtc

enum CallAudioRole {
    case listener
    case communicator
}

enum DefaultAudioDevice {
    case speaker
    case earpiece
}

/// Configuration inputs for `StreamAudioSessionConfiguration.apply`
struct StreamAudioSessionInputs {
    var role: CallAudioRole
    var defaultDevice: DefaultAudioDevice
    /// The user picked the built-in earpiece: `.defaultToSpeaker` is dropped, otherwise
    /// `overrideOutputAudioPort(.none)` resolves back to the speaker.
    var prefersEarpiece: Bool
    /// Also allow Bluetooth A2DP outputs (system calls, as callingx did; `false` for regular calls).
    var allowsBluetoothA2DP: Bool
}

/// The audio session configuration rules shared by both call paths, and the system call's inputs.
/// Stateless: callers pass every input (the default device is read from `StreamAudioSession` by the
/// caller), so it can run on any thread, including the WebRTC worker thread inside an engine hook.
enum StreamAudioSessionConfiguration {

    /// The system call's inputs: communicator, the shared default device, A2DP allowed (kept from
    /// callingx), no explicit pick.
    static func systemCallInputs(defaultDevice: DefaultAudioDevice) -> StreamAudioSessionInputs {
        StreamAudioSessionInputs(
            role: .communicator,
            defaultDevice: defaultDevice,
            prefersEarpiece: false,
            allowsBluetoothA2DP: true
        )
    }

    /// Builds the configuration from `inputs`, sets it as WebRTC's default (keeps WebRTC's internal
    /// state consistent during interruptions/route changes) and applies it to the session. The one
    /// configuration entry point for both paths: the system path (start/answer action,
    /// `didActivate`, engine enable, through `StreamAudioSession`) and `StreamInCallManagerImpl`
    /// (`start()`, its willEnable hook body, the device picker).
    ///
    /// The caller holds `AudioSessionConfigLock` (not taken here: it is not reentrant, and callers
    /// pair the configuration with an activation or a route change under the same lock).
    /// - Parameters:
    ///   - isRecordingEnabled: whether the engine being enabled records (`false` outside the hook).
    ///   - onlyIfChanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: the configuration and whether category/mode/options differed from the session's.
    @discardableResult
    static func apply(
        _ inputs: StreamAudioSessionInputs,
        to session: RTCAudioSession,
        isRecordingEnabled: Bool = false,
        onlyIfChanged: Bool = false
    ) throws -> (config: RTCAudioSessionConfiguration, changed: Bool) {
        let rtcConfig = make(
            inputs,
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

    /// The configuration rules shared by both paths; sets the result as WebRTC's default.
    /// - Parameter currentCategory: the live `RTCAudioSession.category`, so an output-only enable
    ///   never downgrades a `.playAndRecord` session.
    private static func make(
        _ inputs: StreamAudioSessionInputs,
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
            if inputs.defaultDevice == .speaker && !inputs.prefersEarpiece {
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
