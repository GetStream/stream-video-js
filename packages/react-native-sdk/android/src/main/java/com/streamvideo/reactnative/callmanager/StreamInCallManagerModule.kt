package com.streamvideo.reactnative.callmanager

import android.util.Log
import android.view.WindowManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.streamvideo.reactnative.NativeStreamInCallManagerSpec
import com.streamvideo.reactnative.audio.AudioDeviceManager
import com.streamvideo.reactnative.audio.MicrophoneMusicMode
import com.streamvideo.reactnative.audio.StereoPlayback
import com.streamvideo.reactnative.audio.utils.CallAudioRole
import com.streamvideo.reactnative.audio.utils.WebRtcAudioUtils
import com.streamvideo.reactnative.model.AudioDeviceEndpoint
import com.streamvideo.reactnative.util.SoundPlayer
import java.util.Locale


class StreamInCallManagerModule(reactContext: ReactApplicationContext) :
    NativeStreamInCallManagerSpec(reactContext), LifecycleEventListener {

    private var audioManagerActivated = false

    private val mAudioDeviceManager = AudioDeviceManager(reactContext)

    // Switches the call's microphone between voice and music. See setMicrophoneMusicMode.
    private val microphoneMusicMode = MicrophoneMusicMode(reactContext)

    // Turns a call's stereo playback on or off. See setEnableStereoAudioOutput.
    private val stereoPlayback = StereoPlayback(reactContext)

    private val mSoundPlayer = SoundPlayer(reactContext)

    init {
        reactContext.addLifecycleEventListener(this)
        mAudioDeviceManager.onAudioDeviceChanged = { payload -> emitAudioDeviceChanged(payload) }
    }

    private fun emitAudioDeviceChanged(payload: ReadableMap) {
        // The emitter callback is set after initialize(); drop events fired before that (JS reads
        // the initial state through getAudioDeviceStatus)
        if (mEventEmitterCallback == null) return
        emitOnAudioDeviceChanged(payload)
    }

    override fun invalidate() {
        mAudioDeviceManager.onAudioDeviceChanged = null
        // Ensure we cleanup proximity and screen flags too
        stop()
        mSoundPlayer.stopSound()
        mAudioDeviceManager.close()
        super.invalidate()
    }

    override fun setAudioRole(audioRole: String) {
        AudioDeviceManager.runInAudioThread {
            if (audioManagerActivated) {
                Log.e(TAG, "setAudioRole(): AudioManager is already activated and so Audio Role cannot be changed, current audio role is ${mAudioDeviceManager.callAudioRole}")
                return@runInAudioThread
            }
            val role = audioRole.lowercase(Locale.getDefault())
            Log.d(TAG, "setAudioRole(): $audioRole $role")
            if (role == "listener") {
                mAudioDeviceManager.callAudioRole = CallAudioRole.Listener
            } else {
                mAudioDeviceManager.callAudioRole = CallAudioRole.Communicator
            }
        }
    }

    override fun setTelecomManagedMode(enabled: Boolean) {
        AudioDeviceManager.runInAudioThread {
            if (audioManagerActivated) {
                Log.e(TAG, "setTelecomManagedMode(): AudioManager is already activated and so telecom-managed mode cannot be changed")
                return@runInAudioThread
            }
            Log.d(TAG, "setTelecomManagedMode(): $enabled")
            mAudioDeviceManager.telecomManagedMode = enabled
        }
    }

    override fun setDisableCommunicationModeWorkaround(disabled: Boolean) {
        AudioDeviceManager.runInAudioThread {
            if (audioManagerActivated) {
                Log.e(TAG, "setDisableCommunicationModeWorkaround(): AudioManager is already activated and so it cannot be changed")
                return@runInAudioThread
            }
            Log.d(TAG, "setDisableCommunicationModeWorkaround(): $disabled")
            mAudioDeviceManager.disableCommunicationModeWorkaround = disabled
        }
    }

    override fun setDefaultAudioDeviceEndpointType(endpointDeviceTypeName: String) {
        AudioDeviceManager.runInAudioThread {
            if (audioManagerActivated) {
                Log.e(TAG, "setDefaultAudioDeviceEndpointType(): AudioManager is already activated and so default audio device cannot be changed, current audio default device is ${mAudioDeviceManager.defaultAudioDevice}")
                return@runInAudioThread
            }
            val endpointType = endpointDeviceTypeName.lowercase(Locale.getDefault())
            Log.d(TAG, "setDefaultAudioDeviceEndpointType(): $endpointDeviceTypeName $endpointType")
            if (endpointType == "earpiece") {
                mAudioDeviceManager.defaultAudioDevice = AudioDeviceEndpoint.TYPE_EARPIECE
            } else {
                mAudioDeviceManager.defaultAudioDevice = AudioDeviceEndpoint.TYPE_SPEAKER
            }
        }
    }

    override fun setEnableStereoAudioOutput(enabled: Boolean) {
        AudioDeviceManager.runInAudioThread {
            if (mAudioDeviceManager.telecomManagedMode) {
                Log.w(TAG, "setEnableStereoAudioOutput(): ignored, Telecom manages this call")
                // The lobby can set it before we know that Telecom manages the call.
                mAudioDeviceManager.enableStereo = false
                return@runInAudioThread
            }
            if (!audioManagerActivated) {
                // Applied by start().
                mAudioDeviceManager.enableStereo = enabled
                return@runInAudioThread
            }
            if (enabled == mAudioDeviceManager.enableStereo) return@runInAudioThread
            Log.d(TAG, "setEnableStereoAudioOutput(): $enabled during the call")
            mAudioDeviceManager.enableStereo = enabled
            // Sets the audio mode for the new stereo choice, and keeps the music choice. A listener
            // call always stays in MODE_NORMAL, and a Bluetooth headset stays in call mode.
            val music = mAudioDeviceManager.musicAudioModeRequested
            mAudioDeviceManager.requestMusicAudioMode(music)
            stereoPlayback.apply(enabled)
            if (mAudioDeviceManager.callAudioRole == CallAudioRole.Communicator) {
                // Stereo on plays the call on the media volume, and stereo off on the call volume.
                // Point the phone's volume keys at the same one, or pressing them would not
                // change the call's sound. In a listener call, Android picks the volume itself.
                reactApplicationContext.currentActivity?.volumeControlStream = mAudioDeviceManager.getPlaybackVolumeStream()
            }
            // Keeps the microphone working when stereo is turned on or off.
            // With stereo on, some phones record only silence with the phone call microphone
            // setting (VOICE_COMMUNICATION), so we use the plain one (MIC).
            // HiFi (music) also needs MIC, so we keep MIC if HiFi is still on.
            microphoneMusicMode.enableStereo(enabled || music)
        }
    }

    override fun setMicrophoneMusicMode(music: Boolean, promise: Promise) {
        AudioDeviceManager.runInAudioThread {
            // A listener call plays audio like media. Its microphone setup stays as the call
            // was built.
            if (mAudioDeviceManager.callAudioRole == CallAudioRole.Listener) {
                promise.resolve(null)
                return@runInAudioThread
            }
            // A started call already in this mode: nothing to change. Before start() the request
            // is always applied, so a value left by an earlier call that never started is replaced.
            if (audioManagerActivated && music == mAudioDeviceManager.musicAudioModeRequested) {
                promise.resolve(null)
                return@runInAudioThread
            }
            Log.d(TAG, "setMicrophoneMusicMode(): music=$music")
            var microphoneChanging = false
            try {
                // The audio mode first: some phones pick their recording path from it, so the
                // microphone, reopened by apply(), opens on the right path.
                mAudioDeviceManager.requestMusicAudioMode(music)
                microphoneChanging = true
                // Stereo runs in MODE_NORMAL too, where some phones record silence from the voice
                // source, so it needs the music source. The voice filters stay on.
                microphoneMusicMode.apply(music || mAudioDeviceManager.enableStereo, bypassVoiceProcessing = music)
                promise.resolve(null)
            } catch (e: Exception) {
                // Failure rule (same as AudioDeviceManager.ts in the client): a failed switch
                // always ends in voice. A failed music switch goes back to voice, and a failed
                // voice switch stays in voice; JS then turns the microphone on again in voice,
                // or leaves it off. Guarded so a second failure still rejects the promise
                // instead of leaving JS waiting.
                runCatching { mAudioDeviceManager.requestMusicAudioMode(false) }
                    .onFailure { Log.e(TAG, "setMicrophoneMusicMode(): could not restore the audio mode", it) }
                // The next voice request is skipped as "already voice", so put the microphone
                // back now when it may not be in voice: apply() ran and may have changed it, or
                // this was a voice request and the microphone is still set up for music.
                if (microphoneChanging || !music) runCatching {
                    microphoneMusicMode.apply(mAudioDeviceManager.enableStereo, bypassVoiceProcessing = false)
                }.onFailure { Log.e(TAG, "setMicrophoneMusicMode(): could not restore the microphone", it) }
                promise.reject("E_MICROPHONE_MUSIC_MODE", e)
            }
        }
    }

    override fun start() {
        AudioDeviceManager.runInAudioThread {
            if (!audioManagerActivated) {
                reactApplicationContext.currentActivity?.let {
                    Log.d(TAG, "start() mAudioDeviceManager, isStereoListener() = ${isStereoListener()}")
                    mAudioDeviceManager.start(it)
                    // Stereo off needs nothing: it is WebRTC's default playback.
                    if (isStereoListener()) stereoPlayback.apply(true)
                    setKeepScreenOn(true)
                    audioManagerActivated = true
                }
            }
        }
    }

    override fun stop() {
        AudioDeviceManager.runInAudioThread {
            microphoneMusicMode.stop()
            if (audioManagerActivated) {
                Log.d(TAG, "stop() mAudioDeviceManager")
                mAudioDeviceManager.stop(reactApplicationContext.currentActivity)
                audioManagerActivated = false
                mAudioDeviceManager.setMicrophoneMute(false)
                setKeepScreenOn(false)
            }
        }
    }

    // A listener call that plays in stereo.
    private fun isStereoListener(): Boolean = mAudioDeviceManager.enableStereo

    private fun setKeepScreenOn(enable: Boolean) {
        Log.d(TAG, "setKeepScreenOn() $enable")
        UiThreadUtil.runOnUiThread {
            reactApplicationContext.currentActivity?.let {
                val window = it.window
                if (enable) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
    }

    override fun setForceSpeakerphoneOn(enable: Boolean) {
        AudioDeviceManager.runInAudioThread {
            if (mAudioDeviceManager.callAudioRole !== CallAudioRole.Communicator) {
                Log.e(
                    TAG,
                    "setForceSpeakerphoneOn() is not supported when audio role is not Communicator"
                )
                return@runInAudioThread
            }
            mAudioDeviceManager.setSpeakerphoneOn(enable)
        }
    }

    override fun reactivateAudioSession(promise: Promise) {
        // iOS only
        promise.resolve(false)
    }

    override fun getAudioDeviceStatus(promise: Promise) {
        promise.resolve(mAudioDeviceManager.audioStatusMap())
    }

    override fun logAudioState() {
        Log.d(TAG, getAudioStateLog())
    }

    override fun getAudioStateLog(): String {
        return WebRtcAudioUtils.getAudioStateLog(reactApplicationContext) +
            "Communication mode keep-alive: ${mAudioDeviceManager.communicationModeKeepAliveState()}\n"
    }

    override fun chooseAudioDeviceEndpoint(deviceId: String) {
        AudioDeviceManager.runInAudioThread {
            if (mAudioDeviceManager.callAudioRole !== CallAudioRole.Communicator) {
                Log.e(
                    TAG,
                    "chooseAudioDeviceEndpoint() is not supported when audio role is not Communicator"
                )
                return@runInAudioThread
            }
            mAudioDeviceManager.switchDeviceById(
                deviceId
            )
        }
    }

    override fun playSound(soundName: String?, playIfMuted: Boolean) {
        mSoundPlayer.playSound(soundName, playIfMuted)
    }

    override fun stopSound() {
        mSoundPlayer.stopSound()
    }

    override fun muteAudioOutput() {
        AudioDeviceManager.runInAudioThread {
            mAudioDeviceManager.muteAudioOutput()
        }
    }

    override fun unmuteAudioOutput() {
        AudioDeviceManager.runInAudioThread {
            mAudioDeviceManager.unmuteAudioOutput()
        }
    }

    // iOS-only methods, no-ops on Android

    override fun setMuteMode(mode: Double) {}

    override fun setRecordingAlwaysPreparedMode(enabled: Boolean) {}

    override fun showAudioRoutePicker() {}

    override fun reapplyAudioRoute() {}

    override fun getAudioSessionState(): WritableMap = Arguments.createMap()


    override fun onHostResume() {
    }

    override fun onHostPause() {
    }

    override fun onHostDestroy() {
        stop()
    }

    companion object {
        const val TAG = "StreamInCallManager"
    }
}

