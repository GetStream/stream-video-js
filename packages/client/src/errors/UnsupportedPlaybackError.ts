/**
 * Thrown when a join can't use the playback grant the coordinator sent: the
 * join didn't ask for it, its type isn't supported, or its playlist URL isn't
 * https. The grant comes without SFU credentials, so the join can't fall back
 * to WebRTC either. Asking again gets the same answer, so join and reconnect
 * don't retry it.
 */
export class UnsupportedPlaybackError extends Error {
  readonly unrecoverable = true;

  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedPlaybackError';
  }
}
