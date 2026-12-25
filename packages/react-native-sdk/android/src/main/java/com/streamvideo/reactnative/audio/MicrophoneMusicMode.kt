package com.streamvideo.reactnative.audio

import android.content.Context
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder.AudioSource
import android.os.Build
import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.oney.WebRTCModule.WebRTCModule
import org.webrtc.audio.JavaAudioDeviceModule
import java.lang.ref.WeakReference

/**
 * Switches the call's ADM between voice and music capture without recreating it, using the
 * setters from GetStream/webrtc#112: the `AudioRecord` source and the hardware AEC/NS.
 *
 * Call on the SDK audio thread: `setAudioSource` can block while the capture thread restarts.
 *
 * The hardware effects exist only while an `AudioRecord` is open, and a toggle on a closed
 * one is not remembered. When capture is idle (for example the first capture after join),
 * the wanted state is applied once Android reports a recording.
 */
internal class MicrophoneMusicMode(private val context: ReactApplicationContext) :
    AudioManager.AudioRecordingCallback() {

    // Android's audio service; tells us when any app starts or stops recording.
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    // The call's audio module that still waits for its echo and noise filters to be set.
    // Empty when nothing is waiting. A weak reference, so a call that has ended can be freed.
    private var pendingAdm = WeakReference<JavaAudioDeviceModule>(null)

    // What the waiting filters should become: true = on (voice), false = off (music).
    private var pendingEffects = false

    // True while we are listening to Android for "recording started" events.
    private var observing = false

    private fun currentAdm(): JavaAudioDeviceModule? =
        context.getNativeModule(WebRTCModule::class.java)
            ?.currentAudioDeviceModuleOrNil() as? JavaAudioDeviceModule

    fun apply(music: Boolean, bypassVoiceProcessing: Boolean) {
        val adm = checkNotNull(currentAdm()) { "The call has no live audio device module." }
        // Whether the phone's built-in echo and noise filters should be on.
        // Off for music. For voice, on from Android 10, the same as
        // when the call started.
        val effects = !bypassVoiceProcessing && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        // Effects first: a successful toggle survives the AudioRecord rebuild that
        // setAudioSource triggers on a running capture.
        if (applyEffects(adm, effects)) stop() else defer(adm, effects)
        adm.setAudioSource(if (music) AudioSource.MIC else AudioSource.VOICE_COMMUNICATION)
    }

    // Returns true when both filters are now as wanted. A phone without a filter counts as
    // done. Setting a filter fails while nothing is recording, because the filter only
    // exists during a recording.
    private fun applyEffects(adm: JavaAudioDeviceModule, enabled: Boolean): Boolean {
        // aec: the echo filter is set. ns: the noise filter is set.
        val aec = !JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported() ||
            adm.setAcousticEchoCancelerEnabled(enabled)
        val ns = !JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported() ||
            adm.setNoiseSuppressorEnabled(enabled)
        return aec && ns
    }

    private fun defer(adm: JavaAudioDeviceModule, effects: Boolean) {
        pendingAdm = WeakReference(adm)
        pendingEffects = effects
        if (!observing) {
            audioManager.registerAudioRecordingCallback(this, null)
            observing = true
        }
    }

    override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
        AudioDeviceManager.runInAudioThread {
            val adm = pendingAdm.get() ?: return@runInAudioThread stop()
            // The call ended or another call's ADM took over: drop the stale request.
            if (adm !== currentAdm()) return@runInAudioThread stop()
            if (applyEffects(adm, pendingEffects)) {
                Log.d(TAG, "Applied deferred hardware effects (enabled=$pendingEffects)")
                stop()
            }
        }
    }

    fun enableStereo(enabled: Boolean) {
        val adm = currentAdm() ?: return
        adm.audioSource = if (enabled) AudioSource.MIC else AudioSource.VOICE_COMMUNICATION
    }

    /** Forgets a deferred effects change. */
    fun stop() {
        pendingAdm.clear()
        if (observing) {
            audioManager.unregisterAudioRecordingCallback(this)
            observing = false
        }
    }

    private companion object {
        const val TAG = "MicrophoneMusicMode"
    }
}
