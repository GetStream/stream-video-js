import { expect } from '@playwright/test';
import type { StreamVideoParticipant } from '@stream-io/video-react-sdk';

import { testWithCallId as test } from './baseTests';
import { generateScriptTagContent } from './mocks';

// FIXME: figure out why SfuModels cannot be imported (3 = SCREEN_SHARE)
const SCREEN_SHARE = 3;

const presenter: Partial<StreamVideoParticipant> = {
  userId: 'jane',
  sessionId: 'jane_0',
  publishedTracks: [SCREEN_SHARE],
  isSpeaking: false,
  isDominantSpeaker: false,
  roles: ['sb_moderator'],
};

const speaker = (roles: string[]): Partial<StreamVideoParticipant> => ({
  userId: 'john',
  sessionId: 'john_1',
  publishedTracks: [],
  isSpeaking: false,
  isDominantSpeaker: true,
  roles,
});

const overlay = '.eca__dominant-speaker-screen-share__current-speaker';

test.describe('Single participant screen share overlay', () => {
  (
    [
      {
        title: 'shows the presenter by default',
        options: {},
        roles: ['sb_moderator'],
        expected: 'jane',
      },
      {
        title: 'shows the presenter when set to "presenter"',
        options: {
          'layout.single-participant.screenshare_overlay': 'presenter',
        },
        roles: ['sb_moderator'],
        expected: 'jane',
      },
      {
        title: 'shows the dominant speaker when set to "dominant-speaker"',
        options: {
          'layout.single-participant.screenshare_overlay': 'dominant-speaker',
        },
        roles: ['sb_moderator'],
        expected: 'john',
      },
      {
        title: 'skips a dominant speaker that the participant filter excludes',
        options: {
          'layout.single-participant.screenshare_overlay': 'dominant-speaker',
          'participant.filter': { roles: { $contains: 'sb_moderator' } },
        },
        roles: ['user'],
        expected: 'jane',
      },
    ] as const
  ).forEach((tc) => {
    test(tc.title, async ({ page, callId }) => {
      await page.addScriptTag({
        content: generateScriptTagContent({
          call_id: callId,
          layout: 'single-participant',
          options: tc.options,
          test_environment: {
            participants: [presenter, speaker([...tc.roles])],
          },
        }),
      });

      await expect(page.getByTestId('single-participant')).toBeVisible();
      await expect(page.locator(overlay)).toContainText(tc.expected);
    });
  });
});
