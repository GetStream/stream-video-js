import Foundation

extension StreamAudioSession {

    enum Activation: Equatable {
        /// No call owns the session.
        case none
        /// A regular call, from a successful `callWillStart(.sdk)` in `start()` until `stop()`'s
        /// `callDidEnd(.sdk)`, or until a system call takes the session over. `active` once the SDK
        /// path activated the session; it is not cleared by interruptions, which WebRTC recovers itself.
        case sdk(active: Bool)
        /// A CallKit / LCK call, from its start/answer action until `didDeactivate(callEnded: true)`,
        /// `systemCallsDidEnd` (inactive only) or a provider reset. `active` follows the system's
        /// `didActivate` / `didDeactivate`; inactive covers both the time before the first `didActivate` and an interruption or hold.
        /// A second system call's claim keeps it active while the previous call's audio is still
        /// ending (End & Accept): `active` then means WebRTC still counts that call's activation.
        case system(active: Bool)

        var owner: StreamAudioSessionOwner? {
            switch self {
            case .none: return nil
            case .sdk: return .sdk
            case .system: return .system
            }
        }
    }

    /// The state of the call that owns the session. Pure: no locks, no audio session, no WebRTC.
    /// `StreamAudioSession` keeps one instance behind `stateLock` (`withState`).
    ///
    /// The inputs, output pick and the two flags belong to the owning call: a new claim starts
    /// with the claiming call's inputs and none of the others, and the move to `.none` drops them
    /// all, so nothing carries over to the next call.
    struct State {
        private(set) var activation: Activation = .none
        /// The configuration inputs of the owning call, given at its claim.
        private(set) var inputs: StreamAudioSessionInputs?
        /// The user's output pick for the owning call; `nil` uses the category default.
        private(set) var outputRoute: AudioOutputRoute?
        /// Set when a live system call loses its session (interruption began, or
        /// `didDeactivate(callEnded: false)`): iOS drops the route override with the session, so
        /// the next `didActivate` restores the output pick.
        private(set) var pickRestorePending = false
        /// Set while an interruption holds the owning call's audio (either owner): from `began`
        /// until `ended`, the next activation or the app's return to the foreground.
        private(set) var audioInterrupted = false

        /// The call that owns the session (active or not), `nil` when none does.
        var owner: StreamAudioSessionOwner? { activation.owner }

        /// The owner whose session is active, `nil` while none is (the engine hooks act only then).
        var activeOwner: StreamAudioSessionOwner? {
            switch activation {
            case .sdk(active: true): return .sdk
            case .system(active: true): return .system
            case .sdk(active: false), .system(active: false), .none: return nil
            }
        }

        /// The pick to restore after a system call's interruption: only for a system call in the
        /// communicator role that has one.
        var pickToReapply: AudioOutputRoute? {
            guard owner == .system, inputs?.role == .communicator else { return nil }
            return outputRoute
        }

        /// Moves to `next` when `condition` holds for the current activation.
        /// - A claim (`inputs` given) stores the call's inputs and starts it with no output pick and
        ///   no pending pick restore or interruption.
        /// - Moving to `.none` drops the released call's inputs, pick, pending pick restore and
        ///   interruption.
        /// - Returns: the activation before the call and whether it moved.
        mutating func move(
            to next: Activation,
            inputs newInputs: StreamAudioSessionInputs?,
            when condition: (Activation) -> Bool
        ) -> (previous: Activation, moved: Bool) {
            let previous = activation
            guard condition(previous) else { return (previous, false) }
            activation = next
            if let newInputs {
                inputs = newInputs
                outputRoute = nil
                pickRestorePending = false
                audioInterrupted = false
            } else if next == .none {
                inputs = nil
                outputRoute = nil
                pickRestorePending = false
                audioInterrupted = false
            }
            return (previous, true)
        }

        /// Updates the default device of `owner`'s call, if it owns the session.
        mutating func setDefaultDevice(_ device: DefaultAudioDevice, for owner: StreamAudioSessionOwner) {
            guard self.owner == owner else { return }
            inputs?.defaultDevice = device
        }

        /// Keeps `route` as the pick of `owner`'s call, if it still owns the session.
        mutating func commitPick(_ route: AudioOutputRoute, for owner: StreamAudioSessionOwner) {
            guard self.owner == owner else { return }
            outputRoute = route
        }

        /// Drops the pick, unless another owner's call holds the session (`nil` clears for whichever
        /// call).
        /// - Returns: whether the pick was dropped.
        mutating func clearPick(for owner: StreamAudioSessionOwner?) -> Bool {
            if let owner, let current = self.owner, current != owner { return false }
            outputRoute = nil
            return true
        }

        /// Sets whether the next system `didActivate` restores the output pick.
        /// - Returns: its previous value.
        mutating func setPickRestorePending(_ pending: Bool) -> Bool {
            let previous = pickRestorePending
            pickRestorePending = pending
            return previous
        }

        /// Sets the audio interrupted flag.
        /// - Returns: its previous value.
        mutating func setAudioInterrupted(_ interrupted: Bool) -> Bool {
            let previous = audioInterrupted
            audioInterrupted = interrupted
            return previous
        }
    }
}
