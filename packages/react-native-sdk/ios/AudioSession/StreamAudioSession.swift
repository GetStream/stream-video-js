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

/// The result of `StreamAudioSession.callWillStart`.
public enum StreamAudioSessionStartResult {
    /// Another call holds the session (a regular call started during an active system call).
    case notClaimed
    /// The call owns the session and its configuration was applied.
    case claimed
    /// The call owns the session, but applying its configuration failed.
    case configurationFailed(Error)
}

enum StreamAudioSessionInterruptionPhase {
    case began
    case ended
}

protocol StreamAudioSessionDelegate: AnyObject {
    /// The live call factory's ADM, or nil when no call is active. Called on the core's gate queue.
    func currentAudioDeviceModule() -> AudioDeviceModule?

    /// A diagnostic event for the JS call tracer: a regular call's engine enable result
    /// (`engineEnableApplied` / `engineEnableError`) or a system call's activation
    /// (`sessionActivated`). Called on the WebRTC worker thread or the caller of
    /// `sessionDidActivate`: must not block.
    func audioSessionDidReport(_ event: String, error: Error?, extra: [String: Any])

    /// An interruption of the call that owns the session, after the core updated its own state.
    /// Called on the notification's thread: must not block.
    func audioSessionInterruption(
        _ phase: StreamAudioSessionInterruptionPhase,
        owner: StreamAudioSessionOwner,
        reason: String?,
        shouldResume: Bool
    )

    /// A route change while a call owns the session, after the core checked its output pick.
    /// Called on the notification's thread: must not block.
    func audioSessionRouteDidChange(_ reason: AVAudioSession.RouteChangeReason, owner: StreamAudioSessionOwner)

    /// A system call's hold on the session changed in a way that can unblock the SDK path:
    /// WebRTC now counts the system's activation (a held release is safe), or the system released
    /// the session (a refused start can claim). Called on the caller of the lifecycle method,
    /// outside `stateLock`: must not block.
    func audioSessionOwnershipDidChange()
}

public enum StreamAudioSessionOwner: String {
    /// A regular call
    case sdk
    /// A CallKit / LCK call (callingx): the system activates the session.
    case system
}

/// Process-wide owner of the iOS audio session for both call paths. Both paths report the same
/// lifecycle, tagged with their owner:
///
/// | Event                  | SDK path                             | System path                     |
/// |------------------------|--------------------------------------|---------------------------------|
/// | `callWillStart`        | start of `start()`                   | start/answer action             |
/// | `sessionDidActivate`   | after its own activation             | `didActivate`                   |
/// | `sessionDidDeactivate` | (not used: WebRTC owns interruptions)| `didDeactivate`                 |
/// | `callDidEnd`           | `stop()`                             | provider reset                  |
/// | `systemCallsDidEnd`    | (not used)                           | last system call removed        |
///
/// Shared for both paths: ownership, configuration, output pick, engine gate, wake lock and the
/// interruption and route-change observers (both forwarded to the delegate). Owner-specific: activation. The SDK path activates through
/// `RTCAudioSession` itself (and repairs it after interruptions); the system activates the session
/// for a system call, which the core hands over to `RTCAudioSession`.
///
/// Owns the single set of process-wide ADM engine hooks and the engine gate. The desired gate is
/// stored and replayed onto every new per-call ADM in the `didCreateModule` hook, so a callback
/// that lands before join built the factory is not lost.
///
/// Threading:
/// - Engine hooks (`willEnable` / `willStart` / `didDisable`) run on the WebRTC worker thread: they
///   only read state under `stateLock` and take `AudioSessionConfigLock`; they never touch
///   `gateQueue` nor call ADM APIs.
/// - `setEngineAvailability` blocks while it hops onto the worker thread (where the replayed enable
///   runs the `willEnable` hook), so it is only called on `gateQueue`, never with `stateLock` or
///   `AudioSessionConfigLock` held.
/// - Lock order: `AudioSessionConfigLock` → `stateLock`. The inputs and the pick are read inside
///   `AudioSessionConfigLock`, where the picker commits a new pick, so a configuration or route
///   re-apply never restores a pick the picker just replaced.
public final class StreamAudioSession {

    public static let shared = StreamAudioSession()

