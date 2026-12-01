import Foundation
import os
import UIKit
import AVFoundation
import stream_react_native_webrtc
import AVKit
import MediaPlayer

private enum Constants {
    /// Debounce interval for refreshing stereo playout state after audio route changes.
    ///
    /// When audio routes change rapidly (e.g., connecting/disconnecting Bluetooth devices),
    /// iOS can fire multiple `routeConfigurationChange` notifications in quick succession.
    /// This debounce prevents excessive calls to `refreshStereoPlayoutState()` which can
    /// cause audio glitches or unnecessary reconfiguration overhead.
    ///
    /// 500ms provides a good balance: long enough to coalesce rapid route change events,
    /// but short enough that users won't perceive a delay when switching audio devices.
    static let stereoRefreshDebounceSeconds: TimeInterval = 0.5
}

/// Implemented by the `StreamInCallManagerModule` TurboModule adapter, which forwards
/// to the codegen `emitOn*` emitters.
@objc public protocol StreamInCallManagerEventEmitter: AnyObject {
    func emitAudioDeviceChanged(_ payload: [String: Any])
    func emitAudioInterruption(_ payload: [String: Any])
    func emitAudioSessionDiagnostic(_ payload: [String: Any])
}

/// Stable device-id scheme for the JS layer. The built-in speaker is synthetic; every
/// other device is keyed by its `AVAudioSessionPortDescription.uid` (the
/// built-in earpiece is the built-in mic input routed with `.none`).
private enum AudioDeviceId {
    static let speaker = "speaker"
}

@objc public class StreamInCallManagerImpl: NSObject {

    /// The TurboModule adapter; events are dropped when it is gone.
    @objc public weak var eventEmitter: StreamInCallManagerEventEmitter?
    /// Resolves the live `WebRTCModule` through the adapter's module registry.
    @objc public var webRTCModuleProvider: (() -> WebRTCModule?)?

    private let audioSessionQueue = DispatchQueue(label: "io.getstream.rn.audioSessionQueue")

    private var callAudioRole: CallAudioRole = .communicator
    private var defaultAudioDevice: DefaultAudioDevice = .speaker
    /// Set between `start()` and `stop()`, pairing them. Unlike `ownsSession` it survives a system
    /// call's takeover, so `stop()` still tears down this call's state; every other guard checks
    /// `ownsSession`.
    private var hasCallState = false
    /// A regular call owns the session (from `start()` until `stop()` or a system call's takeover).
    private var ownsSession: Bool {
        StreamAudioSession.shared.currentOwner == .sdk
    }

    /// Whether we hold an `RTCAudioSession` activation (activations are counted). Only read/written
    /// inside `AudioSessionConfigLock.run`.
    ///
    /// Held from `start()` to `stop()`, not tied to the engine: the engine can be fully disabled and
    /// rebuilt mid-call (a REJOIN reconnect recreates the peer connections) and must find the session
    /// still active. Repaired after interruptions and by the diagnostics tracer.
    /// Gate calls into the core (`callWillStart` / `sessionDidActivate`): only from
    /// `audioSessionQueue`, never inside `AudioSessionConfigLock.run`.
    private var weActivatedSession = false

    private var enableStereo: Bool = false
    private var previousVolume: Float = 0.75

    private var stereoRefreshWorkItem: DispatchWorkItem?

    private let soundPlayer = SoundPlayer()

    /// Called from the TurboModule's `RCTInitializing.initialize`, i.e. only on the instance React
    /// Native wires to JS. Keep process-wide side effects out of `init`: the generated
    /// `RCTModuleProviders` also instantiates every codegen module class once as a throwaway
    /// provider that is never initialized nor invalidated.
    @objc public func initialize() {
        StreamAudioSession.shared.setDelegate(self)
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
        log("initialize: audio session delegate set, route change observer registered")
    }

    @objc public func invalidate() {
        NotificationCenter.default.removeObserver(self, name: AVAudioSession.routeChangeNotification, object: nil)
        log("invalidate: route change observer removed")
        stopSound()
        stop()
    }

    @objc(setAudioRole:)
    public func setAudioRole(audioRole: String) {
        audioSessionQueue.async { [self] in
            if ownsSession {
                log("AudioManager is already activated, audio role cannot be changed.")
                return
            }
            self.callAudioRole = audioRole.lowercased() == "listener" ? .listener : .communicator
        }
    }

