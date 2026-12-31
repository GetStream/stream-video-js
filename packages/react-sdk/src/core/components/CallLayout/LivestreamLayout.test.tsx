import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Call, StreamVideoParticipant } from '@stream-io/video-client';
import {
  CallingState,
  SfuModels,
  StreamVideoClient,
} from '@stream-io/video-client';
import {
  StreamCallProvider,
  StreamVideoProvider,
} from '@stream-io/video-react-bindings';
import type { LivestreamLayoutProps } from './LivestreamLayout';
import { LivestreamLayout } from './LivestreamLayout';

// renders only the overlay, the media elements need a DOM
vi.mock('../ParticipantView', async (importOriginal) => {
  const original = await importOriginal<typeof import('../ParticipantView')>();
  return {
    ...original,
    ParticipantView: (props: {
      participant: StreamVideoParticipant;
      trackType?: 'videoTrack' | 'screenShareTrack';
      ParticipantViewUI: ReactElement;
    }) => (
      <original.ParticipantViewContext.Provider
        value={{
          participant: props.participant,
          participantViewElement: null,
          videoElement: null,
          videoPlaceholderElement: null,
          trackType: props.trackType ?? 'videoTrack',
        }}
      >
        <div data-testid={props.trackType ?? 'videoTrack'}>
          {props.ParticipantViewUI}
        </div>
      </original.ParticipantViewContext.Provider>
    ),
  };
});

vi.mock('../Audio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../Audio')>()),
  ParticipantsAudio: () => null,
}));

describe('LivestreamLayout humanizeParticipantCount', () => {
  let client: StreamVideoClient;
  let call: Call;

  const setup = (publishedTracks: SfuModels.TrackType[] = []) => {
    call.state.setCallingState(CallingState.JOINED);
    call.state.setParticipantCount(1234);
    call.state.setParticipants([
      { sessionId: 'host', userId: 'host', publishedTracks, roles: [] },
    ] as unknown as StreamVideoParticipant[]);
  };

  const getViewerCounts = (props: LivestreamLayoutProps) => {
    const html = renderToStaticMarkup(
      <StreamVideoProvider client={client}>
        <StreamCallProvider call={call}>
          <LivestreamLayout {...props} />
        </StreamCallProvider>
      </StreamVideoProvider>,
    );
    return [
      ...html.matchAll(/viewers-count"><span[^>]*><\/span>([^<]*)<\/span>/g),
    ].map(([, count]) => count);
  };

  beforeEach(() => {
    client = new StreamVideoClient('test-key');
    call = client.call('livestream', 'test');
    // after creating the call, which takes a bare document for a browser
    vi.stubGlobal('document', { fullscreenElement: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('humanizes the participant count by default', () => {
    setup();
    expect(getViewerCounts({})).toEqual(['1.2k']);
  });

  it('shows the exact participant count when set to false', () => {
    setup();
    expect(getViewerCounts({ humanizeParticipantCount: false })).toEqual([
      '1234',
    ]);
  });

  it('configures the floating participant separately', () => {
    setup([SfuModels.TrackType.SCREEN_SHARE]);
    expect(
      getViewerCounts({
        floatingParticipantProps: {
          showParticipantCount: true,
          humanizeParticipantCount: false,
        },
      }),
    ).toEqual(['1.2k', '1234']);
    expect(
      getViewerCounts({
        humanizeParticipantCount: false,
        floatingParticipantProps: { showParticipantCount: true },
      }),
    ).toEqual(['1234', '1.2k']);
  });
});
