package com.streamvideo.reactnative.audio

import android.content.Context
import android.media.AudioManager
import android.media.MediaRecorder.AudioSource
import com.facebook.react.bridge.ReactApplicationContext
import com.oney.WebRTCModule.WebRTCModule
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkAll
import io.mockk.verify
import io.mockk.verifyOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.webrtc.audio.AudioDeviceModule
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * Tests for [MicrophoneMusicMode]: the microphone source and the phone's echo and noise
 * filters it sets on the call's audio module (ADM), and how it waits for a recording when
 * the filters can't be set yet. The ADM and the WebRTC module are MockK mocks.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MicrophoneMusicModeTest {

    private val audioManager = mockk<AudioManager>(relaxed = true)
    private val webRTCModule = mockk<WebRTCModule>()
    private val adm = mockk<JavaAudioDeviceModule>(relaxed = true)

    /** The ADM the WebRTC module reports for the current call. */
    private var currentAdm: AudioDeviceModule? = adm

    private lateinit var musicMode: MicrophoneMusicMode

    @Before
    fun setUp() {
        mockkStatic(JavaAudioDeviceModule::class)
        every { JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported() } returns true
        every { JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported() } returns true
        // the filters can be set: a recording is running
        every { adm.setAcousticEchoCancelerEnabled(any()) } returns true
        every { adm.setNoiseSuppressorEnabled(any()) } returns true

        every { webRTCModule.currentAudioDeviceModuleOrNil() } answers { currentAdm }
        val context = mockk<ReactApplicationContext> {
            every { getSystemService(Context.AUDIO_SERVICE) } returns audioManager
            every { getNativeModule(WebRTCModule::class.java) } returns webRTCModule
        }
        musicMode = MicrophoneMusicMode(context)
    }

    @After
    fun tearDown() = unmockkAll()

    @Test
    fun `music records from MIC with the echo and noise filters off`() {
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        verify { adm.setAcousticEchoCancelerEnabled(false) }
        verify { adm.setNoiseSuppressorEnabled(false) }
        verify { adm.setAudioSource(AudioSource.MIC) }
    }

    @Test
    fun `voice records from VOICE_COMMUNICATION with the filters on`() {
        musicMode.apply(music = false, bypassVoiceProcessing = false)

        verify { adm.setAcousticEchoCancelerEnabled(true) }
        verify { adm.setNoiseSuppressorEnabled(true) }
        verify { adm.setAudioSource(AudioSource.VOICE_COMMUNICATION) }
    }

    @Test
    fun `voice for a listener keeps the filters off`() {
        musicMode.apply(music = false, bypassVoiceProcessing = true)

        verify { adm.setAcousticEchoCancelerEnabled(false) }
        verify { adm.setNoiseSuppressorEnabled(false) }
        verify { adm.setAudioSource(AudioSource.VOICE_COMMUNICATION) }
    }

    @Test
    @Config(sdk = [28])
    fun `voice before Android 10 keeps the filters off, as when the call started`() {
        musicMode.apply(music = false, bypassVoiceProcessing = false)

        verify { adm.setAcousticEchoCancelerEnabled(false) }
        verify { adm.setNoiseSuppressorEnabled(false) }
    }

    @Test
    fun `sets the filters before the source, so they survive the capture restart`() {
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        verifyOrder {
            adm.setAcousticEchoCancelerEnabled(false)
            adm.setNoiseSuppressorEnabled(false)
            adm.setAudioSource(AudioSource.MIC)
        }
    }

    @Test
    fun `throws without a live audio module`() {
        currentAdm = null

        assertThrows(IllegalStateException::class.java) {
            musicMode.apply(music = true, bypassVoiceProcessing = true)
        }
        verify(exactly = 0) { adm.setAudioSource(any()) }
    }

    @Test
    fun `stereo playback changes only the microphone source`() {
        musicMode.enableStereo(true)
        musicMode.enableStereo(false)

        verifyOrder {
            adm.setAudioSource(AudioSource.MIC)
            adm.setAudioSource(AudioSource.VOICE_COMMUNICATION)
        }
        verify(exactly = 0) { adm.setAcousticEchoCancelerEnabled(any()) }
        verify(exactly = 0) { adm.setNoiseSuppressorEnabled(any()) }
    }

    @Test
    fun `changing stereo playback without a live audio module does nothing`() {
        currentAdm = null

        musicMode.enableStereo(true)

        verify(exactly = 0) { adm.setAudioSource(any()) }
    }

    @Test
    fun `a filter the phone doesn't have counts as set`() {
        every { JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported() } returns false
        // would fail, but must not be called
        every { adm.setAcousticEchoCancelerEnabled(any()) } returns false

        musicMode.apply(music = true, bypassVoiceProcessing = true)

        verify(exactly = 0) { adm.setAcousticEchoCancelerEnabled(any()) }
        verify(exactly = 0) { audioManager.registerAudioRecordingCallback(any(), any()) }
    }

    @Test
    fun `filters set at once need no waiting for a recording`() {
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        verify(exactly = 0) { audioManager.registerAudioRecordingCallback(any(), any()) }
    }

    @Test
    fun `filters that can't be set yet are applied once a recording starts`() {
        nothingRecording()
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        // the source is still set at once; the filters wait for a recording
        verify { adm.setAudioSource(AudioSource.MIC) }
        verify { audioManager.registerAudioRecordingCallback(musicMode, null) }

        recordingStarts()

        verify(exactly = 2) { adm.setAcousticEchoCancelerEnabled(false) }
        verify(exactly = 2) { adm.setNoiseSuppressorEnabled(false) }
        verify { audioManager.unregisterAudioRecordingCallback(musicMode) }
    }

    @Test
    fun `keeps waiting while the filters still can't be set`() {
        nothingRecording()
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        // a recording event, but not ours: the filters still fail
        musicMode.onRecordingConfigChanged(emptyList())
        drainAudioThread()

        verify(exactly = 0) { audioManager.unregisterAudioRecordingCallback(any()) }
    }

    @Test
    fun `the latest wanted filters win while waiting`() {
        nothingRecording()
        musicMode.apply(music = true, bypassVoiceProcessing = true)
        musicMode.apply(music = false, bypassVoiceProcessing = false)

        // listens to Android only once
        verify(exactly = 1) { audioManager.registerAudioRecordingCallback(any(), any()) }

        recordingStarts()

        // once failed in the second apply(), once set from the recording event
        verify(exactly = 2) { adm.setAcousticEchoCancelerEnabled(true) }
        verify(exactly = 2) { adm.setNoiseSuppressorEnabled(true) }
        // the first (music) request is not applied again
        verify(exactly = 1) { adm.setAcousticEchoCancelerEnabled(false) }
    }

    @Test
    fun `drops the wait when another audio module took over`() {
        nothingRecording()
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        // the call ended and a new call made its own audio module
        currentAdm = mockk<JavaAudioDeviceModule>(relaxed = true)
        recordingStarts()

        // only the failed try from apply(); none on the old module afterwards
        verify(exactly = 1) { adm.setAcousticEchoCancelerEnabled(any()) }
        verify { audioManager.unregisterAudioRecordingCallback(musicMode) }
    }

    @Test
    fun `stop forgets the wait`() {
        nothingRecording()
        musicMode.apply(music = true, bypassVoiceProcessing = true)

        musicMode.stop()
        recordingStarts()

        verify { audioManager.unregisterAudioRecordingCallback(musicMode) }
        verify(exactly = 1) { adm.setAcousticEchoCancelerEnabled(any()) }
    }

    /** No recording is open, so the ADM can't set its filters. */
    private fun nothingRecording() {
        every { adm.setAcousticEchoCancelerEnabled(any()) } returns false
        every { adm.setNoiseSuppressorEnabled(any()) } returns false
    }

    /** A recording opens, so the filters can be set, and Android reports it. */
    private fun recordingStarts() {
        every { adm.setAcousticEchoCancelerEnabled(any()) } returns true
        every { adm.setNoiseSuppressorEnabled(any()) } returns true
        musicMode.onRecordingConfigChanged(emptyList())
        drainAudioThread()
    }

    /** Waits for the work queued on the (single, in-order) audio thread. */
    private fun drainAudioThread() {
        val done = CountDownLatch(1)
        AudioDeviceManager.runInAudioThread { done.countDown() }
        check(done.await(5, TimeUnit.SECONDS)) { "audio thread timed out" }
    }
}
