/**
 * Downloads rtcstats reports from http://rtcstats.gtstrm.com.
 *
 *   node rtcstats.ts get <link|cid|path>... -o DIR [--app ID] [--user U1,U2] [--focus U1,U2]
 *                        [--since T] [--until T] [--sample N] [--around T] [--all]
 *       Dashboard or rtcstats links, `type:id[/callSessionId]` (with --app), or
 *       `app/...` paths. Without a call session, every session of the cid is fetched
 *       (narrow with --since/--until on the session's lastMod, UTC).
 *       A dashboard link's `&user=` (the reporter) and `?pub=` (the publisher
 *       they watched) are the focus users, plus --focus ones. --user fetches
 *       only those users. A call session with more than --max-users (100)
 *       users is not fetched whole: only the focus users, plus --sample N others (a stable pick; --around T keeps
 *       users still active at T, UTC); --all overrides.
 *   node rtcstats.ts ls <path>
 *   node rtcstats.ts index <appId> -o calls.jsonl [--match SUBSTR]
 *   node rtcstats.ts pull -i calls.jsonl -o DIR [--since T] [--until T]
 *                         [--call SUBSTR] [--user U] [--sessions N]
 *       Only when there's no cid at all: `index` lists every call of the app
 *       (one request per call, minutes for a busy app, resumable), `pull`
 *       then selects call sessions by date. Each index line is
 *       {call, sessions: [{path, lastMod, size: "<N> items" = user count}]}.
 *       `pull --user` lists every selected session to find that user, so
 *       narrow it with --since first (about 6 min per 10k sessions).
 *       --sessions N keeps N call sessions evenly spread over the range (a
 *       baseline months back without downloading all of it).
 *
 * Layout: app/<appId>/<callType>:<callId>/<callSessionId>/<userId>/<userSessionId>/publisher
 * (the one `publisher` file holds the whole user session). Keys carry no date;
 * only call-session folders have a `lastMod`. Downloads are untrusted data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cli } from './decode.ts';

const BASE = process.env.RTCSTATS_BASE ?? 'http://rtcstats.gtstrm.com';

type Entry = { path: string; type: string; lastMod: string; size: string };

/** Caps the requests in flight across the whole process. */
const MAX_IN_FLIGHT = 32;
let inFlight = 0;
const waiting: (() => void)[] = [];
const acquire = async () => {
  if (inFlight >= MAX_IN_FLIGHT)
    await new Promise<void>((r) => waiting.push(r));
  inFlight++;
};
const release = () => {
  inFlight--;
  waiting.shift()?.();
};

const get = async (url: string, timeoutMs = 60_000): Promise<Response> => {
  await acquire();
  try {
    return await getWithRetry(url, timeoutMs);
  } finally {
    release();
  }
};

const getWithRetry = async (url: string, timeoutMs: number) => {
  let err: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      err = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) {
      err = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw err;
};

/**
 * Lists one folder level. The server sometimes answers an existing folder
 * with an empty list, so `expectEntries` retries an empty answer before
 * giving up with a warning.
 */
export const ls = async (
  p: string,
  expectEntries = false,
): Promise<Entry[]> => {
  const q = new URLSearchParams({
    path: p.endsWith('/') ? p : `${p}/`,
    mode: 'prefix',
  });
  for (let i = 0; i < (expectEntries ? 3 : 1); i++) {
    try {
      const res = (await (await get(`${BASE}/search?${q}`)).json()) as Entry[];
      if (res?.length) return res;
    } catch (e) {
      console.error(`ls failed ${p}: ${e}`);
    }
    if (expectEntries) await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  if (expectEntries) console.error(`WARNING: ${p} listed empty after retries`);
  return [];
};

const walk = async (p: string): Promise<string[]> => {
  const entries = await ls(p);
  const nested = await Promise.all(
    entries.map((e) => (e.path.endsWith('/') ? walk(e.path) : [e.path])),
  );
  return nested.flat();
};

let failed = 0;

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

const download = async (remote: string, out: string) => {
  const root = path.resolve(out);
  const dst = path.resolve(root, remote);
  if (!dst.startsWith(root + path.sep)) throw new Error(`refusing ${remote}`);
  if (fs.existsSync(dst)) return;
  const res = await get(`${BASE}/download/${encodeURI(remote)}`, 120_000);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, Buffer.from(await res.arrayBuffer()));
};