    // MARK: - State (guarded by `stateLock`)

    private let stateLock = NSLock()
    /// The owning call's state. Only through `withState`.
    private var state = State()
    private var engineEventHandler: ((StreamAudioSessionEngineEvent) -> Void)?

    /// Serializes each store+apply of the gate and the `didCreateModule` replay, so a late replay
    /// can't overwrite a newer value. Lock order: this queue → registry lock
    /// (`currentAudioDeviceModuleOrNil`) → blocking call onto the WebRTC worker.
    private let gateQueue = DispatchQueue(label: "io.getstream.audioSession.engineAvailability")
    /// Replayed onto every new per-call ADM in `didCreateModule`. `.none` whenever no call has an
    /// active session, so an ADM is born gated until its session is active. Only read and written
    /// on `gateQueue` (no `stateLock`).
    private var desiredAvailability: RTCAudioEngineAvailability = .none

    /// Resolves the live call ADM and receives diagnostics and interruptions; set by
    /// `StreamInCallManagerImpl.initialize()`.
    private weak var delegate: StreamAudioSessionDelegate?

    /// Re-applies the output pick when an interruption ends, and checks it after a device change,
    /// off the notification's thread.
    private let routeQueue = DispatchQueue(label: "io.getstream.audioSession.route")

    private var engineHooksToken: NSObject?
    private var interruptionObserver: NSObjectProtocol?
    private var routeChangeObserver: NSObjectProtocol?

