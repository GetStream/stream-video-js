import { useEffect } from 'react';
import {
  CallTypes,
  combineComparators,
  DefaultParticipantViewUI,
  defaultSortPreset,
  dominantSpeaker,
  hasScreenShare,
  ParticipantsAudio,
  ParticipantView,
  pinned,
  publishingAudio,
  publishingVideo,
  reactionType,
  speaking,
  useCall,
  useCallStateHooks,
} from '@stream-io/video-react-sdk';

import { useSpotlightParticipant } from './useSpotlightParticipant';
import { EgressReadinessProbe } from '../EgressReadyParticipantViewUI';
import { useConfigurationContext } from '../../../ConfigurationContext';

import './DominantSpeakerScreenShare.scss';

// the single-participant layout's order (see DominantSpeaker.tsx),
// without its leading `screenSharing` rule; keep the two in sync
const speakerSortPreset = combineComparators(
  pinned,
  dominantSpeaker,
  speaking,
  reactionType('raised-hand'),
  publishingVideo,
  publishingAudio,
);

export const DominantSpeakerScreenShare = () => {
  const call = useCall();
  const { useRemoteParticipants } = useCallStateHooks();
  const participants = useRemoteParticipants();

  const screensharingParticipant = participants.find((p) => hasScreenShare(p))!;

  const {
    options: {
      'layout.single-participant.presenter_visible': presenterVisible = true,
      'layout.single-participant.screenshare_overlay':
        screenshareOverlay = 'presenter',
      'layout.forceMirrorParticipants': forceMirrorParticipants,
    },
  } = useConfigurationContext();

  const showSpeaker = screenshareOverlay === 'dominant-speaker';
  useEffect(() => {
    if (!call || !showSpeaker) return;
    call.setSortParticipantsBy(speakerSortPreset);
    return () => {
      const callConfig = CallTypes.get(call.type);
      const preset = callConfig.options.sortParticipantsBy || defaultSortPreset;
      call.setSortParticipantsBy(preset);
    };
  }, [call, showSpeaker]);

  const speaker = useSpotlightParticipant();
  const overlayParticipant =
    (showSpeaker ? speaker : undefined) ?? screensharingParticipant;

  return (
    <div
      className="eca__dominant-speaker-screen-share__container"
      data-testid="single-participant"
    >
      <ParticipantsAudio participants={participants} />
      <ParticipantView
        participant={screensharingParticipant}
        trackType="screenShareTrack"
        muteAudio // audio is handled by <ParticipantsAudio />
        ParticipantViewUI={<EgressReadinessProbe />}
      />
      {presenterVisible && (
        <div className="eca__dominant-speaker-screen-share__current-speaker">
          <ParticipantView
            participant={overlayParticipant}
            mirror={forceMirrorParticipants}
            muteAudio // audio is handled by <ParticipantsAudio />
            ParticipantViewUI={
              <DefaultParticipantViewUI
                indicatorsVisible={false}
                showMenuButton={false}
              />
            }
          />
        </div>
      )}
    </div>
  );
};
