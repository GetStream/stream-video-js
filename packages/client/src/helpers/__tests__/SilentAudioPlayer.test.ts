/**
 * @vitest-environment happy-dom
 */

import '../../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SilentAudioPlayer } from '../SilentAudioPlayer';
import { Tracer } from '../../stats';

vi.mock(import('../browsers'), async (importOriginal) => {
  const module = await importOriginal();
  return { ...module, isIOS: () => true };
});

describe('SilentAudioPlayer', () => {
  let player: SilentAudioPlayer;
  let rejectPlay: boolean;
  const OriginalAudioContext = globalThis.AudioContext;

  const elements = () =>
    Array.from(
      document.querySelectorAll<HTMLAudioElement>(
        'audio[data-stream-silent-audio]',
      ),
    );

  beforeEach(() => {
    rejectPlay = false;
    const context = Object.assign(new EventTarget(), {
      state: 'running' as AudioContextState,
      currentTime: 0,
      resume: vi.fn(async () => {}),
      suspend: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createOscillator: () => ({
        connect: (node: unknown) => node,
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
      }),
      createGain: () => ({
        gain: { value: 1 },
        connect: (node: unknown) => node,
        disconnect: vi.fn(),
      }),
      createMediaStreamDestination: () => ({ stream: new MediaStream() }),
    });
    globalThis.AudioContext = vi.fn(function () {
      return context;
    }) as unknown as typeof AudioContext;

    // happy-dom doesn't play media: track `srcObject` and `paused` by hand
    const sources = new WeakMap<HTMLMediaElement, MediaProvider | null>();
    vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'get').mockImplementation(
      function (this: HTMLMediaElement) {
        return sources.get(this) ?? null;
      },
    );
    vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation(
      function (this: HTMLMediaElement, value: MediaProvider | null) {
        sources.set(this, value);
      },
    );
    const paused = new WeakMap<HTMLMediaElement, boolean>();
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(
      function (this: HTMLMediaElement) {
        return paused.get(this) ?? true;
      },
    );
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.set(this, true);
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      if (rejectPlay) {
        return Promise.reject(new DOMException('', 'NotAllowedError'));
      }
      paused.set(this, false);
      return Promise.resolve();
    });

    player = new SilentAudioPlayer(new Tracer('test'));
  });

  afterEach(() => {
    // releases the shared audio context too
    player.dispose();
    globalThis.AudioContext = OriginalAudioContext;
    vi.restoreAllMocks();
  });

  it('does nothing before play()', () => {
    player.restart();
    expect(elements()).toHaveLength(0);
  });

  it('replaces the element with a new playing one', () => {
    player.play();
    const [old] = elements();
    expect(old.paused).toBe(false);

    player.restart();
    expect(elements()).toHaveLength(1);
    const [next] = elements();
    expect(next).not.toBe(old);
    expect(next.paused).toBe(false);
    expect(old.isConnected).toBe(false);
    expect(old.srcObject).toBe(null);
  });

  it('starts the new element on the next resume when it is rejected', () => {
    player.play();

    rejectPlay = true;
    player.restart();
    const [next] = elements();
    expect(next.paused).toBe(true);

    // e.g. a user gesture
    rejectPlay = false;
    player.resume();
    expect(next.paused).toBe(false);
  });

  it('keeps a hold across the restart', () => {
    player.play();
    player.hold();

    player.restart();
    const [next] = elements();
    expect(next.paused).toBe(true);
    player.resume();
    expect(next.paused).toBe(true);

    player.release();
    player.resume();
    expect(next.paused).toBe(false);
  });

  it('does nothing after dispose()', () => {
    player.play();
    player.dispose();
    player.restart();
    expect(elements()).toHaveLength(0);
  });
});
