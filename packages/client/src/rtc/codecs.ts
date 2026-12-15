import { removeCodecsExcept } from './helpers/sdp';

const genericSdpCache = new Map<string, Promise<string>>();
const DTLS_CERT_EXPIRY_MARGIN_MS = 60 * 60 * 1000;
let cachedDtlsCert: Promise<RTCCertificate | undefined> | undefined;

const generateCachedDtlsCertificate = (): Promise<
  RTCCertificate | undefined
> => {
  const promise = RTCPeerConnection.generateCertificate({
    name: 'ECDSA',
    namedCurve: 'P-256',
  } as EcKeyGenParams).catch(() => {
    if (cachedDtlsCert === promise) cachedDtlsCert = undefined;
    return undefined;
  });
  cachedDtlsCert = promise;
  return promise;
};

/**
 * Generates and caches an ECDSA P-256 DTLS certificate for reuse across
 * RTCPeerConnection instances, removing certificate keygen from the fast-join
 * critical path. Regenerates automatically if the cached cert is near expiry.
 */
export const getCachedDtlsCertificate = async (): Promise<
  RTCCertificate | undefined
> => {
  if (
    typeof RTCPeerConnection === 'undefined' ||
    typeof RTCPeerConnection.generateCertificate !== 'function'
  ) {
    return undefined;
  }
  if (!cachedDtlsCert) {
    return generateCachedDtlsCertificate();
  }
  const cert = await cachedDtlsCert;
  if (
    cert &&
    typeof cert.expires === 'number' &&
    cert.expires <= Date.now() + DTLS_CERT_EXPIRY_MARGIN_MS
  ) {
    return generateCachedDtlsCertificate();
  }
  return cert;
};

/**
 * Returns a generic SDP for the given direction.
 * We use this SDP to send it as part of our JoinRequest so that the SFU
 * can use it to determine the client's codec capabilities.
 *
 * @param direction the direction of the transceiver.
 * @param codecToKeep the codec mime type to keep (video/h264 or audio/opus).
 * @param fmtpProfileToKeep optional fmtp profile to keep.
 */
export const getGenericSdp = async (
  direction: RTCRtpTransceiverDirection,
  codecToKeep: string | undefined,
  fmtpProfileToKeep: string | undefined,
) => {
  const cacheKey = `${direction}|${codecToKeep ?? ''}|${fmtpProfileToKeep ?? ''}`;
  const cached = genericSdpCache.get(cacheKey);
  if (cached) return cached;

  const task = (async () => {
    const tempPc = new RTCPeerConnection();
    try {
      tempPc.addTransceiver('video', { direction });
      tempPc.addTransceiver('audio', { direction });

      const offer = await tempPc.createOffer();
      const { sdp: baseSdp = '' } = offer;
      return codecToKeep
        ? removeCodecsExcept(baseSdp, codecToKeep, fmtpProfileToKeep)
        : baseSdp;
    } finally {
      tempPc.getTransceivers().forEach((t) => {
        t.stop?.();
      });
      tempPc.close();
    }
  })();

  genericSdpCache.set(cacheKey, task);
  task.catch(() => {
    if (genericSdpCache.get(cacheKey) === task) {
      genericSdpCache.delete(cacheKey);
    }
  });
  return task;
};

const SFU_SUPPORTED_CODECS = new Set([
  'opus',
  'red',
  'vp8',
  'vp9',
  'h264',
  'av1',
]);

/**
 * Strips lines and unsupported codecs that the SFU's codec capability parser
 * ignores (extmaps, rtcp-fb, fingerprints, ICE credentials, ssrc/msid, rtx,
 * fec, telephony/legacy audio codecs) so the FastJoin request body fits in as
 * few TCP segments as possible on cold and lossy connections.
 */
export const compactCapabilitySdp = (sdp: string): string => {
  if (!sdp) return sdp;
  const lines = sdp.split(/\r?\n/);
  const out: string[] = [];
  let sectionStart = -1;

  const flushSection = (end: number) => {
    if (sectionStart < 0) return;
    const mLine = lines[sectionStart];
    const mParts = mLine.split(' ');
    if (mParts.length < 4) {
      out.push(mLine);
      return;
    }
    const keptPts = new Set<string>();
    const rtpmapByPt = new Map<string, string>();
    const fmtpByPt = new Map<string, string>();
    let cLine: string | undefined;

    for (let i = sectionStart + 1; i < end; i++) {
      const line = lines[i];
      if (!cLine && line.startsWith('c=')) {
        cLine = line;
      } else if (line.startsWith('a=rtpmap:')) {
        const rest = line.slice('a=rtpmap:'.length);
        const sp = rest.indexOf(' ');
        if (sp > 0) {
          const pt = rest.slice(0, sp);
          const slash = rest.indexOf('/', sp + 1);
          const codecName = (
            slash > sp ? rest.slice(sp + 1, slash) : rest.slice(sp + 1)
          ).toLowerCase();
          if (SFU_SUPPORTED_CODECS.has(codecName)) {
            keptPts.add(pt);
            rtpmapByPt.set(pt, line);
          }
        }
      } else if (line.startsWith('a=fmtp:')) {
        const rest = line.slice('a=fmtp:'.length);
        const sp = rest.indexOf(' ');
        if (sp > 0) {
          fmtpByPt.set(rest.slice(0, sp), line);
        }
      }
    }

    const filteredFormats = mParts.slice(3).filter((pt) => keptPts.has(pt));
    if (filteredFormats.length === 0) {
      // Fallback: preserve original m= section lines if nothing matched.
      for (let i = sectionStart; i < end; i++) {
        const line = lines[i];
        if (
          line.startsWith('m=') ||
          line.startsWith('c=') ||
          line.startsWith('a=rtpmap:') ||
          line.startsWith('a=fmtp:')
        ) {
          out.push(line);
        }
      }
      return;
    }

    out.push(
      `${mParts[0]} ${mParts[1]} ${mParts[2]} ${filteredFormats.join(' ')}`,
    );
    if (cLine) out.push(cLine);
    for (const pt of filteredFormats) {
      const rtpmap = rtpmapByPt.get(pt);
      if (rtpmap) out.push(rtpmap);
      const fmtp = fmtpByPt.get(pt);
      if (fmtp) out.push(fmtp);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('m=')) {
      flushSection(i);
      sectionStart = i;
    } else if (
      sectionStart < 0 &&
      (line.startsWith('v=') ||
        line.startsWith('o=') ||
        line.startsWith('s=') ||
        line.startsWith('t=') ||
        line.startsWith('c='))
    ) {
      out.push(line);
    }
  }
  flushSection(lines.length);

  return out.length ? `${out.join('\r\n')}\r\n` : sdp;
};

/**
 * Returns whether the codec is an SVC codec.
 *
 * @param codecOrMimeType the codec to check.
 */
export const isSvcCodec = (codecOrMimeType: string | undefined) => {
  if (!codecOrMimeType) return false;
  codecOrMimeType = codecOrMimeType.toLowerCase();
  return (
    codecOrMimeType === 'vp9' ||
    codecOrMimeType === 'av1' ||
    codecOrMimeType === 'video/vp9' ||
    codecOrMimeType === 'video/av1'
  );
};
