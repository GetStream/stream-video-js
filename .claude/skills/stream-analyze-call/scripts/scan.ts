/**
 * One summary row per session, for sweeping many sessions and grouping by
 * SDK / platform to spot where a problem concentrates.
 *
 *   node scan.ts <file|dir>... [-o rows.jsonl] [--table] [--by sdk,platform]
 *   node scan.ts --load rows.jsonl --table --by platform   (or os, browser, sdk, user...)
 *   node scan.ts <file|dir>... --at '2026-10-01 13:11:27' [--window 60]
 *       every session active within ±window s of the moment (UTC): fps,
 *       audio pulled %, loss, freezes, joins, signal losses, leaves
 *
 * Counters are deliberately generic (state changes, reconnects, per-direction
 * media flow). `audioNotPulled` is the one derived measure: seconds where
 * remote audio packets flowed (>= 10 pk/s, i.e. not DTX) but less than 30 %
 * of that time was pulled for playout (Δ totalSamplesReceived). It skips
 * intervals with a hidden page, lost SFU signaling, a pc not `connected`, or
 * a sample gap > 3x the median, and reports those as `audioNotPulledExcl`.
 * `pausesStuck` counts audio pauses after which the next remote audio that
 * flowed was not pulled for playout (the recovery didn't bring sound back).
 * `micSilent` is null when the browser reports no `totalAudioEnergy`
 * (Firefox); low outbound kbps alone is Opus DTX, i.e. nobody talking.
 * `micNoSamples` is seconds where the published mic's `media-source` (the
 * audio mid `SetPublisher` maps to track type 1, so not screen share audio)
 * `totalSamplesDuration` didn't advance: no audio captured at all, not even
 * silence (a dead capture, e.g. iOS Safari 27 after its audio session is
 * deactivated). Packets may keep flowing meanwhile. It skips intervals with
 * the mic muted (`UpdateMuteStates`), a track change, or the exclusions
 * above, and is null when the browser reports no `totalSamplesDuration`.
 * Treat every counter as a lead to verify in the timeline, not a verdict.
 *
 * Also per session: SFU edge(s), the last leave reason (ignoring buffered
 * pre-join leaves; null when the trace ends without one, e.g. a closed tab or
 * a lost final flush), inbound loss %, max jitter and median RTT.
 *
 * Without -o or --table it prints one compact line per session, by start time.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  cli,
  clientInfo,
  clockRate,
  isClientPc,
  load,
  reports,
  sessionIds,
  timeRange,
  traceFiles,
  utc,
  ymdhms,
  type TraceRecord,
} from './decode.ts';

type Span = [number, number];

const spans = (
  recs: TraceRecord[],
  start: (r: TraceRecord) => boolean,
  stop: (r: TraceRecord) => boolean,
  end: number,
): Span[] => {
  const out: Span[] = [];
  let since: number | undefined;
  for (const r of recs) {
    if (since === undefined && start(r)) since = r[3];
    else if (since !== undefined && stop(r)) {
      out.push([since, r[3]]);
      since = undefined;
    }
  }
  if (since !== undefined) out.push([since, end]);
  return out;
};

const overlaps = (a: number, b: number, s: Span[]) =>
  s.some(([x, y]) => x < b && a < y);
const count = (recs: TraceRecord[], pred: (r: TraceRecord) => boolean) =>
  recs.filter(pred).length;

/**
 * `call.leaveReason` records that end the session. A leave() on a Call that
 * hadn't joined yet is buffered and shows up before the next joinRequest, so
 * leaves before the first join, or right before a rejoin, are dropped.
 */
const realLeaves = (recs: TraceRecord[]) => {
  const joins = recs.filter((r) => r[0] === 'joinRequest').map((r) => r[3]);
  return recs.filter(
    (r) =>
      r[0] === 'call.leaveReason' &&
      joins.length > 0 &&
      r[3] >= joins[0] &&
      !joins.some((j) => j >= r[3] && j - r[3] <= 3000),
  );
};

/** SFU edges from the joinRequest pcIds (`<n>-<edge>`). */
const sfus = (joins: TraceRecord[]) => [
  ...new Set(joins.map((r) => String(r[1]).replace(/^\d+-/, ''))),
];

/** "Android 17.0.0" -> "Android 17", "Google Chrome 157.0.8103.50" -> "Google Chrome 157" */
const major = (s: string) => s.replace(/(\d+)(\.[\d.]+)?$/, '$1');

