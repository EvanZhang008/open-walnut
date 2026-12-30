# Logs and debugging

Where every log lands, the log investigation toolkit, the stall flight recorder, debugging send latency, and debugging the Claude Code CLI itself.

_Moved from the root `AGENTS.md` on 2026-11-11; the root file keeps a one-line summary of each rule._

## Frontend logging

Use the structured logger (`log.info('subsystem', 'message', { sessionId, taskId })`): never raw `console.log`. IDs must be **full, never truncated** so `grep <sessionId>` traces across browser + server. The logger routes through `console.log`/`warn`/`error` which the browser-logger monkey-patch forwards to `/tmp/open-walnut/`. Never use `console.debug` (invisible to forwarder).

## Where logs land (browser crashes included)

| What | Where |
|---|---|
| Server structured JSON (+ forwarded browser console) | `/tmp/open-walnut/open-walnut-<date>.log`, a link to the file in `~/.local/state/open-walnut/logs/server/` (kept across reboots, 3 days): filter browser lines with `jq 'select(.subsystem=="browser")'` or `open-walnut logs -s browser` |
| A colored copy of each line | the server's stderr (a launcher's redirect file, or the terminal). Unless stderr is a terminal, the long-running server hands each line to a writer thread through a shared ring (`src/logging/terminal-sink.ts`): the loop makes no write, and lines keep reaching the file while the loop is held. Lost from this copy: what the writer had not written when a SIGKILL, an OOM kill or a native crash ends the process (normally nothing; at most 4 MB of ring plus 32 MB waiting when stderr was behind), and, when stderr takes nothing for 32 MB, the oldest waiting lines, with a line saying how many. A hang ended by SIGKILL also loses up to the last 2 s of the JSON file above, which the loop flushes |
| Every HTTP request (method/path/status/ms/reqId) | same file, `subsystem=web` (request-logger middleware) |
| Uncaught JS exceptions / unhandled rejections / React render crashes | forwarded as `subsystem=browser` `[uncaught]` / `[unhandledrejection]` / `[react]` / `[error-boundary]` entries. Delivery: WS RPC when connected; REST `POST /api/browser-logs` fallback when WS is down (e.g. crash before mount) |
| Daemon logs | `~/.cache/open-walnut/daemon-d-*.log` (the daemon's own dir; `/tmp/open-walnut` on an install whose daemon still runs from there). `scripts/walnut-logs.sh daemon <sid>` reads both |
| Server exit trace | `~/.local/state/open-walnut/logs/exit.log` (the kept log dir, 8 MB at most); `/tmp/open-walnut-exit.log` links to it, so a writer of the old path (an ephemeral server's exit record) adds to it. A host replica keeps its run dir's `exit.log` (under `$HOME`, which a reboot keeps) |
| Incidents (`/api/incidents`, the bell) and their evidence | `~/.local/state/open-walnut/logs/incidents.json`, the bundles in `incidents/<sessionId>-<ms>/` and the browser's evidence in `client-evidence/` (30 days and 1 GB per folder); their old places under `/tmp/open-walnut` link to them |
| Phone app logs (`POST /api/v1/client-logs`) | `~/.local/state/open-walnut/logs/ios-client/<device>-<day>.log` on the box the phone talks to (the cloud companion, or the Mac): the kept log dir, which a reboot does not empty, 30 days and 1 GB at most (`src/lib/kept-log-dir.ts`). `/tmp/open-walnut/ios-client` links to it |
| How each scroll of the Threads list went on the phone (late frames, the longest, empty cards; numbers alone) | lines `org: threads scroll` in the phone app logs (`OrgScrollRecord.swift`); `bun scripts/ios-perf/phone-scrolls.mjs` on that box sums them up by build |

Besides them, the **kept log dir** `${XDG_STATE_HOME:-~/.local/state}/open-walnut/logs` holds the logs that must
outlive a reboot (`src/lib/kept-log-dir.ts`): on a cloud host /tmp is a tmpfs, and the companion's
reboot for a kernel update on 2026-12-10 emptied every phone log it held. An isolated server keeps them
in its own log dir. On a Mac the server excludes the kept dir from Time Machine (`tmutil addexclusion`,
the sticky kind): its day logs are hundreds of MB, and a backup of logs restores nothing anyone needs.
`tests/core/kept-logs-class-ratchet.test.ts` fails when a new name under the log dir is not classified
as scratch or kept.

Two dirs, chosen apart (`src/lib/daemon-dir.ts`; `scripts/lib/daemon-dir.sh`, which
`walnut-logs.sh` sources, is its sh twin, and `tests/scripts/daemon-dir-sh.test.ts` runs both on
the same cases):

- **The log dir**, the server's scratch (pasted pictures, live streams, terminal sockets, and
  links to the kept logs): `/tmp/open-walnut`, where the system's temp cleanup removing what nobody touched for
  days is wanted. It belongs to the first Unix user who starts Walnut on a machine; anyone else's
  Walnut uses `~/.cache/open-walnut` (its old exit trace place is `exit.log` inside it, now a link
  to the kept one), and so does everyone's where `/tmp` cannot be written. No start may need the temp
  dir (2026-12-30: a released 0.6.53 ended at its start when it could not make `/tmp/open-walnut`;
  `tests/e2e/boot-without-temp-e2e.test.ts` starts a real server with every write there refused).
- **The daemon's dir**, the local session daemon's own files (`daemon.port`, `daemon.pid`,
  `daemon.instance`, `sessions.json`, its sockets, programs, trigger state and logs):
  `~/.cache/open-walnut`, which no temp cleanup empties. It was `/tmp/open-walnut` until
  2026-11-26: the temp cleanup (macOS: files untouched for 3 days; systemd-tmpfiles: 10 days) then
  removed a running daemon's files, and whoever looked for the daemon by them started a second
  one that gave way to the first, so no session started. Nothing that runs is moved: a running
  daemon keeps its dir, so does the dir a login service pins, and so does the dir a daemon wrote
  its files in since the machine booted (its sessions may still run), so an existing install
  changes dir at its next reboot. One with a boot service set up before the move does too
  (`serviceStartDir`: the service moves at its first start since the boot, and its config names the
  home dir from then on, so an older release put back finds it there; a system unit's config stays
  as it is); until 2026-12-30 it kept the temp dir across reboots and updates for good. `/tmp/open-walnut` is still the daemon's
  dir when the home dir
  cannot hold it (its socket paths would be too long, it cannot be written, or its disk is full), and
  for root under another account's `HOME` (`sudo` on macOS). Root in a home of its own, a process with
  no `HOME` (it gets the account's: `src/lib/entry-home.ts`) and a daemon started by hand with no
  `WALNUT_DAEMON_DIR` used the temp dir until 2026-12-30: where it took no write, the server served
  and no session answered. When the dir is emptied while the daemon runs, the socket,
  `bin/walnut` and the program it runs are made again within 15 s (`daemon-door-keeper.ts`; a macOS
  host reached over SSH keeps its program only there and gets it back at the next deploy). The daemon ages
  its own scratch there (old daemons' logs after 14 days, pictures nobody read for 10 days:
  `pruneDaemonScratch` in `src/providers/daemon-core.ts`). A release from before the move starts
  its daemon in `/tmp/open-walnut` whenever it sees none running (after a downgrade, or beside a
  newer server), so the home daemon also holds that dir's instance lock and leaves
  `/tmp/open-walnut/sessions.json` there as a link to its registry
  (`src/providers/daemon-older-release-door.ts`): the older daemon gives way while the home one
  runs, and adopts the sessions that still run once it stopped, instead of cutting them off. The
  dir rule never counts a link as a daemon's file. `agent-gateway.sock` and `bin/walnut` are linked
  there too when nothing is at those names, so the sessions of a daemon that ran there reach the home
  one after a start that moved without a reboot (`/tmp` emptied or full, or a service started by hand).

The server always names the daemon's dir to its daemon
(`WALNUT_DAEMON_DIR`); both daemon builds treat either dir as production. A second user's remote terminal
sockets go to `/tmp/open-walnut/term-<local uid>` on the remote host. 2026-10-30: a second user's server exited at
boot with `EACCES: permission denied, mkdir '/tmp/open-walnut/streams'`.

**"Blank page" triage:** grep the local-date AND previous-day files (UTC timestamps vs local filename!) for `error-boundary`, `\[react\]`, `\[uncaught\]`, and `JSON parse failed`. A repeated crash self-heals via `web/src/utils/crash-recovery.ts` (clears sessionStorage → then walnut localStorage keys + skips one prefs merge); the heals also log `[crash-recovery]`.

## Browser main-thread block reports

`[perf] main-thread block` (`subsystem=browser`) comes from `web/src/utils/main-thread-tracer.ts`:
a 100 ms sampler that reports a wakeup 250 ms or more late, at most 12 a minute per tab. Each report
names what ran in its window: `activePhases` / `endedDuringBlock` (code bracketed with
`tracePhase`), `slowCallbacks` (any timer, frame, WebSocket or MessagePort callback of 100 ms or
more; `port:onmessage` is React's scheduler, so a render). A block nothing traced explains carries
instead (`web/src/utils/block-context.ts`): `draws` (the components that drew in it, top three, from
`countRender`), `domMutations` (child and text changes), `focused` (the window had focus) and
`sinceInputMs` (time since the last pointer, key, wheel or touch input). Such a block is usually
style, layout and paint after a DOM change, a promise continuation, or garbage collection, none of
which runs inside a traced callback.

WebKit timer alignment is not a block. The Mac app's WKWebView aligns a visually idle page's
timers to whole seconds on one fixed sub-second phase per page load, but only timers nested 10
deep. While the page may be in use, the sampler re-arms from a MessageChannel message (nesting
level 0), so WebKit never aligns it. That costs about 10 wakeups a second where WebKit would
coalesce to about 1, so a hidden page, or an unfocused window with no input for 30 s, re-arms
from its timer and lets the browser throttle and align it; focus or input brings the message
back at the next sample. `web/src/utils/timer-alignment.ts` counts aligned wakeups in
`[perf] timers throttled (page idle)` / `timers throttled ended` and never reports them: a quiet
late wakeup (nothing traced, no input in the second before, at most 1015 ms late) is held for one
tick; the next tick exactly one second later makes both alignment and teaches the phase
(`phaseMs`); within the run, a quiet wakeup within 15 ms of that phase is alignment, and so is the
early release of a timer held for the next aligned point. The phase is forgotten when its run
ends, except in the unfocused idle mode, where the next run's first tick is caught by the phase
alone. A block with anything traced, during input, or later than 1015 ms is always reported. A
quiet block is reported one tick late, or on `pagehide`, which also sends it. 2026-11-23: 158
reports in a day in the Mac app, mostly alignment while nobody used the window. Tests:
`tests/web/main-thread-tracer-throttle.test.ts`.

The browser log forwarder folds consecutive identical messages into one line with a `count` field
that keeps only the first line's arguments, so count reports by `count`, not by lines.

## Log investigation toolkit: scripts/walnut-logs.sh

One entry point for digging through Walnut logs (structured JSON at `/tmp/open-walnut/open-walnut-<date>.log`). Needs `jq`.

```bash
scripts/walnut-logs.sh diagnose [sid] [mins]  # ⭐⭐ START HERE for "message is slow": auto-labels each send's cause
scripts/walnut-logs.sh busstorm [sid] [mins]  # ⭐ streaming fan-out per subscriber (verify interest-set / spot a storm)
scripts/walnut-logs.sh trace <sid>       # per-message timeline dispatch→RPC→enqueue→route→delivered + Δms/hasPipe/path
scripts/walnut-logs.sh pipe <sid>        # hasPipe / lifecycle transitions: why a send was queued
scripts/walnut-logs.sh session <sid>     # full timeline for a session
scripts/walnut-logs.sh delivery [sid]    # message enqueue→delivered latency (deliveryMs)
scripts/walnut-logs.sh slow [ms]         # deliveries slower than ms (default 3000): find lag
scripts/walnut-logs.sh daemon <sid>      # which daemon-d-*.log serves a sid
scripts/walnut-logs.sh jsonl <sid>       # tail the session's CLI .jsonl stream
scripts/walnut-logs.sh file <substr>     # ⭐ ONE timeline for ONE file: reads + writes + refusals + the editor's decisions
scripts/walnut-logs.sh stalls [mins]     # ⭐ "the server froze": stall flight records (verdict, loop CPU vs hold, GC, paging) + kept CPU profiles, and the short holds with their slices
scripts/walnut-logs.sh req <id> | task <id> | errors [n] | tail [n]
```

**When the whole server froze, run `stalls` before anything else.** The stall flight recorder
(`src/core/stall-recorder.ts`) keeps a CPU profile of every hold of 2 s or more and tags it with a
verdict; `bun scripts/stall-profile-summary.mjs` (newest profile, or a path) prints the functions
the loop was in during the hold, with file:line. `cpu` means Walnut code held the loop, also on a
busy machine (`loadStretched: true` then says the load made it longer). Fix that code first. A
record whose verdict is the machine's (`starved`, `paging`) is written as `event-loop stall flight
record (machine)`: the `eventloop.starved` alarm judges those, so the log alarms count only Walnut's
own (`src/core/stall-cause.ts`). The
hold itself (`holdCpuMs`, `holdFromMs` to `holdToMs` around the deadline) runs from the last CPU
checkpoint before the deadline to the first one after it; checkpoints are the previous probe tick and a
100 ms timer, so a stop is a gap between two of them. The rules (`holdVerdict` in `src/core/stall-recorder-hold.ts`): the thread ran a
stall's worth of CPU (250 ms) in the hold and the kept profile, when it sampled the hold, mostly
shows code there (`profileHold`, with its top frames; time the sampler missed counts as nothing and
`coverage` says how much it saw); or it ran 250 ms up to the probe (`afterHoldCpuMs` is the part
after the hold, `profileAfter` the profile's view of it), counting only the part after the span when
it ran under half of a span of 250 ms or more, and only past the largest turn the loop ran normally
(`baseTurnMs`) when the span was shorter than that; or it ran 60% of the window. The first two count
only the CPU past the backlog of time the loop did not run its work: a pause right before the hold
(`afterWaitMs`) or between the hold and the probe (`afterHoldPauseMs`), each a second or more the
thread ran under a tenth of and under 250 ms in, in poll or not (more is a block load stretched, not
a pause), a wait in poll inside the hold of a second or more or most of it (`loopIdleMs`), a span
the thread barely ran in. Each owes twice the loop's own rate in its normal turns over the 10 s
before (`baseCpuShare`; read further back, up to a minute, when blocks and pauses filled those 10 s)
times its length, and all of its CPU when that rate is unknown. Trust the profile's functions only
for `cpu` or `gc`: profiles sample on a wall clock, so a `starved` thread (runnable, not run, and
with little of its own to run: the loop thread ran a few ms of the hold) is sampled wherever it
stopped. `starved`, or `paging`/`off-cpu` with a large `decompressions` or `swapins` count, is the
machine (CPU load, memory) rather than a Walnut code path, except one `off-cpu` that is Walnut's
whatever the memory counts: the load was under the cores, the sampler stayed on time through the
hold (`coverage` 0.8 or more) and most samples sit in a blocking native call (`profileHold.syncCallShare`: a `*Sync` fs or child-process call, `spawn`, a
SQLite statement). The machine ran the process, and the loop waited inside its own synchronous
call; the kernel made that call slow, Walnut made it on the loop (2026-12-09: 6.8 and 8.2 s holds
in the trigger tick's state writes, at load 5 to 7 of 14 cores, used to read `starved`). The recorder costs the loop thread 1.7 to
4.8 ms of CPU a second when idle, 3 to 10.6 ms in a loop of 1 ms timers, 7.7 to 19.6 ms in a loop
reading a socket (measured 2026-10-07 against no recorder).
A `starved` record, or one at load1 over the cores, names who had the CPU in `topCpu` (one sample off the loop as the hold ends, 8 s deadline, at most every 10 s, taken at `at`; `src/core/stall-recorder-top.ts`): the top 8 by CPU (`cpu`, `rssMb`, `etime`, `cmd`, `own` self/child/descendant), plus `busyCount` and `busyCpuPct` over 5%.
`source` is `top` (Linux, current CPU from top's second frame) or `ps` (macOS recent; Linux lifetime, when top fails). `cmd` is the executable's name plus only a script file or `-m` module, never arguments. A sample not back in time follows as one `event-loop stall top processes` line naming its records' `holdStarts`.

A short hold (250 ms up to a whole profile's threshold) keeps a slice of the profile instead of
the window: the samples inside the hold and 50 ms either side, as a small profile of its own
(`slice-<time>-<gap>ms-<id>.cpuprofile` in the same folder, 4 to 60 KB), and an `event-loop short
hold flight record` line with `holdId`, `gapMs`, `holdMinMs`, `threadCpuMs`, `sampledMs`, the
heaviest `stacks` (the frame on top first, then its callers) and `slice`. The line has a name of
its own so that nothing reading `event-loop stall flight record` takes a short hold for a stall of
a second or more. The record also carries what the whole process counted in the gap,
`majorFaults`, `minorFaults`, `involuntarySwitches` and `voluntarySwitches` (on macOS a page taken
back from the compressor or the swap file is a minor fault, the involuntary switches hold the
waits inside the kernel too, and a read from disk sleeps as a voluntary switch, so the two kinds
tell a wait for the disk from a wait for memory), and the machine's `load1`. The probe looks once
a second and cannot find these,
so the recorder's 100 ms checkpoint timer does: two of its runs `gapMs` apart (250 ms or more)
mean the loop was held between `holdMinMs` (the gap less the timer's 100 ms) and `gapMs`. So
`holdMinMs` of 250 or more is a hold of 250 ms for sure, and under that it may have been one of
150 to 250 ms; `stalls` counts the two apart.

What a gap was is judged before anything is kept (`judgeGap` in `src/core/stall-recorder-short.ts`).
It is a hold when the thread ran its own code, or the profile sampled code on it, for half of
`holdMinMs`. A gap with neither is no hold: the process was stopped (`shortHoldsUnseen` in the
hourly `stall recorder stats` line), or other processes had the CPU (20 or more involuntary
switches in the gap, `shortHoldsStarved`). Two such gaps still keep a record with their counts and
no slice, because the loop may have waited for its own memory where the sampler takes nothing:
- `reason: "unsampled-faults"`: the process took many page faults in the gap, 4 major ones or 256
  minor ones beyond what the thread's CPU explains (80 a ms on macOS, 512 on Linux).
- `reason: "unsampled-kernel-wait-or-starved"`, macOS only: the gap reads starved. There a wait
  inside the kernel for a few pages back from the compressor or the swap file adds involuntary
  switches and few faults, so the counts cannot tell it from a thread kept off the CPU; read the
  record's `memoryPressure`, `load1` and `voluntarySwitches` to tell. At most 10 an hour
  (`shortHoldsStarvedRecords`), apart from the holds' own cap; on Linux a starved gap is only counted.

The hourly stats line also says what the gaps that kept nothing looked like, so the floors above
can be set from real hours: `shortGapsNotHeld: { starved, unseen }`, each with `n` and the largest
`gapMsMax`, `majorFaultsMax`, `minorFaultsMax`, `involuntaryMax` and `voluntaryMax` since the line
before. The line is written every hour and once more when the recorder stops, so a server that
is restarted within its first hour still leaves its numbers. A gap the machine slept through (the
wall clock ran a second or more past the monotonic one) is counted as `shortHoldsSlept`.

`slice` is null and `reason` says why when no file was written: the two above, `window-too-large`
(a window of over 12,000 nodes is not indexed), `no-samples`, `too-large` (the slice was over
256 KB), `past-hourly-bytes` (a hold of 500 ms or more once the hour's 2 MB of slices are used:
its record still has the stacks) or `write-failed`. When the window of a short hold is kept whole anyway (a long stall in
the same minute), its record names that file in `profile` and no slice is written.

The same id is on the stall lines of the hold's span (`holds: [{ id, gapMs, cap?, unfiled? }]` on `event-loop
stall detected (histogram)` and `event-loop blocked (probe late)`) and in the slice's name. An id
on a stall line may have no record. The gap was judged no hold (unseen or starved); or it came
past the hourly cap, or past what one window keeps (60 holds, 240 gaps), and was only counted; or
it lies inside a stall whose whole window was kept, and that stall's record is its record (its
`holdIds` name it); or the process ended before the window rotated (records are written when the
window ends, up to a minute after the hold). `unfiled: true`: it was noted before the first profile
window began, so it keeps no record of its own.
`cap` says what the hourly cap did, per hold: `past`, the hold was cut and the cap
kept no record of it; `full`, the hold was not cut yet when the line was written and the cap was
full then, so it keeps no record unless a slot frees before its window rotates. No `cap` is not a
promise of a record: a hold cut after the line was written may still go past the cap, and the cap
line (`event-loop short holds past the hourly slice cap`) names the first 30 of those by id in
`holdIds`.

A slice holds function names, where each function is (a file's url, line and column) and sample
times, and nothing else. Limits of their own: 200 files, 16 MB, 3 days, and 30 records or 2 MB in
any hour, and 20 more records that only a hold of 500 ms or more may take,
so short holds do not use up the hour for the long ones; past that the holds are counted in one `event-loop short holds past the hourly
slice cap` line. `stalls` lists a starved gap's record as `unsampled gap` and counts it apart.
Both lines belong to the stall alarms (`STALL_LOG_LINES` in `src/core/health-monitor/alarms.ts`),
so their number raises no log alarm. `WALNUT_STALL_SLICES=0` turns the slices off alone.
`bun scripts/stall-profile-summary.mjs <slice>` reads a slice as it reads a profile.

The shorter stalls (250 ms and up) are also the `event-loop stall detected (histogram)`
lines, one per 5 s window (`src/core/event-loop-monitor.ts`). Read `heldBy` first, on this line and
on `event-loop blocked (probe late)`: what held the loop (`heldByOf` in `src/core/stall-cause.ts`).
It is the blocking call that covers 70% or more of the hold (`runtime fullGC`, `sqlite COMMIT
rows.batch`), else `flight record <id>`, the longest hold's: look for the id as `holdId` on a short
hold's record or in `holdIds` on a stall's (`stalls` prints both). `null` means nothing named it, or
the hold keeps no record (`cap`, `unfiled`). A call is matched by its length, not its place: a
different call nearly as long in the same window can be named. `loop` counts the lines by `heldBy`;
one with none, or from before the field, is counted as `open: <suspectSection>`.

`suspectSection` is the longest-open
critical section, or `boot` when none is open in the first two minutes after start (`sinceStartS`);
an open section only means the stall fell while it ran, so read `openSections` (wall vs the loop
thread's CPU; `sectionAwaiting` when it mostly waited) and `closedSections` (those that ended inside
the window). A section's `loopCpu` is everything the loop ran while it was open, not its own work:
a section that awaits 14 s on a loop busy half the time shows 7 s (2026-11-25: change-watch showed
4.7 s a run, about 10 ms of it its own). What used the CPU is in the kept profiles. `loopCpuMs` is the loop thread's CPU in the window: `offCpu: true` (under half the
stall) means no Walnut code burned the CPU to hold it that long, so it is the machine (`invCtxSwitches`) or a
blocking call the kernel kept waiting (a synchronous fs call shows in the kept profile, not here) (`blocking`: the synchronous SQLite and child-process calls of 20 ms or more, with
their call sites). `stalls` counts the `offCpu` windows.

What `blocking` names, on both stall lines and on `loop thread sampled in a slow call`
(`src/core/blocking-calls.ts`):

- `kind`: `sqlite`, `spawn` (the synchronous part of a child start) or `runtime`: what Walnut asks
  of the runtime on the loop itself, `what` `fullGC` (the memory ledger's collection),
  `heapStats` (a walk of the heap by type) or `heapSnapshot` (the route that writes one).
- `label`: the session write section the call ran in (`tracker.update-record`,
  `prompt-jobs.pass-batch`; the caller of `transactionWhenFree` names it, literals only,
  `tests/core/session-write-labels.test.ts`). The stack often cannot name that caller: bun drops
  the frame of a call in tail position. `unlabelled` is a caller built before the label (a plugin
  bundle is not type checked), said once by `session-db: a write section was called without its
  label`. A few labels name a wrapper with several callers (`handed-sessions.in-store`,
  `held-lines.write`), not the operation. The 10 minute `sqlite calls over the loop budget` line
  gives each site's heaviest call's `label` too.
- `store`: the database file's name, never its folder. `otherCopy: true`: the call came through
  another copy of `src/lib/sqlite.ts` (a plugin bundle carries its own core); those calls also
  count in the 10 minute `sqlite calls over the loop budget` line and the rows meter, and the
  first 90 characters of their SQL are logged as the main copy's are, so a plugin that writes
  values into its SQL text puts them in the log.

`sqliteUnderThreshold: [{ store, n, ms, otherCopy? }]` counts the outermost SQLite calls under
20 ms, per store, so a hold made of hundreds of short reads names them. Read it against the
line's own length: on the histogram line it covers the whole 5 s window, so it is mostly the
server's usual traffic (a 400 ms stall made by something else still shows the window's reads);
on the probe line it covers the lateness rounded out to 100 ms buckets, so its `ms` can pass
`lateByMs`, and a lateness over 12.8 s is cut to the last 12.8 s. `n` counts timed calls: each
step of an iterate is one, and a session write section is five (two pragmas, BEGIN, the
transaction, COMMIT). A store first seen after 32 others is counted under `(more stores)`.

`sleep: { sleptMs?, wokeAgoS?, skewMs? }` marks a line near a sleep, its milliseconds kept as they
were: `sleptMs` is the whole length of the sleeps that ended in the line's span or the two minutes
before it (a night that ended 30 s ago reads its hours), `wokeAgoS` how long ago the machine last
woke when that is within the two minutes (`src/lib/sleep-ledger.ts`), `skewMs` how far the span's
wall clock ran past its monotonic one when that is 250 ms or more but under the 5 s that drop the
span as sleep. A dark wake's catch-up of timers and polls reads as a stall of the loop; read such
lines apart.

**"Who overwrote my file?" starts with `file <path-substring>`.** Every read logs `file read`
(status 200/304, the hash the client now holds, the token it quoted, `track`, size, ms), every
write logs `file write` (writer user/live/merge, origin, hash before/after, the token presented,
size before/after, `shrankBy`), and every refusal logs `file write refused` with a `reason` that
matters: `stale-lock` is the guard working (two writers raced, the editor will merge), while
`unlocked-machine-write` means a client bug reached the server and should be ZERO. The browser side
logs `[file-editor] buffer installed` (which path replaced the buffer, the generation, the lock
before and after) and `[file-editor] live write sending` (`armedMs`, `armedGen` vs `currentGen`), so
the causal chain reads in order: a read teaches the editor a hash, the lock advances, a write goes
out under it. That chain is exactly what the 2026-09-05 stale-write-back incident had to be
reconstructed by hand from three message shapes across two files. A `live`/`merge` write with a
large `shrankBy` is that bug's signature.

**When a user reports "message send is slow", run `diagnose <sid>` first.** It pairs each message's enqueue→route→delivered by `messageId` and prints a labelled cause per message + p50/p90, so you don't hand-grep. Labels it distinguishes (these are the known distinct root causes: don't conflate them):
- **BUG D: mid-turn stall**: `injectMidTurn` on a stale `hasPipe=False` (remote sessions). The felt 30 to 50s QUEUED. Fixed by delegating to processNext; if this label reappears, the fix regressed.
- **EVENT-LOOP STARVATION**: dispatch→enqueue blocked. Was caused by streaming fan-out to global subscribers; fixed by the event-bus `interest` set. Cross-check with `busstorm`.
- **SLOW RESUME**: CLI dead, cold `--resume` path (inherently slower, not a bug).
- **SLOW DELIVER / STUCK**: catch-alls; fall back to `trace`/`pipe` for the timeline.

Both `diagnose` and `busstorm` default to a **30-min window** (so old historical stalls don't masquerade as "happening now"); pass a 3rd arg `mins` (e.g. `120`, or `0` for all-time) to widen it. Timestamps are UTC.

Message-send latency is logged as `message delivered {deliveryMs, path, messageId}` at every delivery point (`path` = stdin / mid-turn / resume). `messageId` (`qm-…`) is the cross-layer request id: grep it to trace one message end-to-end.

## Debugging send/delivery latency (quick refs)

**Debugging send/delivery latency (quick refs):**
- Both local (`__local__`) AND remote sessions go through the daemon / `RemoteSessionManager`. There is no separate "local" transport: don't assume a stall is SSH-specific.
- Logs: structured JSON at `/tmp/open-walnut/open-walnut-<date>.log`: but **timestamps are UTC** while the **filename is local date**, so a UTC-morning event lands in the *previous* local-day file. Filter by the UTC prefix, not the filename date.
- Daemon's own logs: `<daemon dir>/daemon-d-*.log` (JSON; the daemon dir is `~/.cache/open-walnut`, or `/tmp/open-walnut` where a daemon already ran there since the boot: the server's start line names it). `state_transition` + `reconcile-adopt` show the long-running process being re-adopted across daemon restarts (proof of long-running CLI).
- Measure end-to-end honestly: `browser [send] dispatching` and `web session message via RPC` share the **same server-logger clock**, so pair them by `sessionId` (not by external `date`/bash time). Stages: `dispatching`→`session message via RPC`→`message enqueued`→`messages batched`→`message delivered`. The `deliveryMs` field only covers enqueue→delivered, so it *misses* any pre-enqueue event-loop lag.
- `scripts/walnut-logs.sh diagnose [sid] | busstorm [sid] | trace <sid> | pipe <sid> | session <sid> | delivery [sid] | slow [ms] | daemon <sid>`: see the log-toolkit section below. **For "send is slow", start with `diagnose <sid>`: it auto-labels the cause (Bug D mid-turn stall / event-loop starvation / slow resume).**

## Who reads the Threads view

With every `memory sample` (one per 10 minutes, logged just before it) comes one `node view readers`
line, unless nothing read since the last. For each reader of the shared Threads view (the labels, and
whose each is: `src/core/org/node-view-readers.ts`) it says the `reads`, the views `computed` and their
`computeMs`, and the kept views' `tree` reads and their `treeMs` since the line before (wall time, awaits
included). Readers with nothing new are left out; `unlabeled` is a call that names none. Labels and
counts only.

`above-status`, `above-list`, `above-sweep` and `above-held` are one read (`thread-popup.ts`
`poppedIndex`: the threads of the tasks below a node), told apart by who asked for it. Older builds
say `threads-above` for all four, and count `thread-states` (the Board's cards) under `web`.

Beside the line, the sample's `nodeViewAround` says why views were computed (`miss=`, `aroundWhy=`).

`miss=threads:N` is a node whose list of threads was replaced. The sample's `threadsWritesBy` says who
replaces them: the five callers that changed threads most, each with the functions above it
(`dbMutateThreads<mutateThreads<...` a write, `sweepClosedThreads` the delete of threads closed for a
week, `syncFromJson<...` a threads file changed outside and read back in, whoever read it then).

- **It counts since the server started**, as every `...By` of the sample does, while `miss=` counts since
  the sample before. To hold one against the other, subtract two samples of the same server run.
- **One write can cost several misses**: each kept view of that node is computed again.
- **Not counted**: a write that changed nothing, the first import of the files into the database, a commit
  by another process, and, with the database off, a file changed outside.

## How much the server writes to disk

A file written over with the text it already holds takes no space, so no disk alarm rings; it wears
the SSD and feeds the file system's event log. 2026-12-09: the live server wrote 89 GiB in a day
(the kernel's count for its process), with its data files no larger at the end.

- **The day's total**: each minute row of the health monitor (`WALNUT_HOME/local/health-monitor/minutes-<UTC day>.jsonl`)
  carries `process.disk_written_mb`, what the server's process wrote in that minute (macOS
  `proc_pid_rusage`, Linux `/proc/self/io`), and `process.disk_written_gb_24h`, the last 24 hours of
  it. The alarm `disk.written` rings over `DISK_WRITTEN_BUDGET_GB` (`src/core/health-monitor/alarms.ts`)
  and opens its fix task. A process's last minute before it stops is not counted.
- **Which files**: every `memory sample` log line (one per 10 minutes) has `diskTop`: what the shared
  write helpers and each database's WAL wrote since the line before (`all=`), what the helpers left
  out because the file already held the text (`same=`), and the kinds of file that took the most
  (`projections/tasks.json=75.8MB/57`). Its `kernel=` is what the kernel counted for the process over
  about the same ten minutes (read once a minute; left out until the second reading, the first being
  the start's): `kernel` well above `all` is writes nothing names yet. Files written another
  way (a download, a copy, a log) are in the process's total only (`src/core/observability/disk-writes.ts`).
- **A burst names itself**: a minute over 200 MB logs one warn `disk: this process wrote a burst to
  disk this minute` (at most one per 10 minutes) with what the helpers named in that minute and the
  files held open for writing that grew in 2 s (`grewWhileOpen`, `src/core/observability/disk-burst.ts`).
- **SQLite on Apple silicon**: a checkpoint's 4 KB page written into the database file costs a whole
  16 KB memory page (sequential WAL appends cost what they write). The checkpointer counts a copy by
  the distinct 16 KB groups it writes, and there checkpoints a file at most once per hour (a restart
  does not start the hour again) unless its WAL holds 8 times its threshold, so a page changed many times is copied once
  (`src/core/sqlite-wal-checkpoint.ts`). A row keyed by something random takes an index page of its
  own: begin the id with the time (`src/lib/time-ordered-id.ts`). Which table or index the pages are:
  the page numbers in the `-wal` joined with `dbstat`; what a statement costs: `tests/helpers/wal-cost.ts`.
  A stop that a restart follows leaves the WALs to the next server instead of copying them all at the
  close (`src/lib/exit-leaving-wals.ts`): a `.sqlite` file copied by hand needs its `-wal` beside it.
- **A start costs about 0.9 GiB on a new build** (the host servers' packages for every platform, the
  process manager's binary, the plugin bundles), so the number of deploys in a day is part of its total.
- **The rule for a writer**: write a file through `writeJsonFile`, `writeTextFile` or `updateJsonFile`
  (`src/utils/fs.ts`), which leave a file alone when it already holds the text. A store that changes
  many times a minute keeps its small hot part apart from its large cold part, or gathers its changes
  and writes them together; an export compares its rows without its timestamp before it writes.
  A file that only this process reads while it runs (the task and session lists under
  `cache/projections/`, a session's first-paint view) is asked for through `createSpacedWrites`
  (`src/utils/spaced-writes.ts`): written at once the first time, then at most once per gap with
  the newest content, and at the server's stop; its readers get the newest from memory meanwhile.
  Guards: `tests/utils/write-unchanged-skip.test.ts`, `tests/e2e/disk-write-budget.test.ts`,
  `tests/utils/spaced-writes.test.ts`.

## Debugging the Claude Code CLI (stuck or silent sessions)

When a session goes `idle` with no output, gets stuck mid-turn, or the CLI appears hung, check **Claude Code's own trace log**. Walnut passes `--debug` to every `claude -p` spawn by default, so this log is always available.

```bash
WALNUT_CLAUDE_DEBUG=0 bun run dev:prod    # opt out if you need to
```

The flag is added in `src/providers/claude-code-session.ts`. Works for both local and remote (daemon) sessions; args are forwarded through the daemon unchanged.

**Where logs land:**

| Session type | Path |
|---|---|
| Local | `~/.claude/debug/<claude-session-id>.txt` |
| Remote (daemon on clouddev etc.) | `~/.claude/debug/<claude-session-id>.txt` **on the remote host** |

A `latest` symlink in the same dir always points at the most recent file.

```bash
tail -F ~/.claude/debug/latest                         # follow local
ssh clouddev tail -F '~/.claude/debug/latest'          # follow remote
```

**Verbosity knobs** (also env vars: export them before `bun run dev:prod`; for remote, set them where the daemon was started):

- `CLAUDE_CODE_DEBUG_LOG_LEVEL=verbose`: include high-volume diagnostics (statusLine, shell, cwd, stdout/stderr). Default is `debug`, which filters those out.
- `CLAUDE_CODE_DEBUG_LOGS_DIR=/some/path`: override the `~/.claude/debug/` directory.
- `OTEL_LOG_TOOL_DETAILS=1`: capture full tool input/output in OTEL spans (separate from the `--debug` file).

**CLI flags** the fork supports (in case you want to invoke `claude` manually to repro):

- `--debug` / `-d`: enable debug mode (what Walnut injects)
- `--debug-file <path>`: write to a specific file (implicitly enables debug)
- `--debug-to-stderr` / `-d2e`: write debug to stderr instead of a file

The implementation lives in the CLI's `src/utils/debug.ts`: `logForDebugging()` is called throughout the CLI. All flags are already compiled into `fork-2.1.88`; no rebuild required.

## The "malware reminder" on every file read

If you're seeing `<system-reminder>Whenever you read a file, you should consider whether it would be considered malware…</system-reminder>` appended to every `Read` tool result, that's **not Walnut**: it's `@anthropic-ai/claude-agent-sdk`'s `CYBER_RISK_MITIGATION_REMINDER`. The SDK injects it unless the active main-loop model is in a hardcoded exempt set. Upstream only lists `claude-opus-4-6`; newer models (4.7, Sonnet, …) get the reminder on every read, eating context.

We keep a bun patch at `patches/@anthropic-ai%2Fclaude-agent-sdk@<version>.patch` (listed under `patchedDependencies` in `package.json`) that **disables the reminder for all models**: it rewrites the ternary `X4z()?j4z:""` in the minified bundle to just `""`, so no file read ever appends the reminder regardless of main-loop model. `bun install` applies it. When bumping the SDK version: run `bun patch @anthropic-ai/claude-agent-sdk`, re-apply the edit to `node_modules/@anthropic-ai/claude-agent-sdk/cli.js` (grep for `considered malware` to locate the template literal, then find and rewrite the ternary that conditionally appends it), and save it with `bun patch --commit @anthropic-ai/claude-agent-sdk`.