    @objc(setDefaultAudioDeviceEndpointType:)
    public func setDefaultAudioDeviceEndpointType(endpointType: String) {
        audioSessionQueue.async { [self] in
            if ownsSession {
                log("AudioManager is already activated, default audio device cannot be changed.")
                return
            }
            self.defaultAudioDevice = DefaultAudioDevice(endpointType: endpointType)
        }
    }
    
    @objc(setEnableStereoAudioOutput:)
    public func setEnableStereoAudioOutput(enabled: Bool) {
        audioSessionQueue.async { [self] in
            if ownsSession {
                log("AudioManager is already activated, enable stereo audio output cannot be changed.")
                return
            }
            self.enableStereo = enabled
        }
    }

    @objc(setMuteMode:)
    public func setMuteMode(mode: Int) {
        audioSessionQueue.async { [self] in
            guard let adm = currentAudioDeviceModule() else {
                log("setMuteMode(\(mode)) skipped: no live call ADM")
                return
            }
            let muteMode = RTCAudioEngineMuteMode(rawValue: mode) ?? .voiceProcessing
            let result = adm.setMuteMode(muteMode)
            if result != 0 {
                log("setMuteMode(\(mode)) failed: \(result)")
                sendAudioSessionDiagnostic("setMuteModeError", extra: ["muteMode": mode, "result": result], includeSession: false)
            }
        }
    }

    @objc(setRecordingAlwaysPreparedMode:)
    public func setRecordingAlwaysPreparedMode(enabled: Bool) {
        audioSessionQueue.async { [self] in
            guard let adm = currentAudioDeviceModule() else {
                log("setRecordingAlwaysPreparedMode(\(enabled)) skipped: no live call ADM")
                return
            }
            let result = adm.setRecordingAlwaysPreparedMode(enabled)
            if result != 0 {
                log("setRecordingAlwaysPreparedMode(\(enabled)) failed: \(result)")
                sendAudioSessionDiagnostic("setRecordingAlwaysPreparedModeError", extra: ["enabled": enabled, "result": result], includeSession: false)
            }
        }
    }

