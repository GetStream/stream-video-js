package com.streamvideo.reactnative.audio

import android.media.AudioAttributes
import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.oney.WebRTCModule.WebRTCModule
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * Switches a call's playback between media and voice call, by the audio usage of the
 * call's `AudioTrack`, as the Android native SDK does (`call.speaker.setAudioUsage`):
 * - stereo on: `USAGE_MEDIA`, which Android plays like music;
 * - stereo off: `USAGE_VOICE_COMMUNICATION`, WebRTC's default, which Android plays as a voice
 *   call. This does not force mono: a phone can still play a stereo track in stereo.
 *
 * Before playback starts, the audio module only records the usage for its first `AudioTrack`.
 * While audio plays, it stops the playback, rebuilds the `AudioTrack` and starts it again.
 */
internal class StereoPlayback(private val context: ReactApplicationContext) {

    private fun currentAdm(): JavaAudioDeviceModule? =
        context.getNativeModule(WebRTCModule::class.java)
            ?.currentAudioDeviceModuleOrNil() as? JavaAudioDeviceModule

    fun apply(stereo: Boolean) {
        val adm = currentAdm()
        if (adm == null) {
            Log.w(TAG, "apply(): the call has no audio module, playback not changed (stereo=$stereo)")
            return
        }
        val usage = if (stereo) {
            AudioAttributes.USAGE_MEDIA //media volume
        } else {
            AudioAttributes.USAGE_VOICE_COMMUNICATION //call volume
        }
        // False also when the playback already uses this usage, so this is only logged.
        val changed = adm.updateAudioTrackUsage(usage)
        Log.d(TAG, "apply(): stereo=$stereo usage=$usage changed=$changed")
    }

    companion object {
        private const val TAG = "StereoPlayback"
    }
}
