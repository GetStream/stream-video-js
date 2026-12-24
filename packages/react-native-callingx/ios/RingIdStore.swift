import Foundation

/// The ring id (`ring_id`) of the latest ring push per call cid.
///
/// Written natively as soon as a ring push arrives, before any JS runs, so the
/// id is not lost while JS boots (e.g. a call answered from CallKit while the
/// app was killed). JS removes it as soon as a call takes it, or when a call
/// that has the same id is left; native only replaces entries and evicts the
/// oldest one past `capacity`. Kept in memory for the process lifetime: it is not tied to
/// the CallKit call, whose end is reported to JS after its native teardown.
@objc public final class RingIdStore: NSObject {
    static let capacity = 25

    private static var ringIds: [String: String] = [:]
    /// Cids from oldest to newest write, for eviction.
    private static var order: [String] = []
    private static let queue = DispatchQueue(label: "io.getstream.callingx.ringIds")

    /// Stores the ring id carried by a ring push payload, if it has one.
    /// Accepts the Stream payload (`call_cid`, `ring_id`, …) or the whole push
    /// payload that nests it under `stream`.
    @objc public static func record(fromPayload payload: [AnyHashable: Any]?, forCid cid: String) {
        guard let payload = payload else { return }
        let stream = payload["stream"] as? [AnyHashable: Any] ?? payload
        guard let ringId = stream["ring_id"] as? String else { return }
        set(ringId, forCid: cid)
    }

    /// Stores the ring id for the cid, replacing an older one. An empty value is ignored.
    static func set(_ ringId: String, forCid cid: String) {
        guard !ringId.isEmpty, !cid.isEmpty else { return }
        queue.sync {
            ringIds[cid] = ringId
            order.removeAll { $0 == cid }
            order.append(cid)
            while order.count > capacity {
                ringIds.removeValue(forKey: order.removeFirst())
            }
        }
        CallingxLog.core.debugPublic("[RingIdStore] set cid: \(cid) ringId: \(ringId)")
    }

    static func get(forCid cid: String) -> String? {
        return queue.sync { ringIds[cid] }
    }

    /// Removes the cid's entry if it still holds `expected`, so a newer ring's id survives.
    /// - Returns: whether the entry was removed.
    @discardableResult
    static func remove(forCid cid: String, expected: String) -> Bool {
        let removed: Bool = queue.sync {
            guard ringIds[cid] == expected else { return false }
            ringIds.removeValue(forKey: cid)
            order.removeAll { $0 == cid }
            return true
        }
        if removed {
            CallingxLog.core.debugPublic("[RingIdStore] removed cid: \(cid) ringId: \(expected)")
        }
        return removed
    }
}