    private init() {
        // Process-wide, registered once before the first call ADM (a factory is only built by a JS join).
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
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            self?.handleInterruption(notification)
        }
        routeChangeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            self?.handleRouteChange(notification)
        }
    }

    // MARK: - State queries / inputs

    public var isSystemOwned: Bool {
        currentOwner == .system
    }

    /// The call that owns the session (active or not), `nil` when none does.
    var currentOwner: StreamAudioSessionOwner? {
        withState { $0.owner }
    }

    /// Whether the SDK path can release its `RTCAudioSession` activation as a plain decrement.
    /// `false` while a system call owns an inactive session: WebRTC does not count its activation
    /// (`sessionDidActivate(.system)` moves to active only after it does, and `didDeactivate` moves
    /// to inactive before it drops it), so ours may be the last count, and releasing it would really
    /// deactivate the session the system is activating (or will re-activate).
    /// Read it inside `AudioSessionConfigLock.run`, next to the `setActive(false)` it guards.
    var canReleaseSDKActivation: Bool {
        withState { $0.activation != .system(active: false) }
    }

    /// Whether an interruption holds the owning call's audio (either owner).
    var isInterrupted: Bool {
        withState { $0.audioInterrupted }
    }

    /// The app returned to the foreground. WebRTC treats that as the end of an interruption (its
    /// `ended` notification is not guaranteed), and so does the core.
    func applicationDidBecomeActive() {
        if withState({ $0.setAudioInterrupted(false) }) {
            log("app active: interruption cleared")
        }
    }

    public func setEngineEventHandler(_ handler: ((StreamAudioSessionEngineEvent) -> Void)?) {
        stateLock.lock()
        defer { stateLock.unlock() }
        engineEventHandler = handler
    }

    /// Updates the default device of `owner`'s call, if it owns the session (e.g. the JS
    /// call-settings default, which arrives at join, after a system call's answer action). Applied
    /// by the next configuration write (`didActivate`, engine enable, picker).
    public func setDefaultAudioDevice(_ device: DefaultAudioDevice, for owner: StreamAudioSessionOwner) {
        withState { $0.setDefaultDevice(device, for: owner) }
    }

    func setDelegate(_ delegate: StreamAudioSessionDelegate) {
        stateLock.lock()
        defer { stateLock.unlock() }
        self.delegate = delegate
    }

    // MARK: - Call lifecycle (both paths)

    /// A call is about to use the session: claims it for `owner` with the call's `inputs` (no
    /// output pick yet), gates the engine until the session is active and applies the
    /// configuration. Never activates: the SDK path activates itself afterwards, the system
    /// activates a system call's session.
    /// - `.sdk`: claimed unless a system call holds an active session. A `.system(active: false)`
    ///   left behind by a system call that ended without ever being activated (no `didDeactivate`
    ///   follows) is treated as stale and replaced, in case `systemCallsDidEnd` did not release it.
    /// - `.system`: always claimed (start/answer action, before `fulfill`). An active system session
    ///   stays active: the previous system call's audio is still ending (End & Accept) and WebRTC
    ///   still counts its activation, which that call's `didDeactivate` then releases.
    @discardableResult
    public func callWillStart(
        _ owner: StreamAudioSessionOwner,
        inputs: StreamAudioSessionInputs
    ) -> StreamAudioSessionStartResult {
        let trigger = "callWillStart(\(owner.rawValue))"
        let keepActive = owner == .system && withState { $0.activation } == .system(active: true)
        let next: Activation = owner == .sdk ? .sdk(active: false) : .system(active: keepActive)
        let (previous, claimed) = transition(to: next, trigger: trigger, inputs: inputs) { current in
            // Stale claim (see above). Known gap: the same state is a system call being answered or on hold.
            owner == .system || current != .system(active: true)
        }
        guard claimed else { return .notClaimed }
        if owner == .system, case .sdk = previous {
            // Known gap: a ringing call answered during a regular call takes the session over.
            log("\(trigger): taking over the session from a regular call")
        }
        if owner == .system, previous == .system(active: true) {
            log("\(trigger): an active system session is still ending, kept active")
        }

        // A no-op for the (born gated) call ADM, else stops and releases a stray engine so it is
        // rebuilt after activation.
        setEngineAvailability(.none, source: trigger)
        if owner == .sdk {
            // Tied to the claim, not to activation: a video call keeps the screen on even when
            // activation fails (released by callDidEnd). A system call takes it on didActivate.
            setWakeLock(true, trigger: trigger)
        }
        do {
            try applyConfiguration(isRecordingEnabled: false, onlyIfChanged: false, reapplyRoute: false, trigger: trigger)
            return .claimed
        } catch {
            return .configurationFailed(error)
        }
    }

    /// The session became active for `owner`'s call: opens the engine gate (held playout and
    /// recording requests replay against the active session). The system path also keeps the device
    /// awake from here; the SDK path already does from `callWillStart`.
    /// - `.sdk`: after `StreamInCallManagerImpl` activated the session (`start()`, or the
    ///   diagnostics re-activation). Ignored unless the SDK path still owns the session: a gate a
    ///   system call just closed must stay closed.
    /// - `.system`: the system's `didActivate`. Re-applies the configuration (the system may
    ///   activate with its own category/mode) and tells WebRTC before opening the gate. After an
    ///   interruption it also restores the output pick: iOS drops the route override with the
    ///   session.
    public func sessionDidActivate(
        _ owner: StreamAudioSessionOwner,
        _ audioSession: AVAudioSession = AVAudioSession.sharedInstance()
    ) {
        let trigger = "sessionDidActivate(\(owner.rawValue))"
        switch owner {
        case .sdk:
            guard transition(to: .sdk(active: true), ifOwnedBy: .sdk, trigger: trigger).moved else { return }
            _ = withState { $0.setAudioInterrupted(false) }

        case .system:
            // A late didActivate, after the system claim was released (`systemCallsDidEnd`,
            // provider reset) or replaced by a regular call, must not take the session back. Its
            // didDeactivate is then ignored too, so WebRTC's activation count stays balanced.
            guard withState({ $0.owner }) == .system else {
                log("\(trigger): ignored, no system call owns the session")
                return
            }
            let restorePick = withState { state -> Bool in
                _ = state.setAudioInterrupted(false)
                return state.setPickRestorePending(false)
            }
            _ = try? applyConfiguration(isRecordingEnabled: false, onlyIfChanged: false, reapplyRoute: false, trigger: trigger)
            // Before opening the gate: RTCAudioSession must report the session active when a held
            // engine start replays.
            RTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
            // After WebRTC counts the activation (`canReleaseSDKActivation` relies on it), before
            // the gate opens (the willEnable hook needs the session active).
            transition(to: .system(active: true), ifOwnedBy: .system, trigger: trigger)
            setWakeLock(true, trigger: trigger)
            if restorePick {
                // After the configuration above, so that write cannot clear the restored route.
                reapplyOutputRoute(trigger: trigger)
            }
        }
        setEngineAvailability(.default, source: trigger)
        if owner == .system {
            // The JS tracer checks the engine then. A regular call reports its own activation
            // (`start()` / `ensureSessionActive`), with more detail.
            currentDelegate()?.audioSessionDidReport("sessionActivated", error: nil, extra: [:])
            // A regular call's release held until WebRTC counted this activation can go ahead.
            currentDelegate()?.audioSessionOwnershipDidChange()
        }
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
        let trigger = "sessionDidDeactivate(\(owner.rawValue), callEnded=\(callEnded))"
        switch owner {
        case .sdk:
            log("\(trigger): ignored, only reported by the system path")
            return

        case .system:
            let next: Activation = callEnded ? .none : .system(active: false)
            guard transition(to: next, ifOwnedBy: .system, trigger: trigger).moved else { return }
            if !callEnded {
                _ = withState { $0.setPickRestorePending(true) }
            }
            // Do not let the engine auto-start until the next didActivate. Safe after the state
            // change: the willEnable hook does nothing while the system session is inactive.
            setEngineAvailability(.none, source: trigger)
            RTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
        }
        setWakeLock(false, trigger: trigger)
        if callEnded {
            // A regular call's start refused while the system held the session can claim now.
            currentDelegate()?.audioSessionOwnershipDidChange()
        }
    }

    /// `owner`'s call is gone: releases its claim (with its inputs and output pick), if it still
    /// holds one. The next ADM is born gated; the gate is only stored (no ADM call) unless an active
    /// system session is released.
    /// - `.sdk`: `stop()`, before it releases its activation. Resets the live ADM (stops the engine,
    ///   re-arms `.default`) and drops the output pick first. Ignored when a system call took the
    ///   session over (it keeps its engine, gate, route and wake lock).
    /// - `.system`: provider reset (every system call is gone). Whether CallKit's `didDeactivate`
    ///   comes before, after or not at all is undocumented, so an active system session is released
    ///   here as `didDeactivate` would (a later one is then ignored): everything is released once.
    public func callDidEnd(_ owner: StreamAudioSessionOwner) {
        let trigger = "callDidEnd(\(owner.rawValue))"
        switch owner {
        case .sdk:
            gateQueue.sync {
                guard withState({ $0.owner }) != .system else {
                    log("\(trigger): a system call owns the session, engine reset skipped")
                    return
                }
                currentDelegate()?.currentAudioDeviceModule()?.reset()
                log("\(trigger): engine reset")
            }
            clearOutputRoute(for: .sdk)
            let (previous, owns) = transition(to: .none, ifOwnedBy: .sdk, trigger: trigger)
            if owns {
                // Stored only: reset() already re-armed the live ADM. The next call's ADM is born
                // gated.
                gateQueue.sync { desiredAvailability = .none }
            } else if previous != .none {
                return
            }
            // Also with no owner left: a takeover by a system call that never activated, released by
            // `systemCallsDidEnd` or a provider reset before this stop, leaves the regular call's
            // wake lock on (the system path only releases the lock it took on didActivate).
            setWakeLock(false, trigger: trigger)

        case .system:
            let (previous, owns) = transition(to: .none, ifOwnedBy: .system, trigger: trigger)
            guard owns else { return }
            if previous == .system(active: true) {
                // No didDeactivate yet: release what it would have (its own call is now ignored).
                setEngineAvailability(.none, source: trigger)
                RTCAudioSession.sharedInstance().audioSessionDidDeactivate(AVAudioSession.sharedInstance())
                setWakeLock(false, trigger: trigger)
            } else {
                gateQueue.sync { desiredAvailability = .none }
            }
            // A regular call's start refused, or release held, while the system held the session
            // can go ahead now.
            currentDelegate()?.audioSessionOwnershipDidChange()
        }
    }

    /// The last system call is gone (callingx's storage emptied: ended, failed answer or start,
    /// answer timeout). Releases a system claim that is not active: the system never activated it,
    /// or an interruption deactivated it. No `didDeactivate` follows either. An active session is
    /// left to `didDeactivate`, which normally follows the end.
    /// Never blocks: callingx calls it from its own queues (e.g. inside `pendingActionsQueue.sync`,
    /// which the engine-event handler also syncs on from the worker thread).
    public func systemCallsDidEnd() {
        let trigger = "systemCallsDidEnd"
        let released = transition(to: .none, trigger: trigger) { $0 == .system(active: false) }.moved
        guard released else { return }
        // Stored only: the session is not active, so the live ADM (if any) is already gated. Async
        // (see above); the queue is serial, so a later gate write still lands after it.
        gateQueue.async { self.desiredAvailability = .none }
        setWakeLock(false, trigger: trigger)
        // A regular call's release held, or start refused, while the system held the session can
        // go ahead now.
        currentDelegate()?.audioSessionOwnershipDidChange()
    }

    // MARK: - Output route (device picker)

    /// Routes the owning call's output to `route` and keeps it as the call's pick, re-applied on
    /// engine enables and after a system call's interruption, until a device change moves the route
    /// away from it (`handleRouteChange`). Reconfigures first, so the category
    /// matches the pick (an earpiece pick drops `.defaultToSpeaker`). Ignored while no call owns the
    /// session and in the listener role. The pick is committed only once the route is applied, so a failure leaves the
    /// previous route and pick intact.
    /// - Returns: whether the route was applied.
    @discardableResult
    func selectOutputRoute(_ route: AudioOutputRoute) -> Bool {
        do {
            return try AudioSessionConfigLock.run { session in
                let (owner, inputs) = withState { ($0.owner, $0.inputs) }
                guard let owner, let inputs else {
                    log("selectOutputRoute: ignored, no call owns the session")
                    return false
                }
                guard inputs.role == .communicator else {
                    log("selectOutputRoute: ignored, only supported in communicator role")
                    return false
                }
                try StreamAudioSessionConfiguration.apply(inputs, route: route, to: session)
                try StreamAudioSessionConfiguration.applyOutputRoute(route, to: session)
                withState { $0.commitPick(route, for: owner) }
                log("selectOutputRoute: routed to \(route.logName)")
                return true
            }
        } catch {
            log("selectOutputRoute error: \(String(describing: error))")
            return false
        }
    }

    /// Drops the output pick and returns to the category-driven default route.
    /// - Parameter owner: skip when another owner's call holds the session (a regular call's
    ///   `stop()` must not reset a system call's route); `nil` clears for whichever call.
    func clearOutputRoute(for owner: StreamAudioSessionOwner?) {
        AudioSessionConfigLock.run { session in
            guard withState({ $0.clearPick(for: owner) }) else { return }
            do {
                try StreamAudioSessionConfiguration.clearOutputRoute(on: session)
            } catch {
                log("clearOutputRoute error: \(String(describing: error))")
            }
        }
    }

    // MARK: - Engine gate

    /// Stores the desired gate and applies it to the live call ADM, if any.
    private func setEngineAvailability(_ availability: RTCAudioEngineAvailability, source: String) {
        gateQueue.sync {
            desiredAvailability = availability
            guard let adm = currentDelegate()?.currentAudioDeviceModule() else {
                log("\(source): stored engine availability \(availability.logName) (no live call ADM)")
                return
            }
            let result = adm.setEngineAvailability(availability)
            log("\(source): engine availability \(availability.logName) (result=\(result))")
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
            log("didCreateModule: replayed engine availability \(availability.logName) (result=\(result))")
        }
    }

    /// `willEnable` hook (WebRTC worker thread, enable edge only: the replay when the gate opens,
    /// voice-processing retries, speaker-only fallback): makes the session configuration match the
    /// engine being enabled (e.g. `.playAndRecord` once recording is on) and re-applies the output
    /// pick, for whichever call holds an active session. Not run for rebuilds without an enable
    /// edge (device change, stop recording with playout on, interruption-end restart).
    /// Returns non-zero (configuration errors only) to fail the enable, so WebRTC rolls it back
    /// instead of starting a broken engine. A routing failure never fails the enable: WebRTC does
    /// not retry, so it would kill every voice-processing/speaker fallback.
    private func handleEngineWillEnable(isPlayoutEnabled: Bool, isRecordingEnabled: Bool) -> Int {
        // No active session to configure (and the gate is closed anyway).
        guard let owner = withState({ $0.activeOwner }) else { return 0 }
        let delegate = currentDelegate()

        do {
            let routingError = try applyConfiguration(
                isRecordingEnabled: isRecordingEnabled,
                onlyIfChanged: true,
                reapplyRoute: true,
                trigger: "willEnable"
            )
            switch owner {
            case .sdk:
                let extra: [String: Any] = routingError.map {
                    ["routingError": String(String(describing: $0).prefix(200))]
                } ?? [:]
                delegate?.audioSessionDidReport("engineEnableApplied", error: nil, extra: extra)
            case .system:
                // Set before libwebrtc's voice-processing mute toggle (between willEnable and
                // willStart), so callingx ignores that startup mute instead of reporting it.
                notifyEngineEvent(.willEnable)
            }
            return 0
        } catch {
            if owner == .sdk {
                delegate?.audioSessionDidReport("engineEnableError", error: error, extra: [:])
            }
            return -4100
        }
    }

    private func notifyEngineEvent(_ event: StreamAudioSessionEngineEvent) {
        stateLock.lock()
        let handler = engineEventHandler
        stateLock.unlock()
        handler?(event)
    }

    // MARK: - Interruptions

    /// The single interruption observer for both paths. Restores a system call's output pick (iOS
    /// drops the route override with the session), then hands the interruption to the delegate,
    /// which reports it to JS and repairs a regular call's activation.
    ///
    /// Engine recovery is WebRTC's: its AudioEngineDevice stops the engine on interruption-begin
    /// and restarts it in place on interruption-end.
    private func handleInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
            return
        }
        let phase: StreamAudioSessionInterruptionPhase
        switch type {
        case .began: phase = .began
        case .ended: phase = .ended
        @unknown default: return
        }
        guard let owner = currentOwner else {
            log("interruption \(phase) ignored: no call owns the session")
            return
        }
        _ = withState { $0.setAudioInterrupted(phase == .began) }
        var shouldResume = false
        if phase == .ended, let optsRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt {
            shouldResume = AVAudioSession.InterruptionOptions(rawValue: optsRaw).contains(.shouldResume)
        }

        if owner == .system {
            switch phase {
            case .began:
                // didDeactivate is not guaranteed for every interruption: still restore the route
                // on the next didActivate.
                _ = withState { $0.setPickRestorePending(true) }
            case .ended:
                // For interruptions the system does not route through didDeactivate/didActivate
                // (e.g. an alarm). When it does, didActivate re-applies again, after its
                // configuration.
                routeQueue.async { [weak self] in
                    self?.reapplyOutputRoute(trigger: "interruptionEnded")
                }
            }
        }
        currentDelegate()?.audioSessionInterruption(
            phase,
            owner: owner,
            reason: Self.interruptionReason(info),
            shouldResume: shouldResume
        )
    }

    /// Re-applies a system call's output pick, category untouched, no activation. A no-op unless a
    /// system call in the communicator role owns the session and has a pick.
    private func reapplyOutputRoute(trigger: String) {
        AudioSessionConfigLock.run { session in
            guard let route = withState({ $0.pickToReapply }) else { return }
            do {
                try StreamAudioSessionConfiguration.applyOutputRoute(route, to: session)
                log("\(trigger): re-applied output route \(route.logName)")
            } catch {
                log("\(trigger): re-apply output route error: \(String(describing: error))")
            }
        }
    }

    // MARK: - Route changes

    /// Forwards route changes to the delegate. On a device change, also drops the output pick if
    /// the settled route moved away from it (e.g. Speaker picked, then AirPods connected), so the
    /// next engine enable doesn't pull the audio back.
    private func handleRouteChange(_ notification: Notification) {
        guard let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else {
            return
        }
        guard let owner = currentOwner else {
            log("Audio route change ignored: no call owns the session (reason=\(reason.logName))")
            return
        }
        if reason == .newDeviceAvailable || reason == .oldDeviceUnavailable {
            routeQueue.asyncAfter(deadline: .now() + Self.routeSettleDelay) { [weak self] in
                self?.dropPickIfRouteMoved(trigger: reason.logName)
            }
        }
        currentDelegate()?.audioSessionRouteDidChange(reason, owner: owner)
    }

    private static let routeSettleDelay: TimeInterval = 0.3

    /// Under `AudioSessionConfigLock`, where the picker commits a pick, so a pick made meanwhile is
    /// compared with its own route.
    private func dropPickIfRouteMoved(trigger: String) {
        AudioSessionConfigLock.run { _ in
            let (owner, pick) = withState { ($0.owner, $0.outputRoute) }
            guard let owner, let pick else { return }
            let session = AVAudioSession.sharedInstance()
            let (reflected, detail) = Self.route(session.currentRoute, reflects: pick, availableInputs: session.availableInputs ?? [])
            guard !reflected else {
                log("\(trigger): kept output pick \(pick.logName) (\(detail))")
                return
            }
            if withState({ $0.clearPick(for: owner) }) {
                log("\(trigger): dropped output pick \(pick.logName), the route moved (\(detail))")
            }
        }
    }

    /// Whether `route` still plays where `pick` sends the audio, judged by the output: the input
    /// can lag behind (a Bluetooth pick switches the output first).
    /// - `.speaker`: the built-in speaker is an output.
    /// - built-in mic (earpiece): the receiver is an output.
    /// - wired headset mic: headphones are an output.
    /// - Bluetooth hands-free: an output has the input's uid (iOS gives both ports of the link one uid).
    /// - anything else (USB, car): an input has the uid.
    /// A picked input that is no longer available is never reflected.
    /// - Returns: the verdict and a log detail (port types and uid matches, never the uids: a
    ///   Bluetooth uid carries the device's hardware address).
    private static func route(
        _ route: AVAudioSessionRouteDescription,
        reflects pick: AudioOutputRoute,
        availableInputs: [AVAudioSessionPortDescription]
    ) -> (Bool, String) {
        let outputs = route.outputs.map(\.portType.rawValue).joined(separator: ",")
        let inputs = route.inputs.map(\.portType.rawValue).joined(separator: ",")
        switch pick {
        case .speaker:
            let reflected = route.outputs.contains { $0.portType == .builtInSpeaker }
            return (reflected, "outputs=\(outputs)")
        case .input(let uid):
            guard let port = availableInputs.first(where: { $0.uid == uid }) else {
                return (false, "picked input unavailable, outputs=\(outputs)")
            }
            let outputUidMatch = route.outputs.contains { $0.uid == uid }
            let inputUidMatch = route.inputs.contains { $0.uid == uid }
            let reflected: Bool
            switch port.portType {
            case .builtInMic: reflected = route.outputs.contains { $0.portType == .builtInReceiver }
            case .headsetMic: reflected = route.outputs.contains { $0.portType == .headphones }
            case .bluetoothHFP: reflected = outputUidMatch
            default: reflected = inputUidMatch
            }
            let detail = "picked=\(port.portType.rawValue) outputs=\(outputs) inputs=\(inputs) outputUidMatch=\(outputUidMatch) inputUidMatch=\(inputUidMatch)"
            return (reflected, detail)
        }
    }

    /// Best-effort name for the iOS 14.5+ `AVAudioSessionInterruptionReasonKey`.
    /// Names the iOS 17 cases we care about and falls back to the raw value otherwise.
    private static func interruptionReason(_ info: [AnyHashable: Any]) -> String? {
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

    // MARK: - Configuration

    /// Applies the owning call's inputs and, with `reapplyRoute`, re-applies its output pick, under
    /// `AudioSessionConfigLock`. A no-op while no call owns the session.
    /// - Parameters:
    ///   - isRecordingEnabled: whether the engine being enabled records (`false` outside the hook).
    ///   - onlyIfChanged: skip `setConfiguration` when category/mode/options already match.
    /// - Returns: the routing error, if re-applying the pick failed (never thrown).
    /// - Throws: the `setConfiguration` error.
    @discardableResult
    private func applyConfiguration(
        isRecordingEnabled: Bool,
        onlyIfChanged: Bool,
        reapplyRoute: Bool,
        trigger: String
    ) throws -> Error? {
        do {
            return try AudioSessionConfigLock.run { session -> Error? in
                let (inputs, route) = withState { ($0.inputs, $0.outputRoute) }
                guard let inputs else { return nil }

                let (rtcConfig, changed) = try StreamAudioSessionConfiguration.apply(
                    inputs,
                    route: route,
                    to: session,
                    isRecordingEnabled: isRecordingEnabled,
                    onlyIfChanged: onlyIfChanged
                )
                var routingError: Error?
                if reapplyRoute, let route {
                    do {
                        try StreamAudioSessionConfiguration.applyOutputRoute(route, to: session)
                    } catch {
                        routingError = error
                        log("\(trigger): routing error: \(String(describing: error))")
                    }
                }
                log("\(trigger): configured category=\(rtcConfig.category) mode=\(rtcConfig.mode) options=\(rtcConfig.categoryOptions.rawValue) changed=\(changed) recording=\(isRecordingEnabled) route=\(route?.logName ?? "default")")
                return routingError
            }
        } catch {
            log("\(trigger): configuration error: \(String(describing: error))")
            throw error
        }
    }

    // MARK: - Helpers

    /// Runs `body` under `stateLock`. Keep it to reads and `State` calls: no delegate, ADM, logging
    /// or other locks. Inside `AudioSessionConfigLock.run` is fine (lock order), never the reverse.
    private func withState<T>(_ body: (inout State) -> T) -> T {
        stateLock.lock()
        defer { stateLock.unlock() }
        return body(&state)
    }

    private func currentDelegate() -> StreamAudioSessionDelegate? {
        stateLock.lock()
        defer { stateLock.unlock() }
        return delegate
    }

    /// `State.move` under `stateLock` (`condition` runs under the lock: compare values only), then
    /// one `activation:` line per decision: `a -> b` when it moved (even to the same state),
    /// `a (unchanged)` when refused.
    /// - Returns: the activation before the call and whether it moved.
    @discardableResult
    private func transition(
        to next: Activation,
        trigger: String,
        inputs newInputs: StreamAudioSessionInputs? = nil,
        when condition: (Activation) -> Bool = { _ in true }
    ) -> (previous: Activation, moved: Bool) {
        let (previous, moved) = withState { $0.move(to: next, inputs: newInputs, when: condition) }
        let change = moved ? "\(previous.logName) -> \(next.logName)" : "\(previous.logName) (unchanged)"
        log("activation: \(change) [\(trigger)]")
        return (previous, moved)
    }

    /// Moves `activation` to `next` only while `owner`'s call holds the session.
    @discardableResult
    private func transition(
        to next: Activation,
        ifOwnedBy owner: StreamAudioSessionOwner,
        trigger: String
    ) -> (previous: Activation, moved: Bool) {
        transition(to: next, trigger: trigger) { $0.owner == owner }
    }

    private static let logger = Logger(subsystem: "io.getstream.video", category: "AudioSession")

    private func log(_ message: String) {
        Self.logger.notice("StreamAudioSession: \(message, privacy: .public)")
    }
}

