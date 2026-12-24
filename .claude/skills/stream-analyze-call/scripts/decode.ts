/**
 * Decodes stream-video rtcstats trace files. Library for scan.ts, and a CLI:
 *
 *   node decode.ts summary  <file|dir>...   client details + tag counts per pcId
 *   node decode.ts timeline <file|dir>... [--grep RE] [--from HH:MM:SS] [--to HH:MM:SS]
 *                           [--no-media] [--all-tags]
 *       events interleaved with media rates. High-volume plumbing tags (ICE
 *       trickle, SDP offer/answer, SFU acks; see NOISE) are hidden unless
 *       --all-tags is passed or --grep selects them.
 *   node decode.ts jsonl    <file>          records with `getstats` replaced by the
 *                                           full reconstructed stats, for your own jq/scripts
 *
 * Import it for your own analysis (`import { load, pairs } from './decode.ts'`
 * in a scratch .ts file): `pairs()` yields consecutive decoded samples per pc.
 *
 * Record format and delta compression are defined in
 * packages/client/src/stats/rtc/{Tracer,StatsTracer,pc}.ts. Read them; this
 * file only undoes the compression. Raw records carry secrets (the auth JWT
 * in `joinRequest`, TURN credentials in `create`); every output here redacts them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';

export type TraceRecord = [string, string | null, any, number];
export type Stats = Record<string, Record<string, any>>;

/**
 * Parses a trace file line by line straight from the buffer, so files beyond
 * V8's max string length (long native sessions run to hundreds of MB) load.
 */
export const load = (file: string): TraceRecord[] => {
  const out: TraceRecord[] = [];
  const buf = fs.readFileSync(file);
  for (let start = 0; start < buf.length;) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    if (end > start) {
      try {
        const r = JSON.parse(buf.toString('utf8', start, end));
        if (Array.isArray(r) && r.length >= 4) out.push(r as TraceRecord);
      } catch {
        // blank or partial line from an interrupted upload
      }
    }
    start = end + 1;
  }
  return out;
};

/** Every trace file under the given files/folders (skips html listings). */
export const traceFiles = (roots: string[]): string[] => {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.statSync(p);
    if (st.isFile()) {
      if (!p.endsWith('.html')) out.push(p);
      return;
    }
    for (const n of fs.readdirSync(p)) walk(path.join(p, n));
  };
  roots.forEach(walk);
  return out.sort();
};

/** Storage path: app/<appId>/<cid>/<callSessionId>/<userId>/<userSessionId>/<file> */
export const sessionIds = (file: string) => {
  const p = path.normalize(file).split(path.sep);
  const [call, callSession, user, userSession] = p.slice(-5, -1);
  return { call, callSession, user, userSession };
};

export const isClientPc = (pc: string | null) =>
  !!pc && (pc.endsWith('-pub') || pc.endsWith('-sub'));

/**
 * Yields every `getstats` sample with the full stats rebuilt from the delta
 * chain (per pcId). A report with `timestamp: 0` takes the sample's
 * top-level timestamp; a report without `timestamp` kept its old one.
 */
export function* samples(recs: TraceRecord[], onlyClient = true) {
  const acc = new Map<string, Stats>();
  for (const [tag, pc, data, ts] of recs) {
    if (tag !== 'getstats' || !data || typeof data !== 'object') continue;
    if (onlyClient && !isClientPc(pc)) continue;
    const key = pc ?? 'null';
    const st = acc.get(key) ?? {};
    acc.set(key, st);
    for (const [id, report] of Object.entries<any>(data)) {
      if (id === 'timestamp' || !report || typeof report !== 'object') continue;
      const cur = (st[id] ??= {});
      Object.assign(cur, report);
      if (report.timestamp === 0) cur.timestamp = data.timestamp;
    }
    yield { pc: key, ts, stats: structuredClone(st) };
  }
}

