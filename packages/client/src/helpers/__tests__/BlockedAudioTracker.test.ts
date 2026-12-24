/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlockedAudioTracker } from '../BlockedAudioTracker';
import { getCurrentValue } from '../../store/rxUtils';
import type { Tracer } from '../../stats';

const createTracer = () =>
  ({
    trace: vi.fn(),
  }) as unknown as Tracer;

const createAudioElement = (withSrcObject = true) => {
  const el = document.createElement('audio');
  Object.defineProperty(el, 'srcObject', { writable: true });
  if (withSrcObject) {
    (el as HTMLAudioElement).srcObject = new MediaStream();
  }
  return el;
};

describe('BlockedAudioTracker', () => {
  let tracer: Tracer;
  let tracker: BlockedAudioTracker;

  beforeEach(() => {
    tracer = createTracer();
    tracker = new BlockedAudioTracker(tracer);
  });

  afterEach(() => {
    tracker.reset();
  });

  it('emits autoplayBlocked$ true after markBlocked(el, true)', () => {
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
    tracker.markBlocked(createAudioElement(), true);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(true);
  });

  it('emits autoplayBlocked$ false after the last element is unmarked', () => {
    const el1 = createAudioElement();
    const el2 = createAudioElement();
    tracker.markBlocked(el1, true);
    tracker.markBlocked(el2, true);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(true);

    tracker.markBlocked(el1, false);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(true);

    tracker.markBlocked(el2, false);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it('is idempotent: marking the same element twice keeps a single entry', () => {
    const el = createAudioElement();
    tracker.markBlocked(el, true);
    tracker.markBlocked(el, true);
    tracker.markBlocked(el, false);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it('emits blocked participant session ids', () => {
    const el1 = createAudioElement();
    const el2 = createAudioElement();

    tracker.markBlocked(el1, true, 'session-id-1');
    tracker.markBlocked(el2, true, 'session-id-2');

    expect(getCurrentValue(tracker.blockedSessionIds$)).toEqual([
      'session-id-1',
      'session-id-2',
    ]);

    tracker.markBlocked(el1, false);

    expect(getCurrentValue(tracker.blockedSessionIds$)).toEqual([
      'session-id-2',
    ]);
  });

  it(`doesn't emit when blocked participant session ids don't change`, () => {
    const el1 = createAudioElement();
    const el2 = createAudioElement();
    tracker.markBlocked(el1, true, 'session-id-1');

    const subscriber = vi.fn();
    const subscription = tracker.blockedSessionIds$.subscribe(subscriber);

    expect(subscriber).toHaveBeenCalledTimes(1);

    tracker.markBlocked(el1, true, 'session-id-1');
    expect(subscriber).toHaveBeenCalledTimes(1);

    tracker.markBlocked(el2, true, 'session-id-1');
    expect(subscriber).toHaveBeenCalledTimes(1);

    tracker.markBlocked(el1, false);
    expect(subscriber).toHaveBeenCalledTimes(1);

    tracker.markBlocked(el2, false);
    expect(subscriber).toHaveBeenCalledTimes(2);

    subscription.unsubscribe();
  });

  it('resumeAudio plays each element with srcObject and clears successful ones', async () => {
    const el1 = createAudioElement();
    const el2 = createAudioElement();
    const play1 = vi.spyOn(el1, 'play');
    const play2 = vi.spyOn(el2, 'play');

    tracker.markBlocked(el1, true, 'session-id-1');
    tracker.markBlocked(el2, true, 'session-id-2');

    await tracker.resumeAudio();

    expect(play1).toHaveBeenCalled();
    expect(play2).toHaveBeenCalled();
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it('resumeAudio keeps elements whose play() still rejects', async () => {
    const ok = createAudioElement();
    const stillBlocked = createAudioElement();
    vi.spyOn(stillBlocked, 'play').mockRejectedValueOnce(
      new DOMException('', 'NotAllowedError'),
    );

    tracker.markBlocked(ok, true, 'session-id-1');
    tracker.markBlocked(stillBlocked, true, 'session-id-2');

    await tracker.resumeAudio();

    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(true);

    // Resuming again with the now-cooperative element should clear the flag.
    await tracker.resumeAudio();

    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it('keeps paused audio blocked until a later gesture starts playback', async () => {
    const el = createAudioElement();
    vi.spyOn(el, 'play').mockResolvedValueOnce();
    tracker.markBlocked(el, true, 'remote');

    await tracker.resumeAudio();
    expect(el.paused).toBe(true);
    expect(getCurrentValue(tracker.blockedSessionIds$)).toEqual(['remote']);

    await tracker.resumeAudio();
    expect(el.paused).toBe(false);
    expect(getCurrentValue(tracker.blockedSessionIds$)).toEqual([]);
  });

  it('resumeAudio drops elements without srcObject without calling play()', async () => {
    const detached = createAudioElement(false);
    const play = vi.spyOn(detached, 'play').mockResolvedValue();

    tracker.markBlocked(detached, true, 'session-id');
    await tracker.resumeAudio();

    expect(play).not.toHaveBeenCalled();
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it('resumeAudio uses the resume callback instead of play() when given', async () => {
    const el = createAudioElement();
    const play = vi.spyOn(el, 'play').mockResolvedValue();
    const resume = vi.fn().mockRejectedValueOnce(new Error('still suspended'));
    tracker.markBlocked(el, true, 'session-id', resume);

    await tracker.resumeAudio();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(true);

    resume.mockResolvedValue(undefined);
    await tracker.resumeAudio();
    expect(resume).toHaveBeenCalledTimes(2);
    expect(play).not.toHaveBeenCalled();
    expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false);
  });

  it.each(['click', 'touchend', 'keydown'])(
    'resumes blocked audio on a %s anywhere on the page',
    async (type) => {
      const el = createAudioElement();
      const play = vi.spyOn(el, 'play');
      tracker.markBlocked(el, true, 'session-id');

      document.body.dispatchEvent(new Event(type, { bubbles: true }));

      expect(play).toHaveBeenCalledTimes(1);
      await vi.waitFor(() =>
        expect(getCurrentValue(tracker.autoplayBlocked$)).toBe(false),
      );
    },
  );

  it('stops listening for touchend once nothing is blocked', () => {
    const el = createAudioElement();
    const play = vi.spyOn(el, 'play').mockResolvedValue();
    tracker.markBlocked(el, true, 'session-id');
    tracker.markBlocked(el, false);
    document.body.dispatchEvent(new Event('touchend', { bubbles: true }));
    expect(play).not.toHaveBeenCalled();
  });

  it('stops listening for user gestures once nothing is blocked', () => {
    const el = createAudioElement();
    const play = vi.spyOn(el, 'play').mockResolvedValue();
    tracker.markBlocked(el, true, 'session-id');
    tracker.markBlocked(el, false);

    document.body.dispatchEvent(new Event('click', { bubbles: true }));

    expect(play).not.toHaveBeenCalled();
    expect(tracer.trace).not.toHaveBeenCalledWith('resumeAudio', null);
  });

  it('stops listening for user gestures after reset', () => {
    tracker.markBlocked(createAudioElement(), true, 'session-id');
    tracker.reset();

    document.body.dispatchEvent(new Event('click', { bubbles: true }));

    expect(tracer.trace).not.toHaveBeenCalledWith('resumeAudio', null);
  });

  it('traces resumeAudio', async () => {
    await tracker.resumeAudio();
    expect(tracer.trace).toHaveBeenCalledWith('resumeAudio', null);
  });
});
