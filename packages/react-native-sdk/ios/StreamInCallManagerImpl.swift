import Foundation
import os
import UIKit
import AVFoundation
import stream_react_native_webrtc
import AVKit
import MediaPlayer

/// An explicit output route chosen via the device picker.
///
/// `nil` (no explicit pick) means the call uses the category-driven default
/// (`.defaultToSpeaker` when the default device is the speaker), which keeps the
/// default route headphone-aware. Once the user picks a device we drive the route
/// explicitly instead — `.defaultToSpeaker` is dropped so `overrideOutputAudioPort(.none)`
/// can reach the earpiece (with `.defaultToSpeaker` present it resolves to the speaker).
private enum OutputRouting {
    case speaker
    /// Built-in earpiece (the built-in mic uid), wired headset, or Bluetooth — all
    /// reached via `overrideOutputAudioPort(.none)` + `setPreferredInput(port)`.
    case input(uid: String)
}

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

@objc public class StreamInCallManagerImpl: NSObject, StreamAudioSessionDelegate {

    /// The TurboModule adapter; events are dropped when it is gone.
    @objc public weak var eventEmitter: StreamInCallManagerEventEmitter?
    /// Resolves the live `WebRTCModule` through the adapter's module registry.
    @objc public var webRTCModuleProvider: (() -> WebRTCModule?)?

    private let audioSessionQueue = DispatchQueue(label: "io.getstream.rn.audioSessionQueue")

    /// Inputs of the session config. Written on `audioSessionQueue`, read by the engine hooks on the
    /// WebRTC worker thread, so guarded by `configInputsLock`.
    private struct ConfigInputs {
        var callAudioRole: CallAudioRole = .communicator
        /// The user's explicit output pick, or `nil` to use the category default.
        /// Re-applied on every engine rebuild so the pick survives interruptions.
        var selectedOutput: OutputRouting?
        /// Between `start()` and `stop()`: this adapter has per-call state that `stop()` must tear
        /// down. Pairs `start()` with `stop()` only. Unlike the core's ownership it stays set when a
        /// system call takes the session over mid-call, so `stop()` still resets the inputs. Every
        /// other guard checks `ownsSession` instead.
        var hasCallState = false
    }
    private let configInputsLock = NSLock()
    private var configInputs = ConfigInputs()

    private var callAudioRole: CallAudioRole {
        get { configInputsSnapshot().callAudioRole }
        set { updateConfigInputs { $0.callAudioRole = newValue } }
    }
    private var selectedOutput: OutputRouting? {
        get { configInputsSnapshot().selectedOutput }
        set { updateConfigInputs { $0.selectedOutput = newValue } }
    }
    private var hasCallState: Bool {
        get { configInputsSnapshot().hasCallState }
        set { updateConfigInputs { $0.hasCallState = newValue } }
    }
    /// A regular call owns the session (claimed in `start()` until `stop()` or a system call
    /// takeover).
    private var ownsSession: Bool {
        StreamAudioSession.shared.currentOwner == .sdk
    }