export const scan = (file: string) => {
  const recs = load(file);
  const info = clientInfo(recs);
  if (!info) return undefined;
  const [start, end] = timeRange(recs);

  const vis = (s: string) => (r: TraceRecord) =>
    r[0] === 'page.visibility' && r[2]?.state === s;
  const hidden = spans(recs, vis('hidden'), vis('visible'), end);
  const isMicMute = (muted: boolean) => (r: TraceRecord) =>
    r[0] === 'UpdateMuteStates' &&
    r[2]?.muteStates?.some(
      (m: { trackType?: number; muted?: boolean }) =>
        m.trackType === 1 && m.muted === muted,
    );
  const micMuted = spans(recs, isMicMute(true), isMicMute(false), end);
  // `<pc generation>:<mid>` of the mic's transceivers; screen share audio has
  // its own media-source, silent whenever the shared tab or screen is
  const micMids = new Set(
    recs
      .filter((r) => r[0] === 'SetPublisher')
      .flatMap((r) =>
        (r[2]?.tracks ?? [])
          .filter((x: { trackType?: number }) => x.trackType === 1)
          .map((x: { mid?: string }) => `${parseInt(String(r[1]))}:${x.mid}`),
      ),
  );
  const sigLost = spans(
    recs,
    (r) => /^signal\.(ws\.close|close|timeout)$/.test(r[0]),
    (r) => r[0] === 'signal.ws.open',
    end,
  );

  // per client pc: spans outside `connected`, failures, longest `connecting`
  const notConnected = new Map<string, Span[]>();
  const state = new Map<string, [string, number]>();
  let pcFailed = 0;
  let stuckConnecting = 0;
  const close = (pc: string, until: number) => {
    const [s, since] = state.get(pc)!;
    if (s === 'connected') return;
    notConnected.set(pc, [...(notConnected.get(pc) ?? []), [since, until]]);
    if (s === 'connecting')
      stuckConnecting = Math.max(stuckConnecting, until - since);
  };
  for (const [tag, pc, d, t] of recs) {
    if (tag !== 'connectionstatechange' || !isClientPc(pc)) continue;
    if (state.has(pc!)) close(pc!, t);
    if (d === 'failed') pcFailed++;
    state.set(pc!, [d, t]);
  }
  for (const pc of state.keys()) close(pc, end);

  const intervals = new Map<string, number[]>();
  for (const { pc, v, dt } of reports(recs)) {
    if (v.type === 'peer-connection' && dt > 0)
      intervals.set(pc, [...(intervals.get(pc) ?? []), dt]);
  }
  const median = new Map(
    [...intervals].map(([pc, v]) => [
      pc,
      v.sort((x, y) => x - y)[v.length >> 1],
    ]),
  );

  let rxAudio = 0,
    notPulled = 0,
    excl = 0,
    micSending = 0,
    micSilent = 0,
    micNoSamples = 0,
    videoFreezes = 0;
  let micSamplesKnown = false;
  const micDead: [number, number][] = [];
  let noSampleCounter = false;
  const rx = { audio: { got: 0, lost: 0 }, video: { got: 0, lost: 0 } };
  let jitterMax = 0;
  const rtts: number[] = [];
  let micEnergyKnown = false;
  const flows: { t0: number; t1: number; pulled: boolean }[] = [];
  const episodes: [number, number, string][] = [];
  const open = new Map<string, [number, number, string]>();
  for (const { pc, ts, id, v, cur, prev, dt, d } of reports(recs)) {
    if (
      v.type === 'candidate-pair' &&
      v.nominated &&
      v.state === 'succeeded' &&
      typeof v.currentRoundTripTime === 'number'
    ) {
      rtts.push(v.currentRoundTripTime * 1000);
    }
    if (
      v.type === 'inbound-rtp' &&
      (v.kind === 'audio' || v.kind === 'video')
    ) {
      rx[v.kind as 'audio' | 'video'].got += Math.max(0, d('packetsReceived'));
      rx[v.kind as 'audio' | 'video'].lost += Math.max(0, d('packetsLost'));
      jitterMax = Math.max(jitterMax, (v.jitter ?? 0) * 1000);
    }
    if (dt <= 0 || (v.type !== 'inbound-rtp' && v.type !== 'outbound-rtp'))
      continue;
    const t1 = v.timestamp ?? ts;
    const t0 = t1 - dt * 1000;
    if (v.type === 'outbound-rtp') {
      if (v.kind !== 'audio') continue;
      const src = cur[v.mediaSourceId];
      const was = prev[v.mediaSourceId];
      if (
        micMids.has(`${parseInt(pc)}:${v.mid}`) &&
        typeof src?.totalSamplesDuration === 'number' &&
        typeof was?.totalSamplesDuration === 'number' &&
        src.trackIdentifier === was.trackIdentifier &&
        dt <= 3 * (median.get(pc) ?? dt) &&
        ![micMuted, hidden, sigLost, notConnected.get(pc) ?? []].some((x) =>
          overlaps(t0, t1, x),
        )
      ) {
        micSamplesKnown = true;
        if (src.totalSamplesDuration - was.totalSamplesDuration < 0.1 * dt) {
          micNoSamples += dt;
          const last = micDead.at(-1);
          if (last && last[1] >= t0 - 1000) last[1] = t1;
          else micDead.push([t0, t1]);
        }
      }
      if (d('packetsSent') <= 0) continue;
      micSending += dt;
      if (src && 'totalAudioEnergy' in src) {
        micEnergyKnown = true;
        const e =
          src.totalAudioEnergy - (prev[v.mediaSourceId]?.totalAudioEnergy ?? 0);
        if (e < 1e-4 * dt) micSilent += dt;
      }
      continue;
    }
    if (v.kind === 'video') {
      videoFreezes += Math.max(0, d('freezeCount'));
      continue;
    }
    if (d('packetsReceived') < 10 * dt) {
      open.delete(id);
      continue;
    }
    rxAudio += dt;
    if (!('totalSamplesReceived' in v)) {
      noSampleCounter = true;
      continue;
    }
    const pulled = d('totalSamplesReceived') / clockRate(cur, v) >= 0.3 * dt;
    flows.push({ t0, t1, pulled });
    if (pulled) {
      open.delete(id);
      continue;
    }
    if (
      dt > 3 * (median.get(pc) ?? dt) ||
      overlaps(t0, t1, hidden) ||
      overlaps(t0, t1, sigLost) ||
      overlaps(t0, t1, notConnected.get(pc) ?? [])
    ) {
      excl += dt;
      continue;
    }
    notPulled += dt;
    const ep = open.get(id);
    if (ep && ep[1] >= t0 - 1000) ep[1] = t1;
    else {
      const fresh: [number, number, string] = [
        t0,
        t1,
        String(v.trackIdentifier ?? id).slice(0, 8),
      ];
      episodes.push(fresh);
      open.set(id, fresh);
    }
  }

  const pauses = recs.filter(
    (r) =>
      r[0] === 'mediaPlayback.paused' &&
      r[2]?.kind === 'audio' &&
      !r[2]?.skipped,
  );
  // a pause is "stuck" when the first remote audio that flows after it
  // (before the next pause) isn't pulled for playout
  const pausesStuck = pauses.filter(([, , , tp], k) => {
    const until = pauses[k + 1]?.[3] ?? Infinity;
    const after = flows
      .filter((f) => f.t1 >= tp + 2000 && f.t0 < until)
      .slice(0, 2);
    return after.length > 0 && after.every((f) => !f.pulled);
  }).length;

  const ids = sessionIds(file);
  const joins = recs.filter((r) => r[0] === 'joinRequest');
  const leaves = realLeaves(recs);
  const lossPct = (k: 'audio' | 'video') =>
    rx[k].got + rx[k].lost
      ? +((100 * rx[k].lost) / (rx[k].got + rx[k].lost)).toFixed(2)
      : null;
  rtts.sort((x, y) => x - y);
  return {
    ...ids,
    ...info,
    platform:
      info.sdk === '?'
        ? 'non-js'
        : `${major(info.os)} / ${major(info.browser)}`,
    start: ymdhms(start),
    end: ymdhms(end),
    dur: Math.round((end - start) / 1000),
    joins: joins.length,
    strategies: joins
      .map((r) => r[2]?.requestPayload?.joinRequest?.reconnectDetails?.strategy)
      .filter((s) => s != null),
    leaveReason: leaves.at(-1)?.[2] ?? null,
    leaveAt: leaves.length ? ymdhms(leaves.at(-1)![3]) : null,
    sfu: sfus(joins),
    lossAudioPct: lossPct('audio'),
    lossVideoPct: lossPct('video'),
    jitterMaxMs: Math.round(jitterMax),
    rttMedianMs: rtts.length ? Math.round(rtts[rtts.length >> 1]) : null,
    // null when this SDK version doesn't trace page visibility at all
    hidden: recs.some((r) => r[0] === 'page.visibility')
      ? Math.round(hidden.reduce((s, [a, b]) => s + b - a, 0) / 1000)
      : null,
    pcFailed,
    stuckConnecting: Math.round(stuckConnecting / 1000),
    sfuErrors: count(recs, (r) => r[0] === 'error'),
    audioPauses: pauses.length,
    pausesStuck,
    ctxSuspends: count(
      recs,
      (r) =>
        /^audioContext(\.shared)?\.state$/.test(r[0]) &&
        (r[2]?.state ?? r[2]) === 'suspended',
    ),
    rxAudio: Math.round(rxAudio),
    audioNotPulled: Math.round(notPulled),
    audioNotPulledExcl: Math.round(excl),
    episodes: episodes.map(([a, b, t]) => [ymdhms(a), ymdhms(b), t]),
    noSampleCounter,
    micSending: Math.round(micSending),
    micSilent: micEnergyKnown ? Math.round(micSilent) : null,
    micNoSamples: micSamplesKnown ? Math.round(micNoSamples) : null,
    micNoSamplesAt: micDead.map(([a, b]) => [ymdhms(a), ymdhms(b)]),
    videoFreezes,
    file,
  };
};

