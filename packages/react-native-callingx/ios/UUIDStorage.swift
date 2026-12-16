import Foundation

@objcMembers public class UUIDStorage: NSObject {
    /// Primary storage: cid -> CallingxCall
    private var callsByCid: [String: CallingxCall] = [:]
    /// Reverse lookup: lowercased UUID string -> CallingxCall
    private var callsByUUID: [String: CallingxCall] = [:]
    private var answerRequests: [UUID: [(Bool) -> Void]] = [:]
    private var startRequests: [UUID: [(Bool) -> Void]] = [:]
    private let queue = DispatchQueue(label: "com.stream.uuidstorage", attributes: [])

    /// UUIDs of the system's live calls, supplied by the backend (`CallingxBackend.liveCallUUIDs()`).
    /// Invoked outside `queue` so it never runs while our lock is held.
    @nonobjc public var liveCallUUIDsProvider: (() -> Set<UUID>)?

    // MARK: - Conversation liveness queries

    public func hasRegisteredCall() -> Bool {
        let live = liveCallUUIDsProvider?() ?? []
        return queue.sync {
            guard !callsByCid.isEmpty else { return false }
            let ours = Set(callsByCid.values.map { $0.uuid })
            return !ours.isDisjoint(with: live)
        }
    }

    public func isCallTracked(forCid cid: String) -> Bool {
        let live = liveCallUUIDsProvider?() ?? []
        return queue.sync {
            guard let call = callsByCid[cid] else { return false }
            return live.contains(call.uuid)
        }
    }

    // MARK: - CallingxCall-based API (new)

    /// Returns the existing call for the given cid, or creates a new one.
    public func getOrCreateCall(forCid cid: String, isOutgoing: Bool = false) -> CallingxCall {
        return queue.sync {
            if let existing = callsByCid[cid] {
                CallingxLog.uuid.debugPublic("getOrCreateCall: found existing \(existing)")
                return existing
            }

            let call = createCall(forCid: cid, isOutgoing: isOutgoing)
            CallingxLog.uuid.debugPublic("getOrCreateCall: created \(call)")
            return call
        }
    }

    /// Called with the storage queue held.
    private func createCall(forCid cid: String, isOutgoing: Bool) -> CallingxCall {
        let call = CallingxCall(uuid: UUID(), cid: cid, isOutgoing: isOutgoing)
        callsByCid[cid] = call
        callsByUUID[call.uuid.uuidString.lowercased()] = call
        return call
    }

    /// Returns the call for the given cid, or nil if not found.
    public func getCall(forCid cid: String) -> CallingxCall? {
        return queue.sync {
            return callsByCid[cid]
        }
    }

    /// Returns the call for the given UUID, or nil if not found.
    public func getCallByUUID(_ uuid: UUID) -> CallingxCall? {
        return queue.sync {
            let uuidString = uuid.uuidString.lowercased()
            return callsByUUID[uuidString]
        }
    }

    public func allCids() -> [String] {
        return queue.sync {
            return Array(callsByCid.keys)
        }
    }
    
    /// Returns the existing UUID for the given cid, or creates a new CallingxCall and returns its UUID.
    public func getOrCreateUUID(forCid cid: String) -> UUID {
        return beginIncoming(forCid: cid).uuid
    }

    /// A foreground join and a push can report the same call concurrently.
    /// Only the creator should submit a new report to the system.
    @nonobjc
    func beginIncoming(forCid cid: String) -> (uuid: UUID, created: Bool) {
        return queue.sync {
            if let existing = callsByCid[cid] { return (existing.uuid, false) }
            return (createCall(forCid: cid, isOutgoing: false).uuid, true)
        }
    }

    public func getUUID(forCid cid: String) -> UUID? {
        return queue.sync {
            return callsByCid[cid]?.uuid
        }
    }

    public func getCid(forUUID uuid: UUID) -> String? {
        return queue.sync {
            let uuidString = uuid.uuidString.lowercased()
            let cid = callsByUUID[uuidString]?.cid
            CallingxLog.uuid.debugPublic("getCidForUUID: UUID \(uuidString) -> cid \(cid ?? "(not found)")")
            return cid
        }
    }

    public func removeCid(_ cid: String) {
        removeCall(forCid: cid, matching: nil)
    }

    @nonobjc @discardableResult
    func removeCall(forCid cid: String, matching uuid: UUID?) -> CallingxCall? {
        let (call, completions) = queue.sync { () -> (CallingxCall?, [(Bool) -> Void]) in
            guard let call = callsByCid[cid], uuid == nil || call.uuid == uuid else { return (nil, []) }
            removeRegistration(call)
            let answers = answerRequests.removeValue(forKey: call.uuid) ?? []
            let starts = startRequests.removeValue(forKey: call.uuid) ?? []
            return (call, answers + starts)
        }
        completions.forEach { $0(false) }
        return call
    }

    /// Called with the storage queue held.
    private func removeRegistration(_ call: CallingxCall) {
        let uuidString = call.uuid.uuidString.lowercased()
        callsByUUID.removeValue(forKey: uuidString)
        callsByCid.removeValue(forKey: call.cid)
    }

