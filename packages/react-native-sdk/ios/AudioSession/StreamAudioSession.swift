import Foundation
import AVFoundation
import UIKit
import os
import stream_react_native_webrtc

/// Engine lifecycle events forwarded to the system call package (callingx), which tracks the
/// startup voice-processing mute with them. Delivered synchronously on the WebRTC worker thread,
/// inside the engine state transition: handlers must not call `AudioDeviceModule` APIs nor block
/// on other queues.
public enum StreamAudioSessionEngineEvent {
    /// The engine is about to be enabled for a system-owned call and its configuration was
    /// applied successfully.
    case willEnable
    /// The engine is starting (any call).
    case willStart
    /// The engine was disabled (any call).
    case didDisable
}

protocol StreamAudioSessionDelegate: AnyObject {
    func currentAudioDeviceModule() -> AudioDeviceModule?

    /// `willEnable` hook body, only called while a regular call holds an active session
    /// (`.sdk(active: true)`).
    /// - Parameters:
    ///   - isRecordingEnabled: whether the engine being enabled records.
    ///   - skipIfUnchanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: `false` if `setConfiguration` threw (fails the enable); a routing failure alone
    ///   returns `true` (WebRTC does not retry).
    func handleEngineWillEnable(isRecordingEnabled: Bool, skipIfUnchanged: Bool) -> Bool

    /// Re-applies the user's output pick. Called when a system call's session became active again
    /// after the system took it away during the call (PSTN/Siri interruption, hold): iOS drops the
    /// route override with the session. Called on the system path's queue, after the configuration
    /// is applied; must not block.
    func reapplyAudioRoute()

    /// A system call is starting (start/answer action): forget the previous call's output pick, so
    /// `reapplyAudioRoute` never restores it in this call. The system-path counterpart of `start()`
    /// clearing the pick for a regular call. Called outside `stateLock`; must not block.
    func resetSelectedOutput()
}

public enum StreamAudioSessionOwner {
    /// A regular call
    case sdk 
    /// A CK / LCK call (callingx): the system activates the session.
    case system
}

/// Process-wide owner of the iOS audio session for both call paths. Both paths report the same
/// lifecycle, tagged with their owner:
///
/// | Event                  | SDK path (`StreamInCallManagerImpl`) | System path (callingx)          |
/// |------------------------|--------------------------------------|---------------------------------|
/// | `callWillStart`        | start of `start()`                   | start/answer action             |
/// | `sessionDidActivate`   | after its own activation             | `didActivate`                   |
/// | `sessionDidDeactivate` | (not used: WebRTC owns interruptions)| `didDeactivate`                 |
/// | `callDidEnd`           | `stop()`                             | provider reset                  |
///
/// Shared for both: ownership, the engine gate, the wake lock and the default device. The
/// configuration rules live in `StreamAudioSessionConfiguration` (one rule set, with the per-owner
/// differences as inputs). Owner-specific:
/// the configuration inputs and when they are applied (the SDK path applies its own through the
/// `StreamAudioSessionDelegate`), the explicit output pick (SDK path) and the `RTCAudioSession`
/// activation hand-off (system path only; the SDK path activates through
/// `RTCAudioSession` itself).
///
/// Owns the single set of process-wide ADM engine hooks and the engine gate
/// (`setEngineAvailability`). The desired gate is stored and replayed onto every new per-call ADM
/// in the `didCreateModule` hook, so a callback that lands before join built the factory is not
/// lost.
///
/// Threading:
/// - Engine hooks (`willEnable` / `willStart` / `didDisable`) run on the WebRTC worker thread: they
///   only read state under `stateLock` and take `AudioSessionConfigLock`; they never touch
///   `gateQueue` nor call ADM APIs.
/// - `setEngineAvailability` blocks while it hops onto the worker thread (where the replayed enable
///   runs the `willEnable` hook), so it is only called on `gateQueue`, never with `stateLock` or
///   `AudioSessionConfigLock` held.
public final class StreamAudioSession {

    public static let shared = StreamAudioSession()

    enum Activation: Equatable {
        /// No call owns the session.
        case none
        /// A regular call, between `StreamInCallManagerImpl.start()` and `stop()`. `active` is set
        /// once the SDK path activated the session (interruptions are WebRTC's, not tracked here).
        /// The willEnable hook configures the session only while `active`, as for `.system`.
        case sdk(active: Bool)
        /// A CKit / LCK call, from its start/answer action until it ends.
        /// `active` follows the system's `didActivate` / `didDeactivate`.
        case system(active: Bool)