/** Consecutive sample pairs per pcId. */
export function* pairs(recs: TraceRecord[]) {
  const prev = new Map<string, Stats>();
  for (const s of samples(recs)) {
    const p = prev.get(s.pc);
    prev.set(s.pc, s.stats);
    if (p) yield { pc: s.pc, ts: s.ts, prev: p, cur: s.stats };
  }
}

export const dtSec = (cur: any, prev: any) =>
  ((cur?.timestamp ?? 0) - (prev?.timestamp ?? 0)) / 1000;

/**
 * Every stats report that also exists in the previous sample of its pc:
 * `dt` is the seconds between them and `d('field')` the counter delta.
 */
export function* reports(recs: TraceRecord[]) {
  for (const { pc, ts, prev, cur } of pairs(recs)) {
    for (const [id, v] of Object.entries(cur)) {
      const pv = prev[id];
      if (!pv) continue;
      const d = (f: string): number => (v[f] ?? 0) - (pv[f] ?? 0);
      yield { pc, ts, id, v, pv, cur, prev, dt: dtSec(v, pv), d };
    }
  }
}

/** Remote audio samples per second, for turning sample counters into seconds. */
export const clockRate = (cur: Stats, v: any): number =>
  cur[v.codecId]?.clockRate ?? 48000;

const SDK_TYPE: Record<number, [string, string]> = {
  1: ['react', '@stream-io/video-react-sdk-'],
  6: ['react-native', '@stream-io/video-react-native-sdk-'],
  9: ['plain-js', '@stream-io/video-client-'],
};

const UNKNOWN_CLIENT = {
  sdk: '?',
  sdkType: 'non-js (native SDK or ingress: different trace tags)',
  sourceTag: '?',
  os: '',
  browser: '',
  device: '',
  webrtc: '',
};

/** SDK/platform details from the first joinRequest. Never returns the token. */
export const clientInfo = (recs: TraceRecord[]) => {
  const jr = recs.find((r) => r[0] === 'joinRequest');
  if (!jr) return recs.length ? { ...UNKNOWN_CLIENT } : undefined;
  const cd = jr[2]?.requestPayload?.joinRequest?.clientDetails ?? {};
  if (!cd.sdk) {
    // native SDKs and RTMP/WHIP ingress write their own trace formats
    return { ...UNKNOWN_CLIENT };
  }
  const v = `${cd.sdk.major}.${cd.sdk.minor}.${cd.sdk.patch}`;
  const [type, tag] = SDK_TYPE[cd.sdk.type] ?? [String(cd.sdk.type), '?'];
  return {
    sdk: v,
    sdkType: type,
    sourceTag: tag + v,
    os: `${cd.os?.name ?? ''} ${cd.os?.version ?? ''}`.trim(),
    browser: `${cd.browser?.name ?? ''} ${cd.browser?.version ?? ''}`.trim(),
    device: cd.device?.name ?? '',
    webrtc: cd.webrtcVersion ?? '',
  };
};

/** Shrinks heavy payloads and redacts secrets. */
export const condense = (tag: string, d: any): any => {
  if (tag === 'joinRequest') {
    const j = d?.requestPayload?.joinRequest ?? {};
    const rd = j.reconnectDetails;
    return {
      sessionId: j.sessionId,
      fastReconnect: j.fastReconnect,
      strategy: rd?.strategy,
      reason: rd?.reason,
    };
  }
  if (/^(set(Remote|Local)Description|SetPublisher|SendAnswer)$/.test(tag)) {
    const sdp: string = (Array.isArray(d) ? d[0] : d)?.sdp ?? '';
    return sdp
      .split('\r\n')
      .filter((l) => /^(m=|a=(inactive|recvonly|sendonly|sendrecv)$)/.test(l));
  }
  if (tag === 'navigator.mediaDevices.enumerateDevices' && Array.isArray(d)) {
    return d.map((x: any) => `${x.kind}:${x.label}`);
  }
  if (/^navigator\.mediaDevices\.get.*OnSuccess$/.test(tag)) {
    return (d?.tracks ?? []).map((t: any) => `${t.kind}:${t.label}`);
  }
  return redact(d);
};