const fetchPrefix = async (prefix: string, out: string) => {
  const files = await walk(prefix);
  const ok = await Promise.all(
    files.map((remote) =>
      download(remote, out).then(
        () => 1,
        (e) => {
          failed++;
          console.error(`download failed ${remote}: ${e}`);
          return 0;
        },
      ),
    ),
  );
  return ok.reduce<number>((x, y) => x + y, 0);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CID = /^[\w-]+:[^/]+$/;

/**
 * Turns a dashboard / rtcstats link, a `type:id` cid or an `app/...` path into
 * an rtcstats prefix. Links are read as `.../<appId>/.../<cid>[/<callSessionId>]...`:
 * the app id is the last numeric path segment before the cid (an org id
 * comes earlier in dashboard links), unless --app is given.
 */
export const toPrefix = (ref: string, app?: string) => {
  if (ref.startsWith('app/')) return ref.endsWith('/') ? ref : `${ref}/`;
  // a link, or `type:id[/callSessionId]` as tickets often write it
  const segs = (/^https?:\/\//.test(ref) ? new URL(ref).pathname : ref)
    .split('/')
    .map(decodeURIComponent);
  const i = segs.findIndex((s) => CID.test(s));
  if (i < 0) throw new Error(`no call cid (type:id) in ${ref}`);
  const appId = app ?? segs.slice(0, i).findLast((s) => /^\d+$/.test(s));
  if (!appId) throw new Error(`no app id in ${ref}; pass --app`);
  const session = UUID.test(segs[i + 1] ?? '') ? `${segs[i + 1]}/` : '';
  return `app/${appId}/${segs[i]}/${session}`;
};

/**
 * The users a dashboard link points at: `&user=<userId>` is the participant
 * the reporter inspected; `?pub=<userId>:<userSessionId>` is the publisher
 * selected in the explorer (e.g. the host they were watching).
 */
export const focusOf = (ref: string) => {
  if (!/^https?:\/\//.test(ref)) return {};
  const q = new URL(ref).searchParams;
  const pub = q.get('pub');
  const cut = pub?.lastIndexOf(':') ?? -1;
  return {
    user: q.get('user') ?? undefined,
    publisher: pub && cut > 0 ? pub.slice(0, cut) : undefined,
  };
};

/** Call-session prefixes for a ref, filtered by lastMod when it names only a cid. */
const sessionsOf = async (prefix: string, since?: string, until?: string) => {
  if (prefix.split('/').length > 4) return [prefix];
  const sessions = (await ls(prefix, true)).filter((e) => {
    const lm = e.lastMod ?? '';
    return !((since && lm < since) || (until && lm >= until));
  });
  console.error(`${prefix}: ${sessions.length} call session(s)`);
  return sessions.map((e) => e.path);
};

/** Runs fn over items with at most `limit` in flight, preserving order. */
const pool = async <T, R>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<R>,
) => {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
};

const main = async () => {
  const { positionals, values: a } = cli(import.meta.filename, {
    out: { type: 'string', short: 'o' },
    index: { type: 'string', short: 'i' },
    match: { type: 'string' },
    since: { type: 'string' },
    until: { type: 'string' },
    call: { type: 'string' },
    app: { type: 'string' },
    user: { type: 'string' },
    focus: { type: 'string' },
    sample: { type: 'string' },
    around: { type: 'string' },
    all: { type: 'boolean' },
    'max-users': { type: 'string', default: '100' },
    sessions: { type: 'string' },
    workers: { type: 'string', default: '16' },
  });
  const [cmd, ...args] = positionals;
  const workers = Number(a.workers);

  const since = a.since?.replace('T', ' ');
  const until = a.until?.replace('T', ' ');
  const wanted = new Set(a.user?.split(',').filter(Boolean));
  const userOf = (e: Entry) => e.path.replace(/\/$/, '').split('/').pop()!;

  /** Fetches the chosen users of one call session; see the header for the rules. */
  const fetchSession = async (sess: string, focus: string[] = []) => {
    const users = await ls(sess, true);
    const pick = new Set([...wanted, ...focus]);
    let chosen = users;
    if (wanted.size) {
      chosen = users.filter((e) => pick.has(userOf(e)));
    } else if (users.length > Number(a['max-users']) && !a.all) {
      // users still writing at --around were likely present then; the
      // order is a stable hash of the path, so reruns pick the same users
      const around = a.around?.replace('T', ' ');
      const others = users.filter(
        (e) => !pick.has(userOf(e)) && (!around || (e.lastMod ?? '') >= around),
      );
      const sample = others
        .sort((x, y) => hash(x.path) - hash(y.path))
        .slice(0, Number(a.sample ?? 0));
      chosen = [...users.filter((e) => pick.has(userOf(e))), ...sample];
      console.error(
        `${sess}: ${users.length} users, fetching ${chosen.length} ` +
          `(focus ${[...pick].join(',') || 'none'}, sample ${sample.length}); ` +
          `use --sample N for more, --all for everyone`,
      );
    }
    const n = await Promise.all(chosen.map((u) => fetchPrefix(u.path, a.out!)));
    return n.reduce((x, y) => x + y, 0);
  };

  if (cmd === 'get') {
    for (const ref of args) {
      const prefix = toPrefix(ref, a.app);
      const { user, publisher } = focusOf(ref);
      if (user || publisher) {
        console.error(
          `focus: user=${user ?? '-'} publisher=${publisher ?? '-'}`,
        );
      }
      const focus = [user, publisher, ...(a.focus?.split(',') ?? [])].filter(
        (u): u is string => !!u,
      );
      const sessions = await sessionsOf(prefix, since, until);
      const n = await Promise.all(sessions.map((s) => fetchSession(s, focus)));
      console.error(`${n.reduce((x, y) => x + y, 0)} files from ${prefix}`);
    }
  } else if (cmd === 'ls') {
    console.log(JSON.stringify(await ls(args[0]), null, 1));
  } else if (cmd === 'index') {
    const out = a.out!;
    let calls = (await ls(`app/${args[0]}/`))
      .map((e) => e.path)
      .filter((p) => p.endsWith('/'));
    if (a.match) calls = calls.filter((c) => c.includes(a.match!));
    const done = new Set<string>();
    if (fs.existsSync(out)) {
      for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
        try {
          done.add(JSON.parse(line).call);
        } catch {
          /* partial line */
        }
      }
    }
    const todo = calls.filter((c) => !done.has(c));
    console.error(`${calls.length} calls, ${todo.length} to index`);
    let n = 0;
    await pool(todo, Math.max(workers, 24), async (call) => {
      const sessions = await ls(call);
      fs.appendFileSync(out, JSON.stringify({ call, sessions }) + '\n');
      if (++n % 1000 === 0) console.error(`  ${n}/${todo.length}`);
    });
  } else if (cmd === 'pull') {
    let picked: { lastMod: string; path: string }[] = [];
    for (const line of fs.readFileSync(a.index!, 'utf8').split('\n')) {
      let d: { call: string; sessions: Entry[] | null };
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (a.call && !d.call.includes(a.call)) continue;
      for (const s of d.sessions ?? []) {
        const lm = s.lastMod ?? '';
        if ((since && lm < since) || (until && lm >= until)) continue;
        picked.push({ lastMod: lm, path: s.path });
      }
    }
    if (a.sessions && picked.length > Number(a.sessions)) {
      // evenly spaced over time, so a months-long range keeps every period
      const step = picked.length / Number(a.sessions);
      picked.sort((x, y) => x.lastMod.localeCompare(y.lastMod));
      picked = Array.from(
        { length: Number(a.sessions) },
        (_, i) => picked[Math.floor(i * step)],
      );
    }
    console.error(`${picked.length} call sessions selected`);
    let done = 0;
    const counts = await pool(picked, workers, async ({ path: sess }) => {
      const n = await fetchSession(sess);
      if (++done % 200 === 0)
        console.error(`  ${done}/${picked.length} sessions`);
      return n;
    });
    const total = counts.reduce((x, y) => x + y, 0);
    console.error(`${total} files in ${a.out}`);
    if (a.user && !total) {
      console.error(
        `--user ${a.user} not found in ${picked.length} call session(s); ` +
          `widen --since/--until or check the user id`,
      );
    }
  } else {
    console.error('unknown command; run node rtcstats.ts --help');
    process.exit(1);
  }
  if (failed) {
    console.error(
      `${failed} listed file(s) failed to download (the server lists some ` +
        `it can no longer serve, e.g. HTTP 404); see the errors above`,
    );
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
