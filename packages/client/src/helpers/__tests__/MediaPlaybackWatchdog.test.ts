/**
 * @vitest-environment happy-dom
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { MediaPlaybackWatchdog } from '../MediaPlaybackWatchdog';
import type { Tracer } from '../../stats';

vi.mock(import('../browsers'), async (importOriginal) => ({
  ...(await importOriginal()),
  isWebKit: () => globalThis._isWebKit ?? true,
}));

const createTracer = () => ({ trace: vi.fn() }) as unknown as Tracer;

type FakeMediaState = {
  srcObject?: MediaStream | null;
  paused?: boolean;
  readyState?: number;
  ended?: boolean;
};

const createMediaElement = (
  kind: 'audio' | 'video',
  state: FakeMediaState = {},
) => {
  const el = document.createElement(kind) as HTMLMediaElement;
  Object.defineProperty(el, 'srcObject', {
    value: 'srcObject' in state ? state.srcObject : new MediaStream(),
    writable: true,
  });
  Object.defineProperty(el, 'paused', { writable: true, configurable: true });
  Object.defineProperty(el, 'readyState', {
    value: state.readyState ?? 4,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(el, 'ended', {
    value: state.ended ?? false,
    writable: true,
    configurable: true,
  });
  setPaused(el, state.paused ?? true);
  return el;
};

const setPaused = (el: HTMLMediaElement, paused: boolean) => {
  Object.defineProperty(el, 'paused', {
    value: paused,
    writable: true,
    configurable: true,
  });
};

type SetupOpts = {
  kind?: 'audio' | 'video';
  state?: FakeMediaState;
  isBlocked?: () => boolean;
  isInterrupted?: () => boolean;
  rearmDelay?: number;
  onGiveUp?: () => void;
  onPlayBlocked?: () => void;
};

describe('MediaPlaybackWatchdog', () => {
  let tracer: Tracer;
  let el: HTMLMediaElement;
  let play: MockInstance;
  let watchdog: MediaPlaybackWatchdog;

  const setup = (opts: SetupOpts = {}) => {
    watchdog?.dispose();
    const kind = opts.kind ?? 'audio';
    el = createMediaElement(kind, opts.state);
    play = vi.spyOn(el, 'play').mockResolvedValue();
    watchdog = new MediaPlaybackWatchdog({
      element: el,
      kind,
      tracer,
      isBlocked: opts.isBlocked,
      isInterrupted: opts.isInterrupted,
      rearmDelay: opts.rearmDelay,
      onGiveUp: opts.onGiveUp,
      onPlayBlocked: opts.onPlayBlocked,
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    tracer = createTracer();
    setup();
  });

  afterEach(() => {
    watchdog.dispose();
    vi.useRealTimers();
  });

  it('calls play() after a pause event', async () => {
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);

    expect(play).toHaveBeenCalledTimes(1);
  });

  it('retries with backoff up to the attempt cap then stops', async () => {
    setup({ kind: 'video' });
    play.mockRejectedValue(new Error('nope'));

    el.dispatchEvent(new Event('pause'));

    // Drain all scheduled retries. retryInterval caps at 5000ms per attempt;
    // 10 attempts is bounded by ~50s of fake time.
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(play).toHaveBeenCalledTimes(10);
  });

  it('continues recovering on subsequent pause events after a successful resume', async () => {
    play.mockRejectedValueOnce(new Error('fail-1'));

    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);

    // Drain the queued backoff retry, which now resolves.
    await vi.advanceTimersByTimeAsync(6000);
    expect(play).toHaveBeenCalledTimes(2);

    // Simulate the element actually starting to play, and staying up long
    // enough for the recovery to count as settled.
    setPaused(el, false);
    el.dispatchEvent(new Event('playing'));
    await vi.advanceTimersByTimeAsync(1000);

    // A subsequent pause should trigger a fresh, immediate recovery attempt.
    setPaused(el, true);
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(3);
  });

  it('backs off instead of retrying immediately when playback has not settled', async () => {
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);

    // resumed, but re-paused before the settle delay elapsed
    setPaused(el, false);
    el.dispatchEvent(new Event('playing'));
    expect(tracer.trace).not.toHaveBeenCalledWith(
      'mediaPlayback.recover.success',
      {
        kind: 'audio',
        attempts: 1,
      },
    );
    await vi.advanceTimersByTimeAsync(500);
    setPaused(el, true);
    el.dispatchEvent(new Event('pause'));

    // the next attempt is subject to backoff, not scheduled on the next tick
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(6000);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('keeps the settle window running through a routine suspend', async () => {
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);

    setPaused(el, false);
    el.dispatchEvent(new Event('playing'));
    await vi.advanceTimersByTimeAsync(500);
    el.dispatchEvent(new Event('suspend'));
    await vi.advanceTimersByTimeAsync(500);

    // settled, so the next pause recovers immediately instead of backing off
    setPaused(el, true);
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('stops fighting an element that re-pauses after every successful play', async () => {
    setup({ kind: 'video' });
    // Safari re-pauses the element right after play() resolves. This used to
    // reset the attempt counter, so the loop spun with a zero delay forever.
    play.mockImplementation(async () => {
      setPaused(el, false);
      el.dispatchEvent(new Event('playing'));
      setPaused(el, true);
      el.dispatchEvent(new Event('pause'));
    });

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(play).toHaveBeenCalledTimes(10);
    expect(tracer.trace).toHaveBeenCalledWith('mediaPlayback.recover.giveUp', {
      kind: 'video',
      attempts: 10,
    });

    // External playback can still emit `playing` after the watchdog gave up
    // (for example from a user gesture or another playback helper). If it
    // re-pauses before settling, it must not revive the watchdog or trace a
    // false recovery success.
    setPaused(el, false);
    el.dispatchEvent(new Event('playing'));
    setPaused(el, true);
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(tracer.trace).not.toHaveBeenCalledWith(
      'mediaPlayback.recover.success',
      {
        kind: 'video',
        attempts: 10,
      },
    );

    // and it stays stopped, without tracing the pause storm
    const traceMock = tracer.trace as unknown as MockInstance;
    const tracesBefore = traceMock.mock.calls.length;
    for (let i = 0; i < 100; i++) {
      el.dispatchEvent(new Event('pause'));
    }
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).toHaveBeenCalledTimes(10);
    expect(traceMock.mock.calls.length).toBe(tracesBefore);
  });

  it('revives once playback genuinely holds for the settle window', async () => {
    setup({ kind: 'video' });
    play.mockImplementation(async () => {
      setPaused(el, false);
      el.dispatchEvent(new Event('playing'));
      setPaused(el, true);
      el.dispatchEvent(new Event('pause'));
    });

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }
    expect(play).toHaveBeenCalledTimes(10); // gave up

    play.mockResolvedValue(undefined);
    setPaused(el, false);
    el.dispatchEvent(new Event('playing'));
    await vi.advanceTimersByTimeAsync(1500);

    expect(tracer.trace).toHaveBeenCalledWith('mediaPlayback.recover.success', {
      kind: 'video',
      attempts: 10,
    });

    // recovery is live again: the attempt counter was reset, so a fresh pause
    // gets an immediate attempt rather than being ignored
    setPaused(el, true);
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(11);
  });

  it('does not attempt recovery when srcObject is null', async () => {
    setup({ state: { srcObject: null } });

    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).not.toHaveBeenCalled();
  });

  it('does not attempt recovery when isBlocked returns true', async () => {
    setup({ isBlocked: () => true });

    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).not.toHaveBeenCalled();
  });

  it('does not attempt recovery when the element is already playing', async () => {
    setup({ state: { paused: false } });

    // a routine `suspend` while the element is actually playing should not
    // trigger a recovery attempt
    el.dispatchEvent(new Event('suspend'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).not.toHaveBeenCalled();
  });

  it('does not attempt recovery when readyState is too low', async () => {
    setup({ state: { readyState: 0 } });

    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).not.toHaveBeenCalled();
  });

  it('dispose removes listeners and prevents further recovery', async () => {
    watchdog.dispose();

    el.dispatchEvent(new Event('pause'));
    el.dispatchEvent(new Event('suspend'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).not.toHaveBeenCalled();
  });

  it('calls onGiveUp once when the attempts are exhausted', async () => {
    const onGiveUp = vi.fn();
    setup({ onGiveUp });
    play.mockRejectedValue(new Error('nope'));

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }
    el.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(6000);

    expect(play).toHaveBeenCalledTimes(10);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
  });

  it('does not call onGiveUp when playback recovers', async () => {
    const onGiveUp = vi.fn();
    setup({ onGiveUp });

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(play).toHaveBeenCalledTimes(1);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  describe('rearm', () => {
    it('restarts recovery with a fresh budget after giving up', async () => {
      play.mockRejectedValue(new Error('nope'));
      el.dispatchEvent(new Event('pause'));
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(6000);
      }
      expect(play).toHaveBeenCalledTimes(10);

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(11);

      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(6000);
      }
      expect(play).toHaveBeenCalledTimes(20);
    });

    it('tries an element that regular recovery skips as blocked', async () => {
      setup({ isBlocked: () => true });

      el.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(6000);
      expect(play).not.toHaveBeenCalled();

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('waits for the configured delay before playing', async () => {
      watchdog.dispose();
      el = createMediaElement('audio');
      play = vi.spyOn(el, 'play').mockResolvedValue();
      watchdog = new MediaPlaybackWatchdog({
        element: el,
        kind: 'audio',
        tracer,
        rearmDelay: 1000,
      });

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(999);
      expect(play).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('pauses for a restart without starting a recovery', async () => {
      setup({ state: { paused: false } });
      const pause = vi.spyOn(el, 'pause').mockImplementation(() => {});

      watchdog.pauseForRestart();
      el.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(6000);
      expect(pause).toHaveBeenCalledTimes(1);
      expect(play).not.toHaveBeenCalled();

      setPaused(el, true);
      watchdog.playNow();
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('tries an element that regular recovery skips as not ready', async () => {
      setup({ state: { readyState: 0 } });

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(0);

      expect(play).toHaveBeenCalledTimes(1);
    });

    it('replaces a pending backoff retry with an immediate attempt', async () => {
      play.mockRejectedValueOnce(new Error('fail-1'));
      el.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(1);

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(6000);
      expect(play).toHaveBeenCalledTimes(2);
    });

    it('does nothing when the element is playing', async () => {
      setup({ state: { paused: false } });

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(6000);

      expect(play).not.toHaveBeenCalled();
    });

    it('does nothing when the element has no source', async () => {
      setup({ state: { srcObject: null } });

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(6000);

      expect(play).not.toHaveBeenCalled();
    });

    it('does nothing when the element has ended', async () => {
      setup({ state: { ended: true } });

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(6000);

      expect(play).not.toHaveBeenCalled();
    });

    it('does nothing after dispose', async () => {
      watchdog.dispose();

      watchdog.rearm();
      await vi.advanceTimersByTimeAsync(6000);

      expect(play).not.toHaveBeenCalled();
    });
  });

  it('stops recovering audio rejected by the autoplay policy', async () => {
    watchdog.dispose();
    const onPlayBlocked = vi.fn();
    watchdog = new MediaPlaybackWatchdog({
      element: el,
      kind: 'audio',
      tracer,
      onPlayBlocked,
    });
    play.mockRejectedValue(new DOMException('', 'NotAllowedError'));

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(play).toHaveBeenCalledTimes(1);
    expect(onPlayBlocked).toHaveBeenCalledTimes(1);
  });

  it('keeps recovering video rejected by the autoplay policy', async () => {
    setup({ kind: 'video' });
    play.mockRejectedValue(new DOMException('', 'NotAllowedError'));

    el.dispatchEvent(new Event('pause'));
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(6000);
    }

    expect(play).toHaveBeenCalledTimes(10);
  });

  it('does not stack timers when pause fires multiple times before the first attempt', async () => {
    el.dispatchEvent(new Event('pause'));
    el.dispatchEvent(new Event('pause'));
    el.dispatchEvent(new Event('suspend'));

    await vi.advanceTimersByTimeAsync(0);

    expect(play).toHaveBeenCalledTimes(1);
  });

  describe('detach and reattach', () => {
    it('takes the source away and gives the same one back', async () => {
      setup({ state: { paused: false } });
      const source = el.srcObject;

      expect(watchdog.detach()).toBe(true);
      expect(el.srcObject).toBeNull();
      expect(watchdog.isPlaying()).toBe(false);
      expect(watchdog.detach()).toBe(false);

      watchdog.reattach();
      await vi.advanceTimersByTimeAsync(0);
      expect(el.srcObject).toBe(source);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('detaches a paused element too', () => {
      setup({ state: { paused: true } });
      expect(watchdog.detach()).toBe(true);
      expect(el.srcObject).toBeNull();
    });

    it('cancels a scheduled recovery', async () => {
      el.dispatchEvent(new Event('pause'));
      watchdog.detach();
      await vi.advanceTimersByTimeAsync(10000);
      expect(play).not.toHaveBeenCalled();
    });

    it('does nothing without a source', () => {
      setup({ state: { srcObject: null } });
      expect(watchdog.detach()).toBe(false);
      watchdog.reattach();
      expect(el.srcObject).toBeNull();
    });

    it('keeps a source assigned while detached', async () => {
      watchdog.detach();
      const replacement = new MediaStream();
      el.srcObject = replacement;
      watchdog.reattach();
      await vi.advanceTimersByTimeAsync(0);
      expect(el.srcObject).toBe(replacement);
      expect(play).not.toHaveBeenCalled();
    });

    it('does not reattach after dispose', async () => {
      watchdog.detach();
      watchdog.dispose();
      watchdog.reattach();
      await vi.advanceTimersByTimeAsync(0);
      expect(el.srcObject).toBeNull();
      expect(play).not.toHaveBeenCalled();
    });
  });

  describe('reload', () => {
    it('re-assigns the source of a playing element and plays it', async () => {
      watchdog.dispose();
      const source = new MediaStream();
      const assigned: (MediaProvider | null)[] = [];
      let current: MediaProvider | null = source;
      el = document.createElement('audio');
      Object.defineProperty(el, 'srcObject', {
        get: () => current,
        set: (value) => {
          current = value;
          assigned.push(value);
        },
      });
      Object.defineProperty(el, 'paused', { value: false });
      Object.defineProperty(el, 'readyState', { value: 4 });
      play = vi.spyOn(el, 'play').mockResolvedValue();
      watchdog = new MediaPlaybackWatchdog({
        element: el,
        kind: 'audio',
        tracer,
      });

      expect(watchdog.reload()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);

      expect(assigned).toEqual([null, source]);
      expect(el.srcObject).toBe(source);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('leaves a paused element to the regular recovery', () => {
      setup({ state: { paused: true } });
      expect(watchdog.reload()).toBe(false);
      expect(play).not.toHaveBeenCalled();
    });

    it('does nothing without a source or after dispose', () => {
      setup({ state: { paused: false, srcObject: null } });
      expect(watchdog.reload()).toBe(false);

      setup({ state: { paused: false } });
      watchdog.dispose();
      expect(watchdog.reload()).toBe(false);
      expect(play).not.toHaveBeenCalled();
    });

    /** reports a stall every 4 s, like the detector, for `seconds` */
    const reportStalls = async (seconds: number) => {
      const results: boolean[] = [];
      for (let t = 0; t < seconds; t += 4) {
        results.push(watchdog.reload());
        await vi.advanceTimersByTimeAsync(4000);
      }
      return results;
    };

    it('backs off between reloads of a stall that persists', async () => {
      setup({ state: { paused: false } });
      const results = await reportStalls(24);
      // reloads at 0 s, 8 s (after 5 s) and 20 s (after 10 s)
      expect(results).toEqual([true, false, true, false, false, true]);
      expect(play).toHaveBeenCalledTimes(3);
    });

    it('gives up after three reloads of one stall', async () => {
      setup({ state: { paused: false } });
      await reportStalls(120);
      expect(play).toHaveBeenCalledTimes(3);
    });

    it('starts a fresh budget for a stall after a quiet period', async () => {
      setup({ state: { paused: false } });
      await reportStalls(60);
      expect(play).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(31_000);
      expect(watchdog.reload()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(4);
    });

    it('does not reload before the page had a user gesture', () => {
      setup({ state: { paused: false } });
      Object.defineProperty(navigator, 'userActivation', {
        value: { hasBeenActive: false },
        configurable: true,
      });
      try {
        expect(watchdog.reload()).toBe(false);
        expect(play).not.toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(navigator, 'userActivation');
      }
    });
  });

  describe('canplay while paused', () => {
    it('attempts play() after a short grace period and recovers when playback starts', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });
      play.mockImplementation(async () => {
        setPaused(el, false);
        el.dispatchEvent(new Event('playing'));
      });

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(499);
      expect(play).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(play).toHaveBeenCalledTimes(1);
      expect(onPlayBlocked).not.toHaveBeenCalled();
      expect(tracer.trace).toHaveBeenCalledWith('mediaPlayback.paused', {
        kind: 'audio',
        reason: 'canplay',
      });
    });

    it('keeps the canplay check when playing fires while audio is still paused', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(200);
      el.dispatchEvent(new Event('playing'));
      await vi.advanceTimersByTimeAsync(300);

      expect(play).toHaveBeenCalledOnce();
      expect(onPlayBlocked).toHaveBeenCalledOnce();
    });

    it('cancels the check if playing fires during the grace period', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(200);
      setPaused(el, false);
      el.dispatchEvent(new Event('playing'));
      await vi.advanceTimersByTimeAsync(1000);

      expect(play).not.toHaveBeenCalled();
      expect(onPlayBlocked).not.toHaveBeenCalled();
    });

    it('marks the element blocked if play() resolves while the element stays paused', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(500);

      expect(play).toHaveBeenCalledTimes(1);
      expect(onPlayBlocked).toHaveBeenCalledTimes(1);
      expect(tracer.trace).toHaveBeenCalledWith(
        'mediaPlayback.recover.blocked',
        { kind: 'audio' },
      );
    });

    it('marks the element blocked if play() rejects or hangs past the timeout', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });
      play.mockImplementation(() => new Promise(() => {}));

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(500);
      expect(play).toHaveBeenCalledTimes(1);
      expect(onPlayBlocked).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2000);
      expect(onPlayBlocked).toHaveBeenCalledTimes(1);
    });

    it('ignores canplay outside WebKit', async () => {
      globalThis._isWebKit = false;
      try {
        const onPlayBlocked = vi.fn();
        setup({ onPlayBlocked });
        play.mockImplementation(() => new Promise(() => {}));

        el.dispatchEvent(new Event('canplay'));
        await vi.advanceTimersByTimeAsync(3000);

        expect(play).not.toHaveBeenCalled();
        expect(onPlayBlocked).not.toHaveBeenCalled();
      } finally {
        globalThis._isWebKit = undefined;
      }
    });

    it('ignores canplay for video, playing, blocked, or interrupted elements', async () => {
      const onPlayBlocked = vi.fn();
      setup({ kind: 'video', onPlayBlocked });
      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(play).not.toHaveBeenCalled();

      setup({ state: { paused: false }, onPlayBlocked });
      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(play).not.toHaveBeenCalled();

      setup({ isBlocked: () => true, onPlayBlocked });
      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(play).not.toHaveBeenCalled();

      setup({ isInterrupted: () => true, onPlayBlocked });
      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(play).not.toHaveBeenCalled();
      expect(onPlayBlocked).not.toHaveBeenCalled();
    });

    it('ignores a timeout after a gesture has started playback', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });
      play.mockImplementationOnce(() => new Promise(() => {}));
      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(500);

      play.mockImplementationOnce(async () => {
        setPaused(el, false);
        el.dispatchEvent(new Event('playing'));
      });
      watchdog.playOnGesture();
      await vi.advanceTimersByTimeAsync(2000);
      expect(play).toHaveBeenCalledTimes(2);
      expect(onPlayBlocked).not.toHaveBeenCalled();
    });

    it('checks playback when a gesture takes over the grace timer', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });
      el.dispatchEvent(new Event('canplay'));
      watchdog.playOnGesture();

      await vi.advanceTimersByTimeAsync(1000);
      expect(play).toHaveBeenCalledTimes(1);
      expect(onPlayBlocked).toHaveBeenCalledOnce();
    });

    it.each([true, false])(
      'checks playback on a foreground retry (canplay first: %s)',
      async (canPlayFirst) => {
        const onPlayBlocked = vi.fn();
        setup({ onPlayBlocked, rearmDelay: 1000 });
        if (canPlayFirst) el.dispatchEvent(new Event('canplay'));
        watchdog.rearm();
        if (!canPlayFirst) el.dispatchEvent(new Event('canplay'));

        await vi.advanceTimersByTimeAsync(1000);
        expect(play).toHaveBeenCalledTimes(1);
        expect(onPlayBlocked).toHaveBeenCalledOnce();
      },
    );

    it('lets a user gesture play immediately during the grace period without double-playing', async () => {
      const onPlayBlocked = vi.fn();
      setup({ onPlayBlocked });
      play.mockImplementation(async () => {
        setPaused(el, false);
        el.dispatchEvent(new Event('playing'));
      });

      el.dispatchEvent(new Event('canplay'));
      await vi.advanceTimersByTimeAsync(100);
      watchdog.playOnGesture();
      await vi.advanceTimersByTimeAsync(1000);

      expect(play).toHaveBeenCalledTimes(1);
      expect(onPlayBlocked).not.toHaveBeenCalled();
    });
  });
});