    /// `granted` / `denied` / `undetermined`; anything but `granted` selects the `.playback` session.
    private func micPermissionState() -> String {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            case .undetermined: return "undetermined"
            @unknown default: return "unknown"
            }
        } else {
            switch AVAudioSession.sharedInstance().recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            case .undetermined: return "undetermined"
            @unknown default: return "unknown"
            }
        }
    }

    /// Inside `AudioSessionConfigLock`. Activates the session unless our activation is still in
    /// place. `isActive` is cleared by an interruption and stays cleared when WebRTC's
    /// re-activation on interruption-end fails, while our activation count is still held:
    /// re-activate then, or the engine restarts against an inactive session for the rest of the call.
    private func activateSessionIfNeeded(_ session: RTCAudioSession) throws -> (activated: Bool, reactivated: Bool) {
        let reactivated = weActivatedSession && !session.isActive
        guard !weActivatedSession || reactivated else { return (false, false) }
        if reactivated {
            // Release the stale count first (no system call while inactive), so the
            // re-activation does not take a second one that stop() never releases.
            weActivatedSession = false
            try? session.setActive(false)
        }
        try session.setActive(true)
        weActivatedSession = true
        return (true, reactivated)
    }

    /// Diagnostics tracer recovery. The ADM cannot restart its engine against an inactive
    /// session (no hardware format), and WebRTC re-activates the session only once per
    /// interruption end: re-activate it here when iOS cleared it, then open the engine gate
    /// (a no-op when `start()` already opened it; replays the playout/recording requests left
    /// gated by a `start()` whose activation failed). Resolves whether the session is active
    /// afterwards (`false` when the call manager is not started or callingx owns the session);
    /// rejects with the AVAudioSession error, e.g. `561017449` ('!int') while another app still
    /// owns the audio.
    @objc public func reactivateAudioSession(resolve: @escaping (Bool) -> Void, reject: @escaping (NSError) -> Void) {
        audioSessionQueue.async { [self] in
            guard ownsSession else {
                log("reactivateAudioSession: skipped, no regular call owns the session")
                resolve(false)
                return
            }
            do {
                let (activated, isActive) = try AudioSessionConfigLock.run { session in
                    (try activateSessionIfNeeded(session).activated, session.isActive)
                }
                log("reactivateAudioSession: activated=\(activated) isActive=\(isActive)")
                if isActive {
                    // Opens the gate (ignored while a system call owns the session).
                    StreamAudioSession.shared.sessionDidActivate(.sdk)
                }
                if activated {
                    DispatchQueue.main.async { [weak self] in
                        self?.sendAudioSessionDiagnostic("sessionReactivated")
                    }
                }
                resolve(isActive)
            } catch {
                log("reactivateAudioSession error: \(String(describing: error))")
                DispatchQueue.main.async { [weak self] in
                    self?.sendAudioSessionDiagnostic("sessionReactivateError", error: error)
                }
                reject(error as NSError)
            }
        }
    }

    /// Releases our session activation, if we hold one (`stop()` only). Idempotent; never throws.
    /// Runs even when a system call owns the session: it can take the session over after we
    /// activated, and skipping would leak our activation. The system's own activation also counts
    /// in RTCAudioSession, so our `setActive(false)` only decrements the count and never really
    /// deactivates a system-owned session.
    private func deactivateSessionIfNeeded(source: String) {
        AudioSessionConfigLock.run { session in
            guard weActivatedSession else { return }
            // RTCAudioSession decrements its activation count even when deactivation fails.
            weActivatedSession = false
            do {
                try session.setActive(false)
                log("\(source): deactivated session")
            } catch {
                log("\(source) deactivate error: \(String(describing: error))")
            }
        }
    }

    /// Fire-and-forget (the JS publish may land before or after it; see `weActivatedSession`).
    /// On `audioSessionQueue`: claim the session with this call's inputs (the core gates the engine,
    /// takes the wake lock and configures) → activate → report the activation (opens the gate) →
    /// request playout. Skipped while a system call holds an active session (a regular call joined
    /// during one; callingx calls never reach this): `hasCallState` stays `false`.
    @objc
    public func start() {
        audioSessionQueue.async { [self] in
            if hasCallState {
                return
            }
            let inputs = StreamAudioSessionInputs(
                role: callAudioRole,
                defaultDevice: defaultAudioDevice,
                allowsBluetoothA2DP: false
            )
            let configurationError: Error?
            switch StreamAudioSession.shared.callWillStart(.sdk, inputs: inputs) {
            case .notClaimed:
                // Not started: nothing to undo in stop(), and a later start() can still claim.
                log("start: callingx owns the session, skipped")
                return
            case .claimed:
                configurationError = nil
            case .configurationFailed(let error):
                configurationError = error
            }
            let adm = currentAudioDeviceModule()

            // Set while the engine is gated (callWillStart above), so its first start is already
            // stereo with voice processing bypassed: opening the gate (sessionDidActivate below) can
            // start the engine before setPlayout, by replaying a request held while gated. Cleared by
            // stop()'s reset().
            if callAudioRole == .listener && enableStereo {
                adm?.setStereoPlayoutPreference(true)
            }

            var sessionActive = false
            do {
                // A configuration failure skips the activation, like an activation failure.
                if let configurationError {
                    throw configurationError
                }
                let activated = try AudioSessionConfigLock.run { session in
                    try activateSessionIfNeeded(session).activated
                }
                sessionActive = true
                log("start: activated=\(activated)")
                sendAudioSessionDiagnostic("sessionActivated", extra: ["activated": activated])
            } catch {
                // The gate stays closed: the engine must not start against an inactive session.
                // `reactivateAudioSession` (diagnostics tracer) activates and opens it later.
                // String(describing:) shows the real error; localizedDescription prints "error 0".
                log("start error: \(String(describing: error))")
                sendAudioSessionDiagnostic("startError", error: error)
            }

            DispatchQueue.main.async {
                // Turns the screen off on the earpiece; route changes update it from here on.
                self.updateProximityMonitoring()
            }

            // Makes a second start() a no-op and arms stop()'s teardown.
            hasCallState = true
            if sessionActive {
                // Opens the gate (ignored if a system call took the session over meanwhile).
                StreamAudioSession.shared.sessionDidActivate(.sdk)
            }
            if let adm {
                do {
                    try adm.setPlayout(true)
                    self.log("adm.setPlayout(true) done")
                } catch {
                    log("Error starting playout: \(String(describing: error))")
                    sendAudioSessionDiagnostic("startPlayoutError", error: error)
                }
            } else {
                log("start: no audio device module, playout not started")
                sendAudioSessionDiagnostic("startNoAudioDeviceModule")
            }
        }
    }

    /// Callingx calls never reach this (JS skips native `stop()` for them). It runs under a system
    /// call only after that call took the session over from this one (a ringing call answered
    /// mid-call): then only our own state is released, and the engine, the route and the wake lock
    /// are left to the system call.
    @objc
    public func stop() {
        audioSessionQueue.async { [self] in
            if !hasCallState {
                // Releases an activation if one is held; no-op otherwise.
                deactivateSessionIfNeeded(source: "stop")
                finishStopOnMain()
                return
            }
            // Outside AudioSessionConfigLock: ADM calls hop to the worker thread (hooks).
            // reset() stops/releases the engine and re-arms the engine availability to `.default`.
            // Skipped under a system call: it would re-open that call's gate.
            if StreamAudioSession.shared.isSystemOwned {
                log("stop: callingx owns the session, engine reset skipped")
            } else {
                currentAudioDeviceModule()?.reset()
            }
            StreamAudioSession.shared.clearOutputRoute(for: .sdk)
            // After the engine stopped. Under a system call this only decrements WebRTC's activation count.
            deactivateSessionIfNeeded(source: "stop")
            StreamAudioSession.shared.callDidEnd(.sdk)
            hasCallState = false
            // Cancel any pending debounced stereo refresh
            stereoRefreshWorkItem?.cancel()
            stereoRefreshWorkItem = nil
            callAudioRole = .communicator
            // The default device is not reset: JS sets it before every start().
            enableStereo = false
            finishStopOnMain()
        }
    }

    /// Disables proximity. The wake lock is released by `StreamAudioSession.callDidEnd(.sdk)`.
    private func finishStopOnMain() {
        DispatchQueue.main.async {
            // Disable proximity monitoring to disable earpiece detection
            self.setProximityMonitoringEnabled(false)
        }
    }

    @objc(showAudioRoutePicker)
    public func showAudioRoutePicker() {
        DispatchQueue.main.async {
            // AVRoutePickerView is the default UI with a
            // button that users tap to stream audio/video content to a media receiver
            let routePicker = AVRoutePickerView()
            // Send a touch up inside event to the button to trigger the audio route picker
            (routePicker.subviews.first { $0 is UIButton } as? UIButton)?
                .sendActions(for: .touchUpInside)
        }
    }

    /// `true` picks the speaker (kept as the call's pick, like a device picker choice); `false`
    /// drops the pick and returns to the category-driven default route.
    @objc(setForceSpeakerphoneOn:)
    public func setForceSpeakerphoneOn(enable: Bool) {
        audioSessionQueue.async {
            if enable {
                StreamAudioSession.shared.selectOutputRoute(.speaker)
            } else {
                StreamAudioSession.shared.clearOutputRoute(for: nil)
            }
        }
    }

    // MARK: - Audio Device Picker

    @objc(getAudioDeviceStatus:)
    public func getAudioDeviceStatus(resolve: @escaping ([String: Any]) -> Void) {
        audioSessionQueue.async { [weak self] in
            guard let self else {
                resolve(["devices": [], "currentEndpointType": "Unknown"])
                return
            }
            resolve(self.buildAudioDevicesState())
        }
    }

    /// Switches the audio output to the device with the given id, for whichever call owns the
    /// session. The core keeps it as the call's pick.
    @objc(chooseAudioDeviceEndpoint:)
    public func chooseAudioDeviceEndpoint(id: String) {
        audioSessionQueue.async {
            let route: AudioOutputRoute = id == AudioDeviceId.speaker ? .speaker : .input(uid: id)
            StreamAudioSession.shared.selectOutputRoute(route)
        }
    }

    /// Canonical endpoint-type string shared with the JS layer.M ust match with the Android implementation.
    private func endpointType(for portType: AVAudioSession.Port) -> String {
        switch portType {
        case .builtInSpeaker: return "Speaker"
        case .builtInMic, .builtInReceiver: return "Earpiece"
        case .headphones, .headsetMic: return "Wired Headset"
        case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .carAudio: return "Bluetooth Device"
        default: return "Unknown"
        }
    }

    private func hasExternalAudioDevice(_ session: AVAudioSession) -> Bool {
        let external: Set<AVAudioSession.Port> = [
            .headphones, .headsetMic, .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .carAudio,
        ]
        if session.availableInputs?.contains(where: { external.contains($0.portType) }) == true {
            return true
        }
        return session.currentRoute.outputs.contains { external.contains($0.portType) }
    }

    private func buildAudioDevicesState() -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        let inputs = session.availableInputs ?? []
        let hasExternal = hasExternalAudioDevice(session)

        var devices: [[String: String]] = [
            ["id": AudioDeviceId.speaker, "name": "Speaker", "type": "Speaker"]
        ]
        for port in inputs {
            let isBuiltInMic = port.portType == .builtInMic
            // Hide the earpiece when a wired/BT device is present — it can't be routed to
            // while one is connected, so listing it would be a dead, duplicate option.
            if isBuiltInMic && hasExternal { continue }
            devices.append([
                "id": port.uid,
                "name": isBuiltInMic ? "Earpiece" : port.portName,
                "type": endpointType(for: port.portType),
            ])
        }

        let output = session.currentRoute.outputs.first
        let currentEndpointType = output.map { endpointType(for: $0.portType) } ?? "Unknown"

        // Output-only routes (e.g. wired headphones without a mic) never appear in
        // availableInputs. Add the active output when no listed device already represents
        // its endpoint type, so it stays visible and selectable in the picker.
        if let output,
           output.portType != .builtInSpeaker,
           !devices.contains(where: { $0["type"] == currentEndpointType }) {
            devices.append([
                "id": output.uid,
                "name": output.portName,
                "type": currentEndpointType,
            ])
        }

        let selectedDeviceId: String?
        if output?.portType == .builtInSpeaker {
            selectedDeviceId = AudioDeviceId.speaker
        } else if let inputUid = session.currentRoute.inputs.first?.uid,
                  devices.contains(where: { $0["id"] == inputUid }) {
            // The active input maps to a listed device (earpiece / wired / BT).
            selectedDeviceId = inputUid
        } else {
            // Output is on a device whose active input differs from a listed one — e.g. BT is
            // the output while the input stayed built-in mic. Match by the output's endpoint
            // type so the picker highlights the actual output (not the earpiece).
            selectedDeviceId = devices.first(where: { $0["type"] == currentEndpointType })?["id"]
        }

        var result: [String: Any] = [
            "devices": devices,
            "currentEndpointType": currentEndpointType,
        ]
        if let selectedDeviceId {
            result["selectedDeviceId"] = selectedDeviceId
        }
        return result
    }

    /// Compact snapshot of the shared audio session, attached to the JS-side diagnostics traces
    /// (stored with the call stats, so keep it small).
    @objc public func getAudioSessionState() -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        let route = session.currentRoute
        let inputs = route.inputs.map { $0.portType.rawValue }.joined(separator: ",")
        let outputs = route.outputs.map { $0.portType.rawValue }.joined(separator: ",")
        return [
            // e.g. "PlayAndRecord" / "VoiceChat" instead of "AVAudioSessionCategoryPlayAndRecord"
            "category": session.category.rawValue.replacingOccurrences(of: "AVAudioSessionCategory", with: ""),
            "mode": session.mode.rawValue.replacingOccurrences(of: "AVAudioSessionMode", with: ""),
            "options": session.categoryOptions.rawValue,
            "isActive": RTCAudioSession.sharedInstance().isActive,
            "isOtherAudioPlaying": session.isOtherAudioPlaying,
            "callingxOwnsSession": StreamAudioSession.shared.isSystemOwned,
            "route": "\(inputs)>\(outputs)",
            "micPermission": micPermissionState(),
        ]
    }

    @objc
    public func logAudioState() {
        log(getAudioStateLog())
    }
    
    @objc(getAudioStateLog)
    public func getAudioStateLog() -> String {
        let session = AVAudioSession.sharedInstance()
        
        guard let adm = currentAudioDeviceModule() else {
            return "No audio device module found"
        }
        
        // Read the ADM first: its getters hop to the worker thread and must not run under
        // AudioSessionConfigLock.
        let admState = """
          IsPlaying: \(adm.isPlaying)
          IsRecording: \(adm.isRecording)
          IsVoiceProcessingAGCEnabled: \(adm.isVoiceProcessingAGCEnabled)
          IsVoiceProcessingBypassed: \(adm.isVoiceProcessingBypassed)
          IsVoiceProcessingEnabled: \(adm.isVoiceProcessingEnabled)
          IsStereoPlayoutEnabled: \(adm.isStereoPlayoutEnabled)
        """

        // WebRTC wraps AVAudioSession with RTCAudioSession; log its state as well.
        return AudioSessionConfigLock.run { rtcSession in
            let rtcAVSession = rtcSession.session
            let logString = """
            AVAudioSession State:
              Category: \(session.category.rawValue)
              Mode: \(session.mode.rawValue)
              Output Port: \(session.currentRoute.outputs.first?.portName ?? "N/A")
              Input Port: \(session.currentRoute.inputs.first?.portName ?? "N/A")
              Category Options: \(session.categoryOptions)
              InputNumberOfChannels: \(session.inputNumberOfChannels)
              OutputNumberOfChannels: \(session.outputNumberOfChannels)

            AudioDeviceModule State:
            \(admState)

            RTCAudioSession State:
              Wrapped Category: \(rtcAVSession.category.rawValue)
              Wrapped Mode: \(rtcAVSession.mode.rawValue)
              Wrapped Output Port: \(rtcAVSession.currentRoute.outputs.first?.portName ?? "N/A")
              Wrapped Input Port: \(rtcAVSession.currentRoute.inputs.first?.portName ?? "N/A")
              Wrapped Category Options: \(rtcAVSession.categoryOptions)
              UseManualAudio: \(rtcSession.useManualAudio)
              IsAudioEnabled: \(rtcSession.isAudioEnabled)
              IsActive: \(rtcSession.isActive)
              ActivationCount: \(rtcSession.activationCount)
            """
            return logString
        }
    }

    @objc(muteAudioOutput)
    public func muteAudioOutput() {
        DispatchQueue.main.async { [self] in
            let volumeView = MPVolumeView()

            // Add to a temporary view hierarchy to make it functional
            if let window = getCurrentWindow() {
                volumeView.frame = CGRect(x: -1000, y: -1000, width: 1, height: 1)
                window.addSubview(volumeView)

                // Give it a moment to initialize
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    if let slider = volumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
                        self.previousVolume = slider.value
                        slider.setValue(0.0, animated: false)
                        slider.sendActions(for: .valueChanged)
                        self.log("Audio output muted via slider event")
                    } else {
                        self.log("Could not find volume slider")
                    }

                    // Remove from view hierarchy after use
                    volumeView.removeFromSuperview()
                }
            }
        }
    }

    @objc(unmuteAudioOutput)
    public func unmuteAudioOutput() {
        DispatchQueue.main.async { [self] in
            let volumeView = MPVolumeView()

            // Add to a temporary view hierarchy to make it functional
            if let window = getCurrentWindow() {
                volumeView.frame = CGRect(x: -1000, y: -1000, width: 1, height: 1)
                window.addSubview(volumeView)

                // Give it a moment to initialize
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    if let slider = volumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
                        let targetVolume = self.previousVolume > 0 ? self.previousVolume : 0.75
                        slider.setValue(targetVolume, animated: false)
                        slider.sendActions(for: .valueChanged)
                        self.log("Audio output unmuted via slider event")
                    } else {
                        self.log("Could not find volume slider")
                    }

                    // Remove from view hierarchy after use
                    volumeView.removeFromSuperview()
                }
            }
        }
    }

    // MARK: - Interruption Repair

    /// Interruption-ended repair: RTCAudioSession re-activates the session once (synchronously,
    /// before the notification reaches the core) and the ADM then restarts its engine; when that
    /// re-activation failed (`isActive` false while our activation count is held), the engine
    /// would restart against an inactive session for the rest of the call. Re-activate on
    /// `audioSessionQueue`; no ADM calls (the gate is already open, the ADM restarts by itself).
    private func repairSessionAfterInterruption() {
        audioSessionQueue.async { [self] in
            guard ownsSession else {
                log("interruptionEnded: repair skipped, no regular call owns the session")
                return
            }
            let reactivated: Bool
            do {
                reactivated = try AudioSessionConfigLock.run { session in
                    guard weActivatedSession, !session.isActive else { return false }
                    return try activateSessionIfNeeded(session).reactivated
                }
            } catch {
                log("interruptionEnded reactivate error: \(String(describing: error))")
                sendAudioSessionDiagnostic("sessionReactivateError", error: error, extra: ["trigger": "interruptionEnded"])
                return
            }
            if reactivated {
                log("interruptionEnded: re-activated the session")
                sendAudioSessionDiagnostic("sessionReactivated", extra: ["trigger": "interruptionEnded"])
            } else {
                log("interruptionEnded: session active, no repair needed")
            }
        }
    }

    // MARK: - Route Change Handling

    /// Observes `AVAudioSession.routeChangeNotification` (registered once in `initialize()`) for
    /// every call that owns the session, regular or CallKit/LCK, and sends JS the device state
    /// (`onAudioDeviceChanged`).
    /// - Regular call: also refreshes stereo playout (listener) and proximity monitoring; the
    ///   device state is sent for the communicator role only.
    /// - System call: the device state only (CallKit/LCK handles proximity).
    @objc
    private func handleAudioRouteChange(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let reasonValue = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue) else {
            return
        }
        guard let owner = StreamAudioSession.shared.currentOwner else {
            log("Audio route change ignored: no call owns the session (reason=\(routeChangeReasonDescription(reason)))")
            return
        }

        log("Audio route change (owner=\(owner), reason=\(routeChangeReasonDescription(reason)))")
        logAudioState()

        switch owner {
        case .sdk:
            handleRegularCallRouteChange(reason)
        case .system:
            audioSessionQueue.async { [weak self] in
                // The owner may have changed meanwhile (system call ended).
                guard let self, StreamAudioSession.shared.currentOwner == .system else { return }
                self.eventEmitter?.emitAudioDeviceChanged(self.buildAudioDevicesState())
            }
        }
    }

    private func handleRegularCallRouteChange(_ reason: AVAudioSession.RouteChangeReason) {
        if reason == .routeConfigurationChange {
            audioSessionQueue.async { [weak self] in
                guard let self else { return }
                // Cancel any pending debounced refresh
                stereoRefreshWorkItem?.cancel()
                // Create a new debounced work item
                let workItem = DispatchWorkItem { [weak self] in
                    guard let adm = self?.currentAudioDeviceModule() else {
                        self?.log("Audio device module is not ready")
                        return
                    }
                    adm.refreshStereoPlayoutState()
                    self?.log("Executed debounced refreshStereoPlayoutState")
                }
                stereoRefreshWorkItem = workItem
                // Schedule the work item after debounce interval
                audioSessionQueue.asyncAfter(deadline: .now() + Constants.stereoRefreshDebounceSeconds, execute: workItem)
            }
        }

        // Notify JS of the updated device list / selection.
        audioSessionQueue.async { [weak self] in
            guard let self,
                  self.ownsSession,
                  self.callAudioRole == .communicator else { return }
            self.eventEmitter?.emitAudioDeviceChanged(self.buildAudioDevicesState())
        }

        // Route changes can arrive on arbitrary queues; ensure UI-safe work on main
        DispatchQueue.main.async { [weak self] in
            self?.updateProximityMonitoring()
        }
    }

    // MARK: - Proximity Handling

    private func updateProximityMonitoring() {
        // Proximity is only meaningful while a regular call owns the session (CallKit/LCK handle
        // proximity for system calls).
        guard ownsSession else {
            setProximityMonitoringEnabled(false)
            return
        }
        let session = AVAudioSession.sharedInstance()
        let port = session.currentRoute.outputs.first?.portType
        let isEarpiece = (port == .builtInReceiver)
        setProximityMonitoringEnabled(isEarpiece)
    }

    private func setProximityMonitoringEnabled(_ enabled: Bool) {
        // Always toggle on the main thread
        if Thread.isMainThread {
            if UIDevice.current.isProximityMonitoringEnabled != enabled {
                UIDevice.current.isProximityMonitoringEnabled = enabled
                log("Proximity monitoring \(enabled ? "ENABLED" : "DISABLED")")
            }
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.setProximityMonitoringEnabled(enabled)
            }
        }
    }

    // MARK: - Call Sounds

    /// Starts the looping ringing tone. See `SoundPlayer`.
    /// - Parameter playIfMuted: Android-only, accepted so the spec signature matches across
    ///   platforms; iOS playback follows the call's audio session.
    @objc(playSound:playIfMuted:)
    public func playSound(soundName: String?, playIfMuted: Bool) {
        soundPlayer.playSound(soundName)
    }

    @objc(stopSound)
    public func stopSound() {
        soundPlayer.stopSound()
    }

    /// Surfaces native audio-session results/failures (otherwise only NSLog'd) to the JS call tracer.
    private func sendAudioSessionDiagnostic(
        _ event: String,
        error: Error? = nil,
        extra: [String: Any] = [:],
        includeSession: Bool = true
    ) {
        var body = includeSession ? getAudioSessionState() : [:]
        body.merge(extra) { _, new in new }
        body["event"] = event
        if let error {
            body["error"] = String(String(describing: error).prefix(200))
        }
        eventEmitter?.emitAudioSessionDiagnostic(body)
    }

    // MARK: - Helper Methods

    private func getCurrentWindow() -> UIWindow? {
        // With multiple connected scenes the first one may be in the background,
        // so prefer the key window of a foreground-active scene that has windows.
        let windowScenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { !$0.windows.isEmpty }
        let scene = windowScenes.first { $0.activationState == .foregroundActive } ?? windowScenes.first
        return scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first
    }

    private func routeChangeReasonDescription(_ reason: AVAudioSession.RouteChangeReason) -> String {
        switch reason {
        case .unknown:
            return "unknown"
        case .newDeviceAvailable:
            return "newDeviceAvailable"
        case .oldDeviceUnavailable:
            return "oldDeviceUnavailable"
        case .categoryChange:
            return "categoryChange"
        case .override:
            return "override"
        case .wakeFromSleep:
            return "wakeFromSleep"
        case .noSuitableRouteForCategory:
            return "noSuitableRouteForCategory"
        case .routeConfigurationChange:
            return "routeConfigurationChange"
        @unknown default:
            return "unknown(\(reason.rawValue))"
        }
    }

    // MARK: - Logging Helper
    /// Unified log, public message: `NSLog` payloads are redacted to `<private>` when streamed
    /// from a device (`idevicesyslog`, Console), which hid every line of this module.
    private static let logger = Logger(subsystem: "io.getstream.video", category: "InCallManager")

    private func log(_ message: String) {
        Self.logger.notice("InCallManager: \(message, privacy: .public)")
    }

}

