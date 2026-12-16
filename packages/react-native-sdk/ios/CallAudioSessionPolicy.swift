struct CallAudioSessionPolicy {
    enum Configuration: Equatable {
        case playback
        case playAndRecord(mixWithOthers: Bool)
    }

    private var screenShareAudioSource: AnyObject?

    var isScreenShareAudioMixing: Bool { screenShareAudioSource != nil }

    /// Return the desired mixing state only when the live session needs a change.
    func mixingUpdate(sessionActive: Bool, currentlyMixing: Bool) -> Bool? {
        guard sessionActive, currentlyMixing != isScreenShareAudioMixing else { return nil }
        return isScreenShareAudioMixing
    }

    mutating func setScreenShareAudioMixing(_ enabled: Bool, source: AnyObject) -> Bool {
        if enabled {
            guard screenShareAudioSource !== source else { return false }
            screenShareAudioSource = source
        } else {
            guard screenShareAudioSource === source else { return false }
            screenShareAudioSource = nil
        }
        return true
    }

    mutating func endCall() -> Bool {
        let wasMixing = isScreenShareAudioMixing
        screenShareAudioSource = nil
        return wasMixing
    }

    func configuration(
        isListener: Bool,
        isRecordingEnabled: Bool,
        micPermissionGranted: Bool,
        isAlreadyPlayAndRecord: Bool
    ) -> Configuration {
        guard !isListener, isRecordingEnabled || micPermissionGranted || isAlreadyPlayAndRecord else {
            return .playback
        }
        return .playAndRecord(mixWithOthers: isScreenShareAudioMixing)
    }
}