    public func removeAllObjects() {
        let completions = queue.sync {
            let count = callsByCid.count
            let completions = answerRequests.values.flatMap { $0 } + startRequests.values.flatMap { $0 }
            answerRequests.removeAll()
            startRequests.removeAll()
            callsByCid.removeAll()
            callsByUUID.removeAll()
            CallingxLog.uuid.debugPublic("removeAllObjects: cleared \(count) entries")
            return completions
        }
        completions.forEach { $0(false) }
    }

    // MARK: - Outgoing start requests

    @nonobjc
    func beginStart(forCid cid: String, completion: ((UUID?) -> Void)?) -> CallingxCall? {
        let live = liveCallUUIDsProvider?() ?? []
        // Capture the UUID here, before a reset or a new ring can reuse the cid.
        let (newCall, finish) = queue.sync { () -> (CallingxCall?, (() -> Void)?) in
            let existing = callsByCid[cid]
            let call = existing ?? createCall(forCid: cid, isOutgoing: true)
            let uuid = call.uuid
            let notify: (Bool) -> Void = { accepted in completion?(accepted ? uuid : nil) }
            if existing != nil {
                guard !call.hasEnded else { return (nil, { notify(false) }) }
                if startRequests[uuid] != nil {
                    startRequests[uuid]?.append(notify)
                    return (nil, nil)
                }
                // A settled outgoing request may still be missing from the observer.
                let accepted = (call.isOutgoing && call.hasStartedConnecting) || live.contains(uuid)
                return (nil, { notify(accepted) })
            }
            call.markStartedConnecting()
            startRequests[uuid] = [notify]
            return (call, nil)
        }
        finish?()
        return newCall
    }

    @nonobjc @discardableResult
    func completeStart(uuid: UUID, accepted: Bool) -> Bool {
        let (completions, succeeded) = queue.sync { () -> ([(Bool) -> Void], Bool) in
            guard let completions = startRequests.removeValue(forKey: uuid),
                  let call = callsByUUID[uuid.uuidString.lowercased()] else { return ([], false) }
            if !accepted {
                call.markEnded()
                removeRegistration(call)
            }
            return (completions, accepted && !call.hasEnded)
        }
        completions.forEach { $0(succeeded) }
        return succeeded
    }

    // MARK: - Incoming answer requests

    @nonobjc
    func beginAnswer(uuid: UUID, actionID: UUID, completion: ((Bool) -> Void)?) -> Bool {
        let (shouldRequest, result) = queue.sync { () -> (Bool, Bool?) in
            guard let call = callsByUUID[uuid.uuidString.lowercased()], !call.hasEnded else {
                return (false, false)
            }
            if call.isConnected { return (false, true) }
            if answerRequests[uuid] != nil {
                if let completion { answerRequests[uuid]?.append(completion) }
                return (false, nil)
            }
            if call.isAnswered { return (false, true) }

            call.appAnswerActionID = actionID
            call.markSelfAnswered()
            call.markStartedConnecting()
            answerRequests[uuid] = completion.map { [$0] } ?? []
            return (true, nil)
        }
        if let result { completion?(result) }
        return shouldRequest
    }

    @nonobjc
    func markAnswerPerformed(uuid: UUID, actionID: UUID) -> (CallingxCall, Bool)? {
        return queue.sync {
            guard let call = callsByUUID[uuid.uuidString.lowercased()], !call.hasEnded else { return nil }
            let appInitiated = call.appAnswerActionID == actionID
            if appInitiated {
                call.appAnswerActionID = nil
                call.resetSelfAnswered()
            }
            // This must precede the JS event, which may start a join while the system
            // action is still waiting for fulfillment.
            call.markConnected()
            return (call, appInitiated)
        }
    }

    @nonobjc
    func completeAnswer(uuid: UUID, accepted: Bool, reportEnded: (UUID) -> Void) {
        let (completions, succeeded, shouldReportEnded) = queue.sync { () -> ([(Bool) -> Void], Bool, Bool) in
            guard let completions = answerRequests.removeValue(forKey: uuid),
                  let call = callsByUUID[uuid.uuidString.lowercased()] else { return ([], false, false) }
            if call.hasEnded { return (completions, false, false) }
            // A system answer may have performed while the app's request was pending.
            if accepted || call.isConnected { return (completions, true, false) }

            call.markEnded()
            call.resetSelfAnswered()
            removeRegistration(call)
            return (completions, false, true)
        }
        if shouldReportEnded { reportEnded(uuid) }
        completions.forEach { $0(succeeded) }
    }

    public func count() -> Int {
        return queue.sync {
            return callsByCid.count
        }
    }

    public func containsCid(_ cid: String) -> Bool {
        return queue.sync {
            return callsByCid[cid] != nil
        }
    }

    public override var description: String {
        return queue.sync {
            let entries = callsByCid.map { "\($0.key): \($0.value)" }.joined(separator: ", ")
            return "UUIDStorage: [\(entries)]"
        }
    }
}