    /// Whether we hold an `RTCAudioSession` activation (activations are counted). Only read/written
    /// inside `AudioSessionConfigLock.run`.
    ///
    /// Engine availability is the gate (same model as callingx): the call ADM is born gated
    /// (`.none` in the `didCreateModule` hook), `start()` configures + activates the session on
    /// `audioSessionQueue` and only then opens the gate (`.default`); WebRTC remembers the
    /// playout/recording requests made while gated and replays them when it opens, so the engine
    /// never starts against an inactive session and the JS publish order does not matter. The
    /// willEnable hook only re-applies the configuration. The activation is held from `start()` to
    /// `stop()` (repaired on interruption end and by the tracer): the engine can be fully disabled
    /// and rebuilt mid-call (a REJOIN reconnect recreates the peer connections), so no engine hook
    /// releases it, or the rebuilt engine starts against an inactive session.
    /// The gate and the engine hooks live in `StreamAudioSession` (shared with the CallKit/LCK
    /// path). Its gate calls (`callWillStart` / `sessionDidActivate`) block on the WebRTC worker
    /// thread: only from `audioSessionQueue`, never from the worker-thread hooks (same
    /// thread) nor inside `AudioSessionConfigLock.run` (the hooks take that lock while the caller
    /// is blocked). `adm.reset()` re-arms `.default`.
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
        // Creating the shared session registers the process-wide engine hooks (once per process).
        // Its willEnable hook calls back into `handleEngineWillEnable` (this class is its delegate)
        // while a regular call owns the session, and its didCreateModule hook replays the engine
        // gate this class drives: the call ADM is born gated until `start()` activated the session.
        StreamAudioSession.shared.setDelegate(self)
        // One observer each for every call (regular and CallKit/LCK); the owner decides what they do.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
        log("initialize: audio session delegate set, interruption and route change observers registered")
    }

    @objc public func invalidate() {
        NotificationCenter.default.removeObserver(self, name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: AVAudioSession.routeChangeNotification, object: nil)
        log("invalidate: interruption and route change observers removed")
        stopSound()
        stop()
    }

    private func configInputsSnapshot() -> ConfigInputs {
        configInputsLock.lock()
        defer { configInputsLock.unlock() }
        return configInputs
    }

    private func updateConfigInputs(_ update: (inout ConfigInputs) -> Void) {
        configInputsLock.lock()
        defer { configInputsLock.unlock() }
        update(&configInputs)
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
            // One value for both paths, stored in the core (callingx writes it for system calls).
            StreamAudioSession.shared.setDefaultAudioDevice(endpointType, owner: .sdk)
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

    // MARK: - StreamAudioSessionDelegate (engine hook, SDK path)

    /// `AudioDeviceModule` willEnable hook: runs synchronously on the WebRTC worker thread on an
    /// enable edge only (input or output being enabled: the replay when `start()` opens the gate,
    /// voice-processing retries, speaker-only fallback), so the session configuration matches
    /// that engine (e.g. `.playAndRecord` once recording is on). Not run for rebuilds without an
    /// enable edge (device change, stop recording with playout on, interruption-end restart).
    /// Configuration only: activation is owned by `start()`, `reactivateAudioSession` and the
    /// interruption-ended repair on `audioSessionQueue`, and the gate guarantees no enable edge
    /// reaches a started call before its session is active.
    /// Must not touch `audioSessionQueue`, the main queue (sync) or ADM APIs.
    /// Returns `false` (configuration errors only) to fail the enable, so WebRTC rolls it back
    /// instead of starting a broken engine. A routing re-apply failure is logged and never fails
    /// the enable: WebRTC does not retry, so it would kill every voice-processing/speaker fallback.
    /// Only called while a regular call holds an active session (the core dispatches on
    /// `.sdk(active: true)`), so a pre-join lobby enable or one after `stop()` never reaches it.
    func handleEngineWillEnable(isRecordingEnabled: Bool, skipIfUnchanged: Bool) -> Bool {
        let inputs = configInputsSnapshot()
        do {
            let (rtcConfig, changed, routingError) = try AudioSessionConfigLock.run { session in
                let (rtcConfig, changed) = try StreamAudioSessionConfiguration.apply(
                    sessionInputs(inputs, routing: inputs.selectedOutput),
                    to: session,
                    isRecordingEnabled: isRecordingEnabled,
                    onlyIfChanged: skipIfUnchanged
                )
                // Re-apply the explicit pick (if any) so it survives the engine rebuild.
                var routingError: Error?
                if let selectedOutput = inputs.selectedOutput {
                    do {
                        try applyOutputRouting(selectedOutput)
                    } catch {
                        log("handleEngineWillEnable routing error: \(String(describing: error))")
                        routingError = error
                    }
                }
                return (rtcConfig, changed, routingError)
            }
            log("handleEngineWillEnable: category=\(rtcConfig.category) mode=\(rtcConfig.mode) options=\(rtcConfig.categoryOptions.rawValue) changed=\(changed) recording=\(isRecordingEnabled) route=\(describe(inputs.selectedOutput))")
            let extra: [String: Any] = routingError.map {
                ["routingError": String(String(describing: $0).prefix(200))]
            } ?? [:]
            DispatchQueue.main.async { [weak self] in
                self?.sendAudioSessionDiagnostic("engineEnableApplied", extra: extra)
            }
            return true
        } catch {
            log("handleEngineWillEnable error: \(String(describing: error))")
            DispatchQueue.main.async { [weak self] in
                self?.sendAudioSessionDiagnostic("engineEnableError", error: error)
            }
            return false
        }
    }

    private func sessionInputs(_ inputs: ConfigInputs, routing: OutputRouting?) -> StreamAudioSessionInputs {
        var prefersEarpiece = false
        if case .input(let uid) = routing, isBuiltInMicUid(uid) {
            prefersEarpiece = true
        }
        return StreamAudioSessionInputs(
            role: inputs.callAudioRole,
            defaultDevice: StreamAudioSession.shared.currentDefaultDevice(),
            prefersEarpiece: prefersEarpiece,
            allowsBluetoothA2DP: false
        )
    }

    /// Releases our session activation, if we hold one (`stop()` only). Idempotent; never throws.
    /// Runs even when callingx owns the session: ownership can flip to callingx mid-call after
    /// we activated, and skipping would leak our activation. CallKit's own activation also
    /// counts in RTCAudioSession, so our `setActive(false)` only decrements the count and never
    /// really deactivates a CallKit-owned session.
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

    private func clearOutputRouting() {
        if StreamAudioSession.shared.isSystemOwned {
            return
        }
        AudioSessionConfigLock.run { session in
            do {
                try session.overrideOutputAudioPort(.none)
                try AVAudioSession.sharedInstance().setPreferredInput(nil)
            } catch {
                log("clearOutputRouting error: \(String(describing: error))")
            }
        }
    }

    /// Fire-and-forget (the JS publish may land before or after it; see `weActivatedSession`).
    /// On `audioSessionQueue`: claim the session (gates the engine, wake lock) → configure + activate
    /// the session → report the activation (opens the gate) → request playout. Skipped
    /// entirely while a system call holds an active session (callingx calls bypass this method in
    /// JS; this is a regular call joined during one): `hasCallState` stays `false`.
    @objc
    public func start() {
        audioSessionQueue.async { [self] in
            if hasCallState {
                return
            }
            // Claims the session for this call (and gates the engine) unless a system call holds
            // an active one.
            guard StreamAudioSession.shared.callWillStart(.sdk) else {
                // Not started: nothing to undo in stop(), and a later start() can still claim.
                log("start: callingx owns the session, skipped")
                return
            }
            let adm = currentAudioDeviceModule()

            selectedOutput = nil
            // Order matters: set while the engine is gated (callWillStart
            // above), so its first start is already stereo with voice processing bypassed. Opening
            // the gate (sessionDidActivate below) can start the engine before setPlayout, by
            // replaying a request held while gated. Cleared by stop()'s reset().
            if callAudioRole == .listener && enableStereo {
                adm?.setStereoPlayoutPreference(true)
            }

            var sessionActive = false
            let inputs = configInputsSnapshot()
            do {
                let (rtcConfig, activated) = try AudioSessionConfigLock.run { session in
                    let (rtcConfig, _) = try StreamAudioSessionConfiguration.apply(
                        sessionInputs(inputs, routing: nil),
                        to: session
                    )
                    let (activated, _) = try activateSessionIfNeeded(session)
                    return (rtcConfig, activated)
                }
                sessionActive = true
                log("start: configured category=\(rtcConfig.category) mode=\(rtcConfig.mode) options=\(rtcConfig.categoryOptions.rawValue) activated=\(activated)")
                sendAudioSessionDiagnostic("sessionActivated", extra: ["activated": activated])
            } catch {
                // Keep the gate closed: the engine must not start against an inactive session.
                // `reactivateAudioSession` (diagnostics tracer) activates and opens it later.
                // String(describing:) shows the real error; localizedDescription prints a useless "error 0".
                log("start error: \(String(describing: error))")
                sendAudioSessionDiagnostic("startError", error: error)
            }

            DispatchQueue.main.async {
                // Turns the screen off on the earpiece; route changes update it from here on.
                self.updateProximityMonitoring()
                self.log("defaultAudioDevice: \(StreamAudioSession.shared.currentDefaultDevice())")
            }

            // Makes a second start() a no-op and arms stop()'s teardown. The pre-start setters are
            // already no-ops since the claim above (ownsSession).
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

    /// Callingx calls never reach this (JS skips native `stop()` for them). The one case where it
    /// runs while callingx owns the session is a ringing call answered during a regular call
    /// (the system call took the session over): then only our own state is released, and the
    /// engine, the routing and the wake lock are left to the system call.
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
            // reset() stops/releases the engine and re-arms the engine availability to
            // `.default` (a stale `.none` is never left behind). Skipped when a system call took
            // the session over: it would re-open that call's gate.
            if StreamAudioSession.shared.isSystemOwned {
                log("stop: callingx owns the session, engine reset skipped")
            } else {
                currentAudioDeviceModule()?.reset()
            }
            // A no-op while callingx owns the session.
            clearOutputRouting()
            // After the engine stopped: the only place our activation is released. Under a system
            // call this only decrements the RTCAudioSession count (the system's activation holds).
            deactivateSessionIfNeeded(source: "stop")
            // Releases the SDK claim and the wake lock (ignored when a system call took the session
            // over); the next call's ADM is born gated again (didCreateModule hook).
            StreamAudioSession.shared.callDidEnd(.sdk)
            // Re-enables the next start(). The pre-start setters are re-enabled by callDidEnd above.
            hasCallState = false
            // Cancel any pending debounced stereo refresh
            stereoRefreshWorkItem?.cancel()
            stereoRefreshWorkItem = nil
            callAudioRole = .communicator
            // The default device is not reset: JS sets it before every start(), and the core restores
            // callingx's default at the next system call's start/answer action.
            selectedOutput = nil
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

    @objc(setForceSpeakerphoneOn:)
    public func setForceSpeakerphoneOn(enable: Bool) {
        audioSessionQueue.async { [self] in
            AudioSessionConfigLock.run { session in
                do {
                    if enable {
                        try applyOutputRouting(.speaker)
                    } else {
                        try session.overrideOutputAudioPort(.none)
                        try AVAudioSession.sharedInstance().setPreferredInput(nil)
                    }
                } catch {
                    self.log("Error setting speakerphone: \(error)")
                }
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

    /// Switches the audio output to the device with the given id.
    @objc(chooseAudioDeviceEndpoint:)
    public func chooseAudioDeviceEndpoint(id: String) {
        audioSessionQueue.async { [self] in
            guard callAudioRole == .communicator else {
                log("chooseAudioDeviceEndpoint ignored: only supported in communicator role")
                return
            }

            let routing: OutputRouting = id == AudioDeviceId.speaker ? .speaker : .input(uid: id)

            let inputs = configInputsSnapshot()
            AudioSessionConfigLock.run { session in
                do {
                    // Reconfigure first so the live category matches the pick (e.g. the earpiece
                    // drops `.defaultToSpeaker`, otherwise overrideOutputAudioPort(.none) would
                    // resolve back to the speaker). Then drive the route.
                    try StreamAudioSessionConfiguration.apply(
                        sessionInputs(inputs, routing: routing),
                        to: session
                    )
                    try applyOutputRouting(routing)
                    selectedOutput = routing
                    log("chooseAudioDeviceEndpoint: routed to \(describe(routing))")
                } catch {
                    // a failure leaves the previous route intact.
                    log("chooseAudioDeviceEndpoint error: \(String(describing: error))")
                }
            }
        }
    }

    /// `StreamAudioSessionDelegate`: a system call starts with no output pick, as `start()` does for
    /// a regular call, so a pick from a previous call is never re-applied after an interruption.
    /// Async on `audioSessionQueue`: queued before any pick JS makes for the new call.
    func resetSelectedOutput() {
        audioSessionQueue.async { [self] in
            selectedOutput = nil
        }
    }

    /// `StreamAudioSessionDelegate`: re-applies the current output pick (`selectedOutput`) —
    /// category untouched, no setActive. Restores a Bluetooth/wired route on a system-owned call:
    /// iOS drops the override on an interruption and the engine restart doesn't run willEnable.
    /// Called by the core when the session is active again after an interruption or hold (its
    /// `didActivate`, after the configuration is applied), and on interruption end
    /// (`handleAudioInterruption`), for interruptions CallKit does not route through
    /// `didDeactivate`/`didActivate`. Async on `audioSessionQueue`, so it never blocks the system
    /// path's queue.
    func reapplyAudioRoute() {
        audioSessionQueue.async { [self] in
            guard StreamAudioSession.shared.currentOwner == .system else {
                log("reapplyAudioRoute: skipped, no system call owns the session")
                return
            }
            guard callAudioRole == .communicator else {
                log("reapplyAudioRoute: skipped, listener role")
                return
            }
            guard let routing = selectedOutput else {
                log("reapplyAudioRoute: skipped, no explicit pick (default route)")
                return
            }
            AudioSessionConfigLock.run { _ in
                do {
                    try applyOutputRouting(routing)
                    log("reapplyAudioRoute: re-applied \(describe(routing))")
                } catch {
                    log("reapplyAudioRoute error: \(String(describing: error))")
                }
            }
        }
    }

    /// Log name of an output pick: the port type, never the port uid (a Bluetooth uid carries the
    /// device's hardware address).
    private func describe(_ routing: OutputRouting?) -> String {
        switch routing {
        case nil:
            return "default"
        case .speaker:
            return "speaker"
        case .input(let uid):
            let port = AVAudioSession.sharedInstance().availableInputs?.first { $0.uid == uid }
            return port.map { $0.portType == .builtInMic ? "earpiece" : $0.portType.rawValue } ?? "unavailable input"
        }
    }

    /// Whether `uid` is the built-in microphone (i.e. an earpiece pick, in our id scheme).
    private func isBuiltInMicUid(_ uid: String) -> Bool {
        AVAudioSession.sharedInstance().availableInputs?
            .contains { $0.uid == uid && $0.portType == .builtInMic } ?? false
    }

    /// Drives the audio route. Throws if a session command fails, so callers can gate
    /// committed state (e.g. `selectedOutput`) on the route actually being applied.
    private func applyOutputRouting(_ routing: OutputRouting) throws {
        let rtcSession = RTCAudioSession.sharedInstance()
        let availableInputs = AVAudioSession.sharedInstance().availableInputs
        switch routing {
            case .speaker:
                if let builtInMic = availableInputs?.first(where: { $0.portType == .builtInMic }) {
                    try rtcSession.setPreferredInput(builtInMic)
                }
                try rtcSession.overrideOutputAudioPort(.speaker)
            case .input(let uid):
                try rtcSession.overrideOutputAudioPort(.none)
                if let port = availableInputs?.first(where: { $0.uid == uid }) {
                    try rtcSession.setPreferredInput(port)
                } else {
                    log("applyOutputRouting: no input found for id \(uid)")
                }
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

    // MARK: - Interruption Handling

    /// Observes `AVAudioSession.interruptionNotification` (registered once in `initialize()`) for
    /// every call that owns the session, regular or CallKit/LCK, to trace and log *why* an
    /// interruption fired (mic-mute / route-disconnect / PSTN-Siri). The owner sets the event's
    /// `source` and the interruption-end follow-up. Engine recovery is NOT done here: WebRTC's
    /// AudioEngineDevice stops the engine on interruption-begin and restarts it in place on
    /// interruption-end.
    /// - Regular call: RTCAudioSession re-activates the session once (no retry on failure); a
    ///   failed re-activation is repaired here (`repairSessionAfterInterruption`) and by the
    ///   diagnostics tracer's `reactivateAudioSession`.
    /// - System call: iOS drops the route override, so the output pick is re-applied here
    ///   (`reapplyAudioRoute`). Some interruptions (e.g. an alarm) end without CallKit's
    ///   `didDeactivate`/`didActivate`, so this is their only re-apply. When CallKit does cycle the
    ///   session, the two can arrive in either order, so the core re-applies again on `didActivate`.
    @objc
    private func handleAudioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
            return
        }
        guard let owner = StreamAudioSession.shared.currentOwner else {
            log("Audio interruption \(type == .began ? "began" : "ended") ignored: no call owns the session")
            return
        }

        let source = owner == .system ? "callingx" : "callmanager"
        let reason = interruptionReason(info)
        var payload: [String: Any] = ["source": source]
        if let reason {
            payload["reason"] = reason
        }

        switch type {
        case .began:
            payload["phase"] = "began"
            eventEmitter?.emitAudioInterruption(payload)
            log("Audio interruption began (owner=\(owner), reason=\(reason ?? "n/a")). Recovery owned by WebRTC AudioEngineDevice.")
            if owner == .system {
                // didDeactivate is not guaranteed for every interruption: still restore the route
                // on the next didActivate.
                StreamAudioSession.shared.setSystemSessionInterrupted(true)
            }
        case .ended:
            var shouldResume = false
            if let optsRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt {
                shouldResume = AVAudioSession.InterruptionOptions(rawValue: optsRaw).contains(.shouldResume)
            }
            payload["phase"] = "ended"
            payload["shouldResume"] = shouldResume
            eventEmitter?.emitAudioInterruption(payload)
            log("Audio interruption ended (owner=\(owner), shouldResume=\(shouldResume)). WebRTC restarts the engine.")
            switch owner {
            case .sdk: repairSessionAfterInterruption()
            case .system:
                // For interruptions CallKit does not route through didDeactivate/didActivate (e.g.
                // an alarm). When it does, didActivate re-applies again, after its configuration.
                reapplyAudioRoute()
            }
        @unknown default:
            break
        }
    }

    /// Interruption-ended repair: RTCAudioSession re-activates the session once (synchronously,
    /// before this notification reaches us) and the ADM then restarts its engine; when that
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

    /// `StreamAudioSessionDelegate` (also used here): the live call's ADM. Never builds a default
    /// factory. Called by the core on its gate queue, so it only reads the module registry.
    func currentAudioDeviceModule() -> AudioDeviceModule? {
        // nil while the TurboModule manager is invalidating (JS reload/teardown); callers handle a nil ADM
        guard let webrtcModule = webRTCModuleProvider?() else {
            log("currentAudioDeviceModule(): WebRTCModule is not available")
            return nil
        }

        // Follow the live call's ADM; fall back to the default only when no call factory is
        // active (bare-fork, or an in-call-manager op firing outside the join↔leave window).
        return webrtcModule.currentAudioDeviceModuleOrNil()
    }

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

    /// Best-effort name for the iOS 14.5+ `AVAudioSessionInterruptionReasonKey`.
    /// Names the iOS 17 cases we care about and falls back to the raw value otherwise.
    private func interruptionReason(_ info: [AnyHashable: Any]) -> String? {
        guard let reasonRaw = info[AVAudioSessionInterruptionReasonKey] as? UInt,
              let reason = AVAudioSession.InterruptionReason(rawValue: reasonRaw) else {
            return nil
        }
        if #available(iOS 17.0, *) {
            switch reason {
            case .builtInMicMuted:
                return "builtInMicMuted"
            case .routeDisconnected:
                return "routeDisconnected"
            default:
                break
            }
        }
        if reason == .default {
            return "default"
        }
        return "raw(\(reason.rawValue))"
    }

    // MARK: - Logging Helper
    /// Unified log, public message: `NSLog` payloads are redacted to `<private>` when streamed
    /// from a device (`idevicesyslog`, Console), which hid every line of this module.
    private static let logger = Logger(subsystem: "io.getstream.video", category: "InCallManager")

    private func log(_ message: String) {
        Self.logger.notice("InCallManager: \(message, privacy: .public)")
    }

}