        var owner: StreamAudioSessionOwner? {
            switch self {
            case .none: return nil
            case .sdk: return .sdk
            case .system: return .system
            }
        }
    }

    // MARK: - State (guarded by `stateLock`)

    private let stateLock = NSLock()
    private var activation: Activation = .none
    /// Set when a live system call loses its session (`didDeactivate(callEnded: false)`). The next
    /// `didActivate` is then a recovery and asks the delegate to restore the route.
    private var systemSessionInterrupted = false
    /// The default endpoint of the current call, read by both paths' configuration and the device
    /// picker. Regular call: set by JS before `start()`. System call: restored from
    /// `systemDefaultDevice` at its start/answer action, then the JS call-settings default.
    private var defaultDevice: DefaultAudioDevice = .speaker
    /// The last default endpoint callingx sent (its `setupiOS` value, or a previous system call's
    /// JS default). Kept across calls, so a regular call's device never leaks into the next system
    /// call's answer-time configuration.
    private var systemDefaultDevice: DefaultAudioDevice = .speaker
    private var engineEventHandler: ((StreamAudioSessionEngineEvent) -> Void)?

    /// Serializes each store+apply of the gate and the `didCreateModule` replay, so a late replay
    /// can't overwrite a newer value. Lock order: this queue → registry lock
    /// (`currentAudioDeviceModuleOrNil`) → blocking call onto the WebRTC worker.
    private let gateQueue = DispatchQueue(label: "io.getstream.audioSession.engineAvailability")
    /// Replayed onto every new per-call ADM in `didCreateModule`. `.none` whenever no call has an
    /// active session, so an ADM is born gated until its session is active. Only read and written
    /// on `gateQueue` (no `stateLock`).
    private var desiredAvailability: RTCAudioEngineAvailability = .none

    /// Applies the regular call's configuration on engine enable and resolves the live call ADM; set
    /// by `StreamInCallManagerImpl.initialize()`. Before that no call factory (and no ADM) can exist,
    /// so gate changes are only stored.
    private weak var delegate: StreamAudioSessionDelegate?

    private var engineHooksToken: NSObject?

    private init() {
        // Process-wide (every per-call ADM). Registered once, before the first ADM: a factory is
        // only built by a JS join, and importing the SDK initializes `StreamInCallManager`, which
        // touches this singleton (callingx may have created it earlier).
        engineHooksToken = AudioDeviceModule.addEngineHooks(
            willEnable: { [weak self] isPlayoutEnabled, isRecordingEnabled in
                self?.handleEngineWillEnable(isPlayoutEnabled: isPlayoutEnabled, isRecordingEnabled: isRecordingEnabled) ?? 0
            },
            willStart: { [weak self] _, _ in
                // Not gated on ownership: clearing the startup-mute flag is harmless for any call.
                self?.notifyEngineEvent(.willStart)
            },
            didDisable: { [weak self] _, _ in
                // Stuck-flag guard: willEnable fired but no willStart follows (enable rolled back).
                self?.notifyEngineEvent(.didDisable)
            },
            didCreateModule: { [weak self] adm in
                self?.handleModuleCreated(adm)
            }
        )
    }

    // MARK: - State queries / inputs

    public var isSystemOwned: Bool {
        if case .system = currentActivation() { return true }
        return false
    }

    /// The call that owns the session (active or not), `nil` when none does.
    var currentOwner: StreamAudioSessionOwner? {
        currentActivation().owner
    }

    public func setEngineEventHandler(_ handler: ((StreamAudioSessionEngineEvent) -> Void)?) {
        stateLock.lock()
        defer { stateLock.unlock() }
        engineEventHandler = handler
    }

    /// Sets the default endpoint (`"speaker"` / `"earpiece"`) of the current call: `.system` from
    /// callingx (also remembered as the system default for the next system call), `.sdk` from
    /// `StreamInCallManagerImpl` before `start()`. Applied by the next configuration (start/answer
    /// action, `start()`, `didActivate`, engine enable).
    public func setDefaultAudioDevice(_ endpointType: String, owner: StreamAudioSessionOwner) {
        let next: DefaultAudioDevice = endpointType.lowercased() == "earpiece" ? .earpiece : .speaker
        stateLock.lock()
        defer { stateLock.unlock() }
        defaultDevice = next
        if owner == .system {
            systemDefaultDevice = next
        }
    }