export type Row = NonNullable<ReturnType<typeof scan>>;

/** Rows for every trace file under the paths, oldest first. */
export const scanAll = (paths: string[]) => {
  const rows: Row[] = [];
  for (const f of traceFiles(paths)) {
    try {
      const r = scan(f);
      if (r) rows.push(r);
    } catch (e) {
      console.error(`skip ${f}: ${e}`);
    }
  }
  console.error(`${rows.length} sessions scanned`);
  return rows.sort((x, y) => x.start.localeCompare(y.start));
};

const table = (rows: Row[], by: string) => {
  const keys = by.split(',') as (keyof Row)[];
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = keys.map((key) => String(r[key] ?? '')).join(' | ');
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const sum = (rs: Row[], f: (r: Row) => number) =>
    rs.reduce((s, r) => s + f(r), 0);
  console.log(
    [
      ...keys,
      'sessions',
      'users',
      'notPulled>=10s',
      'notPulledS',
      'rxAudioS',
      'pcFailed',
      'sfuErrors',
      'reconnects',
      'audioPauses',
      'pausesStuck',
      'ctxSuspends',
    ].join(' | '),
  );
  for (const [k, rs] of [...groups].sort()) {
    console.log(
      [
        k,
        rs.length,
        new Set(rs.map((r) => r.user)).size,
        rs.filter((r) => r.audioNotPulled >= 10).length,
        sum(rs, (r) => r.audioNotPulled),
        sum(rs, (r) => r.rxAudio),
        sum(rs, (r) => r.pcFailed),
        sum(rs, (r) => r.sfuErrors),
        sum(rs, (r) => Math.max(0, r.joins - 1)),
        sum(rs, (r) => r.audioPauses),
        sum(rs, (r) => r.pausesStuck),
        sum(rs, (r) => r.ctxSuspends),
      ].join(' | '),
    );
  }
};

