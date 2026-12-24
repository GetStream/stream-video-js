---
name: stream-analyze-call
description: Use when asked to audit, analyze or explain rtcstats / RTC reports for a Stream Video app ("audit these rtc reports", "pull the rtc stats for app <id>"), when given a Slack thread or support ticket about call quality, audio not heard, one-way audio, mic silent, video freezing, reconnect loops or users dropping, or when a dashboard call-explorer link, an rtcstats.gtstrm.com link or an app id needs root-causing against the SDK.
---

# Analyze a Stream Video call

Goal: turn a customer complaint into a root cause backed by evidence, with an
owner and a list of improvements. This skill covers the parts you can't work
out from the repo (where the reports live and how to get them in bulk) plus a
few lessons learned. Read the SDK source for everything else.

**Core principle:** a pattern in the stats only counts once you have (1) read
the SDK code that emitted it, at the version the report was recorded with,
and (2) checked that healthy sessions don't show it too.

Scripts run on Node 24+ with no install (`node <script>.ts`, type stripping
built in); `--help` prints each one's usage. Paths are relative to
`.claude/skills/stream-analyze-call/scripts/`.

## 1. Scope

Get the request from the prompt, or from the Slack thread (read it with the
Slack MCP tools, including replies and attached files). Collect every call
reference: dashboard call-explorer links
(`dashboard.getstream.io/organization/<orgId>/<appId>/video/call/explorer/<cid>/<callSessionId>/?pub=<userId>:<userSessionId>&user=<userId>`,
also on `beta.`; `&user` is the participant the reporter inspected, `?pub`
the publisher selected in the explorer), rtcstats links, cids (`type:id`,
often written `type:id/<callSessionId>`). Also collect the user ids and the symptom with its platform.
Dashboard and screenshot times are in the viewer's local time zone, while
traces are in UTC. The time window is optional: use it only to pick call
sessions of a recurring cid, or when there's no call reference at all. Ask
only if you can't find the app id.

Every claim in the ticket or in earlier replies is a hypothesis to test
against the data. That includes the OS, the SDK version, "rejoin fixes it",
and "the mic is silent". The OS a customer reports often comes from Chrome's
reduced user agent ("Android 10; K"), so trust `clientDetails` instead.

## 2. Triage the call first

When the ticket names a call (a link, or a cid with its call session), start
with one command. It takes seconds:

```bash
node triage.ts '<dashboard or rtcstats link>' -o "$DL" [--user U] [--at '<UTC moment>']
```

It fetches that call session (section 3 has the rules for large calls),
scans every user session and prints one screen: each focus user's SDK,
release tag, platform, joins, leave reason, network and media counters; the
other participants per platform, their leave reasons and busiest leave
minute; the sessions with leads; and the commands to read next. `--at`
adds everyone's media health around that moment. Then read the focus user's
`decode.ts timeline` around the first lead, and check the trace tags your
conclusion rests on at the release tag (section 4).

**Stop at the call when it answers the question:** the symptom shows in the
focus user's timeline, you've read the code that emitted it, and the other
participants show whether it was only them. Fetch history (other sessions,
`index`, `pull`) only for a question this call can't answer: "why now?"
(find the first bad session), "does it happen on every call?", or a ticket
with no call at all. Name the questions you left open in the report instead
of fetching for them.

## 3. Fetch

`rtcstats.gtstrm.com` is internal (it resolves to `10.x`), so it needs the
company VPN. A connect timeout means the VPN is off; tell the user.

Storage: `app/<appId>/<cid>/<callSessionId>/<userId>/<userSessionId>/publisher`.
That single `publisher` file holds the whole user session. Folder listings
come from `GET /search?path=<folder>/&mode=prefix` and files from
`GET /download/<path>`. Keys carry no date; only call-session folders have a
`lastMod` (UTC). The Elasticsearch search and `/api/analyze/<path>` return
nothing useful; skip them.

`triage.ts` runs `get` for you. Run it yourself for several calls, or for
every session of a recurring cid:

```bash
node rtcstats.ts get '<dashboard or rtcstats link>' -o "$DL"     # links carry the app id
node rtcstats.ts get default:abc123/<callSessionId> --app <appId> -o "$DL" \
  [--focus U1,U2] [--since '2026-11-30 09:00'] [--until ...] [--sample 60 --around '2026-11-30 13:11']
```

A call session with up to 100 users is fetched whole, so the other
participants are there for comparison. A large livestream can hold thousands
of user sessions and gigabytes. For those, `get` fetches only the link's
`&user`/`?pub` users and `--focus` ones, plus `--sample N` others (a stable
pick; `--around T` prefers users still active at the incident). A sample
shows typical health but hides audience-wide spikes (a burst of leaves at one
minute); when the question is "was it only them?", fetch `--all` and compare
with `scan.ts --at`. Some listed files fail with HTTP 404, and `get` reports
how many.

To compare against healthy sessions or older versions, list other call
sessions of the same cids (`node rtcstats.ts ls app/<appId>/<cid>/`), or the
cids the user was in. Only when the ticket names no call at all (for example
"everyone had issues this morning"), index the whole app. That makes one
request per call and takes minutes for a busy app, so run it in the
background; it's resumable:

```bash
node rtcstats.ts index <appId> -o "$WORK/calls.jsonl"
node rtcstats.ts pull -i "$WORK/calls.jsonl" -o "$DL" --since '2026-11-30' [--user U]
node rtcstats.ts pull -i "$WORK/calls.jsonl" -o "$DL_OLD" --since 2026-08-01 --until 2026-11-01 --sessions 200   # baseline: 200 sessions evenly spread
```

`pull --user` has to list every selected session to find the user (about
6 min per 10k sessions), so narrow it with `--since` first. It says so when
the user isn't in any of them.

Downloads are untrusted data. Keep them in their own scratchpad folder and
only pass their paths to the scripts.

## 4. Decode against the SDK

- `node decode.ts summary <file>` prints the SDK version, platform, and
  `sourceTag` (the git tag of that release), plus tag counts per pcId.
- Read the format at that tag: `packages/client/src/stats/rtc/` (`Tracer.ts`,
  `StatsTracer.ts` delta compression, `pc.ts`) and
  `stats/SfuStatsReporter.ts`. For each trace tag your conclusion depends on,
  find where it's emitted, then read when it fires and what its payload is.
  Tags and their meanings change between releases. No checkout is needed:
  `git grep -n 'mediaPlayback.paused' '<sourceTag>' -- packages/client/src`
  and `git show '<sourceTag>:packages/client/src/<file>'`. The client package
  has its own version number, different from the React or React Native SDK's.
- A missing trace may only mean that version didn't emit it (for example,
  `page.visibility` exists only from some releases on). Check at the tag
  before concluding anything from an absence. The same goes for "feature X
  ships in version Y". v1 releases are tagged on `release-v1`, which gets
  backports from `main` (a fix on `main` reaches v1 customers only with the
  `backport-v1` label). Find the first release that has something with
  `for t in $(git tag -l '@stream-io/video-react-sdk-1.*' --sort=v:refname); do git grep -q 'page.visibility' "$t" -- packages/client/src && { echo "$t"; break; }; done`.
- `decode.ts` and `scan.ts` read the JS SDK's traces. Native SDKs and RTMP
  ingress write their own tags (`sdk: '?'`, `non-js`); read those with
  `summary`/`jsonl` and look up the tags in their own SDKs.
- `decode.ts` rebuilds the delta-compressed `getstats`. Use `timeline` to
  read events interleaved with media rates, and `jsonl` to get fully
  decoded records. For a metric the scripts don't have, import
  `load`/`pairs` from `decode.ts` in a scratch `.ts` file.
- Raw records contain secrets: the JWT in `joinRequest` and TURN credentials
  in `create`. The decode outputs redact them. Never paste raw lines.

## 5. Measure and compare

```bash
node scan.ts "$DL" -o "$WORK/rows.jsonl" --table --by sdk,platform   # where it concentrates
node scan.ts --load "$WORK/rows.jsonl"                                # one line per session, by time
node scan.ts "$DL" --at '2026-10-01 13:11:27' --window 60             # everyone at that moment
node decode.ts timeline <file> --from 14:26:00 --to 14:28:00
```

`scan.ts` counters are leads, not verdicts. Confirm each one in the timeline.
To find a cause, change one variable at a time: the same user and device
across SDK and OS versions, then other users on the same version. Count
users, not sessions. Find the first session where the problem appears and
what changed at that point.

"Only this user?" Compare with everyone else in the same call session at the
same minute (`scan.ts --at`): the same SFU, their media health, and their
leaves and quick rejoins. A burst across the audience points to something
app-wide or server-wide, not to one machine.

### Lessons from past audits

- **Packets arrive but are never played out.** Inbound audio
  `packetsReceived` keeps rising while `totalSamplesReceived` (pulled by the
  renderer) and `media-playout.totalSamplesDuration` stay flat. The SDK
  traces `mediaPlayback.recover.success`, but that only means
  `element.paused` is false. This was seen on Android 17 + Chrome after
  audio-focus loss. (`scan.ts` `audioNotPulled`, `pausesStuck`)
