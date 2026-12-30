import { describe, expect, it } from 'vitest';
import { isBackstageClosed } from '../lib/backstage';

const now = Date.parse('2026-12-30T12:00:00Z');
const viewer = {
  backstageEnabled: true,
  isLive: false,
  canJoinBackstage: false,
};

describe('isBackstageClosed', () => {
  it('keeps viewers out until the livestream starts', () => {
    expect(isBackstageClosed(viewer, now)).toBe(true);
    expect(isBackstageClosed({ ...viewer, isLive: true }, now)).toBe(false);
  });

  it('lets in users who can join the backstage', () => {
    expect(isBackstageClosed({ ...viewer, canJoinBackstage: true }, now)).toBe(
      false,
    );
  });

  it.each([false, undefined])(
    'does not apply when backstage is %s',
    (backstageEnabled) => {
      expect(isBackstageClosed({ ...viewer, backstageEnabled }, now)).toBe(
        false,
      );
    },
  );

  it('opens ahead of the start time when the call allows it', () => {
    const scheduled = {
      ...viewer,
      startsAt: new Date(now + 60_000),
      joinAheadTimeSeconds: 30,
    };
    expect(isBackstageClosed(scheduled, now)).toBe(true);
    expect(isBackstageClosed(scheduled, now + 30_000)).toBe(false);
  });
});
