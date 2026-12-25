package com.streamvideo.reactnative.audio

import android.media.AudioAttributes
import com.facebook.react.bridge.ReactApplicationContext
import com.oney.WebRTCModule.WebRTCModule
import io.mockk.confirmVerified
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.webrtc.audio.AudioDeviceModule
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * Tests for [StereoPlayback]: the audio usage it sets on the call's audio module (ADM). The
 * ADM and the WebRTC module are MockK mocks.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StereoPlaybackTest {

    private val adm = mockk<JavaAudioDeviceModule>(relaxed = true)

    /** The ADM the WebRTC module reports for the current call. */
    private var currentAdm: AudioDeviceModule? = adm

    private val webRTCModule = mockk<WebRTCModule> {
        every { currentAudioDeviceModuleOrNil() } answers { currentAdm }
    }
    private val context = mockk<ReactApplicationContext> {
        every { getNativeModule(WebRTCModule::class.java) } returns webRTCModule
    }
    private val stereoPlayback = StereoPlayback(context)

    @Test
    fun `stereo on plays the call as media, and changes nothing else`() {
        stereoPlayback.apply(true)

        verify(exactly = 1) { adm.updateAudioTrackUsage(AudioAttributes.USAGE_MEDIA) }
        confirmVerified(adm)
    }

    @Test
    fun `stereo off plays the call as a voice call, and changes nothing else`() {
        stereoPlayback.apply(false)

        verify(exactly = 1) { adm.updateAudioTrackUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION) }
        confirmVerified(adm)
    }

    @Test
    fun `changes the audio module of the call that is running now`() {
        val nextCallAdm = mockk<JavaAudioDeviceModule>(relaxed = true)
        currentAdm = nextCallAdm

        stereoPlayback.apply(true)

        verify(exactly = 1) { nextCallAdm.updateAudioTrackUsage(AudioAttributes.USAGE_MEDIA) }
        confirmVerified(adm)
    }

    @Test
    fun `does nothing when the call has no audio module`() {
        currentAdm = null

        stereoPlayback.apply(true)

        confirmVerified(adm)
    }
}
