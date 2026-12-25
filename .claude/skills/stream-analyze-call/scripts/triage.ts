/**
 * Quick triage of one call: fetches it, scans every user session in it and
 * prints one screen. Start here when the ticket names a call.
 *
 *   node triage.ts '<dashboard or rtcstats link>' -o DIR
 *   node triage.ts type:id/<callSessionId> --app ID -o DIR [--user U1,U2]
 *                  [--at '<UTC>'] [--window S] [--offline] [get options...]
 *
 * The focus users are the link's `&user=` and `?pub=` plus --user. For each
 * of their sessions it prints SDK, release tag, platform, joins, leave
 * reason, network and the scan.ts counters. For everyone else in the call:
 * a summary per platform, the leave reasons and the busiest leave minute,
 * and the sessions with leads. Then the commands to read next.
 * --at prints everyone's media health around that moment (scan.ts --at).
 * --offline skips the download and reads what DIR already has.
 * Other options (--since, --until, --sample, --around, --all) go to
 * `rtcstats.ts get`. Counters are leads to confirm in the timeline.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { cli, hms, utc } from './decode.ts';
import { focusOf, toPrefix } from './rtcstats.ts';
import { printAround, scanAll, type Row } from './scan.ts';

const { positionals, values: a } = cli(import.meta.filename, {
  out: { type: 'string', short: 'o' },
  app: { type: 'string' },
  user: { type: 'string' },
  at: { type: 'string' },
  window: { type: 'string', default: '60' },
  offline: { type: 'boolean' },
  since: { type: 'string' },
  until: { type: 'string' },
  sample: { type: 'string' },
  around: { type: 'string' },
  all: { type: 'boolean' },
});
const [ref] = positionals;
if (!ref || !a.out) {
  console.error('usage: node triage.ts <link|cid> -o DIR (see --help)');
  process.exit(2);
}

const prefix = toPrefix(ref, a.app);
const { user, publisher } = focusOf(ref);
const focus = new Set(
  [user, publisher, ...(a.user?.split(',') ?? [])].filter(
    (u): u is string => !!u,
  ),
);

let sampled = '';
if (!a.offline) {
  const pass = ['since', 'until', 'sample', 'around', 'app'] as const;
  const args = [path.join(import.meta.dirname, 'rtcstats.ts'), 'get', ref];
  args.push('-o', a.out);
  for (const k of pass) if (a[k]) args.push(`--${k}`, a[k]!);
  if (a.all) args.push('--all');
  if (a.user) args.push('--focus', a.user);
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  process.stderr.write(res.stderr);
  if (res.status !== 0) process.exit(res.status ?? 1);
  const m = res.stderr.match(/(\d+) users, fetching (\d+)/);
  if (m) sampled = `${m[2]} of ${m[1]} users fetched (--all for everyone)`;
}

const base = path.join(a.out, prefix);
const rows = scanAll([base]);
if (!rows.length) {
  console.error(`no sessions under ${base}`);
  process.exit(1);
}

const t = (s: string | null | undefined) => s?.slice(11) ?? '-';
const sec = (n: number | null) => (n == null ? 'n/a' : `${n}s`);
const tally = (keys: string[]) => {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].sort((x, y) => y[1] - x[1]);
};
const lead = (r: Row) =>
  [
    r.audioNotPulled >= 10 && `audio not played ${r.audioNotPulled}s`,
    r.pausesStuck > 0 && `${r.pausesStuck} stuck pause(s)`,
    r.pcFailed > 0 && `pc failed x${r.pcFailed}`,
    r.stuckConnecting >= 5 && `connecting ${r.stuckConnecting}s`,
    r.sfuErrors > 0 && `${r.sfuErrors} SFU error(s)`,
    r.joins > 1 && `${r.joins - 1} rejoin(s) ${r.strategies.join(',')}`,
    Math.max(r.lossAudioPct ?? 0, r.lossVideoPct ?? 0) >= 5 &&
      `loss ${r.lossAudioPct}/${r.lossVideoPct}%`,
    r.videoFreezes >= Math.max(5, r.dur / 60) && `${r.videoFreezes} freezes`,
    (r.micSilent ?? 0) >= 30 && `mic silent ${r.micSilent}s`,
    (r.micNoSamples ?? 0) >= 10 && `mic captured nothing ${r.micNoSamples}s`,
    r.ctxSuspends > 0 && `audioContext suspended x${r.ctxSuspends}`,
  ].filter((x): x is string => !!x);
const score = (r: Row) =>
  r.audioNotPulled +
  30 * (r.pausesStuck + r.sfuErrors + Math.max(0, r.joins - 1)) +
  60 * r.pcFailed +
  r.stuckConnecting;

const end = rows
  .map((r) => r.end)
  .sort()
  .at(-1);
console.log(
  `== ${prefix}  ${new Set(rows.map((r) => r.callSession)).size} call session(s), ` +
    `${rows.length} user sessions, ${new Set(rows.map((r) => r.user)).size} users, ` +
    `${rows[0].start} .. ${end} UTC, SFU ${[...new Set(rows.flatMap((r) => r.sfu))].join(',') || '-'}`,
);
console.log(`   files under ${base}`);
if (sampled) console.log(`   sampled: ${sampled}`);

const mine = rows.filter((r) => focus.has(r.user));
const rest = rows.filter((r) => !focus.has(r.user));
console.log(
  `\n== focus: ${[...focus].join(', ') || 'none (pass --user; sessions with leads below)'}`,
);
if (focus.size && !mine.length) console.log('   not found in this call');
for (const r of mine) {
  const rejoins = r.strategies.length ? ` [${r.strategies.join(',')}]` : '';
  const leave = r.leaveReason ? `'${r.leaveReason}'` : '- (none traced)';
  console.log(
    `${r.user} ${r.userSession.slice(0, 8)} | ${r.sdk} (${r.sourceTag}) | ${r.os} / ${r.browser}${r.device ? ` / ${r.device}` : ''}\n` +
      `   ${t(r.start)}-${t(r.end)} (${r.dur}s) | joins ${r.joins}${rejoins} | leave ${t(r.leaveAt)} ${leave} | SFU ${r.sfu.join(',')}\n` +
      `   loss a/v ${r.lossAudioPct ?? '-'}/${r.lossVideoPct ?? '-'}% | rtt ${r.rttMedianMs ?? '-'}ms | jitter max ${r.jitterMaxMs}ms | ` +
      `hidden ${sec(r.hidden)} | pcFailed ${r.pcFailed} | connecting max ${r.stuckConnecting}s | SFU errors ${r.sfuErrors}\n` +
      `   audio: rx ${r.rxAudio}s, not played ${r.audioNotPulled}s (+${r.audioNotPulledExcl}s excluded) | ` +
      `pauses ${r.audioPauses} (stuck ${r.pausesStuck}) | ctx suspended ${r.ctxSuspends} | ` +
      `mic sending ${r.micSending}s, silent ${sec(r.micSilent)}, no samples ${sec(r.micNoSamples)} | video freezes ${r.videoFreezes}`,
  );
  for (const [from, to] of (r.micNoSamplesAt ?? []).slice(0, 5))
    console.log(`   mic captured nothing ${t(from)}-${t(to)}`);
  for (const [from, to, track] of r.episodes.slice(0, 5))
    console.log(`   audio not played ${t(from)}-${t(to)} (track ${track})`);
  console.log(`   ${path.relative(base, r.file)}`);
}

if (rest.length) {
  console.log(`\n== everyone else: ${rest.length} sessions`);
  const withLeads = new Map(
    tally(
      rest.filter((r) => lead(r).length).map((r) => `${r.sdk} | ${r.platform}`),
    ),
  );
  for (const [k, n] of tally(rest.map((r) => `${r.sdk} | ${r.platform}`)))
    console.log(
      `   ${k} | ${n} sessions | ${withLeads.get(k) ?? 0} with leads`,
    );
  const reasons = tally(rest.map((r) => r.leaveReason ?? '(none traced)'));
  console.log(
    `   leaves: ${reasons.map(([k, n]) => `'${k}' x${n}`).join(', ')}`,
  );
  // a call ended by the host ends everyone's session in the same minute
  const minutes = rest
    .filter((r) => r.leaveAt && !/^callEnded/.test(r.leaveReason ?? ''))
    .map((r) => r.leaveAt!.slice(0, 16));
  const [busiest] = tally(minutes);
  if (busiest?.[1] > 1) {
    const span = minutes.sort();
    const spanMin = (utc(span.at(-1)!) - utc(span[0])) / 60_000 + 1;
    console.log(
      `   busiest leave minute ${busiest[0]} (${busiest[1]} leaves; ` +
        `${(minutes.length / spanMin).toFixed(1)}/min over ${spanMin} min)`,
    );
  }
}

const leads = rest
  .filter((r) => lead(r).length)
  .sort((x, y) => score(y) - score(x));
if (leads.length) {
  console.log(`\n== sessions with leads (${leads.length}, worst first)`);
  for (const r of leads.slice(0, 15))
    console.log(
      `   ${r.user} ${r.userSession.slice(0, 8)} | ${r.sdk} | ${r.platform} | ${t(r.start)}-${t(r.end)} | ${lead(r).join(', ')}`,
    );
}

if (a.at) {
  console.log(`\n== around ${a.at} UTC (+-${a.window}s)`);
  printAround(
    rows.map((r) => r.file),
    utc(a.at),
    Number(a.window) * 1000,
    focus,
  );
}

const first = mine.find((r) => lead(r).length) ?? mine[0] ?? leads[0];
console.log('\n== next');
if (first) {
  const ep = first.episodes[0]?.[0] ?? first.leaveAt;
  const win = ep
    ? ` --from ${hms(utc(ep) - 30_000)} --to ${hms(utc(ep) + 60_000)}`
    : '';
  console.log(`   node decode.ts timeline '${first.file}'${win}`);
  console.log(
    `   git grep -n '<trace tag>' '${first.sourceTag}' -- packages/client/src`,
  );
}
console.log(`   node scan.ts '${base}' --at '<UTC moment>' --window 60`);
