import Foundation

// Compile with UUIDStorage.swift, CallingxCall.swift and CallingxLog.swift
// using the macOS SDK. These tests need neither a provider nor a device.
@main
enum UUIDStorageLifecycle {
    static func main() {
        registrationIdentitySurvivesObserverLagAndCidReuse()
        resetSettlesRequestsAndIgnoresOldCompletions()
        endingOneRegistrationLeavesUnrelatedRequestsPending()
    }

    private static func registrationIdentitySurvivesObserverLagAndCidReuse() {
        let storage = UUIDStorage()
        var registrations: [UUID?] = []
        let first = storage.beginStart(forCid: "call") { registrations.append($0) }!
        precondition(storage.beginStart(forCid: first.cid) { registrations.append($0) } == nil)
        precondition(storage.completeStart(uuid: first.uuid, accepted: true))
        precondition(storage.beginStart(forCid: first.cid) { registrations.append($0) } == nil)
        precondition(registrations == [first.uuid, first.uuid, first.uuid])
        precondition(!storage.isCallTracked(forCid: first.cid))
        precondition(storage.getCallByUUID(first.uuid) === first)
        storage.removeCall(forCid: first.cid, matching: first.uuid)
        let next = storage.beginIncoming(forCid: first.cid)
        precondition(next.created)
        precondition(storage.beginIncoming(forCid: first.cid) == (next.uuid, false))
        precondition(storage.getCallByUUID(first.uuid) == nil)
        precondition(storage.removeCall(forCid: first.cid, matching: first.uuid) == nil)
        precondition(storage.getUUID(forCid: first.cid) == next.uuid)
    }

    private static func resetSettlesRequestsAndIgnoresOldCompletions() {
        let storage = UUIDStorage()
        var starts: [Bool] = []
        var answers: [Bool] = []
        let outgoing = storage.beginStart(forCid: "outgoing") { starts.append($0 != nil) }!
        precondition(storage.beginStart(forCid: outgoing.cid) { starts.append($0 != nil) } == nil)
        let incoming = storage.getOrCreateCall(forCid: "incoming")
        precondition(storage.beginAnswer(uuid: incoming.uuid, actionID: UUID()) { answers.append($0) })

        storage.removeAllObjects()
        precondition(starts == [false, false] && answers == [false])
        precondition(storage.allCids().isEmpty)

        var replacementStarts: [Bool] = []
        var replacementAnswers: [Bool] = []
        let replacementStart = storage.beginStart(forCid: outgoing.cid) { replacementStarts.append($0 != nil) }!
        let replacementAnswer = storage.getOrCreateCall(forCid: incoming.cid)
        precondition(storage.beginAnswer(uuid: replacementAnswer.uuid, actionID: UUID()) { replacementAnswers.append($0) })

        precondition(!storage.completeStart(uuid: outgoing.uuid, accepted: true))
        storage.completeAnswer(uuid: incoming.uuid, accepted: false) { _ in
            preconditionFailure("The old answer ended a reset registration")
        }
        precondition(storage.removeCall(forCid: incoming.cid, matching: incoming.uuid) == nil)
        precondition(storage.getUUID(forCid: outgoing.cid) == replacementStart.uuid)
        precondition(storage.getUUID(forCid: incoming.cid) == replacementAnswer.uuid)
        precondition(starts == [false, false] && answers == [false])
        precondition(replacementStarts.isEmpty && replacementAnswers.isEmpty)

        precondition(storage.completeStart(uuid: replacementStart.uuid, accepted: true))
        storage.completeAnswer(uuid: replacementAnswer.uuid, accepted: true) { _ in
            preconditionFailure("An accepted answer ended its registration")
        }
        precondition(replacementStarts == [true] && replacementAnswers == [true])
    }

    private static func endingOneRegistrationLeavesUnrelatedRequestsPending() {
        let storage = UUIDStorage()
        var starts: [Bool] = []
        var answers: [Bool] = []
        let outgoing = storage.beginStart(forCid: "outgoing") { starts.append($0 != nil) }!
        let incoming = storage.getOrCreateCall(forCid: "incoming")
        precondition(storage.beginAnswer(uuid: incoming.uuid, actionID: UUID()) { answers.append($0) })

        storage.removeCall(forCid: incoming.cid, matching: incoming.uuid)
        precondition(answers == [false] && starts.isEmpty)
        storage.completeAnswer(uuid: incoming.uuid, accepted: true) { _ in
            preconditionFailure("The cancelled answer ended a registration again")
        }
        precondition(answers == [false])
        precondition(storage.completeStart(uuid: outgoing.uuid, accepted: true))
        precondition(starts == [true])
    }
}