// MARK: - StreamAudioSessionDelegate

extension StreamInCallManagerImpl: StreamAudioSessionDelegate {

    /// The live call's ADM (also used by this class). Never builds a default factory. Called by the
    /// core on its gate queue, so it only reads the module registry.
    func currentAudioDeviceModule() -> AudioDeviceModule? {
        // nil while the TurboModule manager is invalidating (JS reload/teardown); callers handle a nil ADM
        guard let webrtcModule = webRTCModuleProvider?() else {
            log("currentAudioDeviceModule(): WebRTCModule is not available")
            return nil
        }

        // nil outside the join↔leave window (no call factory): callers skip their ADM work then.
        return webrtcModule.currentAudioDeviceModuleOrNil()
    }

    /// A diagnostic event from the core (engine enable results of a regular call). Called on the
    /// WebRTC worker thread, so it hops to main.
    func audioSessionDidReport(_ event: String, error: Error?, extra: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            self?.sendAudioSessionDiagnostic(event, error: error, extra: extra)
        }
    }

    /// Reports to JS; on `ended`, repairs a regular call's activation.
    func audioSessionInterruption(
        _ phase: StreamAudioSessionInterruptionPhase,
        owner: StreamAudioSessionOwner,
        reason: String?,
        shouldResume: Bool
    ) {
        var payload: [String: Any] = ["source": owner == .system ? "callingx" : "callmanager"]
        if let reason {
            payload["reason"] = reason
        }
        switch phase {
        case .began:
            payload["phase"] = "began"
            eventEmitter?.emitAudioInterruption(payload)
            log("Audio interruption began (owner=\(owner), reason=\(reason ?? "n/a")). Recovery owned by WebRTC AudioEngineDevice.")
        case .ended:
            payload["phase"] = "ended"
            payload["shouldResume"] = shouldResume
            eventEmitter?.emitAudioInterruption(payload)
            log("Audio interruption ended (owner=\(owner), shouldResume=\(shouldResume)). WebRTC restarts the engine.")
            if owner == .sdk {
                repairSessionAfterInterruption()
            }
        }
    }
}