// MARK: - Log names

fileprivate extension StreamAudioSession.Activation {
    var logName: String {
        switch self {
        case .none: return "none"
        case .sdk(let active): return active ? "sdk(active)" : "sdk(inactive)"
        case .system(let active): return active ? "system(active)" : "system(inactive)"
        }
    }
}

extension AVAudioSession.RouteChangeReason {
    var logName: String {
        switch self {
        case .unknown: return "unknown"
        case .newDeviceAvailable: return "newDeviceAvailable"
        case .oldDeviceUnavailable: return "oldDeviceUnavailable"
        case .categoryChange: return "categoryChange"
        case .override: return "override"
        case .wakeFromSleep: return "wakeFromSleep"
        case .noSuitableRouteForCategory: return "noSuitableRouteForCategory"
        case .routeConfigurationChange: return "routeConfigurationChange"
        @unknown default: return "unknown(\(rawValue))"
        }
    }
}

fileprivate extension RTCAudioEngineAvailability {
    var logName: String {
        "in=\(isInputAvailable) out=\(isOutputAvailable)"
    }
}

fileprivate extension AudioOutputRoute {
    /// The port type, never the port uid (a Bluetooth uid carries the device's hardware address).
    var logName: String {
        switch self {
        case .speaker:
            return "speaker"
        case .input(let uid):
            let port = AVAudioSession.sharedInstance().availableInputs?.first { $0.uid == uid }
            return port.map { $0.portType == .builtInMic ? "earpiece" : $0.portType.rawValue } ?? "unavailable input"
        }
    }
}
