/**
 * What the RTC layer needs to attach E2EE to a track. {@link EncryptionManager}
 * is the built-in AES-GCM implementation, but `Call.setE2EEManager` takes any:
 * an integrator can plug in another scheme, RFC 9605 SFrame for example, by
 * attaching their own encoded transform in these two methods.
 */
export interface E2EEManager {
  /**
   * Synchronously attach a transform that encrypts the sender's outgoing frames.
   * Must support a sender without a track, and throw if attachment fails.
   *
   * `sender.track` is always null here: the track is attached only after this
   * returns, so implementations must not read it. Use `codec` and `trackType`
   * instead.
   *
   * `trackType` only groups perf stats, keeping a camera and screen share apart.
   */
  encrypt(sender: RTCRtpSender, codec?: string, trackType?: string): void;
  /** `trackType` only groups perf stats, keeping a peer's audio and video apart. */
  decrypt(receiver: RTCRtpReceiver, userId: string, trackType?: string): void;
  /**
   * Set the bytes that end every frame the SFU makes itself (silence, blank key
   * frames) for this receiver. `undefined` means that the SFU marks nothing.
   *
   * Optional. An implementation that has it tells the SFU to mark its frames,
   * and must then handle them as SPEC section 7.1 describes: remove the marker,
   * forward the rest only if it is a known SFU-made frame, and drop it
   * otherwise. Without it the SFU sends the same frames unmarked.
   *
   * Called before {@link decrypt} for the same receiver, and again when the SFU
   * connection behind it is replaced. Keep the marker per receiver: during a
   * migration two connections with different markers are alive.
   */
  setSfuFrameMarker?(
    receiver: RTCRtpReceiver,
    marker: Uint8Array | undefined,
  ): void;
}
