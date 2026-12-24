package com.streamvideo.reactnative.audio

import android.app.Activity
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.JavaOnlyArray
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReactApplicationContext
import com.streamvideo.reactnative.audio.utils.AudioFocusUtil
import com.streamvideo.reactnative.audio.utils.CallAudioRole
import com.streamvideo.reactnative.callmanager.ProximityManager
import io.mockk.clearConstructorMockk
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkConstructor
import io.mockk.mockkStatic
import io.mockk.Runs
import io.mockk.unmockkAll
import io.mockk.verify
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Tests for music mode (HiFi) and stereo playback in [AudioDeviceManager]: the audio mode a call runs in, and
 * when the call-mode keep-alive runs. The keep-alive, Bluetooth, proximity and audio focus
 * classes are replaced with MockK constructor mocks, and the phone's AudioManager is Robolectric's.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AudioDeviceManagerTest {

    private lateinit var audioManager: AudioManager
    private lateinit var activity: Activity
    private lateinit var manager: AudioDeviceManager

    /** The Bluetooth state the mocked BluetoothManager reports. */
    private var bluetoothState = BluetoothManager.State.HEADSET_UNAVAILABLE

    private val speaker = device(id = 1, type = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, name = "Speaker")
    private val headset = device(id = 2, type = AudioDeviceInfo.TYPE_BLUETOOTH_SCO, name = "Headset")

    @Before
    fun setUp() {
        mockkConstructor(
            SilentPlaybackKeepAlive::class,
            BluetoothManager::class,
            ProximityManager::class,
            AudioFocusUtil::class,
        )
        every { anyConstructed<SilentPlaybackKeepAlive>().start() } just Runs
        every { anyConstructed<SilentPlaybackKeepAlive>().stop() } just Runs
        every { anyConstructed<SilentPlaybackKeepAlive>().release() } just Runs

        every { anyConstructed<BluetoothManager>().bluetoothState } answers { bluetoothState }
        every { anyConstructed<BluetoothManager>().start() } returns true
        every { anyConstructed<BluetoothManager>().stop() } returns true
        every { anyConstructed<BluetoothManager>().updateDevice() } just Runs
        every { anyConstructed<BluetoothManager>().stopScoAudio() } answers {
            bluetoothState = BluetoothManager.State.HEADSET_UNAVAILABLE
            true
        }
        every { anyConstructed<BluetoothManager>().getDeviceName() } returns "Headset"
        every { anyConstructed<BluetoothManager>().startScoAudio() } answers {
            bluetoothState = BluetoothManager.State.SCO_CONNECTED
            true
        }

        every { anyConstructed<ProximityManager>().start() } just Runs
        every { anyConstructed<ProximityManager>().stop() } just Runs
        every { anyConstructed<ProximityManager>().update() } just Runs
        every { anyConstructed<ProximityManager>().onDestroy() } just Runs

        // audio focus needs the WebRTC module, which isn't loaded here
        every { anyConstructed<AudioFocusUtil>().setup(any(), any()) } just Runs
        every { anyConstructed<AudioFocusUtil>().requestFocus(any(), any()) } just Runs
        every { anyConstructed<AudioFocusUtil>().abandonFocus() } just Runs

        val app = RuntimeEnvironment.getApplication()
        audioManager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val context = mockk<ReactApplicationContext>(relaxed = true) {
            every { getSystemService(any<String>()) } answers { app.getSystemService(firstArg<String>()) }
        }
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        manager = AudioDeviceManager(context)
        manager.onAudioDevicesAdded(arrayOf(speaker))
        drainAudioThread()
    }

    @After
    fun tearDown() {
        manager.close()
        drainAudioThread()
        unmockkAll()
    }

    @Test
    fun `a device event before any call does not start the keep-alive`() {
        // setUp() only created the manager and added the speaker; no call has started
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `music picked before the call starts it in MODE_NORMAL without the keep-alive`() {
        onAudioThread { manager.requestMusicAudioMode(true) }

        startCall()

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a stereo call starts in MODE_NORMAL without the keep-alive`() {
        manager.enableStereo = true

        startCall()

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `in a stereo call the volume keys and mute change the media volume`() {
        manager.enableStereo = true
        startCall()

        manager.muteAudioOutput()

        assertEquals(AudioManager.STREAM_MUSIC, activity.volumeControlStream)
        assertTrue(audioManager.isStreamMute(AudioManager.STREAM_MUSIC))
        manager.unmuteAudioOutput()
        assertFalse(audioManager.isStreamMute(AudioManager.STREAM_MUSIC))
    }

    @Test
    fun `without stereo the volume keys and mute change the call volume, also in music mode`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()

        manager.muteAudioOutput()

        assertEquals(AudioManager.STREAM_VOICE_CALL, activity.volumeControlStream)
        assertFalse(audioManager.isStreamMute(AudioManager.STREAM_MUSIC))
    }

    @Test
    fun `turning music off keeps a stereo call in MODE_NORMAL`() {
        manager.enableStereo = true
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()

        onAudioThread { manager.requestMusicAudioMode(false) }

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
    }

    @Test
    fun `turning stereo off mid-call puts call mode and the keep-alive back`() {
        manager.enableStereo = true
        startCall()
        clearKeepAliveCalls()

        setStereoDuringCall(false)

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a Bluetooth headset that connects mid-call with stereo on holds call mode with the keep-alive`() {
        manager.enableStereo = true
        startCall()
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)

        connectHeadset()

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a Bluetooth headset that disconnects mid-call with stereo on goes back to MODE_NORMAL without the keep-alive`() {
        manager.enableStereo = true
        startCall()
        connectHeadset()
        clearKeepAliveCalls()

        manager.onAudioDevicesRemoved(arrayOf(headset))
        drainAudioThread()

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().stop() }
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `turning stereo on and off with a Bluetooth headset keeps call mode and the keep-alive`() {
        startCall()
        connectHeadset()
        clearKeepAliveCalls()

        setStereoDuringCall(true)
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        setStereoDuringCall(false)

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().stop() }
    }

    @Test
    fun `with stereo on, picking the speaker leaves call mode and picking the headset puts it back`() {
        manager.enableStereo = true
        startCall()
        connectHeadset()

        onAudioThread { manager.switchDeviceById(speaker.id.toString()) }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)

        onAudioThread { manager.switchDeviceById(headset.id.toString()) }
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
    }

    @Test
    fun `stop forgets stereo, so the next call starts in voice mode`() {
        manager.enableStereo = true
        startCall()

        onAudioThread { manager.stop(activity) }

        assertFalse(manager.enableStereo)
    }

    @Test
    fun `turning music on mid-call moves a speaker call to MODE_NORMAL and stops the keep-alive`() {
        startCall()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        clearKeepAliveCalls()

        onAudioThread { manager.requestMusicAudioMode(true) }

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().stop() }
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `turning music off mid-call puts call mode and the keep-alive back`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        clearKeepAliveCalls()

        onAudioThread { manager.requestMusicAudioMode(false) }

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a Bluetooth headset that connects mid-call in music mode holds call mode with the keep-alive`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        clearKeepAliveCalls()

        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()

        // the headset's call link (SCO) only runs in call mode, also in music mode
        verify { anyConstructed<BluetoothManager>().startScoAudio() }
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        // without the keep-alive, Android can drop call mode and the headset with it
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `turning music on with a Bluetooth headset keeps call mode and the keep-alive`() {
        startCall()
        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        clearKeepAliveCalls()

        onAudioThread { manager.requestMusicAudioMode(true) }

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().stop() }
    }

    @Test
    fun `music mode leaves the audio mode to Telecom when Telecom handles the call`() {
        manager.telecomManagedMode = true
        startCall()
        // Telecom keeps the phone in call mode
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

        onAudioThread { manager.requestMusicAudioMode(true) }

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `stop forgets the music request, so the next call starts in voice mode`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()

        onAudioThread { manager.stop(activity) }

        assertFalse(manager.musicAudioModeRequested)
    }

    @Test
    fun `a Bluetooth headset that disconnects mid-call in music mode goes back to MODE_NORMAL without the keep-alive`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        connectHeadset()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        clearKeepAliveCalls()

        manager.onAudioDevicesRemoved(arrayOf(headset))
        drainAudioThread()

        verify { anyConstructed<BluetoothManager>().stopScoAudio() }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().stop() }
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `picking the speaker in music mode moves a Bluetooth call to MODE_NORMAL and stops the keep-alive`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        connectHeadset()
        clearKeepAliveCalls()

        onAudioThread { manager.switchDeviceById(speaker.id.toString()) }

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().stop() }
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `picking a Bluetooth headset in music mode puts call mode and the keep-alive back`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        connectHeadset()
        onAudioThread { manager.switchDeviceById(speaker.id.toString()) }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        clearKeepAliveCalls()

        onAudioThread { manager.switchDeviceById(headset.id.toString()) }

        // the headset's call link (SCO) only runs in call mode
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a listener call stays in MODE_NORMAL and leaves device changes to Android`() {
        onAudioThread {
            manager.callAudioRole = CallAudioRole.Listener
            manager.requestMusicAudioMode(true)
        }
        startCall()

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)

        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        onAudioThread { manager.requestMusicAudioMode(false) }

        // no call link to the headset, no call mode, no keep-alive
        verify(exactly = 0) { anyConstructed<BluetoothManager>().startScoAudio() }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `with the workaround turned off, the keep-alive never starts`() {
        onAudioThread { manager.disableCommunicationModeWorkaround = true }
        startCall()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)

        onAudioThread { manager.requestMusicAudioMode(true) }
        onAudioThread { manager.requestMusicAudioMode(false) }

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
    }

    @Test
    fun `a voice request after the call stopped does not start the keep-alive`() {
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        onAudioThread { manager.stop(activity) }
        clearKeepAliveCalls()

        // a late put-back from JS, after the native call stopped
        onAudioThread { manager.requestMusicAudioMode(false) }

        verify(exactly = 0) { anyConstructed<SilentPlaybackKeepAlive>().start() }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
    }

    @Test
    fun `a Bluetooth headset whose call link connects later in music mode holds call mode with the keep-alive`() {
        // older Android: SCO is still connecting when startScoAudio() returns
        every { anyConstructed<BluetoothManager>().startScoAudio() } answers {
            bluetoothState = BluetoothManager.State.SCO_CONNECTING
            true
        }
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        clearKeepAliveCalls()

        // SCO connects, and BluetoothManager runs the device update again
        bluetoothState = BluetoothManager.State.SCO_CONNECTED
        manager.updateAudioDeviceState()
        drainAudioThread()

        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
        verify { anyConstructed<SilentPlaybackKeepAlive>().start() }
        // a later music request keeps call mode, since the headset is now the selected device
        onAudioThread { manager.requestMusicAudioMode(true) }
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)
    }

    @Test
    fun `a Bluetooth call link that fails to start in music mode goes back to MODE_NORMAL`() {
        every { anyConstructed<BluetoothManager>().startScoAudio() } returns false
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)

        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()

        // the call stays on the speaker, so the call mode set for the headset is undone
        verify { anyConstructed<BluetoothManager>().startScoAudio() }
        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
    }

    @Test
    fun `a Bluetooth call link that times out in music mode goes back to MODE_NORMAL`() {
        // older Android: SCO is still connecting when startScoAudio() returns
        every { anyConstructed<BluetoothManager>().startScoAudio() } answers {
            bluetoothState = BluetoothManager.State.SCO_CONNECTING
            true
        }
        onAudioThread { manager.requestMusicAudioMode(true) }
        startCall()
        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        assertEquals(AudioManager.MODE_IN_COMMUNICATION, audioManager.mode)

        // SCO times out: BluetoothManager stops it and runs the device update again
        bluetoothState = BluetoothManager.State.SCO_DISCONNECTING
        manager.updateAudioDeviceState()
        drainAudioThread()

        assertEquals(AudioManager.MODE_NORMAL, audioManager.mode)
    }

    @Test
    @Config(sdk = [27])
    fun `below Android 9 a listener's Bluetooth headset is reported as A2DP`() {
        mockkStatic(Arguments::class)
        every { Arguments.createMap() } answers { JavaOnlyMap() }
        every { Arguments.createArray() } answers { JavaOnlyArray() }
        onAudioThread { manager.callAudioRole = CallAudioRole.Listener }
        startCall()
        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        // the same headset plays the listener's call as media (A2DP)
        val headsetMedia = device(id = 3, type = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, name = "Headset")
        every { headsetMedia.address } returns headset.address
        shadowOf(audioManager).setOutputDevices(listOf(headsetMedia))

        // AudioDeviceInfo.address is public SDK only from Android 9, but the method is there before
        var status: ReadableMap? = null
        onAudioThread { status = manager.audioStatusMap() }

        val devices = status!!.getArray("devices")!!
        val headsetStatus = (0 until devices.size()).map { devices.getMap(it)!! }
            .first { it.getString("name") == "Headset" }
        assertEquals("A2DP", headsetStatus.getString("bluetoothLink"))
    }

    /** A Bluetooth headset connects, and the call picks it on its own (SCO connects at once). */
    private fun connectHeadset() {
        bluetoothState = BluetoothManager.State.HEADSET_AVAILABLE
        manager.onAudioDevicesAdded(arrayOf(headset))
        drainAudioThread()
        verify { anyConstructed<BluetoothManager>().startScoAudio() }
    }

    /** Changes stereo during the call the way StreamInCallManagerModule does. */
    private fun setStereoDuringCall(enabled: Boolean) = onAudioThread {
        manager.enableStereo = enabled
        manager.requestMusicAudioMode(manager.musicAudioModeRequested)
    }

    private fun startCall() {
        onAudioThread { manager.start(activity) }
        // start() queues a device update on the audio thread
        drainAudioThread()
    }

    private fun clearKeepAliveCalls() =
        clearConstructorMockk(SilentPlaybackKeepAlive::class, answers = false)

    /** Runs [block] on the audio thread, as the module does, and waits for it. */
    private fun onAudioThread(block: () -> Unit) {
        val done = CountDownLatch(1)
        var error: Throwable? = null
        AudioDeviceManager.runInAudioThread {
            try {
                block()
            } catch (t: Throwable) {
                error = t
            } finally {
                done.countDown()
            }
        }
        check(done.await(5, TimeUnit.SECONDS)) { "audio thread timed out" }
        error?.let { throw it }
    }

    /**
     * Waits for the work queued on the (single, in-order) audio thread. Twice, because a
     * device event queues updateAudioDeviceState(), which queues its own work again.
     */
    private fun drainAudioThread() {
        onAudioThread {}
        onAudioThread {}
    }

    private fun device(id: Int, type: Int, name: String): AudioDeviceInfo =
        mockk(relaxed = true) {
            every { this@mockk.id } returns id
            every { this@mockk.type } returns type
            every { isSink } returns true
            every { productName } returns name
            every { address } returns "address-$id"
        }
}