const SECRET = /^(token|credential|password|apiKey|api_key)$/i;

/** Deep copy with secrets (JWTs, TURN credentials) replaced. */
export const redact = (d: any): any => {
  if (Array.isArray(d)) return d.map(redact);
  if (!d || typeof d !== 'object') return d;
  return Object.fromEntries(
    Object.entries(d).map(([k, v]) => [
      k,
      SECRET.test(k) ? '<redacted>' : redact(v),
    ]),
  );
};

/** First and last record timestamps (a loop: spreading millions of records overflows the stack). */
export const timeRange = (recs: TraceRecord[]): [number, number] => {
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const r of recs) {
    if (typeof r[3] !== 'number') continue;
    if (r[3] < t0) t0 = r[3];
    if (r[3] > t1) t1 = r[3];
  }
  return [t0, t1];
};

/**
 * Parses CLI args; on `--help`, no arguments or a bad option it prints the
 * script's header comment (its usage) instead of a stack trace.
 */
export const cli = <T extends NonNullable<ParseArgsConfig['options']>>(
  scriptFile: string,
  options: T,
) => {
  const usage = () => {
    const src = fs.readFileSync(scriptFile, 'utf8');
    const doc = src.match(/^\/\*\*([\s\S]*?)\*\//)?.[1] ?? '';
    console.error(doc.replace(/^ \* ?/gm, '').trim());
  };
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    usage();
    process.exit(0);
  }
  try {
    return parseArgs({ args: argv, allowPositionals: true, options });
  } catch (e) {
    usage();
    console.error(`\n${(e as Error).message}`);
    process.exit(2);
  }
};

export const hms = (ts: number) => new Date(ts).toISOString().slice(11, 19);
export const ymdhms = (ts: number) =>
  new Date(ts).toISOString().slice(0, 19).replace('T', ' ');
/** '2026-10-01 13:11:27' (UTC) -> epoch ms */
export const utc = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);

/** Tags `timeline` hides by default: frequent plumbing that buries the events. */
const NOISE = new Set([
  'getstats',
  'IceTrickle',
  'onicecandidate',
  'addIceCandidate',
  'addIceCandidateOnSuccess',
  'icegatheringstatechange',
  'createOffer',
  'createAnswer',
  'setLocalDescription',
  'setLocalDescriptionOnSuccess',
  'createOfferOnSuccess',
  'createAnswerOnSuccess',
  'setRemoteDescriptionOnSuccess',
  'negotiationneeded',
  'connectionQualityChanged',
  'SetPublisherResponse',
  'SendAnswerResponse',
  'IceTrickleResponse',
  'UpdateMuteStatesResponse',
  'UpdateSubscriptionsResponse',
  'sfu.remb_bitrate_change',
  'create',
  'sfu.track.mapping',
]);

