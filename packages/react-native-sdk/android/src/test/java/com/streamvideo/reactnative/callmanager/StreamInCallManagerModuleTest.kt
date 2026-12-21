package com.streamvideo.reactnative.callmanager

import android.app.Activity
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.streamvideo.reactnative.audio.AudioDeviceManager
import com.streamvideo.reactnative.audio.MicrophoneMusicMode
import com.streamvideo.reactnative.audio.utils.CallAudioRole
import com.streamvideo.reactnative.util.SoundPlayer
import io.mockk.Runs
import io.mockk.clearMocks
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkConstructor
import io.mockk.unmockkAll
import io.mockk.verify
import io.mockk.verifyOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * Tests for [StreamInCallManagerModule.setMicrophoneMusicMode]: what it asks the audio
 * device manager (the audio mode) and [MicrophoneMusicMode] (the microphone) to do, when it
 * skips the work, and how it puts the audio mode back when the microphone can't switch.
 * Both are MockK constructor mocks.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StreamInCallManagerModuleTest {

    private lateinit var module: StreamInCallManagerModule
    private val promise = mockk<Promise>(relaxed = true)

    /** What the mocked audio device manager reports as asked for. */
    private var musicRequested = false

    @Before
    fun setUp() {
        mockkConstructor(
            AudioDeviceManager::class,
            MicrophoneMusicMode::class,
            SoundPlayer::class,
        )
        every { anyConstructed<AudioDeviceManager>().musicAudioModeRequested } answers { musicRequested }
        every { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(any()) } answers {
            musicRequested = firstArg()
        }
        every { anyConstructed<AudioDeviceManager>().callAudioRole } returns CallAudioRole.Communicator
        every { anyConstructed<AudioDeviceManager>().start(any()) } just Runs
        every { anyConstructed<AudioDeviceManager>().stop(any()) } just Runs
        every { anyConstructed<AudioDeviceManager>().setMicrophoneMute(any()) } just Runs
        every { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) } just Runs
        every { anyConstructed<MicrophoneMusicMode>().stop() } just Runs

        val app = RuntimeEnvironment.getApplication()
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val context = mockk<ReactApplicationContext>(relaxed = true) {
            every { getSystemService(any<String>()) } answers { app.getSystemService(firstArg<String>()) }
            every { currentActivity } returns activity
        }
        module = StreamInCallManagerModule(context)
    }

    @After
    fun tearDown() = unmockkAll()

    @Test
    fun `music sets the audio mode, then the microphone without voice filters`() {
        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verifyOrder {
            anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true)
            anyConstructed<MicrophoneMusicMode>().apply(true, true)
        }
        verify { promise.resolve(null) }
    }

    @Test
    fun `voice keeps the voice filters for a communicator`() {
        startCall()
        musicRequested = true

        module.setMicrophoneMusicMode(false, promise)
        drainAudioThread()

        verify { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) }
        verify { anyConstructed<MicrophoneMusicMode>().apply(false, false) }
        verify { promise.resolve(null) }
    }

    @Test
    fun `voice keeps the voice filters off for a listener`() {
        every { anyConstructed<AudioDeviceManager>().callAudioRole } returns CallAudioRole.Listener

        module.setMicrophoneMusicMode(false, promise)
        drainAudioThread()

        verify { anyConstructed<MicrophoneMusicMode>().apply(false, true) }
    }

    @Test
    fun `a started call already in the asked mode changes nothing`() {
        startCall()
        musicRequested = true

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verify(exactly = 0) { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(any()) }
        verify(exactly = 0) { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) }
        verify { promise.resolve(null) }
    }

    @Test
    fun `before the call starts, the same mode is still applied`() {
        // left from an earlier call that never started
        musicRequested = true

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verify { anyConstructed<MicrophoneMusicMode>().apply(true, true) }
        verify { promise.resolve(null) }
    }

    @Test
    fun `a microphone that can't switch to music goes back to voice and rejects`() {
        startCall()
        val error = IllegalStateException("The call has no live audio device module.")
        every { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) } throws error

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verifyOrder {
            anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true)
            anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false)
        }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", error) }
        verify(exactly = 0) { promise.resolve(any()) }
    }

    @Test
    fun `a failed music switch puts the microphone back to voice, filters included`() {
        startCall()
        // apply() can fail after it already turned the voice filters off
        every { anyConstructed<MicrophoneMusicMode>().apply(true, any()) } throws IllegalStateException()

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        // the next voice request is skipped as "already voice", so the catch restores it now
        verify { anyConstructed<MicrophoneMusicMode>().apply(false, false) }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", any<Throwable>()) }
    }

    @Test
    fun `a failed switch back to voice stays in voice in a started call`() {
        startCall()
        musicRequested = true
        every { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) } throws IllegalStateException()

        module.setMicrophoneMusicMode(false, promise)
        drainAudioThread()

        // a failure always ends in voice, never back in music
        verify(exactly = 2) { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) }
        verify(exactly = 0) { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true) }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", any<Throwable>()) }
    }

    @Test
    fun `before the call starts, a failed switch leaves voice`() {
        // left from an earlier call that never started
        musicRequested = true
        every { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) } throws IllegalStateException()

        module.setMicrophoneMusicMode(false, promise)
        drainAudioThread()

        // a new call's microphone captures voice, so the mode must match it, not go back to music
        verify(exactly = 2) { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) }
        verify(exactly = 0) { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true) }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", any<Throwable>()) }
    }

    @Test
    fun `still rejects when putting the mode back fails too`() {
        startCall()
        val error = IllegalStateException("microphone")
        every { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) } throws error
        every { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) } throws
            IllegalStateException("restore")

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        // JS gets the microphone's error, and isn't left waiting
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", error) }
    }

    @Test
    fun `stop forgets a pending microphone change`() {
        startCall()

        module.stop()
        drainAudioThread()

        verify { anyConstructed<MicrophoneMusicMode>().stop() }
    }

    @Test
    fun `an audio mode that can't change leaves the microphone alone and rejects`() {
        startCall()
        val error = IllegalStateException("audio mode")
        every { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true) } throws error

        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verify(exactly = 0) { anyConstructed<MicrophoneMusicMode>().apply(any(), any()) }
        verify { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", error) }
    }

    @Test
    fun `a voice switch whose audio mode fails still puts the microphone back to voice`() {
        startCall()
        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()
        val error = IllegalStateException("audio mode")
        // like the real one: the request is saved before the mode change throws
        every { anyConstructed<AudioDeviceManager>().requestMusicAudioMode(false) } answers {
            musicRequested = false
            throw error
        }

        module.setMicrophoneMusicMode(false, promise)
        drainAudioThread()

        // the next voice request is skipped as "already voice", so this is the only repair
        verify(exactly = 1) { anyConstructed<MicrophoneMusicMode>().apply(false, false) }
        verify { promise.reject("E_MICROPHONE_MUSIC_MODE", error) }
    }

    @Test
    fun `music asked for before start reaches the audio device manager before the call starts`() {
        // the order JS uses at join: setMicrophoneMusicMode(), then start()
        module.setMicrophoneMusicMode(true, promise)
        module.start()
        drainAudioThread()

        verifyOrder {
            anyConstructed<AudioDeviceManager>().requestMusicAudioMode(true)
            anyConstructed<MicrophoneMusicMode>().apply(true, true)
            anyConstructed<AudioDeviceManager>().start(any())
        }
    }

    @Test
    fun `after the call stops, the same mode is applied again`() {
        startCall()
        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        module.stop()
        // the mocked stop() keeps the request, as a never-started next call could
        module.setMicrophoneMusicMode(true, promise)
        drainAudioThread()

        verify(exactly = 2) { anyConstructed<MicrophoneMusicMode>().apply(true, true) }
    }

    private fun startCall() {
        module.start()
        drainAudioThread()
        verify { anyConstructed<AudioDeviceManager>().start(any()) }
        clearMocks(promise)
    }

    /** Waits for the work queued on the (single, in-order) audio thread. */
    private fun drainAudioThread() {
        val done = CountDownLatch(1)
        AudioDeviceManager.runInAudioThread { done.countDown() }
        check(done.await(5, TimeUnit.SECONDS)) { "audio thread timed out" }
    }
}