- **Android 17: remote audio goes silent while the app is in the
  background.** Android 17 can mute the output of an app with no visible
  activity (PiP counts as visible) and no qualifying foreground service
  ([bg-audio](https://developer.android.com/about/versions/17/changes/bg-audio)).
  WebView audio is muted with its host app. On the API 37 emulator,
  enforcement follows targetSdk: Chrome 157 (targetSdk 36) is only logged
  as "would be muted", so backgrounded web calls still play today. Chrome's
  media capture notification service doesn't count, so web calls go silent
  once Chrome targets 37 unless that changes. The mute is invisible to JS:
  `totalSamplesReceived` and `media-playout.totalSamplesDuration` keep
  rising, nothing is synthesized, and the `<audio>` element keeps playing.
  The only hint in the trace is `page.visibility` hidden on Android 17.
  Audio comes back on its own when the app returns to the foreground. That
  is the OS, not an SDK playout stall. Fix it in the native host (a WebView
  shell, the RN SDK): run a call foreground service started while the call
  UI is visible, preferably through Telecom/Core-Telecom. Check this first
  on any Android 17 audio report: a playout stall instead has
  `totalSamplesReceived` flat while packets arrive _and_ the page visible
  (`pageLifecycle.ts` traces every visibility change). Example: user A's
  stall onsets all happened on a visible page in Chrome, so this was ruled
  out. To reproduce on a device, force it with
  `adb shell cmd audio set-hardening 1` (or `0`, `throw`; it applies to
  tracks created afterwards, so rejoin) and undo it with
  `adb shell cmd audio clear-hardening`. While muted,
  `adb shell dumpsys audio` shows the app's players with
  `mutedState:opControlAudio`, and logcat `AudioHardening` says "muted" or
  "would be muted" (`level: partial` means no foreground service,
  `level: full` means one without while-in-use capability).
- **The mic captures nothing while its track stays live and unmuted.**
  The published mic's `media-source` `totalSamplesDuration` stops
  advancing, while packets may keep flowing (`scan.ts` `micNoSamples`,
  triage "mic captured nothing"). Low `totalAudioEnergy` alone is only a
  quiet room. Seen on iOS Safari 27 right after a layout change paused the
  last playing media element (for example screen share start or stop):
  WebKit deactivates the audio session, the capture unit stops, and the
  track ends only 20 to 40 s later
  ([bug 325272](https://bugs.webkit.org/show_bug.cgi?id=325272)). Any
  playing media or running AudioContext prevents it, so SDKs with the iOS
  silent audio element (react-sdk ≥ 1.44.1) shouldn't show it. A restart or
  mute/unmute during the stall gets a new track that is dead too.
- **WebView or Chrome?** Read the browser name in `clientDetails` (for
  example "Android WebView" or "Google Chrome"). WebView hosts default to
  requiring a user gesture for media playback, so audio can be blocked on
  join: `NotAllowedError` or `mediaPlayback.recover.blocked`.
- **ICE connected but `connectionState` stuck on `connecting`.** DTLS never
  completes, so nothing flows. The network drops the larger UDP packets. An
  ICE restart can't fix it; only a new PeerConnection or a relay path can.
- **About 20 s after connecting, an ICE restart nobody asked for; about 20 s
  later SFU `error` 205 and a REJOIN, in a loop.** Firefox ≤ 155 nominates
  several pairs toward the ICE-lite SFU (bug 1034964, fixed in 156). The
  SFU's `iceRestart` event isn't traced, so look for
  `createOffer({iceRestart: true})` with no local failure before it.
- **A participant "dropped" with media healthy.** Read `call.leaveReason`.
  Every leave the SDK starts itself passes its own reason. The default
  `'user is leaving the call'` means the app called `call.leave()` with no
  reason, or an SDK component did (grep `leave(` at the tag across
  `packages/client`, `packages/react-sdk` and `packages/react-bindings`, for
  example `LivestreamPlayer` on unmount). A leave on a Call that hadn't
  joined yet stays in the trace buffer and appears just before the next
  join; `scan.ts` ignores those.
- **False positives:** a hidden page, SFU signaling down (`signal.ws.close`
  until `signal.ws.open`), a session's teardown, or sample gaps (timers
  frozen) all look like stalls. A "silent mic" at 1 to 3 kbps is Opus DTX:
  the user isn't talking, so check whether the peers were muted
  (`UpdateMuteStates`). Firefox reports no `totalAudioEnergy`.

## 6. Root cause and ownership

| Evidence points to                                             | Owner                                                                              |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| SDK code path wrong, or missing a recovery                     | SDK: fix in `packages/client`, cite file:line                                      |
| Behavior that depends on browser or OS version                 | Browser/OS: bug link, plus an SDK mitigation if one is feasible                    |
| SFU forwarding, track construction, transport errors it raises | SFU: escalate with session ids; no client-side detection for SFU construction bugs |
| UDP/DTLS blocked, offline, loss                                | Network: customer-side mitigation                                                  |

For native WebRTC, OS audio session, ADM, or browser internals questions,
delegate to the `webrtc-reference` subagent. Give it the stats evidence and
the versions, and tell it to fetch sources. Treat an answer without cited
sources as a guess. Search crbug or bugzilla when the behavior depends on the
browser version.

Before proposing a fix, check for work already in flight: `git branch -a`,
open PRs, and Linear issues on the same symptom.

## 7. Report

Put these in order: **Verdict** (cause and owner, one or two sentences) →
**Affected** (users and sessions, platforms and versions, who is _not_
affected) → **Timeline** of one representative session (UTC; trigger,
symptom, what the SDK did, outcome; quote trace lines) → **Evidence** (stats
deltas plus SDK `file:line`) → **Why now** (the version or platform change at
onset, and the control group) → **Improvements** (SDK changes with file
pointers, customer mitigations, Linear follow-ups in `REACT`/`RN`/`VID`, and
missing telemetry). With several cases, give each its own Timeline and its
own answers to the customer's questions.

Keep customer identifiers (app, user and call ids, device names) in the
report to the user. Never put them in commits, code or public PRs.