    /// Sets the delegate, from `StreamInCallManagerImpl.initialize()` (again after a JS reload). Not
    /// from `init`: the throwaway module instance that codegen creates would replace the real
    /// delegate and, being weak, leave it `nil`.
    func setDelegate(_ delegate: StreamAudioSessionDelegate) {
        stateLock.lock()
        defer { stateLock.unlock() }
        self.delegate = delegate
    }

    // MARK: - Call lifecycle (both paths)

    /// A call is about to use the session: claims it for `owner` and gates the engine until the
    /// session is active.
    /// - `.sdk`: claimed unless a system call holds an active session. A `.system(active: false)`
    ///   left behind by a system call that ended without ever being activated (no `didDeactivate`
    ///   follows) is treated as stale and replaced.
    /// - `.system`: always claimed (start/answer action, before `fulfill`), and the system call
    ///   configuration is applied synchronously. Never activates: the system owns activation.
    /// - Returns: whether `owner` now owns the session. When `false` (SDK path under an active
    ///   system call) the caller skips its session and gate steps.
    @discardableResult
    public func callWillStart(_ owner: StreamAudioSessionOwner) -> Bool {
        let trigger = "callWillStart(\(describe(owner)))"
        switch owner {
        case .sdk:
            // Only an active system call keeps the session. `.system(active: false)` is taken over
            // as stale, but it can mean one of three things, which the core cannot tell apart (only
            // callingx knows whether its call still exists):
            // 1. a system call that ended without ever being activated (no didDeactivate follows):
            //    the intended case;
            // 2. the window between a start/answer action and didActivate;
            // 3. a PSTN/Siri interruption of a live system call (didDeactivate(callEnded: false)).
            // 2 and 3 need a regular call's start() while a callingx call is still in progress
            // (being answered, or on hold). Then the next didActivate takes the session back and
            // leaves this call without its own session (known gap).
            let next: Activation = .sdk(active: false)
            let (previous, claimed) = transition(to: next) { $0 != .system(active: true) }
            if previous == .system(active: false) {
                log("\(trigger): replacing a stale, never-activated system session")
            }
            logTransition(from: previous, to: claimed ? next : previous, trigger: trigger)
            if claimed {
                // A no-op for the (born gated) call ADM, else stops and releases a stray engine so
                // it is rebuilt after activation.
                setEngineAvailability(.none, source: trigger)
                // Tied to the claim, not to activation: a video call keeps the screen on even when
                // activation fails (released by callDidEnd).
                setWakeLock(true, trigger: trigger)
            }
            return claimed

        case .system:
            let next: Activation = .system(active: false)
            let (previous, _) = transition(to: next)
            logTransition(from: previous, to: next, trigger: trigger)
            if case .sdk = previous {
                // Kept as before the refactor: a ringing call answered while a regular call holds
                // the session takes it over (known gap).
                log("\(trigger): taking over the session from a regular call")
            }
            // A new call: its first didActivate is not a recovery, and it starts with no output pick.
            setSystemSessionInterrupted(false)
            currentDelegate()?.resetSelectedOutput()
            // Configure with callingx's default, not the one a previous regular call left behind;
            // JS replaces it with the call-settings default at join.
            stateLock.lock()
            defaultDevice = systemDefaultDevice
            stateLock.unlock()
            setEngineAvailability(.none, source: trigger)
            _ = applySystemCallConfiguration(isRecordingEnabled: false, skipIfUnchanged: false)
            return true
        }
    }