/** One compact line per session, oldest first. */
const list = (rows: Row[]) => {
  console.log(
    'start | user | userSession | sdk | os / browser | dur | joins | leaveAt: reason | sfu | loss a/v % | rtt | pauses(stuck) | notPulled/rxAudio | micSilent/noSamples/sending | file',
  );
  for (const r of [...rows].sort((x, y) => x.start.localeCompare(y.start))) {
    console.log(
      [
        r.start,
        r.user,
        r.userSession.slice(0, 8),
        r.sdk,
        `${r.os} / ${r.browser}`,
        `${r.dur}s`,
        r.joins,
        `${r.leaveAt?.slice(11) ?? '-'}: ${r.leaveReason ?? '-'}`,
        r.sfu.join(','),
        `${r.lossAudioPct ?? '-'}/${r.lossVideoPct ?? '-'}`,
        r.rttMedianMs ?? '-',
        `${r.audioPauses}(${r.pausesStuck})`,
        `${r.audioNotPulled}/${r.rxAudio}s`,
        `${r.micSilent ?? '?'}/${r.micNoSamples ?? '?'}/${r.micSending}s`,
        r.file,
      ].join(' | '),
    );
  }
};

/**
 * Media health of one session in [at - window, at + window]: for "was it only
 * this user?" comparisons across everyone in a call at the same minute.
 */
