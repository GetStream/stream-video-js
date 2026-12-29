import type { CallCreatedEvent, CallRingEvent } from '../gen/coordinator';
import { dateToNs } from '../helpers/time';

export const CallCreatedPayload: CallCreatedEvent = {
  type: 'call.created',
  created_at: dateToNs(new Date('2025-08-14T14:48:39.988853336Z')),
  call_cid: 'default:h6c44o00NeFTH6IvsGGgM',
  call: {
    type: 'default',
    id: 'h6c44o00NeFTH6IvsGGgM',
    cid: 'default:h6c44o00NeFTH6IvsGGgM',
    current_session_id: '',
    created_by: {
      id: 'oliver_1',
      name: 'Oliver',
      image: 'https://example.com/oliver.png',
      custom: {
        imageUrl: 'https://example.com/oliver.png',
      },
      language: '',
      role: 'user',
      teams: [],
      created_at: dateToNs(new Date('2024-01-10T14:46:46.567417Z')),
      updated_at: dateToNs(new Date('2025-08-14T14:48:32.808624Z')),
      // @ts-expect-error outdated types
      banned: false,
      online: false,
      last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
      blocked_user_ids: [],
    },
    custom: {},
    created_at: dateToNs(new Date('2025-08-14T14:48:39.958024Z')),
    updated_at: dateToNs(new Date('2025-08-14T14:48:39.958024Z')),
    recording: false,
    transcribing: false,
    captioning: false,
    ended_at: null,
    starts_at: null,
    backstage: false,
    settings: {
      audio: {
        access_request_enabled: true,
        opus_dtx_enabled: true,
        redundant_coding_enabled: true,
        mic_default_on: true,
        speaker_default_on: true,
        default_device: 'speaker',
        noise_cancellation: {
          mode: 'auto-on',
        },
      },
      backstage: {
        enabled: false,
      },
      broadcasting: {
        enabled: true,
        hls: {
          auto_on: false,
          enabled: true,
          quality_tracks: ['720p'],
        },
        rtmp: {
          enabled: true,
          quality: '720p',
        },
      },
      geofencing: {
        names: [],
      },
      recording: {
        audio_only: false,
        mode: 'available',
        quality: '1080p',
      },
      frame_recording: {
        mode: 'auto-on',
        quality: '720p',
        capture_interval_in_seconds: 3,
      },
      ring: {
        incoming_call_timeout_ms: 60000,
        auto_cancel_timeout_ms: 60000,
        missed_call_timeout_ms: 5000,
      },
      screensharing: {
        enabled: true,
        access_request_enabled: true,
        target_resolution: null,
      },
      transcription: {
        mode: 'auto-on',
        closed_caption_mode: 'auto-on',
        // languages: [],
        language: 'en',
      },
      video: {
        enabled: true,
        access_request_enabled: true,
        target_resolution: {
          width: 1280,
          height: 720,
          bitrate: 1500000,
        },
        camera_default_on: true,
        camera_facing: 'front',
      },
      thumbnails: {
        enabled: true,
      },
      limits: {
        max_participants: null,
        // @ts-expect-error outdated types
        max_participants_exclude_roles: [],
        max_duration_seconds: null,
      },
      session: {
        inactivity_timeout_seconds: 30,
      },
      ingress: {
        enabled: true,
        audio_encoding_options: {
          channels: 2,
          enable_dtx: false,
          bitrate: 128000,
        },
        video_encoding_options: {
          '1280x720x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 3000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 1000000,
                min_dimension: 600,
                max_dimension: 800,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 500000,
                min_dimension: 360,
                max_dimension: 640,
                frame_rate_limit: 30,
              },
            ],
          },
          '1920x1080x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 4000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 3000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 1000000,
                min_dimension: 600,
                max_dimension: 800,
                frame_rate_limit: 30,
              },
            ],
          },
          '2560x1440x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 6000000,
                min_dimension: 1440,
                max_dimension: 2560,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 4000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 2000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
            ],
          },
          '3840x2160x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 18000000,
                min_dimension: 2160,
                max_dimension: 3840,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 8000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 2000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
            ],
          },
        },
      },
    },
    blocked_user_ids: [],
    ingress: {
      rtmp: {
        address:
          'rtmps://ingress.stream-io-video.com:443/par8f5s3gn2j.default.h6c44o00NeFTH6IvsGGgM',
      },
    },
    session: null,
    egress: {
      broadcasting: false,
      hls: null,
      rtmps: [],
      frame_recording: null,
    },
    thumbnails: {
      image_url: 'https://example.com/thumbnail.jpg',
    },
    join_ahead_time_seconds: 0,
    channel_cid: null,
  },
  members: [
    {
      user: {
        id: 'marcelo',
        name: 'Marcelo',
        image: 'https://example.com/marcelo.png',
        custom: {
          imageUrl: 'https://example.com/marcelo.png',
        },
        language: '',
        role: 'user',
        teams: [],
        created_at: dateToNs(new Date('2024-01-10T13:26:19.889536Z')),
        updated_at: dateToNs(new Date('2025-08-07T07:35:43.81976Z')),
        // @ts-expect-error outdated types
        banned: false,
        online: false,
        last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
        blocked_user_ids: [],
      },
      user_id: 'marcelo',
      custom: {},
      created_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
      updated_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
    },
    {
      user: {
        id: 'oliver',
        name: 'Oliver',
        image: 'https://example.com/oliver.png',
        custom: {
          imageUrl: 'https://example.com/oliver.png',
        },
        language: '',
        role: 'user',
        teams: [],
        created_at: dateToNs(new Date('2024-01-10T14:46:46.567417Z')),
        updated_at: dateToNs(new Date('2025-08-14T14:48:32.808624Z')),
        // @ts-expect-error outdated types
        banned: false,
        online: false,
        last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
        blocked_user_ids: [],
      },
      user_id: 'oliver',
      custom: {},
      created_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
      updated_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
    },
  ],
  received_at: dateToNs(new Date('2025-08-14T14:48:39.973Z')),
};

