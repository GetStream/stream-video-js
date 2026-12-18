@main
struct CallAudioSessionPolicyTests {
    static func main() {
        testRecordingReconfiguration()
        testPlaybackAndPermissionUpgrade()
        testTeardownAndNewCall()
        testStartAndStopDuringInterruption()
        testInterruptedShareCancelledBeforeResume()
        print("5 iOS audio session policy tests passed")
    }

    private static func testRecordingReconfiguration() {
        var policy = CallAudioSessionPolicy()
        let share = Share()
        precondition(configuration(policy, permission: true) == .playAndRecord(mixWithOthers: false))

        precondition(policy.setScreenShareAudioMixing(true, source: share))
        precondition(!policy.setScreenShareAudioMixing(true, source: share))
        precondition(configuration(policy, recording: true) == .playAndRecord(mixWithOthers: true))
        precondition(configuration(policy, alreadyRecording: true) == .playAndRecord(mixWithOthers: true))

        precondition(policy.setScreenShareAudioMixing(false, source: share))
        precondition(!policy.setScreenShareAudioMixing(false, source: share))
        precondition(configuration(policy, recording: true) == .playAndRecord(mixWithOthers: false))
        precondition(configuration(policy, alreadyRecording: true) == .playAndRecord(mixWithOthers: false))
    }

    private static func testPlaybackAndPermissionUpgrade() {
        var policy = CallAudioSessionPolicy()
        let share = Share()
        precondition(configuration(policy) == .playback)
        precondition(configuration(policy, recording: true) == .playAndRecord(mixWithOthers: false))

        precondition(policy.setScreenShareAudioMixing(true, source: share))
        precondition(configuration(policy) == .playback)
        precondition(configuration(policy, listener: true, permission: true, alreadyRecording: true) == .playback)
        precondition(configuration(policy, recording: true, permission: true) == .playAndRecord(mixWithOthers: true))
        precondition(policy.setScreenShareAudioMixing(false, source: share))
        precondition(configuration(policy, permission: true) == .playAndRecord(mixWithOthers: false))
    }

    private static func testTeardownAndNewCall() {
        var policy = CallAudioSessionPolicy()
        let firstShare = Share()
        precondition(policy.setScreenShareAudioMixing(true, source: firstShare))
        precondition(policy.endCall())
        precondition(!policy.endCall())
        precondition(configuration(policy, alreadyRecording: true) == .playAndRecord(mixWithOthers: false))

        let nextShare = Share()
        precondition(policy.setScreenShareAudioMixing(true, source: nextShare))
        precondition(!policy.setScreenShareAudioMixing(false, source: firstShare))
        precondition(configuration(policy, recording: true) == .playAndRecord(mixWithOthers: true))
    }

    private static func testStartAndStopDuringInterruption() {
        var policy = CallAudioSessionPolicy()
        let share = Share()
        precondition(policy.setScreenShareAudioMixing(true, source: share))
        precondition(policy.mixingUpdate(sessionActive: false, currentlyMixing: false) == nil)
        precondition(policy.mixingUpdate(sessionActive: true, currentlyMixing: false) == true)
        precondition(policy.mixingUpdate(sessionActive: true, currentlyMixing: true) == nil)

        precondition(policy.setScreenShareAudioMixing(false, source: share))
        precondition(policy.mixingUpdate(sessionActive: false, currentlyMixing: true) == nil)
        precondition(policy.mixingUpdate(sessionActive: true, currentlyMixing: true) == false)
        precondition(policy.mixingUpdate(sessionActive: true, currentlyMixing: false) == nil)
    }

    private static func testInterruptedShareCancelledBeforeResume() {
        var policy = CallAudioSessionPolicy()
        let share = Share()
        precondition(policy.setScreenShareAudioMixing(true, source: share))
        precondition(policy.mixingUpdate(sessionActive: false, currentlyMixing: false) == nil)
        precondition(policy.setScreenShareAudioMixing(false, source: share))
        precondition(policy.mixingUpdate(sessionActive: true, currentlyMixing: false) == nil)
    }

    private static func configuration(
        _ policy: CallAudioSessionPolicy,
        listener: Bool = false,
        recording: Bool = false,
        permission: Bool = false,
        alreadyRecording: Bool = false
    ) -> CallAudioSessionPolicy.Configuration {
        policy.configuration(
            isListener: listener,
            isRecordingEnabled: recording,
            micPermissionGranted: permission,
            isAlreadyPlayAndRecord: alreadyRecording
        )
    }

    private final class Share {}
}