export const around = (file: string, at: number, windowMs: number) => {
  const recs = load(file);
  const [start, end] = timeRange(recs);
  const t0 = at - windowMs;
  const t1 = at + windowMs;
  if (end < t0 || start > t1) return undefined;
  const info = clientInfo(recs);
  let frames = 0,
    vSec = 0,
    pulled = 0,
    aSec = 0,
    got = 0,
    lost = 0,
    frz = 0;
  for (const { ts, v, cur, dt, d } of reports(recs)) {
    if (ts < t0 || ts > t1 || v.type !== 'inbound-rtp' || dt <= 0) continue;
    got += Math.max(0, d('packetsReceived'));
    lost += Math.max(0, d('packetsLost'));
    if (v.kind === 'video') {
      frames += d('framesDecoded');
      frz += Math.max(0, d('freezeCount'));
      vSec += dt;
    } else if (v.kind === 'audio' && d('packetsReceived') >= 10 * dt) {
      pulled += d('totalSamplesReceived') / clockRate(cur, v);
      aSec += dt;
    }
  }
  const inWin = (r: TraceRecord) => r[3] >= t0 && r[3] <= t1;
  const joins = recs.filter((r) => r[0] === 'joinRequest');
  return {
    ...sessionIds(file),
    sdk: info?.sdk,
    sfu: sfus(joins),
    span: `${ymdhms(start).slice(11)}-${ymdhms(end).slice(11)}`,
    fps: vSec ? +(frames / vSec).toFixed(1) : null,
    audioPulledPct: aSec ? Math.round((100 * pulled) / aSec) : null,
    lossPct: got + lost ? +((100 * lost) / (got + lost)).toFixed(2) : null,
    freezes: frz,
    leaves: realLeaves(recs)
      .filter(inWin)
      .map((r) => `${ymdhms(r[3]).slice(11)} ${r[2]}`),
    joinsInWindow: joins.filter(inWin).length,
    signalLost: recs.filter(
      (r) => inWin(r) && /^signal\.(ws\.close|close|timeout)$/.test(r[0]),
    ).length,
  };
};

/** One line per session active around `at`; users in `mark` get a `*`. */
export const printAround = (
  files: string[],
  at: number,
  windowMs: number,
  mark = new Set<string>(),
) => {
  console.log(
    'user | userSession | sdk | sfu | span | fps | audioPulled% | loss% | freezes | joins | signalLost | leaves in window',
  );
  for (const f of files) {
    try {
      const r = around(f, at, windowMs);
      if (!r) continue;
      console.log(
        [
          (mark.has(r.user) ? '*' : '') + r.user,
          r.userSession.slice(0, 8),
          r.sdk,
          r.sfu.join(','),
          r.span,
          r.fps ?? '-',
          r.audioPulledPct ?? '-',
          r.lossPct ?? '-',
          r.freezes,
          r.joinsInWindow,
          r.signalLost,
          r.leaves.join('; ') || '-',
        ].join(' | '),
      );
    } catch (e) {
      console.error(`skip ${f}: ${e}`);
    }
  }
};

const main = () => {
  const { positionals, values: a } = cli(import.meta.filename, {
    out: { type: 'string', short: 'o' },
    load: { type: 'string' },
    table: { type: 'boolean' },
    by: { type: 'string', default: 'sdk,platform' },
    at: { type: 'string' },
    window: { type: 'string', default: '60' },
  });
  if (a.at) {
    printAround(traceFiles(positionals), utc(a.at), Number(a.window) * 1000);
    return;
  }
  const rows: Row[] = a.load
    ? fs
        .readFileSync(a.load, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : scanAll(positionals);
  if (a.out)
    fs.writeFileSync(
      a.out,
      rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
  if (a.table) table(rows, a.by!);
  else list(rows);
};

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)
  main();