export const CallRingPayload: CallRingEvent = {
  type: 'call.ring',
  created_at: dateToNs(new Date('2025-08-14T14:48:40.006646269Z')),
  call_cid: 'default:h6c44o00NeFTH6IvsGGgM',
  session_id: 'b8a44039-41f3-4570-a438-187d6df65671',
  call: {
    type: 'default',
    id: 'h6c44o00NeFTH6IvsGGgM',
    cid: 'default:h6c44o00NeFTH6IvsGGgM',
    current_session_id: 'b8a44039-41f3-4570-a438-187d6df65671',
    created_by: {
      id: 'oliver_1',
      name: 'Oliver',
      image: 'https://example.com/oliver.png',
      custom: {
        imageUrl: 'https://example.com/oliver.png',
      },
      language: '',
      role: 'user',
      teams: [],
      created_at: dateToNs(new Date('2024-01-10T14:46:46.567417Z')),
      updated_at: dateToNs(new Date('2025-08-14T14:48:32.808624Z')),
      // @ts-expect-error outdated types
      banned: false,
      online: false,
      last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
      blocked_user_ids: [],
    },
    custom: {},
    created_at: dateToNs(new Date('2025-08-14T14:48:39.958024Z')),
    updated_at: dateToNs(new Date('2025-08-14T14:48:39.958024Z')),
    recording: false,
    transcribing: false,
    captioning: false,
    ended_at: null,
    starts_at: null,
    backstage: false,
    settings: {
      audio: {
        access_request_enabled: true,
        opus_dtx_enabled: true,
        redundant_coding_enabled: true,
        mic_default_on: true,
        speaker_default_on: true,
        default_device: 'speaker',
        noise_cancellation: {
          mode: 'auto-on',
        },
      },
      backstage: {
        enabled: false,
      },
      broadcasting: {
        enabled: true,
        hls: {
          auto_on: false,
          enabled: true,
          quality_tracks: ['720p'],
        },
        rtmp: {
          enabled: true,
          quality: '720p',
        },
      },
      geofencing: {
        names: [],
      },
      recording: {
        audio_only: false,
        mode: 'available',
        quality: '1080p',
      },
      frame_recording: {
        mode: 'auto-on',
        quality: '720p',
        capture_interval_in_seconds: 3,
      },
      ring: {
        incoming_call_timeout_ms: 60000,
        auto_cancel_timeout_ms: 60000,
        missed_call_timeout_ms: 5000,
      },
      screensharing: {
        enabled: true,
        access_request_enabled: true,
        target_resolution: null,
      },
      transcription: {
        mode: 'auto-on',
        closed_caption_mode: 'auto-on',
        // @ts-expect-error outdated types
        languages: [],
        language: 'en',
      },
      video: {
        enabled: true,
        access_request_enabled: true,
        target_resolution: {
          width: 1280,
          height: 720,
          bitrate: 1500000,
        },
        camera_default_on: true,
        camera_facing: 'front',
      },
      thumbnails: {
        enabled: true,
      },
      limits: {
        max_participants: null,
        // @ts-expect-error outdated types
        max_participants_exclude_roles: [],
        max_duration_seconds: null,
      },
      session: {
        inactivity_timeout_seconds: 30,
      },
      ingress: {
        enabled: true,
        audio_encoding_options: {
          channels: 2,
          enable_dtx: false,
          bitrate: 128000,
        },
        video_encoding_options: {
          '1280x720x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 3000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 1000000,
                min_dimension: 600,
                max_dimension: 800,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 500000,
                min_dimension: 360,
                max_dimension: 640,
                frame_rate_limit: 30,
              },
            ],
          },
          '1920x1080x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 4000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 3000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 1000000,
                min_dimension: 600,
                max_dimension: 800,
                frame_rate_limit: 30,
              },
            ],
          },
          '2560x1440x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 6000000,
                min_dimension: 1440,
                max_dimension: 2560,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 4000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 2000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
            ],
          },
          '3840x2160x30': {
            layers: [
              {
                codec: 'h264',
                bitrate: 18000000,
                min_dimension: 2160,
                max_dimension: 3840,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 8000000,
                min_dimension: 1080,
                max_dimension: 1920,
                frame_rate_limit: 30,
              },
              {
                codec: 'h264',
                bitrate: 2000000,
                min_dimension: 720,
                max_dimension: 1280,
                frame_rate_limit: 30,
              },
            ],
          },
        },
      },
    },
    blocked_user_ids: [],
    ingress: {
      rtmp: {
        address:
          'rtmps://ingress.stream-io-video.com:443/par8f5s3gn2j.default.h6c44o00NeFTH6IvsGGgM',
      },
    },
    session: {
      id: 'b8a44039-41f3-4570-a438-187d6df65671',
      started_at: null,
      ended_at: null,
      participants: [],
      participants_count_by_role: {},
      anonymous_participant_count: 0,
      rejected_by: {},
      accepted_by: {},
      missed_by: {},
      live_started_at: null,
      live_ended_at: null,
      timer_ends_at: null,
    },
    egress: {
      broadcasting: false,
      hls: null,
      rtmps: [],
      frame_recording: null,
    },
    thumbnails: {
      image_url: 'https://example.com/thumbnail.jpg',
    },
    join_ahead_time_seconds: 0,
    channel_cid: null,
  },
  members: [
    {
      user: {
        id: 'marcelo',
        name: 'Marcelo',
        image: 'https://example.com/marcelo.png',
        custom: {
          imageUrl: 'https://example.com/marcelo.png',
        },
        language: '',
        role: 'user',
        teams: [],
        created_at: dateToNs(new Date('2024-01-10T13:26:19.889536Z')),
        updated_at: dateToNs(new Date('2025-08-07T07:35:43.81976Z')),
        // @ts-expect-error outdated types
        banned: false,
        online: false,
        last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
        blocked_user_ids: [],
      },
      user_id: 'marcelo',
      custom: {},
      created_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
      updated_at: dateToNs(new Date('2025-08-14T14:48:39.9691Z')),
    },
  ],
  user: {
    id: 'oliver',
    name: 'Oliver',
    image: 'https://example.com/oliver.png',
    custom: {
      imageUrl: 'https://example.com/oliver.png',
    },
    language: '',
    role: 'user',
    teams: [],
    created_at: dateToNs(new Date('2024-01-10T14:46:46.567417Z')),
    updated_at: dateToNs(new Date('2025-08-14T14:48:32.808624Z')),
    // @ts-expect-error outdated types
    banned: false,
    online: false,
    last_active: dateToNs(new Date('2025-08-01T00:00:00Z')),
    blocked_user_ids: [],
  },
  video: false,
  received_at: dateToNs(new Date('2025-08-14T14:48:39.990Z')),
};