/** One line per client-pc sample with the rates that matter for media. */
const mediaRows = (recs: TraceRecord[]) => {
  const bySample = new Map<string, [number, string, string[]]>();
  for (const { pc, ts, v, cur, prev, dt, d } of reports(recs)) {
    const kbps = (f: string) => ((d(f) * 8) / 1000 / dt).toFixed(0);
    const jit = `jit=${Math.round((v.jitter ?? 0) * 1000)}ms`;
    const trk = String(v.trackIdentifier ?? '').replace(/[{}]/g, '');
    let part: string | undefined;
    if (v.type === 'media-playout') {
      part = `playout+${d('totalSamplesDuration').toFixed(1)}s`;
    } else if (dt <= 0) {
      continue;
    } else if (v.type === 'outbound-rtp' && v.kind === 'audio') {
      const e =
        (cur[v.mediaSourceId]?.totalAudioEnergy ?? 0) -
        (prev[v.mediaSourceId]?.totalAudioEnergy ?? 0);
      part = `OUTa ${kbps('bytesSent')}k E+${e.toFixed(4)}`;
    } else if (v.type === 'outbound-rtp') {
      part = `OUTv ${kbps('bytesSent')}k ${v.frameWidth}x${v.frameHeight} ql=${v.qualityLimitationReason}`;
    } else if (v.type === 'inbound-rtp' && v.kind === 'audio') {
      const pulled =
        'totalSamplesReceived' in v
          ? `${(d('totalSamplesReceived') / clockRate(cur, v)).toFixed(1)}s`
          : 'n/a';
      part = `INa[${trk.slice(0, 6)}] ${kbps('bytesReceived')}k ${(d('packetsReceived') / dt).toFixed(0)}pk/s lost+${d('packetsLost')} ${jit} pulled+${pulled} conc+${d('concealedSamples')}`;
    } else if (v.type === 'inbound-rtp') {
      part = `INv[${trk.slice(0, 6)}] ${kbps('bytesReceived')}k ${v.frameWidth}x${v.frameHeight} fd+${d('framesDecoded')} lost+${d('packetsLost')} ${jit} frz+${d('freezeCount')}`;
    }
    if (!part) continue;
    const key = `${pc} ${ts}`;
    if (!bySample.has(key)) bySample.set(key, [ts, pc, []]);
    bySample.get(key)![2].push(part);
  }
  return [...bySample.values()].map(([ts, pc, parts]): [number, string] => [
    ts,
    `  [${pc}] ${parts.sort().join(' | ')}`,
  ]);
};

const main = () => {
  const { positionals, values } = cli(import.meta.filename, {
    grep: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    'no-media': { type: 'boolean' },
    'all-tags': { type: 'boolean' },
  });
  const [mode, ...paths] = positionals;
  const files = traceFiles(paths);
  if (mode === 'jsonl') {
    for (const f of files) {
      const recs = load(f);
      const full = samples(recs, false);
      for (const r of recs) {
        const isSample =
          r[0] === 'getstats' && r[2] && typeof r[2] === 'object';
        const data = isSample ? full.next().value?.stats : condense(r[0], r[2]);
        console.log(JSON.stringify([r[0], r[1], data, r[3]]));
      }
    }
    return;
  }
  const re = values.grep ? new RegExp(values.grep) : undefined;
  for (const f of files) {
    const recs = load(f);
    if (!recs.length) continue;
    const ids = sessionIds(f);
    console.log(
      `\n###### ${ids.call} ${ids.callSession} ${ids.user} ${ids.userSession}`,
    );
    const [t0, t1] = timeRange(recs);
    const span = `${ymdhms(t0)} +${Math.round((t1 - t0) / 1000)}s`;
    console.log('   ', span, JSON.stringify(clientInfo(recs) ?? {}));
    if (mode === 'summary') {
      const counts = new Map<string, Map<string, number>>();
      for (const [tag, pc] of recs) {
        const m = counts.get(String(pc)) ?? new Map();
        counts.set(String(pc), m.set(tag, (m.get(tag) ?? 0) + 1));
      }
      for (const [pc, m] of counts) {
        console.log(
          `  [${pc}] ${[...m]
            .map(([t, n]) => `${t}:${n}`)
            .sort()
            .join(', ')}`,
        );
      }
      continue;
    }
    const rows: [number, string][] = [];
    for (const [tag, pc, d, ts] of recs) {
      if (tag === 'getstats') continue;
      if (re ? !re.test(tag) : !values['all-tags'] && NOISE.has(tag)) continue;
      rows.push([
        ts,
        `${String(pc ?? '')
          .slice(0, 14)
          .padEnd(14)} ${tag} ${JSON.stringify(condense(tag, d))}`.slice(
          0,
          260,
        ),
      ]);
    }
    if (!values['no-media']) rows.push(...mediaRows(recs));
    rows.sort((a, b) => a[0] - b[0]);
    for (const [ts, s] of rows) {
      const t = hms(ts);
      if ((values.from && t < values.from) || (values.to && t > values.to))
        continue;
      console.log(t, s);
    }
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  main();
