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

    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var pendingAdm = WeakReference<JavaAudioDeviceModule>(null)
    private var pendingEffects = false
    private var observing = false

    private fun currentAdm(): JavaAudioDeviceModule? =
        context.getNativeModule(WebRTCModule::class.java)
            ?.currentAudioDeviceModuleOrNil() as? JavaAudioDeviceModule

    fun apply(music: Boolean, bypassVoiceProcessing: Boolean) {
        val adm = checkNotNull(currentAdm()) { "The call has no live audio device module." }
        // Matches the voice ADM the fork builds: hardware effects on from Android 10.
        val effects = !bypassVoiceProcessing && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        // Effects first: a successful toggle survives the AudioRecord rebuild that
        // setAudioSource triggers on a running capture.
        if (applyEffects(adm, effects)) stop() else defer(adm, effects)
        adm.setAudioSource(if (music) AudioSource.MIC else AudioSource.VOICE_COMMUNICATION)
    }

    private fun applyEffects(adm: JavaAudioDeviceModule, enabled: Boolean): Boolean {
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
