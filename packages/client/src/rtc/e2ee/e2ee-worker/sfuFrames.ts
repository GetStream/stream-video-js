/**
 * Frames the SFU makes itself: Opus silence when a track is muted or closed,
 * and a blank key frame when a video track is closed. The SFU holds no keys, so
 * it cannot encrypt them. It ends each one with a marker it sent in the join
 * response, which is how the decoder tells them from media that should have
 * been encrypted.
 *
 * The list is fixed here and in SPEC section 7.1, never sent by the SFU: anyone
 * holding the marker could otherwise use it to get plaintext media past E2EE.
 */

/** Marker per receiver id. The worker dies with its manager, and so does this. */
const markers = new Map<number, Uint8Array>();

/** An absent or empty marker means that the SFU marks nothing. */
export const setSfuFrameMarker = (
  receiverId: number,
  marker: Uint8Array | undefined,
): void => {
  if (marker && marker.length > 0) markers.set(receiverId, marker);
  else markers.delete(receiverId);
};

export const getSfuFrameMarker = (
  receiverId: number | undefined,
): Uint8Array | undefined =>
  receiverId === undefined ? undefined : markers.get(receiverId);

/** The marker is opaque: its length is whatever the SFU sent. */
export const endsWithMarker = (
  frame: Uint8Array,
  marker: Uint8Array,
): boolean =>
  frame.length >= marker.length &&
  matchesAt(frame, frame.length - marker.length, marker);

/** 20 ms of Opus silence, 80 bytes: three bytes and zero padding. */
const OPUS_SILENCE = new Uint8Array(80);
OPUS_SILENCE.set([0xf8, 0xff, 0xfe]);

/** 8x8 key frame, without the RTP payload descriptor. */
const VP8_KEY_FRAME = new Uint8Array([
  0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x08, 0x00, 0x08, 0x00, 0x00, 0x47, 0x08,
  0x85, 0x85, 0x88, 0x85, 0x84, 0x88, 0x02, 0x02, 0x00, 0x0c, 0x0d, 0x60, 0x00,
  0xfe, 0xff, 0xab, 0x50, 0x80,
]);

/** 2x2 key frame: SPS, PPS, IDR, each without its start code. */
const H264_KEY_FRAME = [
  new Uint8Array([
    0x67, 0x42, 0xc0, 0x1f, 0x0f, 0xd9, 0x1f, 0x88, 0x88, 0x84, 0x00, 0x00,
    0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xc8, 0x3c, 0x60, 0xc9, 0x20,
  ]),
  new Uint8Array([0x68, 0x87, 0xcb, 0x83, 0xcb, 0x20]),
  new Uint8Array([0x65, 0x88, 0x84, 0x0a, 0xf2, 0x62, 0x80, 0x00, 0xa7, 0xbe]),
];

const matchesAt = (
  data: Uint8Array,
  offset: number,
  expected: Uint8Array,
): boolean => {
  if (offset + expected.length > data.length) return false;
  for (let i = 0; i < expected.length; ++i) {
    if (data[offset + i] !== expected[i]) return false;
  }
  return true;
};

const equals = (data: Uint8Array, expected: Uint8Array): boolean =>
  data.length === expected.length && matchesAt(data, 0, expected);

/** Length of the Annex-B start code at `offset`, or 0 if there is none. */
const startCodeLength = (data: Uint8Array, offset: number): number => {
  if (data[offset] !== 0 || data[offset + 1] !== 0) return 0;
  if (data[offset + 2] === 1) return 3;
  return data[offset + 2] === 0 && data[offset + 3] === 1 ? 4 : 0;
};

/**
 * Compared NAL unit by NAL unit, since a depacketizer may write 3- or 4-byte
 * start codes. Nothing else may precede, separate or follow the three units.
 */
const isH264KeyFrame = (data: Uint8Array): boolean => {
  let offset = 0;
  for (const nalu of H264_KEY_FRAME) {
    const startCode = startCodeLength(data, offset);
    if (!startCode || !matchesAt(data, offset + startCode, nalu)) return false;
    offset += startCode + nalu.length;
  }
  return offset === data.length;
};

/** Whether `payload`, with its marker already removed, is on the fixed list. */
export const isKnownSfuFrame = (payload: Uint8Array): boolean =>
  equals(payload, OPUS_SILENCE) ||
  equals(payload, VP8_KEY_FRAME) ||
  isH264KeyFrame(payload);
