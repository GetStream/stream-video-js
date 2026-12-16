struct CallAudioSessionPolicy {
    enum Configuration: Equatable {
        case playback
        case playAndRecord(mixWithOthers: Bool)
    }

    private var screenShareAudioSource: AnyObject?

    var isScreenShareAudioMixing: Bool { screenShareAudioSource != nil }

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