    /// The session became active for `owner`'s call: opens the engine gate (held playout and
    /// recording requests replay against the active session). The system path also keeps the device
    /// awake from here; the SDK path already does from `callWillStart`.
    /// - `.sdk`: after `StreamInCallManagerImpl` activated the session (`start()`, or the
    ///   diagnostics re-activation). Ignored unless the SDK path still owns the session: a gate a
    ///   system call just closed must stay closed.
    /// - `.system`: the system's `didActivate`. Re-applies the system configuration (the system may
    ///   activate with its own category/mode) and tells WebRTC before opening the gate.
    public func sessionDidActivate(
        _ owner: StreamAudioSessionOwner,
        _ audioSession: AVAudioSession = AVAudioSession.sharedInstance()
    ) {
        let trigger = "sessionDidActivate(\(describe(owner)))"
        switch owner {
        case .sdk:
            let next: Activation = .sdk(active: true)
            let (previous, owns) = transition(to: next, ifOwnedBy: .sdk)
            guard owns else {
                log("\(trigger): ignored, session owned by \(describe(previous))")
                return
            }
            logTransition(from: previous, to: next, trigger: trigger)

        case .system:
            // Before the gate opens: the replayed enable runs the willEnable hook, which acts only
            // while the system session is active.
            let next: Activation = .system(active: true)
            let (previous, _) = transition(to: next)
            logTransition(from: previous, to: next, trigger: trigger)
            _ = applySystemCallConfiguration(isRecordingEnabled: false, skipIfUnchanged: false)
            // Notify WebRTC before opening the gate, so RTCAudioSession already reports the session
            // as active when a held engine start replays (mirrors deactivation: gate first, then
            // WebRTC).
            RTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
            // Tied to activation (released by didDeactivate), as in callingx.
            setWakeLock(true, trigger: trigger)
            // After the configuration above, so that write cannot clear the restored route.
            if setSystemSessionInterrupted(false) {
                log("\(trigger): recovered after an interruption, restoring the route")
                currentDelegate()?.reapplyAudioRoute()
            }
        }
        setEngineAvailability(.default, source: trigger)
    }

    /// The system deactivated the session (system path only; the SDK path's interruptions are
    /// handled by WebRTC): either the call ended (`callEnded`) or an interruption (PSTN/Siri) took
    /// the audio, in which case ownership holds until the next `sessionDidActivate`.
    /// Ignored unless a system call owns the session: a late callback must not gate a regular
    /// call's ADM, release its wake lock or unbalance WebRTC's activation count.
    public func sessionDidDeactivate(
        _ owner: StreamAudioSessionOwner,
        _ audioSession: AVAudioSession,
        callEnded: Bool
    ) {
        let trigger = "sessionDidDeactivate(\(describe(owner)), callEnded=\(callEnded))"
        switch owner {
        case .sdk:
            log("\(trigger): ignored, only reported by the system path")
            return

        case .system:
            let next: Activation = callEnded ? .none : .system(active: false)
            let (previous, owns) = transition(to: next, ifOwnedBy: .system)
            guard owns else {
                log("\(trigger): ignored, session owned by \(describe(previous))")
                return
            }
            logTransition(from: previous, to: next, trigger: trigger)
            // The call goes on without its session: the next didActivate restores the route.
            setSystemSessionInterrupted(!callEnded)
            // Do not let the engine auto-start until the next didActivate. Safe after the state
            // change: the willEnable hook does nothing while the system session is inactive.
            setEngineAvailability(.none, source: trigger)
            RTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
        }
        setWakeLock(false, trigger: trigger)
    }

    /// `owner`'s call is gone: releases its claim, if it still holds one. The next ADM is born
    /// gated; the gate is only stored (no ADM call) unless an active system session is released.
    /// - `.sdk`: `stop()`, after the engine reset (which re-armed the live ADM) and the
    ///   deactivation. Ignored when a system call took the session over (it keeps its gate and
    ///   wake lock). When the session was already released, the wake lock is still released.
    /// - `.system`: provider reset (every system call is gone). Whether CallKit's `didDeactivate`
    ///   comes before, after or not at all is undocumented, so an active system session is released
    ///   here as `didDeactivate` would (a later one is then ignored): everything is released once.
    public func callDidEnd(_ owner: StreamAudioSessionOwner) {
        let trigger = "callDidEnd(\(describe(owner)))"
        switch owner {
        case .sdk:
            let (previous, owns) = transition(to: .none, ifOwnedBy: .sdk)
            if owns {
                logTransition(from: previous, to: .none, trigger: trigger)
                // Stored only: reset() already re-armed the live ADM. The next call's ADM is born
                // gated.
                gateQueue.sync { desiredAvailability = .none }
            } else if previous == .none {
                // Still releases the wake lock below: a takeover by a system call that never
                // activated, released by a provider reset, leaves the regular call's wake lock on
                // (the system path only releases the lock it took on didActivate).
                log("\(trigger): nothing to release, no call owns the session")
            } else {
                log("\(trigger): ignored, session owned by \(describe(previous))")
                return
            }
            setWakeLock(false, trigger: trigger)

        case .system:
            let (previous, owns) = transition(to: .none, ifOwnedBy: .system)
            guard owns else {
                log(previous == .none
                    ? "\(trigger): nothing to release, no call owns the session"
                    : "\(trigger): ignored, session owned by \(describe(previous))")
                return
            }
            logTransition(from: previous, to: .none, trigger: trigger)
            setSystemSessionInterrupted(false)
            if previous == .system(active: true) {
                // No didDeactivate yet: release what it would have (its own call is now ignored).
                setEngineAvailability(.none, source: trigger)
                RTCAudioSession.sharedInstance().audioSessionDidDeactivate(AVAudioSession.sharedInstance())
                setWakeLock(false, trigger: trigger)
            } else {
                // Already released by didDeactivate, or never activated. Stored only: the reset
                // call's factory is going away; the next call's ADM is born gated.
                gateQueue.sync { desiredAvailability = .none }
            }
        }
    }

