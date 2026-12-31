import Foundation
import AVFoundation
import os
import stream_react_native_webrtc

protocol AudioSessionKeeperDelegate: AnyObject {
    /// Activates the session unless our activation is still in place, inside
    /// `AudioSessionConfigLock`.
    /// - Returns: whether it activated (`false`: already active).
    func audioSessionKeeperActivateSession() throws -> Bool

    /// A diagnostic event for the JS tracer (`sessionReactivated`, `sessionReactivateRefused`,
    /// `sessionReactivateError`, `sessionTimeout`).
    func audioSessionKeeper(didReport event: String, error: Error?, extra: [String: Any])
}

/// Keeps a regular call's audio session active between `callStarted` and `callStopped`.
///
/// The ADM cannot restart its engine against an inactive session (no hardware format), and
/// WebRTC re-activates the session only once per interruption end. On every signal that the audio
/// may be free again (interruption end, route change, app active) and after a failed activation,
/// the keeper re-activates a session iOS cleared, then opens the engine gate (a no-op when it is
/// open; replays the playout/recording requests left gated by a `start()` whose activation
/// failed).
/// - A refusal (another app holds non-mixable audio, e.g. a FaceTime or phone call) waits for the
///   next signal, reported once.
/// - Any other failure is retried `maxAttempts` times, `retryInterval` apart, then waits too.
/// - A session still inactive `timeout` after the start is reported (`sessionTimeout`).
///
/// Never acts while a system call owns the session or an interruption holds the audio. Every
/// method hops onto `queue` (the in-call manager's `audioSessionQueue`), so callers don't need to,
/// and the delegate is always called there.
final class AudioSessionKeeper {

    weak var delegate: AudioSessionKeeperDelegate?

    /// Spacing of the retries after a failure other than a refusal.
    private static let retryInterval: TimeInterval = 3
    /// Failed re-activations (refusals excluded) before waiting for the next signal.
    private static let maxAttempts = 3
    /// Time after `callStarted` to report a session that is still inactive.
    private static let timeout: TimeInterval = 10

    private let queue: DispatchQueue

    // Only on `queue`.
    /// Between `callStarted` and `callStopped`.
    private var isRunning = false
    /// Failed re-activations in a row, refusals excluded.
    private var failures = 0
    /// The pending retry after a failed re-activation.
    private var retry: DispatchWorkItem?
    /// Set once a refusal was reported, until the session is active again: a refusal repeats on
    /// every signal while the other app holds the audio.
    private var refusalReported = false
    /// The pending `sessionTimeout` check.
    private var timeoutCheck: DispatchWorkItem?

    init(queue: DispatchQueue) {
        self.queue = queue
    }

    /// A regular call started (after `start()`'s activation attempt). Arms the session timeout
    /// and, given the activation error, the retry policy. The error is already reported by the
    /// caller (`startError`).
    func callStarted(activationError: Error?) {
        queue.async { [self] in
            isRunning = true
            if let activationError {
                handleFailure(activationError, trigger: "start", report: false)
            }
            let check = DispatchWorkItem { [weak self] in
                self?.checkTimeout()
            }
            // A re-claim after a system call's takeover starts the call again.
            timeoutCheck?.cancel()
            timeoutCheck = check
            queue.asyncAfter(deadline: .now() + Self.timeout, execute: check)
        }
    }

    /// The call stopped: cancels the pending retry and timeout, resets the budget.
    func callStopped() {
        queue.async { [self] in
            isRunning = false
            reset()
            timeoutCheck?.cancel()
            timeoutCheck = nil
        }
    }

    /// A signal that the audio may be free again: interruption end, route change, app active.
    func ensureActive(trigger: String) {
        queue.async { [self] in
            attempt(trigger: trigger)
        }
    }

    // MARK: - Private (on `queue`)

    private func attempt(trigger: String) {
        guard isRunning, StreamAudioSession.shared.currentOwner == .sdk, let delegate else { return }
        if StreamAudioSession.shared.isInterrupted {
            log("\(trigger): re-activation skipped, the audio is interrupted")
            return
        }
        let activated: Bool
        do {
            activated = try delegate.audioSessionKeeperActivateSession()
        } catch {
            log("\(trigger): re-activate error: \(String(describing: error))")
            handleFailure(error, trigger: trigger, report: true)
            return
        }
        reset()
        // Already active: nothing to repair.
        guard activated else { return }
        log("\(trigger): re-activated the session")
        // Opens the gate (ignored while a system call owns the session).
        StreamAudioSession.shared.sessionDidActivate(.sdk)
        delegate.audioSessionKeeper(didReport: "sessionReactivated", error: nil, extra: ["trigger": trigger])
    }

    /// Schedules what follows a failed activation. `report: false` when the caller already
    /// reported the error.
    private func handleFailure(_ error: Error, trigger: String, report: Bool) {
        retry?.cancel()
        retry = nil
        let code = (error as NSError).code
        if code == AVAudioSession.ErrorCode.insufficientPriority.rawValue
            || code == AVAudioSession.ErrorCode.cannotInterruptOthers.rawValue {
            // No retry and no budget spent: the next signal tries again.
            log("\(trigger): activation refused, waiting for the audio to be released")
            if report && !refusalReported {
                refusalReported = true
                delegate?.audioSessionKeeper(didReport: "sessionReactivateRefused", error: error, extra: ["trigger": trigger])
            }
            return
        }
        failures += 1
        if report {
            delegate?.audioSessionKeeper(
                didReport: "sessionReactivateError",
                error: error,
                extra: ["trigger": trigger, "attempt": failures]
            )
        }
        guard failures < Self.maxAttempts else {
            // Later signals still try, with a fresh budget.
            log("\(trigger): re-activation failed \(failures) times, waiting for the next signal")
            failures = 0
            return
        }
        let item = DispatchWorkItem { [weak self] in
            self?.attempt(trigger: "retry")
        }
        retry = item
        queue.asyncAfter(deadline: .now() + Self.retryInterval, execute: item)
    }

    /// Reports a regular call's session still inactive `timeout` after the start (traced as
    /// `audio.session.timeout`). A system call is never reported: the system activates its
    /// session, possibly much later.
    private func checkTimeout() {
        timeoutCheck = nil
        guard isRunning,
              StreamAudioSession.shared.currentOwner == .sdk,
              !RTCAudioSession.sharedInstance().isActive else { return }
        log("sessionTimeout: the session is not active \(Self.timeout)s after start")
        delegate?.audioSessionKeeper(didReport: "sessionTimeout", error: nil, extra: [:])
    }

    /// Back to a fresh budget, no pending retry.
    private func reset() {
        retry?.cancel()
        retry = nil
        failures = 0
        refusalReported = false
    }

    private static let logger = Logger(subsystem: "io.getstream.video", category: "AudioSessionKeeper")

    private func log(_ message: String) {
        Self.logger.notice("AudioSessionKeeper: \(message, privacy: .public)")
    }
}
