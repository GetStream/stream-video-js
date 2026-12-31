import Foundation

@objcMembers public class UUIDStorage: NSObject {
    /// Primary storage: cid -> CallingxCall
    private var callsByCid: [String: CallingxCall] = [:]
    /// Reverse lookup: lowercased UUID string -> CallingxCall
    private var callsByUUID: [String: CallingxCall] = [:]
    private let queue = DispatchQueue(label: "com.stream.uuidstorage", attributes: [])

    /// UUIDs of the system's live calls, supplied by the backend (`CallingxBackend.liveCallUUIDs()`).
    /// Invoked outside `queue` so it never runs while our lock is held.
    @nonobjc public var liveCallUUIDsProvider: (() -> Set<UUID>)?

    /// Called when `removeCid` removes the last tracked call (ended, failed answer or start, answer
    /// timeout). Not by `removeAllObjects` (provider reset, handled by the backend). Invoked outside
    /// `queue` so it never runs while our lock is held.
    @nonobjc public var onLastCallRemoved: (() -> Void)?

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

            let uuid = UUID()
            let call = CallingxCall(uuid: uuid, cid: cid, isOutgoing: isOutgoing)
            let uuidString = uuid.uuidString.lowercased()
            callsByCid[cid] = call
            callsByUUID[uuidString] = call
            CallingxLog.uuid.debugPublic("getOrCreateCall: created \(call)")
            return call
        }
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
        return queue.sync {
            if let existing = callsByCid[cid] {
                CallingxLog.uuid.debugPublic("getUUIDForCid: found existing UUID \(existing.uuid.uuidString.lowercased()) for cid \(cid)")
                return existing.uuid
            }

            let uuid = UUID()
            let call = CallingxCall(uuid: uuid, cid: cid, isOutgoing: false)
            let uuidString = uuid.uuidString.lowercased()
            callsByCid[cid] = call
            callsByUUID[uuidString] = call
            CallingxLog.uuid.debugPublic("getUUIDForCid: created new UUID \(uuidString) for cid \(cid)")
            return uuid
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
        let removedLast = queue.sync { () -> Bool in
            if let call = callsByCid[cid] {
                let uuidString = call.uuid.uuidString.lowercased()
                callsByUUID.removeValue(forKey: uuidString)
                callsByCid.removeValue(forKey: cid)
                CallingxLog.uuid.debugPublic("removeCid: removed cid \(cid) with UUID \(uuidString)")
                return callsByCid.isEmpty
            } else {
                CallingxLog.uuid.debugPublic("removeCid: no UUID found for cid \(cid)")
                return false
            }
        }
        if removedLast {
            onLastCallRemoved?()
        }
    }

    public func removeAllObjects() {
        queue.sync {
            let count = callsByCid.count
            callsByCid.removeAll()
            callsByUUID.removeAll()
            CallingxLog.uuid.debugPublic("removeAllObjects: cleared \(count) entries")
        }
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