    // MARK: - Engine gate

    /// Stores the desired gate and applies it to the live call ADM, if any.
    private func setEngineAvailability(_ availability: RTCAudioEngineAvailability, source: String) {
        gateQueue.sync {
            desiredAvailability = availability
            guard let adm = currentAudioDeviceModule() else {
                log("\(source): stored engine availability \(describe(availability)) (no live call ADM)")
                return
            }
            let result = adm.setEngineAvailability(availability)
            log("\(source): engine availability \(describe(availability)) (result=\(result))")
        }
    }

    /// Keeps the device awake during a call (idle timer off) or lets it sleep again.
    private func setWakeLock(_ enabled: Bool, trigger: String) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
        }
        log("\(trigger): wake lock \(enabled ? "enabled" : "disabled")")
    }

    // MARK: - Engine hooks

    /// `didCreateModule` hook (WebRTCModule method queue, before `createCallFactory` resolves to
    /// JS): replays the desired gate, so the call ADM is born gated until its session is active.
    private func handleModuleCreated(_ adm: AudioDeviceModule) {
        gateQueue.sync {
            let availability = desiredAvailability
            let result = adm.setEngineAvailability(availability)
            log("didCreateModule: replayed engine availability \(describe(availability)) (result=\(result))")
        }
    }

    /// `willEnable` hook (WebRTC worker thread, enable edge only): makes the session configuration
    /// match the engine being enabled, for whichever path owns an active session.
    private func handleEngineWillEnable(isPlayoutEnabled: Bool, isRecordingEnabled: Bool) -> Int {
        // One snapshot; the delegate is called after the lock is released (it reads core state).
        stateLock.lock()
        let activation = self.activation
        let delegate = self.delegate
        stateLock.unlock()

        switch activation {
        case .sdk(active: true):
            // The regular call's own inputs and explicit output pick live in the delegate.
            guard delegate?.handleEngineWillEnable(isRecordingEnabled: isRecordingEnabled, skipIfUnchanged: true) ?? true else {
                // WebRTC rolls the enable back instead of starting a broken engine.
                return -4100
            }
            return 0
        case .system(active: true):
            guard applySystemCallConfiguration(isRecordingEnabled: isRecordingEnabled, skipIfUnchanged: true) else {
                // WebRTC rolls the enable back instead of starting a broken engine.
                return -4100
            }
            // Set before libwebrtc's voice-processing mute toggle (between willEnable and
            // willStart), so callingx ignores that startup mute instead of reporting it.
            notifyEngineEvent(.willEnable)
            return 0
        case .sdk(active: false), .system(active: false), .none:
            // No active session to configure (and the gate is closed anyway).
            return 0
        }
    }

    private func notifyEngineEvent(_ event: StreamAudioSessionEngineEvent) {
        stateLock.lock()
        let handler = engineEventHandler
        stateLock.unlock()
        handler?(event)
    }

    // MARK: - Configuration (system path)

    /// Applies the system call configuration (start/answer action, `didActivate`, engine enable)
    /// with the rules in `StreamAudioSessionConfiguration`. For a regular call the delegate's
    /// `handleEngineWillEnable` does the equivalent on engine enable.
    /// - Parameters:
    ///   - isRecordingEnabled: whether the engine being enabled records (`false` outside the hook).
    ///   - skipIfUnchanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: `false` if `setConfiguration` threw.
    private func applySystemCallConfiguration(isRecordingEnabled: Bool, skipIfUnchanged: Bool) -> Bool {
        // Read before taking AudioSessionConfigLock (stateLock is never held while calling out).
        let inputs = StreamAudioSessionConfiguration.systemCallInputs(defaultDevice: currentDefaultDevice())
        do {
            let (rtcConfig, changed) = try AudioSessionConfigLock.run { session in
                try StreamAudioSessionConfiguration.apply(
                    inputs,
                    to: session,
                    isRecordingEnabled: isRecordingEnabled,
                    onlyIfChanged: skipIfUnchanged
                )
            }
            log("applySystemCallConfiguration: category=\(rtcConfig.category) mode=\(rtcConfig.mode) options=\(rtcConfig.categoryOptions.rawValue) changed=\(changed) recording=\(isRecordingEnabled) defaultDevice=\(inputs.defaultDevice)")
            return true
        } catch {
            log("applySystemCallConfiguration error: \(String(describing: error))")
            return false
        }
    }

    // MARK: - Helpers

    private func currentActivation() -> Activation {
        stateLock.lock()
        defer { stateLock.unlock() }
        return activation
    }

    private func currentDelegate() -> StreamAudioSessionDelegate? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return delegate
    }

    /// Sets `systemSessionInterrupted` and returns its previous value. Also set from
    /// `StreamInCallManagerImpl` on interruption-began, in case the system never reports `didDeactivate`.
    @discardableResult
    func setSystemSessionInterrupted(_ interrupted: Bool) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        let previous = systemSessionInterrupted
        systemSessionInterrupted = interrupted
        return previous
    }

    /// Moves `activation` to `next` under `stateLock` when `condition` holds for the current state
    /// (always by default). `condition` runs under the lock: compare values only.
    /// - Returns: the state before the call and whether it moved.
    @discardableResult
    private func transition(
        to next: Activation,
        when condition: (Activation) -> Bool = { _ in true }
    ) -> (previous: Activation, moved: Bool) {
        stateLock.lock()
        defer { stateLock.unlock() }
        let previous = activation
        guard condition(previous) else { return (previous, false) }
        activation = next
        return (previous, true)
    }

    /// Moves `activation` to `next` only while `owner`'s call holds the session.
    private func transition(
        to next: Activation,
        ifOwnedBy owner: StreamAudioSessionOwner
    ) -> (previous: Activation, moved: Bool) {
        transition(to: next) { $0.owner == owner }
    }

    /// The default endpoint for both paths; also read by `StreamInCallManagerImpl` for the regular
    /// call's inputs.
    func currentDefaultDevice() -> DefaultAudioDevice {
        stateLock.lock()
        defer { stateLock.unlock() }
        return defaultDevice
    }

    /// The live call factory's ADM through the delegate, or nil when no call is active (or before
    /// `initialize()`). The delegate is called after `stateLock` is released.
    private func currentAudioDeviceModule() -> AudioDeviceModule? {
        stateLock.lock()
        let delegate = self.delegate
        stateLock.unlock()
        return delegate?.currentAudioDeviceModule()
    }

    /// One line per ownership decision, so a test run reads as a sequence of `activation:` lines.
    /// Logged after `stateLock` is released.
    private func logTransition(from previous: Activation, to next: Activation, trigger: String) {
        let change = previous == next ? "\(describe(next)) (unchanged)" : "\(describe(previous)) -> \(describe(next))"
        log("activation: \(change) [\(trigger)]")
    }

    private func describe(_ activation: Activation) -> String {
        switch activation {
        case .none: return "none"
        case .sdk(let active): return active ? "sdk(active)" : "sdk(inactive)"
        case .system(let active): return active ? "system(active)" : "system(inactive)"
        }
    }

    private func describe(_ owner: StreamAudioSessionOwner) -> String {
        switch owner {
        case .sdk: return "sdk"
        case .system: return "system"
        }
    }

    private func describe(_ availability: RTCAudioEngineAvailability) -> String {
        "in=\(availability.isInputAvailable) out=\(availability.isOutputAvailable)"
    }

    /// Unified log, public message (NSLog payloads are redacted on device).
    private static let logger = Logger(subsystem: "io.getstream.video", category: "AudioSession")

    private func log(_ message: String) {
        Self.logger.notice("StreamAudioSession: \(message, privacy: .public)")
    }
}
