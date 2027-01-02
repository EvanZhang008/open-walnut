# The session daemon

Why host-local work belongs to the daemon, the remote session daemon's resilience model, how a CLI is owned and ended, how the daemon is updated, and why CLI crons are directory-scoped.

_The root `AGENTS.md` keeps a one-line summary of each rule._

## Design principle: host-local work belongs to the daemon, not the server

**Every host does its own work through its daemon; the walnut server stays a lightweight
coordinator.** If a computation only touches files/processes on ONE host (parsing that host's
session JSONLs, reading file contents, running git), it runs IN THE DAEMON on that host, and
only the (small) result crosses the tunnel: never the raw bytes, and never "N RPCs per file".
Ship data to the server on demand, at the granularity the UI actually consumes (a list, ONE
file's diff), not wholesale.

**The same split applies to RUNNING things, not just reading them: the server is the API, storage,
delivery and UI plane; a clock, a poll loop, a check script, anything that executes on a host, runs
in that host's daemon (precedents: walnut-trigger, `docs/plan/walnut-trigger.md`; a plugin's jobs, which
the daemon of the machine the user picked runs as processes, `plugin-jobs-v1`, `src/providers/plugin-jobs-core.ts`). Offload to the
daemon whenever the work can live there.**

**If a feature can be self-managed, self-manage it in the daemon; when it cannot, go to the
leader.** A host keeps a read copy of what its sessions need, answers reads from it, writes its
own things first and journals them for the leader. The leader is the Mac (the primary); while
the Mac is away, the cloud companion leads instead when the user allows it, fenced by an epoch
the daemons hold, and the Mac takes the lead back when it returns (`docs/plan/walnut-control-plane.md`,
`src/providers/leader-core.ts`, `src/core/leader/`). Only what a host cannot answer alone (a
session on another host, a task outside its copy) goes to the leader.

**A machine that just woke takes a host back only once it woke for real, or stayed awake for
5 minutes** (45 s where macOS cannot say which wake it is; `TAKE_BACK_DARK_MS` and
`TAKE_BACK_AWAKE_MS` in `src/core/leader/primary-leader.ts`). It was 45 s for every wake
(2026-12-08) until 2026-12-23: a Mac left idle wakes for its maintenance for 45 s and more, took
every host back as that ended and slept within seconds, so 51 calls on one host timed out in 90
minutes. The last wake is the later of the
sleep ledger's and, on macOS, the kernel's own (`kern.waketime`: a server started in a dark wake saw
no sleep itself). A closed laptop on battery wakes for a few seconds about every minute; a lead taken
back in such a dark wake left the host with a sleeping leader for the minute the companion needs to
take over again. Until the wait is over the Walnut is described to the host, the host's journal is
taken, and the companion keeps the lead; the host's `leader-lost` nudges start nothing, and one look
per host at the end of the wait goes the link's own way (its gates, the journal first) and asks for
the last wake afresh. A machine that knows of no wake claims at once. **A full wake claims at once
too** (2026-12-15, `src/core/leader/machine-full-wake.ts`): macOS lists Graphics among its current
capabilities (`pmset -g systemstate`) only with the display on, never in a dark wake (`DarkWake ...
[CDNP]` in `pmset -g log`), so a lid opened for real takes the host back at its first connect, and a
dark wake that turns into a full one within the wait is seen within FULL_WAKE_LOOK_MS (2 s). That day
all six wakes were lid openings, and for 45 s after each the companion refused the dev host's calls
only the Mac answers (an inbox mark, a host command: `needs_leader`) while the Mac was awake and
linked. A closed lid that sleeps the machine (`AppleClamshellState` and `AppleClamshellCausesSleep`
in `ioreg -r -k AppleClamshellState -d 1`) is never a full wake: a dark wake an app lit up
(`DarkWake to FullWake`, then `Clamshell Sleep`) waits as a dark one. A machine that can never say
(not macOS, no pmset) waits as before and is not asked again; a reading that failed once (a
timeout) is asked again at the next look, and waits 45 s if it keeps failing. The write permission is checked again right before the
claim. Not covered: a machine that sleeps again after it stayed awake that long, or right after a
full wake (the host waits out the companion's takeover as before).
Tests: `tests/core/leader/primary-leader-claim-permit.test.ts`, `tests/core/leader/primary-leader-full-wake.test.ts`.

Why (each learned the hard way): raw-bytes-over-tunnel hits the WS frame kills and the 32MB
read ceiling (whale JSONLs); per-file RPC fan-out floods the daemon socket and starves its
command timeout; and parse work on the server burns the ONE event loop every route shares.
The daemon has local fs + git + CPU right next to the data: a whale parse that took 40-80s
of chunked tunnel reads is seconds host-local.

Precedents: `git.diff` (daemon runs the whole diff host-side), `changes.compute`/`changes.file`
(daemon parses session JSONLs + reads contents host-side, returns a light list / one file),
snapshot-v1 (daemon folds its own stream files), `fs.resolvePath` (path-resolve-v1: the daemon
runs the whole layered path search on its own tree). When adding a feature that reads
session/host data, default to a daemon command + a thin server relay; only fall back to
DaemonFileReader byte-shuttling when the daemon genuinely can't own the work (e.g. cross-host
aggregation). Capability-gate new commands (`daemon-capabilities.ts`) so old daemons degrade to
the fallback path instead of erroring.

**Corollary: a search over host data is host work too, and a per-item RPC loop is the
anti-pattern.** The old path resolver lived on the SERVER and probed the daemon with ~2
`fs.stat` calls per ancestor level (many round trips on a deep path). That can spend the
whole 10s budget on latency, then return a path that doesn't exist, which surfaces as a raw
`ENOENT: scandir` in the Files tree. `fs.resolvePath` (`src/providers/path-resolve-core.ts`) is
the same logic moved next to the data: one RPC, and it can use signals the server never had
(the session transcript, `git ls-files --recurse-submodules`). Two rules it encodes: bound the
CANDIDATE SET, not just the clock (an unbounded suffix list burns the budget on tails that
can't match), and batch: every needle rides ONE `ls-files` call per repo root.

**Order search scopes by cost, not by completeness.** `git ls-files --recurse-submodules` is
the complete answer, but in a repo with thousands of initialized submodules it takes **over a
second regardless of outcome**, while the same pathspec against the superproject index alone, or
a parallel fan-out over just the submodules under cwd, takes **tens of milliseconds**. Since a
path the model mentioned is almost always inside the subtree the session is working in, the
resolver tries superproject → submodules-under-cwd → submodules-under-cwd's-parent →
everything, returning at the first hit, which keeps a typical lookup **around 100ms**. Two things make
this safe to generalize: read `.gitmodules` as TEXT (~2ms; `git submodule status` stats every
submodule and takes seconds at that scale), and skip the whole submodule question outright when
`.gitmodules` is absent: an ordinary repo spawns exactly ONE `git ls-files` and never touches
the submodule path at all.

**A confident wrong answer is worse than an error.** Trimming leading segments is what lets
`repo/src/x.ts` find `src/x.ts`; taken to its limit it also let `no/such/thing.ts` "find" an
unrelated `other/thing.ts` and report `resolved: true`, so the user opened the wrong file
believing it was right. `MIN_NEEDLE_SEGMENTS` keeps at least one directory of context for any
multi-segment reference (a bare `Makefile` is exempt: there is no context to preserve).

**Parse a path reference before guarding or searching it** (`src/providers/path-ref-parse.ts`,
shared by the resolver and both HTTP edges). A path in prose arrives decorated: `` `a.ts` ``,
`a.ts:42`, `a.ts#L10-L20`, `a.ts(42,7)`, a trailing sentence period, Windows separators. Each
one used to become part of the name being searched for, so the file was missed; the position is
now parsed out and returned (`line`/`column`/`endLine`) instead. Two traps this file encodes:
check traversal SEGMENT-wise, not by substring (`mod..old/thing.ts` is an ordinary filename that
a substring check rejects outright), and note that any rule which can DELETE a `..` must run
after every rule that can CREATE one: trailing-noise trimming turned `a/b/..` into a clean-
looking `a/b` and laundered an escape past the safety check. A generated matrix pins that
invariant.

**Never answer a path question with an errno.** `/api/files/list` accepts optional
`cwd`/`sessionId` and, when the requested path can't be listed, resolves and retries, flagging
a stand-in via `requestedPath`. A dead-end error message in a file tree is a bug, not a
diagnosis: degrade to the nearest existing directory plus "couldn't find X".

## The cloud companion is a replica with capabilities, nothing more

(Decided 2026-11-11: the cloud companion is only a replica server with a public capability added. It
must not accumulate logic of its own to maintain, and this failure must not happen again.)
A Walnut server is the **leader** (the Mac) or a **replica**. The cloud companion is a replica like
the server on any host; what it offers on top is a set of **capabilities**, each a flag the box turns
on (`public-door` phones pair, push and voice reach it from the internet; `bridge-door` daemons dial in;
`cloud-exec` it runs its own machine's daemon; `backup-leader` it may stand in for the Mac;
`lead-approvals`, off until a box names it, it keeps the approvals a host's sessions ask for while it
leads that host: `docs/reference/approvals.md`, "While the Mac is away"). Each one is a
manifest in `src/core/capabilities/` (see "Adding a capability" below). Walnut keeps ONE replica logic,
never a second one for the companion:

- **Never ask "am I the companion".** No new `CLOUD_MODE`, `process.env.WALNUT_CLOUD_MODE`,
  `isCompanion()`, `followerKind() === 'companion'` or `placement() === 'cloud'` in a feature, on the
  server or in a client. Ask what you mean instead: `isFollower()` / `role()` (this server is a
  replica, its leader is elsewhere), `leaderAnswers()` (the leader answers now), `hasCapability(<name>)`
  or a `bootPolicy` row (this box offers that door or job). A new optional feature of one box is a new
  capability, on by default only where it ran before.
- **Clients read the same way**: the web and the phone read `role`, `placement` and `capabilities` from
  `GET /api/config` and `GET /api/v1/status` (and the leader presence headers), never `cloud: true` or
  `mode: 'REPLICA'` as "this is the companion"; those two fields stay only for older clients.
- **What may still differ is the link**: how a replica reaches the Mac (the bridge sockets for the
  companion, its daemon link for a host). That lives in the link and front modules, not in features.
- **The ratchet** `tests/core/companion-is-a-replica-ratchet.test.ts` counts every such read per file
  in `src/`, `web/src/` and `ios-native/`, with why each one is still there (the companion's own front
  and queues, which plan slice 5b of `docs/plan/walnut-companion-unified-replica.md` removes, a stored
  value that names the companion, a fact a client is told). A new read fails it; a count may only
  fall. Do not raise a row: convert the read.

### Adding a capability

Adding a capability must stay cheap without weakening security, because some capabilities are
reachable from the public internet. A capability is one
file in `src/core/capabilities/`, and that file is its whole surface:

| Field | What it holds | Kept true by |
|---|---|---|
| `name` | the wire name: `WALNUT_CAPABILITIES`, `serverCapabilities` in `GET /api/config` and `/api/v1/status`, the boot policy line; never renamed | the wire-name check |
| `summary` | one sentence a person reads | |
| `companionDefault` | whether a companion that sets nothing has it: true only for the four that existed before `WALNUT_CAPABILITIES` | the default set is exactly those four |
| `jobs` | the boot policy rows (`src/core/boot-policy.ts`) it turns on for a replica, in table order | every job is a row, owned by one capability |
| `doors` | each socket path it opens: who may open it (`opensWith`), the file that checks the credential (`verifiedIn`) and that check as it reads in the code (`check`) | the upgrade handler reads the path only to look the door up and to test `/ws`; every door branch checks a credential before it hands the socket on; only the listed files take upgrades; a door is shut without its capability; the `check` is in the code of `verifiedIn` |
| `routes` | each HTTP path it mounts that the `/api` device-token check does not cover (an invite code, the Mac's machine token, git's own credential), with the same three fields | everything `server.ts` mounts outside `/api`, and every path `middleware/auth.ts` lets in without a token, is a declared route or named in the test as no capability's, with why |
| `reads` | every file in `src/` and `web/src/` that asks `hasCapability('<name>')` or `useServerCapability('<name>')` with a literal name (a wrapper such as `canStandIn` counts as its own file's read) | the read list must match the code exactly |

To add one:

1. Write the manifest (`companionDefault: false`) and add it to `MANIFESTS` in `src/core/capabilities.ts`.
2. Add its name to `ServerCapability` in `web/src/api/config.ts`.
3. Gate its jobs with `bootPolicy` rows, and add them to `CAPABILITY_JOBS` (and their old truth to
   `OLD_TRUTH`) in `tests/core/boot-policy.test.ts`.
4. Gate its code with `hasCapability`, and declare every door and route it opens.

`tests/core/capability-manifests.test.ts` fails until the manifest names all of it. A box turns it on by
naming it in `WALNUT_CAPABILITIES`.

The security rules every capability keeps:

- **Closed list.** Manifests are compiled in; nothing loads a capability from disk, a plugin or the
  network. A name in `WALNUT_CAPABILITIES` that no manifest has stops the companion's boot, and the Mac
  and a host replica ignore the variable.
- **Off unless named.** The Mac and a host replica have no capability, so no door opens on them. A
  companion that sets nothing has the four it always ran; a capability added later is off on every box
  until the box names it, so an update never opens a new door by itself.
- **Every way in states its credential.** A socket door or an HTTP route outside `/api` names the one
  credential that opens it, the file that checks it before anything else happens, and the check itself.
  The upgrade handler destroys every other socket path; every other `/api` route takes the device-token
  check (`src/web/middleware/auth.ts`).
- **The smallest surface.** What a bridge socket may ask a daemon is the daemon's own allowlist
  (`BRIDGE_ALLOWED_COMMANDS`), never its full command set; a capability that needs more adds the one
  command to that list on purpose, with a test.

## Every host runs a follower server by default

The leader runs a follower Walnut server (`walnut web --replica`) on a host through that host's daemon
(`src/core/host-server/`). It is on by default on each host the leader manages, and the host's switch
(`hosts.<key>.server.enabled`) is the opt-out (`follower-default.ts`). This was the experiment
`follower_on_every_host` (on by default from 2026-11-22, ended 2026-11-24); a stored
`experimental.follower_on_every_host` stays in the config for older releases and is ignored. A failed start
tries again by itself, later and later, and goes to Walnut Health.

- **A stored value is the person's.** Only PUT `/api/host-servers/:hostKey` writes the switch, so a stored
  `false` stays off across upgrades and a stored `true` stays on. A host with nothing stored follows the
  default; nothing is written for it, so a release from before 2026-11-22 reads an unset switch as off.
  The cloud box, a host turned off and a found host waiting for a yes never get one by default. GET
  `/api/host-servers` says whose each value is (`settings.chosenBy`, and `byDefault` on the view).
- **Conditions decide, never a host name** (`eligibility.ts`). A host on only by default, where this Walnut
  never set a follower up (no port kept, its daemon runs none), gets one only where a build of the file runs
  (its platform, the install's proof boot) and it has 2 GiB of memory, 1 GiB free and 2.5 GiB of disk free,
  judged by the smaller of the machine and its container's memory limit (cgroup v2 `memory.max`, v1
  `memory.limit_in_bytes`). The person's own switch and this Walnut's tunnel placed on the host skip the
  gates. Otherwise its view reads `not-eligible` with `gate.reason` (`no-build`, `memory`, `disk`,
  `this-computer`). Free memory and disk are looked at again every 30 minutes; too little memory in total
  and no build for its system wait for a connect, Retry or a newer build; a proof boot that failed is tried
  again every 6 hours. A host row whose link reaches this computer's own daemon process (the hello's
  instance id, `sameDaemonHosts`) is this computer and gets none by default; while this computer's own
  daemon is not linked yet, that is not known, so the host reads `checking`, nothing is installed, and it is
  looked at again soon. A row that is this computer gets none whatever its switch says (a leader switch carries
  such a row: after a switch back, the row the other leader kept for this machine as its host), and its switch
  turned off takes down only a follower of this Walnut there, never this machine's own one service. This computer
  is the daemon's own word first (`__local__`, or the same daemon process); only when that cannot be told (this
  computer's own daemon not linked yet, a daemon that names no process) does the hello's machine id decide, and a
  row so judged is judged again once this computer's own daemon links (`manager.ts connected`). A daemon
  that says it is another process is another machine even when it names this machine's id (a container sharing this
  HOME, a disk image that carried `~/.local/state`): logged once (`manager.ts onThisMachine`).
- **A status read with no answer is no verdict** (`host-server/status-unanswered.ts`): on a link still up, a
  `server.status` that gets no answer (it queued behind other bytes on a thin link) leaves a view that reads
  running as it is, while the report names the very process the daemon said it runs and the last answer
  (a status reply, or a configure reply naming that same running process) is under 2 minutes old. Only a
  deadline that passed with no answer counts this way; an answer, or a refusal made here before anything
  was sent, is a verdict as before. A first-report wait whose reads
  get no answer waits one more window instead of refusing the build. 2026-12-09: after a wake onto a slow
  network the reconcile's wait read "did not answer within a minute", set the view to `error`, and every
  history read of the host's sessions answered from the cache for minutes (the reads gate follows the phase).
- **Nothing happens on a host that is not connected**: its follower starts on the connect the host gets
  anyway (a follower on by default dials nothing; `hostRunsServer` counts only the person's switch and the
  tunnel). The upload is the resumable one on connections of its own, with no deadline, and hosts on by
  default install one at a time (a host the person turned on never waits in that line). A start that fails
  runs again by itself, later and later (`try-later.ts`; a config change elsewhere does not hurry it), never
  touches the daemon link or the host's sessions, and raises one Walnut Health item per host
  (`health-item.ts`). On a host on only by default, the follower is stopped after the failure, and after the
  last step of the ladder (60 minutes) Walnut stops trying by itself until a newer build, a reconnect or
  Retry. A host on by default that waits for its host or a newer daemon, or is not eligible, is not listed
  as a problem in Settings nor as a replica.
- **On a machine that handed the leader over**, the follower also serves that machine's console at the
  address its leader served (a second listener, `src/replica/console-door.ts`), the console being a device
  of the new leader. Nothing in the daemon changes for it: the follower reads a console file beside the
  machine id. Detail: [The old leader's console](./leader-switch-console.md).

## Topology, files, CLI lifecycle and delivery paths

**Topology:** walnut (Mac) ←ssh tunnel→ daemon (remote bun binary) ←spawn→ `claude -p` CLI. Goal: tunnel/daemon crashes don't lose sessions.

**Remote files:** `<daemon dir>/sessions.json` (registry; the daemon dir is `~/.cache/open-walnut`, or `/tmp/open-walnut` where a daemon from before 2026-11-26 still runs or the home dir cannot hold it: `src/providers/remote-daemon-dir.ts`), `/tmp/open-walnut-streams/<sid>.{pipe,jsonl,pgid}`. JSONL is source of truth.

**CLI lifecycle (READ THIS: easy to get wrong):**
- `claude -p --input-format stream-json` is **LONG-RUNNING**, NOT per-turn. One CLI process stays alive across many messages, reading new input from its FIFO stdin between turns. (Evidence: a session with 39 messages had only 4 spawns.)
- The daemon holds the FIFO open with `O_RDWR` (`daemon-standalone.ts`) so the pipe survives between turns. Process is reaped only by the **idle timer** (`SESSION_IDLE_KILL_MS = 2h`, 5-min warning) or a real death (ENXIO / pid gone / crash): never "turn ended".
- `isTurnCompleteExit()` does NOT mean turns exit. It only runs *inside* `reapSession()` to normalize the exit code *when a death already happened*, deciding if the last JSONL `result` line was a clean turn-end vs a crash.
- `--resume <sid>` is the **fallback** path (FIFO write failed / process really died), not the normal send path. Normal send = write the live FIFO.

**Delivery paths (where mid-turn injection breaks):** A send to a session walnut thinks is "processing" (`activeProcessing`) goes through `injectMidTurn` (gated on `targetSession.hasPipe`); otherwise `processNext` (writes the FIFO directly, no hasPipe gate). Pitfall: `RemoteSessionManager._hasPipe` is set `true` only in `start()`: `attach()` (used when reconnecting to an already-alive CLI after a daemon restart) returns `alive:true` but historically left `_hasPipe=false`, so `injectMidTurn` falsely reported "no FIFO pipe" and queued the message until the turn ended (25 to 55s grey stall). Keep `_hasPipe` in sync with daemon-authoritative liveness, not with spawn-vs-attach.

## The server never signals a CLI pid; orphans end through the owning daemon

**The server never signals a CLI pid; orphans end through the owning daemon.** A pid in a session
record proves nothing about which daemon spawned the process: on 2026-09-26 an ephemeral test server
over a hand-copied production `sessions.sqlite` SIGTERM'd the user's live CLIs from its orphan sweep.
Every server path that ends a CLI now sends the owning daemon's `stop` (`src/core/sessions/owner-stop.ts`),
and every such stop names the asking Walnut (`home`, capability `owner-home-v1`, `stop-provenance.ts`): the
daemon refuses one for a session its spawn journal records for another Walnut. Orphans use reason
`'orphan'` (capability `orphan-stop-v1`, fail-closed on old daemons), which the daemon honours only for a
process in its own registry (the pid it holds, a matching `.pgid` file in its own streams dir written at
spawn by it or by the daemon it took the session over from, a first spawn-journal line naming the asking
data dir) that nothing keeps alive. Ephemeral servers clear every
inherited pid at boot, refuse to boot on the production data dir, send `strict` stops (only sessions the
journal names them for), and send no stop at all to a daemon without `owner-home-v1`. Ratchet:
`tests/core/signal-call-ratchet.test.ts`.

A stop that finds the CLI gone while its process group lives on (an MCP server, a background shell, a
tool's child) ends that group only when it is proven the session's own (`daemon-leftover-group.ts`):
the `.pgid` file names it, no member holds the CLI's own pid, no member is older than the CLI, and one
member started a whole second before the exit the daemon watched as it happened (`exitWatchedAt`, set
only by the child's exit and the orphan poll, never by a death found late or a stop's own reap), so the
group never emptied and its id cannot have been reused. Start times come from the daemon's async reader
(Linux clock ticks; elsewhere ps's lstart, never within an hour of a daylight saving change), whole
seconds rounded down, hence the second; a member gone since the listing is skipped. Then SIGTERM, the proof read again,
SIGKILL, all within 8 s of the stop's arrival, and `{ stopped: true, reason: 'leftover_group_ended' }`.
A group it cannot prove is not signalled, and the stop still answers (`noop`, `leftover_group_not_proven`,
`leftoverPids`), so a restart goes ahead; the leader logs it in one line and the restart's answer
carries it as `leftover` (`src/core/sessions/stop-leftovers.ts`). Until 2026-12-14 this stop was refused for good, and a service
host's reap never ends such a group (it cannot read the gone leader's start time), so every restart of
the session was refused too. Tests: `tests/providers/daemon-leftover-group.test.ts`,
`tests/providers/daemon-stop-leftover-group-twins-e2e.test.ts`.

The CLI itself can be what is left: a session started through a launcher (a sandbox wrapper) whose
launcher exits while the Claude Code it ran lives on. That CLI holds the transcript, so the one-CLI
guard refuses every start. The same proof and end therefore also run without a stop, but only while a CLI
of the session is still in the group (`endLeftCli`; a job the session left running is ended by a stop
alone): 2 s after an exit the server watched, before a start's claim when the session's last group has
lost its leader, and once at a server's start for each `.pgid` file. For an exit nobody watched, the
session's own CLI among the members stands in for it (`cli-owner-core.ts` `cliIn`: its command line runs
the session id in this config dir, and its environment carries that id as `WALNUT_SESSION_ID`; a session
renamed since its start carries its first id, so it is not proven this way).
A CLI that proves nothing is not signalled; the start's refusal then names its pid as
an earlier process of the session, not a terminal. Test: `tests/providers/daemon-launcher-exit-e2e.test.ts`.

The other engines' group holds the worker, the engine and what the engine started in it. Their stop ended the
first two alone until 2027-01-02, and the rest stayed for good: with the worker gone nobody can prove the
group is still that session's. So the worker ends the rest of its own group as its last act
(`acp-worker/own-group.ts`, asked with `endGroup`): SIGTERM, 2 s, SIGKILL. Not ended: what is left when the
worker itself dies, and a program in a group of its own. OpenCode gives its shell tool's commands one, so a
server an agent put in the background there outlives the stop (seen with a real OpenCode, whose MCP servers
OpenCode ends itself). A strict stop judges the
group itself, as before. A surviving worker outlives its process manager on purpose; it ends itself, group
included, within about 5 s once both its pipe and its journal are deleted (a trial server's folder, a
test's), else after 25 h in which nobody wrote to it. Tests: `tests/providers/acp-survive.test.ts`; every e2e
file also fails when it leaves a worker running (`tests/setup/acp-workers-end.ts`).

A CLI's group can also hold a process that is the person's: a terminal service (`shpool daemon`) their
shell start-up file starts when it finds none, from a shell the CLI ran. Every signal to a session's group
goes through `killProcessGroup` (`daemon-process-groups.ts`), which reads the process table first and leaves
alone a known terminal service that runs on its own or has a terminal open (`keptMembers`); the others get
the signal one by one, and a group with only such members left reads as gone, so it holds off no restart.
It goes by the program's name: a job the session left in the background with a terminal of its own looks the
same otherwise, and ends with the session. Until 2026-12-23 the first SIGINT of any stop, idle reap or
clean-up ended the service with every terminal in it. The look is asynchronous: await the signal before you
wait for the exit. How many raw signals a file may send: `tests/core/signal-call-ratchet.test.ts`.

A host's own server starts its sessions naming its data dir as their home, while its follower link,
the leader's link and the slices name that Walnut by its leader's home. Every owner lookup and compare
in the daemon goes through `walnutOfHome`: a data dir of a server the daemon runs for a
leader (`host-server-core.ts walnutOf`, from the spec files it reads again at boot) is that leader's
Walnut, and the spawn journal line names that Walnut (`walnut`, beside `home`) so it stays so after the
spec is gone. Without it, after a restart of the host's service, the host's runner could not read its
own host-judged session's stream and dropped the next turn's result (2026-11-23 release rehearsal).
What follows the mapping: the follower's reads, the session's hooks and turn-snapshot settings, its
gateway caller (whose `walnut` calls it makes), its call socket, and the leader's stop, orphan stop,
strict start and trigger resume. What does not:
- only the leader's layouts count, by real path: `<host root>/walnuts/<walnut id>/...`, or the shared
  `<host root>/data` from before the split when its `.walnut-id` mark names the spec's whole walnut id
  (`legacyDataOwnerScript`). A spec whose data dir is a Walnut's own home, the production data dir or
  another server's is refused at configure;
- the companion bridge's gate for operating a session reads the home the latest spawn here named,
  unmapped (`sessionStartHomeOf`: the live spawn, else the resume record, else the journal's first
  line): the bridge never sends to, attaches to, resumes or answers a prompt of a session the host's
  own server started or took over by a resume, also after the daemon restarts; that server and its
  leader's channel operate it. A read of its history (`read-history`) goes by the Walnut of that
  same latest spawn instead (`sessionReaderOf`, `bridgeReadsSession`): reading is no authority, and
  the leader reads the same file, so the companion reads a host-run session's fresh transcript while
  the leader is away (2026-12-08: every such read was refused and the phone showed a copy without
  the last turn). A session of another Walnut stays refused for every command, and one another
  Walnut resumed last is that Walnut's to read, also after a restart (the journal's first home
  would hand it back to the Walnut that started it);
- a stop asked from the data dir (the host's replica) reaches only a session that server spawned last
  here (`servedStopRefusal`, the same latest-spawn home): one the Mac started and runs stays the Mac's
  to stop. A stop that says the replica judges the session (`judged`, `stop-provenance.ts`: exactly one
  server acts on a session) is taken when the last start was the same Walnut's or no record names one
  (2026-12-22: 14 of a host's 39 live sessions had lost that record and could not be restarted). A
  running session's resume record is never dropped, and any other only once nothing touched it for half
  a year, never by count (its command, most of its size, goes after 30 days). The replica is that
  Walnut everywhere else at the daemon, so the server's own guard (`replica-process-guard.ts`) is the
  fence for the rest.
Tests: `tests/providers/host-server-own-session-owner-twins.test.ts`, `tests/e2e/host-judge-service-restart-e2e.test.ts`.

## One CLI per session id on a host, whichever daemon asks

**One CLI per session id on a host, whichever daemon asks** (`src/providers/cli-owner-core.ts`, both
twins). A daemon only knows its own registry, so a second daemon on the same host (an ephemeral test
server's, a restarted one that could not adopt) used to `--resume` a live session as a second process
on the same transcript: 2026-10-25, an ephemeral server's copied `wait_until` clock did, and two CLIs of
one session edited one tree. Every spawn that names its transcript (`--resume`/`--session-id`; a fork
by the id it gives itself with `--session-id`, never the one it resumes) first claims
`<spawn-journal dir>/cli-owners/<config dir key>/<sid>.json` with O_EXCL; a record
there is judged against the process table (CLI pid alive with its start time, or a live daemon's claim
under 120 s), never trusted, and a stale one is broken. After the claim a `ps` scan refuses a live
process of the same sid in the same `~/.claude` that no record names (an older daemon's CLI). A refusal
is `errorKind: 'session_live'`, spawns nothing and touches no one's FIFO or process. The server reads
it as `SessionHeldElsewhereError` (`delivery-failure.ts`): the message is parked with that cause (a
Retry sends it once the other process is gone), the session goes back to stopped, the task to
NEED_ACTION with the cause as its status, and an asker waiting on a reply is told at once that its
message was NOT delivered (2026-10-28: a `claude -r` left open in a terminal refused every send for
hours, the server retried on each reconnect, and the asker read "its turn ended" with a quote from
hours before). The words say plainly that the user (or someone) has the session open in a terminal,
the task is fine and the message waits, so nobody takes the task for broken; a lead is not told its
worker failed, and the record keeps `heldElsewhere` (2026-10-28: a lead read the old words as "broken",
moved the work and closed the task the user was working in). A transfer keeps its task (`src/core/transfer/in-task.ts`), so it completes nothing. Every park answers the askers of the rows it parks
(`src/core/sessions/undelivered-requests.ts`), a request whose message still waits in the target's
queue is never settled by a turn end of the target, and a cold resume's first line stays queued until
the new process's init (a CLI that dies loading the session parks it instead of losing it). Ratchet:
`tests/e2e/session-undelivered-e2e.test.ts`. A daemon replacing its own CLI waits for its whole process group to exit
first. An ephemeral server's starts carry `strict`, and the daemon refuses one for a transcript the
spawn journal records for another Walnut (`session_other_walnut`), live or not. A fork is the same
session in the spawn journal (its line names the id at spawn) and in the stop's start-time check
(`argvNamesSession`): until 2026-11-29 every fork was left out, so an idle one (Claude Code writes a fork's
init only with its first line) was started twice by two daemons, and its own daemon refused an automatic
stop of it (`not_journaled`), which a move's start in doubt needs. That check compares the
process's argv with the session's recorded args as the CLI runs them (`spawnedForms`,
`cli-argv-files-core.ts`: the content values as argv files, or inline), never with the inline args
the registry keeps: until 2026-12-06 no CLI started with argv files could prove itself, and an
idle one with no recorded start time was refused every stop for 8 days
(`tests/providers/spawned-argv-identity-ratchet.test.ts`). The server's idle reap keeps a refused
stop across its restarts (`src/core/sessions/idle-stop-declined.ts`): asked again after 30 minutes,
or after 6 hours, said once, when the daemon read the process and what it read disproves it
(`code: 'IDENTITY_UNKNOWN'`; a read that failed under load carries no code). Ratchets:
`tests/providers/cli-owner-core.test.ts`, `tests/providers/daemon-cli-owner-twins-e2e.test.ts`,
`tests/providers/fork-own-id.test.ts` (fails on a new check that answers "no session" for every fork).

## A session's walnut call reaches only its own Walnut's server

**A session's `walnut` call reaches only its own Walnut's server** (`src/providers/gateway-identity-core.ts`).
A host can serve more than one Walnut. When one Walnut's link drops, a fallback to "any server
socket that names no Walnut" would send its sessions' calls to another Walnut's bulk socket, which
never names one. A socket
speaks for the Walnut it is bound to (`leader.configure`, `host.slice`), else for the Walnut of a
bound socket of the same server run (the hello's `run`, which the bulk channel sends too). A session
is pinned to the Walnut its copy, its spawn or the spawn journal names (`gatewayOwnerHome`), and its
calls go only to that Walnut's sockets: never another Walnut's, and a socket that names none only for
a Walnut that never identified itself on this host (`walnutPinned`: a copy, a bound socket, or
`daemon.serves.json` within the week), and never one whose hello said it binds (`binds: true`, every
server since this change) in the minute before it does. A call no Walnut owns (a session no record
names, a terminal's `walnut` on a host with two Walnuts' copies) keeps the old rule, a socket that
names none, which cannot tell two older servers apart; a terminal's call on a host where every
connected server speaks for one Walnut goes to that one. With none connected the call is answered from the copy, waits,
or fails `hub_unreachable` saying nothing was sent; it never falls back. A result is taken only from
that Walnut's sockets (`mayAnswer`). Ratchets: `tests/providers/gateway-walnut-pin-guard.test.ts`
(every function that sends a relay frame and every caller of the send), E2E with the link dropped
and stalled again and again beside a second Walnut: `tests/providers/daemon-gateway-walnut-pin-twins-e2e.test.ts`.

**A call that needs the leader waits out the leader's restart** (`src/providers/leader-restart-hold.ts`,
capability `leader-stop-notice-v1`; 2026-11-30: 14 calls from clouddev sessions in 48 h came back
`needs_leader` "This needs your Mac", every one at a deploy's restart). A leader's server that stops
for a planned restart (a deploy or an update: the planned-restart marker, or `self-update`; a deploy
writes a fresh marker before each stop it makes, a rollback's included, through `planned_stop` in
`scripts/dev-prod.sh`, ratchet `tests/scripts/dev-prod-planned-restart.test.ts`) sends
`leader.stopping` on each daemon link as the first awaited step of its stop, and waits for each
daemon's answer (at most 1 s) before anything of the stop that may close a link runs
(`src/core/leader/stop-notice.ts`; every stop logs `leader stop notice` with its outcome, the hosts
that hold, the hosts that did not answer and how long it took; a leader switch's stop sends none; guard `tests/web/stop-notice-first-guard.test.ts`, E2E
`tests/e2e/leader-stop-notice-e2e.test.ts`); a quit or a shutdown sends nothing, and a daemon in the
server's own process is never told (it ends with the server). The daemon
then sends no new call to that run, and a call of that Walnut whose answer on the host means it needs
the leader (nothing ran: `needs_leader`, or `hub_unreachable` with no server) waits for the leader's
next run, at most 90 s and within the call's own time, and goes to it once it binds and its handover
of the journal is over (or at once to the companion, when it leads). A read the copy
answers, a write the host journals, a client that chose not to wait (`waitMs: 0`) are answered as before.
The hold does not depend on the notice arriving (2026-12-06: the notice was sent unawaited beside the
stop of the daemon run in the server's process, which ends the host network program that carries the
`transport: net` host links, so those links closed 1 to 10 ms after the stop's signal and it reached a
host only by luck; one host got none for 21 hours of deploys, and three calls on two hosts failed): a leader's link that closes with no notice while the
gateway still relayed to it arms a 30 s grace by itself (`linkDropHoldMs`; `WALNUT_LEADER_DROP_GRACE_MS`,
0 turns it off), so a crash or a kill is covered too. The cost: when the leader really left, a call
made within 30 s of the drop that needs it waits out the rest of the grace (a quit too). A link the
gateway would not have relayed to arms nothing, and the answer is at once, as before: a leader silent
already (asleep with its socket open), one still taking the host's journal over, one quiet beside a
linked follower, one never bound. A grace is not handed to the next daemon across the daemon's own restart.
E2E: `tests/providers/leader-restart-hold-twins-e2e.test.ts`; guard:
`tests/providers/leader-link-drop-hold-guard.test.ts` (a link leaves the daemon's set in one place,
judged there; every place that arms or ends a mark is listed).

**A call waiting for the leader goes the moment it leads again, on a link that answers**
(2026-12-17: a task_send waited for the Mac, went 16 s after the Mac took the lead back, on its
link from before its sleep, which had stalled, and came back `hub_timeout` while the Mac ran it 8.6 s
later). The leader book wakes the waiting calls when the primary takes the lead back from the
companion or the companion may lead no more (`leader-core.ts` `onPrimaryLeads`); while this host's
journal from the away time is still to take, the journal's ack wakes them instead (`cmdOfflineAck`),
since until then a session's call is answered here. A relay in flight on
a link that said nothing since it went goes again, at a link's hello or bind, on a link of the same
server run that was heard since (`src/providers/relay-link-core.ts` `relayMovesOffSilentLink`; the
leader runs a relay once by daemon instance and relay id on any of its links,
`src/core/peers/gateway-answer.ts`), and a fresh send passes a link that missed a beat over for a
fresh link of the same run (`gateway-identity-core.ts` pick, by the tiers `pickTrustedClient` uses). A session's
client that reads `unknown` from `op_result` after `hub_timeout` reads on within its follow while
the call may still reach that server run (`held_since` before the call left, and the host's
`hub_timeout` did not say the relay's link was gone, `relayOnLink`), with its last read at the
follow's end, unless it can send the call again under its id now (`lost-call-follow.ts`). A call whose
own socket broke (this host's Walnut stopped under it) has no relay left (`stoppedUnderCall`), so an
`unknown` ends the follow at once: a deploy's next server counts `held_since` from before the old one
stopped, and 3 reads sent in that second were waited for 90 s and lost (2026-12-25). E2E:
`tests/providers/leader-back-relay-twins-e2e.test.ts` (every write op of the registry, a plugin's
included) and `tests/providers/leader-back-journal-twins-e2e.test.ts`.

**A task the companion made while it leads is never a phantom on a host** (2026-12-02: a create the
host's own server refused went to the companion, and then that host answered "no such task" to
task_get and task_start of it). While the companion leads, a host's copy no longer holds every task:
a call of the host's own sessions naming a task neither its copy nor its journal holds (a read by id,
a bulk read, a write, a start) answers `needs_leader {why:'made_while_away'}`, final, so the daemon asks
the companion (`src/replica/row-source.ts` copyMayLackTasks, `away-reads.ts`, `away-writes.ts`,
`away-starts.ts`); the companion answers reads and writes from its replica. A start is the companion's
only for a task it made itself while it leads (its create not taken by the Mac yet): refused with the
task named and when it can start (`backup-gateway.ts` startWhileAway); any other start keeps the host's
own reason. A bulk read the host can partly answer stays row by row, and a host's task list says such
tasks are not listed yet. A refusal about a task the Mac keeps local (`task_kept_local`) is never
relayed to the companion (`follower-gateway-core.ts`). Integration: `tests/integration/companion-made-task-twins.test.ts`.

**On the companion's own machine the companion is the host's own Walnut server** (experiment
`companion_own_machine`, off by default; `src/core/leader/companion-own-server.ts`). The leader's
sessions there are the host `__cloudbox__`, and one machine runs one server, so no replica program
answers them while the Mac is away. With the experiment on, the companion that leads takes from that
host every op a host answers itself (the `host` rows of `src/replica/away-op-decisions.ts`, no list of
its own), through its own routes, over its copies and its journal:
- an op its gateway takes from every host (`takenFromEveryHost`: a task write, a message, an approval's ask, a
  watch, a Brief) ends as for every host; the rule adds ops and changes none of these;
- a read is answered only when the copies its route reads are held (`src/replica/companion-own-reads.ts`);
  a route no row there names, or a copy not held, answers `needs_leader`, never an empty list. A session
  read by its id, and all of a task's, need the sessions copy itself, archived rows included;
- a write goes where another host's would (`src/replica/route-table.ts`, but for a row marked
  `companionOwn`). One its route leaves to the Mac took nothing (`hub_unreachable`) only when that is
  known, so the process manager holds it as before; one that may have gone out (a link that failed with
  no word that nothing left, a second write, a call with no id) says "do NOT run it
  again". What that process manager keeps itself (its triggers, its Board writes, its letters, its
  MEMORY.md appends) the companion never journals, so nothing is in two journals;
- a local task is read, written and started there like any other, by the person and by every session: local means
  only that the task never goes to an outside service;
- its `leader.claim` says `ownServer`, and the process manager then asks it for tasks (`task_list`,
  `task_get`, `task_get_bulk`) and sessions (`session_list`) before its slice, with the fields its journal holds laid over the answer
  (`offline-host-core.ts` withHeldHere); another read of the same data says what is held and not in it, and so does a
  read of a task whose note, memory folder or Board a held call changes (withHeldCalls, on every host).
  An older companion says nothing (the slice answers) and an older process manager reads nothing of it.
- its `leader.claim` gives the machine's live session limit too (`liveLimit`: the user's number for that
  host less the companion's own live sessions), said again with each `leader.witness`, kept with the lead and gone with it. Its process manager
  holds it with one count of live processes, starts and resumes under way (`start-places.ts`): what an
  agent or a clock starts past it is `needs_leader {why:'machine_full'}` or held, kept for the Mac; what a
  person sends passes and is counted. No number (the Mac leading, an older companion): as before.
- with that word the task writes a process manager keeps itself (`task_update`, `task_complete` of another
  task) go to the companion first too, so the phone reads them at once and one journal has them in one
  order. Kept on the machine only when the companion took nothing; one with no answer "may have been made"
  and is written nowhere else. What was kept while nobody led is handed over as the companion comes to lead
  (`own.taskWrites`, `src/core/leader/own-machine-writes.ts`), each write with the time it was made; what it
  does not take stays for the Mac, and a later write that would undo one of those is kept with it. A session's
  close of its own task is never handed over;
- `walnut_status` there says that the companion leads, and lists what works now, what is kept and what needs
  the Mac: the companion's word (`own.answers`, `src/core/leader/companion-answers.ts`, by the rules above and
  the copies held now) with what the process manager answers itself. The E2E below holds that list to what each
  op ends as;
- a task's `execution` reads the companion's copy of the Mac's sessions, the one the session list reads
  (`companion-sessions.ts` copiedSessionsOf), and a turn a person stopped from the phone is laid over that copy
  and the task's stored status until something newer is known (`stopped-turns.ts`). Every reader there of "which
  sessions are there" takes `companionSessionRows` or `companionTaskSessionRows` (`companion-sessions.ts`), which join the
  sessions the companion started to that copy, and never the copy alone (`tests/core/leader/companion-session-readers-guard.test.ts`);
  a phase set there, or a session started there, gives the task its status line (`status-here.ts`);
- the same two words say whether it reaches sessions of another engine there (`engineDirect`, experiment
  `engine_direct`, off by default). A change of the switch reaches the host with the next `leader.witness`: until
  then the older word holds. Off or never said: a message for one waits for the Mac, as before
  (`docs/plan/walnut-control-plane.md`, "A session of any engine");
- **no call of a session there waits more than 10 s, 14 s with its answer** (`src/providers/unled-calls-core.ts`; an
  approval's wait keeps its own time). The companion says it is that machine's server with `leader.witness` too, before any
  lead, and once the Mac said nothing for 5 s the process manager asks it with `unled` in the frame: a read is
  answered from the copy with `offline` and `as_of`, a write goes to the companion's journal. What acts on a host (a
  message, a start, a stop) or asks for the user's yes still needs the lead: at the end of its wait it is held
  where such a call is held, else answered "ask again in a moment" with `retryAfterMs` (a create that starts its task
  waits whole: none is left made with nobody to start it). What no wait changes is said at once. A message held so
  goes on once the companion leads, and again at its later rounds while it does not reach the target's host, always
  under the message id it was held with (`src/providers/held-sends-core.ts`): one at a time for one target and in
  order, a later message to that target behind it, another target's not. One that stays for the Mac (an answer to a
  request, one the companion clearly refused) holds nobody. While an offer is out, a Mac that is back is not
  handed that record (its drain answers `more`, and it is told to drain again when the offer ended). `offeredAt` is on the record
  on disk before it goes and comes off only when the companion took nothing, so after a lost answer or a restart the Mac
  asks the target's host for the message id before it writes it (`taken-on-host.ts`, as for a relayed phone message, once it has a link to ask over).
  Such a row, or a phone message that did not go out at once, is never joined with another (`goesAlone` in `relay-fates.ts`): the host knows its line by the uuid of its id when it comes again,
  after asks nobody answered and after a restart
  (`tests/e2e/held-send-offered-once-e2e.test.ts`). A relay whose Mac went silent leaves it
  after the same 10 s, counted again whenever the Mac is heard: a read is asked of the companion, a write "may have
  run" and is asked of nobody else. A restart the Mac announced (`leader.stopping`) is no silence: nothing goes to the
  companion for the time it named, and the 5 s and the 10 s count from its end; a call that ends meanwhile hears that the
  Walnut server is restarting and when to ask again, and past that time, while nobody leads, that it is not back yet;
- **a restarted companion leads that machine again at once** (`backup-leader.ts` resume): it stamps the lead in
  `companion.json` every 10 s, and within 5 minutes takes it up at the same epoch, with no claim, when the machine's own
  book still names it at exactly that epoch and the Mac was not heard since. The Mac's return always raises the epoch in
  that book before the Mac acts there, so a companion that restarted is fenced as one that did not. Any other case waits
  the takeover window. The sessions it started are kept beside the mark of its starts, so the phone lists them and
  its words are kept in those seconds;
- a setting belongs to whoever reads it (`src/core/settings-writes.ts`, one table of the routes): what the companion's own
  page, sessions and hooks read from its own config.yaml it keeps, the Mac there or not; what it reads from the Mac's copy
  alone (its switches to act in the Mac's place, the session limit of its machine, what the phone is given) answers
  `needs_leader {why:'config_writes_need_mac'}`, as every setting does on a host's own server.
E2E of the first minute and of a restart: `tests/e2e/companion-own-machine-first-minute-e2e.test.ts`.
Starting a new session there waits for the Mac but for the next three paragraphs. Every other host gets what it got.
E2E: `tests/e2e/companion-own-machine-ops-e2e.test.ts` (a new `host` row with no case there fails).

**A task's session starts on the companion's own machine while the companion leads** (experiment
`companion_starts_sessions`, off by default, on top of `companion_own_machine`; `src/core/leader/start-here.ts`,
over the rules every host's server decides a start by, `src/replica/start-core.ts`). For a session on that
machine (`task_create`, `task_start`) and for the person (`POST /api/v1/tasks/:id/start`):
- the companion holds the task first; a start it keeps for the Mac already stays kept, and it asks for none
  itself. Then `leader.start` (capability `leader-start-v1`, `src/providers/leader-start-core.ts`) with a session id made
  from the start's op id and the task, so the same start asked again, also after a restart of either
  side, is the same session; the process manager checks the lead, its own machine, the live session
  limit and the task's sessions in one step, writes its pending file, starts the CLI and journals the
  `session` record the Mac takes over (`run: 'task'`). A task has that record or a kept start, never both;
- it asks for a Mac that says it can take one over (`task-start-companion` in its drains) and a machine with
  room. Else, when that process manager says that nothing was started, a session's start is kept for the
  Mac with why (`kept_why`), and a person's is refused with why and told to press Start again once the Mac is
  back. No clear answer: `start_unconfirmed`, never kept and never to be asked again under another id; the
  mark of such a start is taken back by the call that set it alone (`own-started.ts` markStart), or by a
  `leader.sessions` asked after that call that names it neither as a session nor under `starting` (the starts under
  way): one that failed half way is then asked for again as any other;
- whether the task runs there is asked before any start of it is kept, whoever asks and from whichever
  machine (`start-kept.ts` startedAlready). "Could not be read" is not "nothing started": right after a
  companion restart, before it leads its own machine again, the answer is `start_not_known` (503, ask again in
  a moment) and nothing is written. That ends: a companion that hosts no session (`cloud.exec` off) and never
  started one there has none, and a machine that gave no answer for `NOT_REACHED_MS` (60 s) is not waited for: the
  start is kept as with the switch off, since the Mac reads that machine's journal before it starts a kept one;
- a caller that is no session (a script, a terminal) starts nothing there, as with the switch off;
- the mode is never looser than the session's that asks; one that is not known is `default`;
- `leader.sessions` (asked with the switch on, or while a session the companion started may be there: a mark on its
  disk, `cache/journal/starts-made.json`, made before a start goes out and taken back when the list is empty, so
  also after a restart with the switch off; one that never started any asks nobody) lists what
  runs there until the Mac's copy names it (`src/core/leader/own-started.ts`, joined in
  `src/core/companion-sessions.ts` alone), so the phone sees it, writes to it and stops it.
**Every door a start goes through asks that one core** (`src/core/leader/start-here.ts` `coreAsk`), and hears one
of three things: started here, kept for the Mac, or why not. The doors, those that do not and why, are the list
in `tests/core/leader/start-doors-guard.test.ts`, which fails on a new one. A press that makes its task too (the
phone's New Session, the web draft; `start-doors.ts`) is one press however often it is sent: the task's id comes
from the press id (`press:<id>`, the web's `sessionId` or `x-walnut-op-id`), the session's from both. The machine
checks it first (`leader.start` with `check`: every rule, nothing written), so a refused press leaves no
task behind; it never keeps one for the Mac, since a person's press says no at once. The Mac, back in the middle,
finds the same task by the press (`pressTakenAway`). A press with no id (the phone's New Session today) is a new
press each time. What only the Mac does (a workspace of its own, images, a voice session, a start question, an
engine other than Claude Code) is `start_needs_mac`.

**A start the companion made no answer to yet is owed** (`src/core/leader/starts-owed.ts`): the press with its words
and its op id is on the companion's disk (`cache/journal/starts-owed.json`) before the start goes out, and before the
task itself for a press that makes one. Only an answer ends it: a session, a start kept for the Mac, or a refusal that
says nothing was started. So a restart in between leaves the debt, and it is paid once under the same op id
(`starts-owed-pay.ts`), which makes it the same session: by the companion that restarted, once it leads its machine
again, or by the Mac, when that reads the companion's journal first (the debt goes over as a `start-asked` record
with `owed: true`, only to a Mac whose drain names `start-owed`; by then it holds the lead, so the companion's own
start would be refused). A delete or a close of the task, or a session it got another way, ends the debt with
nothing started. Each debt is paid on its own. The rules for whoever would make a start:
- **One reader says whether a start of the task is on its way** (`start-kept.ts` `startWay`): a call that works on it
  now, one that went out and has no answer (`sentAt` is on the disk before it goes), or one that machine lists as under
  way. No clock says it is over: that machine does, asked after it went out.
- **The Mac never makes one that went out on a guess**: the record says `sent`, and it waits for that machine's
  journal, read after the record came. While a start is under way there, whose session has no record yet, the drain
  answers `more: true` with nothing in it (`leader-start-core.ts` `leftOnItsWay`), and tells the Mac to drain again
  once it is over, with a record or without.
- **Past two hours from when it was asked nothing makes it by itself** (`start-late.ts` `LATE_START_MS`, our own
  number). The task says that it never started (`last_start`), and the words stay: as its description where it has none,
  else beside the reason. A Start of the person's makes it then, with its words.
- **Words a person typed are in the book before any answer says they are taken**, whatever is in it already: as the
  start, or after the one that is owed, in the same session (`starts-owed.ts` `bookPress`). "Started" is said only of
  what went in. A Start with no words is the start that is owed; where nothing is owed and it cannot be made just now,
  it is kept as one with words is. Words typed after a wordless start that is then refused are the start from then on.
- **Words go into a session under one id for their whole life** (`start-late.ts` `startWordsId`, of the press and the
  session), whoever gives them, and a start the Mac makes of the companion's has the session id its press names. Each
  side may have given them while the other was away, so before they are given that session's machine is asked for the id:
  by the companion in `start-settle.ts` `settleInSession`, the one place it gives them from, by the Mac as a message
  another way may have delivered (`relay-fates.ts` `asOffered`). Words that machine cannot speak of wait for the Mac's
  word. The Mac reads the companion's journal first each time it may have been away (`companion-start-wait.ts`
  `companionUnread`).
- **A task closed meanwhile starts nothing**: it says "may have started" of words that went out or that the Mac had a
  copy of, and "never started" of the others. A start past its time that a new one replaces is called off at the Mac first.
- A `starts-owed.json` this version cannot read is kept beside it (`.unread-<time>`), never written over.

**A task the Mac made starts on its own machine while the Mac is away** (experiment `hosts_start_while_away`, off by
default, on top of `companion_starts_sessions`; for a plugin's job or a session on that machine). The rule: such a task
starts only on a machine the companion gave it to, and it gives a task to one machine, once.
- That machine's own server asks its process manager with `follower.start` and `primaryTask` (`src/replica/away-starts.ts`).
  The process manager (capability `start-given-v1`, `src/providers/start-given-core.ts`) runs every check of the start, then
  asks the companion over its bridge: `start.give` with the task's id, nothing else, at most 15 s.
- The companion (`src/core/leader/start-given.ts`) says yes when it leads that machine, the Mac is silent for the takeover
  window, its copy of the task is as new as the Mac's last word, the Mac made or changed nothing of it after the last beat
  heard (the copies have a door of their own: one made with the bridge alone cut comes by it), the task is placed on that machine, and no session or
  start of it is known anywhere. It writes `start-given {taskId, host}` in its journal before it says yes. Once the Mac
  read that journal, it gives nothing until the Mac was away for a whole takeover window since. Its own machine and every other
  one then refuse the task (`given_to_host`).
- After the yes, in one step with its first write, the process manager checks that the lead's epoch is the same and the
  Mac still silent. The start is its own: the caller's name, mode, words and `_call_id` never leave it.
- Refused, with nothing kept: a task with a session anywhere (a message reaches it there), one that is done, queued or
  starting, a lead, one with a workspace or a pod, one kept local or private from a service its project syncs to, one
  placed elsewhere, and any start while the companion cannot be reached or does not lead. The same call is safe again.
- The session's record says `given`. It is a kind of its own in that machine's journal (`given:session`), handed only to a
  Mac that drains `start-given`: an older Mac would end the session (`offline-journal-core.ts` `lineKindOf`).
- The Mac keeps each grant (`offline-merge/given-starts.ts`, a table of the ledger) until it read that machine's journal. Until then
  its own start of the task waits, without a limit: only a person's Start now goes past it. A machine switched off in the settings is
  not waited for; its grant stays and is waited for from the moment it is on again. Before any grant is known the Mac waits for the
  companion's journal too, for 30 minutes at most, each time the companion may have given a start since it was last read to its end.
  One function judges that for every start (`companion-start-wait.ts` `mayHaveGivenSince`): this Mac slept, or either of two links
  was silent for a short break, the one to the companion's machine or the companion's own bridge, by when this Mac's process manager
  last heard it (`src/core/leader/companion-heard.ts`). With the switch off only the first link counts. A clock set back has every
  journal read again. A `given` session with no grant waits for one, is never ended, and holds the Mac's own start of the task
  meanwhile; where the companion was replaced before its journal was read, the new one's journal read to its end ends that wait, and a
  letter names the session. If the Mac started the task as well, both sessions stay and a letter names that machine.

**A task is not deleted from under its session, wherever the delete is asked** (`deleteTask`; on the companion the
sessions are the ones it knows of, `src/core/leader/delete-check.ts`): refused 409 in the same words, with the Mac there or
away. A start on its way, or a machine that has not said yet, refuses too (503, ask again). `force` stops the sessions
first. On the companion (through the host it leads, or by the Mac) one that does not stop keeps the task; on the Mac the
stop is asked for and the task goes whatever its host answers (`src/web/routes/task-delete.ts`). A session whose start was
never answered may run, so it holds a delete like a running one. A delete made away that meets a session running on the Mac is not done: the task's note
says so, and the companion shows the row again. A delete names the sessions that ended while the Mac was away, whose records
there may still read live. A session the Mac has no record of is ended by the phone's stop (`owner-stop.ts` `stopUnrecorded`).
E2E: `tests/e2e/companion-delete-live-session-e2e.test.ts`.

**The hourly limit on a machine's starts counts agents' starts alone** (`host-start-core.ts` `limits`): 10 in an hour, our own
number, against a chain of agents that starts itself. A person's press is not counted and not refused by it; how many may
run or start at once holds for both. An agent's owed start that a person presses is a person's. An agent refused hears when
the next can start, and that its start is kept: the Mac makes it once it is back.

Tests: `tests/core/offline-merge/asked-starts.test.ts`,
`tests/e2e/companion-starts-owed-e2e.test.ts`, `tests/e2e/companion-start-words-said-e2e.test.ts`, every order of events
in `tests/e2e/companion-start-words-e2e.test.ts` (`START_WORDS_SEEDS=<from>-<to>` for more), and on real processes
`tests/e2e/companion-starts-handover-e2e.test.ts`, `tests/e2e/companion-start-words-handover-e2e.test.ts` and
`tests/e2e/companion-start-words-once-e2e.test.ts`.

**The same press asked again after a restart** (`src/core/leader/start-cut.ts`): a write a restart cut is refused for
good (`op_cut_by_restart`), but the cut row of a start the companion was making names its task and the session its op
id makes, so that one is looked up: answered with that very session, made now under the same op id when the task has
none, or `start_not_known` while the primary has it. Another session of the task is `session_exists`, never "started".
Words for a task that runs are a message: their cut row names no start, and the asker checks first. **Its engine**: a default other than Claude Code is not known to run there, so Claude Code runs, as online, and
the start says it (`fallback`, `why: "mac_away"`), as does the task once the primary took it (`engine_fallback`); an
engine named for the start is refused. **A session the primary started within a minute of its last word** is in no
copy: the machine's process manager lists it to the companion (`primary: true`), so it is found like any other.
**What a session did last decides what its task reads**: only a stop still pending holds the hand back of a turn that
ended, and a stop asked late answers `ranSince` when a newer process came after it and ended by itself
(`src/core/session-snapshot-apply.ts`, `tests/e2e/companion-own-machine-turn-end-e2e.test.ts`).

**A task the Mac made itself starts there too, its first start alone** (`primary-task.ts`), where all of this holds; else
the Mac is needed, with which of them it was:
- the Mac says that it takes such a session (`task-start-primary` in its drains), else `mac_too_old`;
- that machine's process manager knows it (`leader-start-primary-v1`), since its journal record says `primaryTask`;
- the copy of the task on the companion is whole and no older than the Mac's last word: each heartbeat names the tasks
  whose row, or whose sessions' rows, are not what the companion took in its last confirmed round, and those with a
  start under way (`tasksBehind`, `src/core/replication/copy-behind.ts`, compared with the stores, so no writer has to
  report its change; `many` past 200 or before the first round). A write that puts a task behind sends a beat at once
  (`src/core/leader/copy-word.ts`). A store it cannot read within a second
  makes the word `many`, never a late beat. The companion keeps the last word on disk (`src/core/leader/last-word.ts`): after its own
  restart it still holds when the last beat was under 45 s before (`SHORT_BREAK_MS`, the bound of a short break on both sides), or when the
  Mac was away already before the companion went down and no host it led then has a leader book that names the Mac again; else it is
  not known until the Mac said it once more. Else `copy_behind`;
- it is open, not private, has no session, nothing queued and no workspace of its own.
Back, the Mac starts no task without a session before it read that machine's journal since it may have been away
(`offline-merge/companion-start-wait.ts`; 45 s without the companion counts as away): 10 seconds with its caller on
the line, then in the start queue (`wait_for_companion`, the task says why, Start now runs it), 30 minutes at
most (time asleep does not count; a link just back has a minute to bring the journal, counted from its first return, so one that
breaks again and again adds none), then it starts, and one
letter for that absence names the machine that was not read, however many starts there were. A start that waited there for something else, and a
routine's run, keep their place in the queue the same way when their turn comes meanwhile, and a routine fired straight at a task goes
into it. A draft's start of an existing
task takes the same way (`src/core/sessions/draft-start-wait.ts`: its first message is kept as built; an app that needs a
session id at once is told to try again). A task made since the Mac was last away (`created_at` after its boot, the link's
return and its last sleep), or with no companion that may lead, never waits. If both started it all the same (the wait ran out, or the person pressed
Start now), neither session is ended: the one from the companion goes on a task of its own beside it ("<title>
(second session)") and a letter lets the person pick. That second task, like everything the merge makes from a task's
words, is as private as the task and every task above it, from its first write; how private it is could not be read:
made local (`src/core/offline-merge/kept-with.ts` bornOf; every maker is walked by `kept-with.test.ts`). Tests: `tests/core/offline-merge/companion-start-wait.test.ts`,
`drain-session-other-journal.test.ts` (both orders), `tests/e2e/companion-start-doors-e2e.test.ts`.

A session whose record the Mac leaves waiting for its task goes on being answered on its machine, by its own
calls alone, where that machine has a Walnut server of its own (`follower-entry-core.ts` mayWrite). The
companion's own machine has none once the Mac leads again: until the Mac read the companion's journal, what a
session there sends or writes to its memory is held behind its own record, and any other call about the new
task is refused with what is so ("your Mac is back and is still taking over what was done here", nothing
written, ask again in a minute: `offline-host-core.ts` whileTakenOver). Twins: `tests/integration/leader-start-twins.test.ts`; both journal orders on real
servers: `tests/e2e/companion-starts-handover-e2e.test.ts`.

**A host's own starts are told to the companion that leads it** (`leader-host-sessions-v1`; no experiment, for every
host it leads). A host's own Walnut server starts sessions of tasks by itself while the Mac is away (a plugin's
worker, a session, a person there); no copy the companion holds names them. `leader.sessions` lists them to the holder
of that host's lead alone, at its epoch, for that Walnut alone: each run of a task the Mac's copy on that host holds,
or one the host made, with that task's records (`offline-host-core.ts` runsForLeader). A run of any other task is left
out: the Mac keeps such a task to itself. `leader.start` stays for the companion's own machine.
`src/core/leader/host-started.ts` has one reader per host (`started-reader.ts`, the one `own-started.ts` uses), joined
to the session list in `companion-sessions.ts`, so a message, a stop, an answer and a fresh transcript take such a
session as any other of that host. A task the host made is read on the phone (`GET /api/v1/tasks`, `/tasks/:id`,
`/tasks/:id/sessions`), marked local when its maker said so; it is never written to the companion's store, and any
other call of it answers `needs_leader` `made_while_away`. Each goes once the Mac's copy names it. A list says what is known and asks in the background: it
waits half a second at most, before a host's first word, so a host that is linked and silent costs it nothing. With sessions kept
off the companion, no host is asked. E2E: `tests/e2e/plugin-job-item-companion-e2e.test.ts`.

**A write nothing can take while the leader is away is held for it, not refused.** The daemon keeps
it in the host's journal as an `op` record under the call's own id (`held-<call id>`; a retry meets the
first), marked `held`, and the caller hears `held: true` with nothing to redo (`offline-host-core.ts`
holdWrite and its `HELD_WHEN` table, which says per op when it is held and the drains kind the Mac must
take). Three kinds of hold (a session's close of its own task is held its own way, below):

- where nothing took it (the daemon's own away answer ends in `hub_unreachable`, or the companion,
  leading, does not take a call this host's server refused finally for want of a leader): a message
  (`task_send`, `session_send`) and an `agent_memory_write` (Mac drains `held-op`);
- the set-up calls (Mac drains `held-setup`; 2026-12-08: a `usage_watch exempt` and a kept-local
  `trigger_create` came back needs_leader while the Mac slept and had to be run again by hand): a
  `usage_watch` write (set, exempt, drop, ship; a read never) wherever it is refused, and a
  `trigger_create` this host's own server refused as `task_kept_local` (not armed on the host meanwhile;
  any other trigger_create is armed here as before; a held one keeps no park: `wait` is dropped and the
  answer says so);
- a session's writes of its own work (Mac drains `held-own-task`; 2026-12-08, the lead's lead: a
  kept-local task's session was told to redo them): held wherever they are refused, since their routes
  have no away row for any task: `agent_skill_write`, `brief_write`, `board_post_delete`,
  `board_remind`, `board_lanes_set`, `board_card_set`, `thread_create`, `thread_update`,
  `thread_split`, `thread_file`, `thread_move`, `thread_parent`, `org_report`, `task_watch` (their
  away rows are `held`); held only as a kept-local refusal, since the host answers them for any other
  task: `board_set`, `board_edit`, `board_post`, `board_project_set`, and an `agent_memory_write`
  append or `file` note (their rows stay `host`). A held Board write is no overlay on the host's Board
  copy, and a new thread's id is known once the Mac is back (thread_list). While the cloud companion
  leads the host, it answers `task_watch` and `brief_write` itself on its copy of the tasks, sent to the
  Mac by field (core/leader/companion-field-calls.ts, core/offline-merge/companion-task-fields.ts), once
  the Mac said it merges them; they are held only when it takes nothing (an older Mac, a task kept off
  the hosts, a caller whose own task it cannot tell, no copy of the Mac's settings for a Brief).

Never held, and refused as before: `task_create` and `folder_create` (the caller needs the new id now:
`cannotHold: 'answer_needed'` on their rows), a MEMORY.md replace refused as kept local (run hours later
it would replace a file the session could not read meanwhile), a message where nobody leads or the call
is about a kept-local task, and a memory write where nobody leads. A read is never held, nor a call
that writes nothing (`HELD_CALL_WRITES`, beside `HELD_WHEN`: an `org_report` that only builds the
report, a `usage_watch` read, a `thread_update` with only its id, a `task_watch` with neither `every`
nor `off`): its answer is its point, so it is refused as before. The caller's arguments are kept as
given (only a trigger's `id` and park are left out): the Mac resolves "my own task", host and directory
from the caller's session record at replay, as online (a pinned task id as a trigger's `session` named
no host and was refused by the check-host policy). The one change: a time the op takes from "now" is
the call's (`atCallTime`, on the leader's clock as the host measured it): `thread_file`'s `at`, a
`thread_update` snooze for a while, an `org_report` `at` or `since` for a while (an `org_report` at a
clock time, "08:00", reads the leader's local clock and is not held). Such a time already past when
the Mac replays does not sink the call: a snooze is left out (it would have ended), a report scheduled
for then goes on the report clock for a minute later, where a node keeps one report, so several held
reports of one node end as one letter, as online. Times that stay the replay's, since the op takes no time to move: the post time
of `thread_create`, `thread_split` and `board_post`, `usage_watch`'s `check_after`, the `every` of
`task_watch` and `trigger_create`, and the date of an `agent_memory_write` entry. A whole-text replace
(`agent_skill_write` with `content` or `delete`, `brief_write` with `content`, `board_set`) whose target
changed on the Mac after the call is not applied: the newer change wins and the session is told
(`offline-merge/held-replace.ts`; the target's own change time, the skill's and the Brief's `at`, the
Board's `updated_at`, judged on the arguments as the op reads them: `task_id`, `text`). Any held write
the Mac applies to such a target (an edit form too, which keeps its own check) counts as made at its
call's time, so a session's own edit replayed first never makes its later rewrite look stale. That
memory is in the Mac's process: after a restart a later write is judged against the replay's stamp and
told, never applied over newer words. The host's write test reads the other names an op takes
(`HELD_ARG_ALIASES`: `text` for `content`, `task_id` for `task`, `threadId` for a thread's id). The Mac replays each once when it drains the journal, through the op,
as the session, under that call id (`offline-handover.ts` `HELD_OPS`, the daemon's twin); a refusal (bad
arguments, a designed refusal) tells that session and is no letter (a held Board write too, never a
Board conflict), a 5xx or timeout is tried again, and one still failing after its retries is given up
into the user's letter like any other record. An older Mac never gets one: the caller hears the old
refusal. `walnut_status` on a host lists held ops apart (`heldForLeader`; their reads still need the
Mac), never in `answersHere`. Ratchet: `tests/replica/away-hold-ratchet.test.ts` (a write op whose
away row answers `leader` is `held` or says why it cannot be, `cannotHold`; a `held` row is in both held
lists and held by the real holdWrite however asked; every own-task write of a kept-local task's session
is held or has `cannotHold`). E2E: `tests/providers/daemon-gateway-held-setup-twins-e2e.test.ts` (a real
daemon) and `tests/e2e/held-own-replay-e2e.test.ts` (each own-task write replayed by the real server).

**A kept-local task's session runs its own trigger while the leader is away** (2026-12-12: a session of
a task kept local on the Mac could not pause, change or delete its own trigger while the Mac slept; each
call ended in a final `task_kept_local` refusal, and the trigger went on firing into it). A trigger of
such a task whose check runs on a host is in that host's armed set (with its target and prompt when one
of the task's sessions runs there) and in no copy. A call naming it by id is asked whose it is
(`src/replica/away-triggers.ts` keptTrigger): its OWN when the caller is a session of the very task the
trigger wakes, read from the host's list of kept ids, which holds each session under its task
(`kinds/local-tasks.ts` isOwnKeptTask). `OWN_TRIGGER_OPS` in `src/replica/kept-local-calls.ts` is the
one table of what each op does then: `trigger_pause`, `trigger_resume`, `trigger_delete` and
`trigger_update` are made in the host's own set at once and journaled as the `op` record any trigger
change on a host writes, which the leader replays through the op, as that session, when it drains the
journal; until the ack the record holds the host's set (a deleted trigger stays off even when a set of
the leader's that still carries it arrives first, a second delete answers "already deleted"). A change
keeps the trigger's target, prompt and fire budget on the host, and only the fields changed go to the
leader. `trigger_test` runs the check once here and writes nothing. Refused as before, final, with words
that say the trigger is not the caller's: any other caller (another task's session, a session the list
holds under no task, a caller the host's gateway could not prove and so marked `callerUnproven`, which
only claims the session it names: `src/lib/caller-unproven.ts`) and a trigger the routines copy withheld,
whose def names no task on this host. **Not knowing whose a trigger is is never "nobody's"**: the
answer has a fourth value, `unread` (`KeptTrigger`), for a host that keeps a task local and could not
read whose the named trigger is (`follower.triggers` did not answer in its 3 s, the routines copy or the
list of kept ids could not be read). The call is then not done, at the check and at each route (the
pause, the resume, the delete, the change, the test and the read of that one trigger), whoever calls:
`hub_unreachable` with `why: 'kept_trigger_unread'` and a retry time at the check, a 503 with the same
why at a route. It is not final, the caller tries again, and it is never a `needs_leader`: the process
manager answers a `needs_leader` that is not final itself, and that answer would make the change. A
host that keeps no task local is as before. Each reader of the four values is a `switch` with no
default, so a fifth fails the type check. No
list on the host shows such a trigger, its own session's neither. A `trigger_create` of that session is
still held whole (above): it is not armed on the host and has no id until the leader is back, so there
is nothing of it to pause meanwhile. While the leader answers, none of this is asked. Class guard:
`tests/replica/kept-local-calls.test.ts` (every `trigger_*` op of the registry is in `OWN_TRIGGER_OPS`,
or in `OTHER_TRIGGER_OPS` with why the rule does not reach it; every op of `OWN_TRIGGER_OPS` against the
four values and an unproven caller). End to end in one process, over a real
journal and the leader's drain: `tests/replica/kept-own-trigger-away.test.ts`.

**A host keeps a copy of the Threads of the tasks that live on it** (2026-12-29: in one 51 minute
absence a host's sessions were refused 69 reads of their own Threads). The copy kind `threads`
(`src/core/replication/kinds/threads.ts` the leader's side, `threads-follower.ts` the host's,
`threads-wire.ts` the rows) sends a host the Threads of the tasks whose own session runs there and of
the tasks under them, a held task that runs elsewhere left out (`host-private.ts` livingPlaces, the one
place that says it), and nothing else. The companion never gets the kind and refuses it. The kind goes
with the host's choice of the sessions copy. A thread crosses in parts of about 96 KB and a node's row
names its parts by hash, so one new message sends one part, and a round cut half way, or a node row whose
parts are not all here, leaves the version before it whole; a thread with a part over 512 KB is not copied
and is named (`absent`). The kind goes last on a host's slow link (`wire-turns.ts`): rounds of its own,
newest changed node first, small puts that wait while any other kind's round runs, two minutes a round.
The copy lies in the replica cache, never in `org/threads/`: every write, rename and removal of the kind
goes through one door (`threads-follower.ts` copyFolder), which runs only on a follower and refuses a
folder that, links followed, is the leader's. A leader whose task or session list came back empty or half
read clears no host: its `window` says of how many of its nodes it names the task, and the half rule holds. While the leader is away `thread_list` and
`thread_get` run the leader's own routes over the copy (`src/web/routes/threads-copy-read.ts`), for this
host's own `walnut` calls only, and the answer says so (`copy: {as_of, absent?}`); a node with no copy
here, and a thread no copied node holds, answer `needs_leader` with `threads_need_leader` as before,
never "no thread". Every other read of the store on a host still finds no Threads
(`src/core/org/threads-copy-scope.ts`), so no sweep or push acts on a copy.

What those sessions write to their Threads meanwhile is held whole as before (HELD_WHEN) and run once by
the leader; a read on the host shows it at once. `src/replica/threads-overlay.ts` makes each held write on
the copied node with the store's own pure functions (`threads-model.ts` openThread, updateThread), never
through the write route: a title, words, one line, description, state, question, options and tasks show on
their thread, marked `pending: true`, and everything else (a close, a snooze, a merge, a split, a move, a
filing, and the words of an earlier write under a later one, as a card shows one summary) is listed in
`copy.pending_writes` with its op, time and words; `copy.on_top` counts both. A thread opened away has an id its
session uses at once: the host puts it on the held record beside the call (`newThread`; the call's
arguments never carry it), and the drain hands it to the open route through its replay mark
(`held-replay-mark.ts` heldThreadIdOf), so no other caller can name one; an id another thread has is not
used twice. The Mac must drain `held-thread-id` for a host to give one. A task with Threads off opens its
ask through the report, under that id too (`held-thread-open.ts` openingUnder; it reads the thread by it, and a thread_update of it is refused as in a live call, the task keeping no Threads). A held write stays over the
copy until the first whole round of the `threads` copy after the leader took it, whatever its age
(`overlay.ts` threadWrites): the leader's own time of its ack (`leaderAckAt`) is what the round is compared
with, as this host may hear of the ack after the round that brought the write. Tests:
`tests/replica/threads-overlay.test.ts`, `tests/web/routes/threads-copy-read.test.ts`,
`tests/e2e/held-thread-id-replay-e2e.test.ts`, and with real processes
`tests/e2e/replica-cluster-threads-e2e.test.ts`.

**An approval ask nothing can take while the leader is away is kept as a note of its step, never as
the ask** (2026-12-11: a push's `walnut approve` on a host ended "not approved" while the Mac slept, a
second run could not ask at all, and when the Mac was back nobody told the session). For a Mac that
drains `held-ask`, the daemon's hold (`offline-host-core.ts` holdAwayAsk) keeps an `approval_request`
whose asking process it saw inside its session (its caller proof verified) as an `op` record with only
`what`, `command`, `cwd` and `single_use`: never the detail, the reason line, the proof or a terminal. One record
per step of the session (the command and folder, else the line: `held-asks.ts` stepKey), under
`held-ask-<hash>`, since every copy the CLI sends again comes with a new gateway call id. The CLI prints
"not asked yet", the held mark and the id, and exits 4. When the Mac drains it, nothing of it runs:
`approvals/away-asks.ts` checks the session runs on that host, takes its task from the Mac's own
session record, drops a step asked since, and holds it as a held ask (`held-asks.ts`, reason
`leader_away`). The held sweep tells the session to take the step again: a plain ask as soon as the
caps leave room, one of a task at a time (several released on one snapshot would all see the same
room); a single-use one when the fence would let it through. A plain note and a single-use ask of one
command are two held asks, each going by its own rule. The rerun is an ordinary ask with its own
proof, context and envelope, and ends the held ask asked the same way (`markAsked`); a plain rerun a
cap refuses puts its held ask back to wait (`holdAgain`), told again when there is room. Any other caller, and an older Mac, hear the
refusal as before. Class guard: `tests/replica/away-ask-kept-ratchet.test.ts` (every op that asks a
person is kept so, or among the asks not kept yet: the password, locked-note and browser asks).
E2E: `tests/e2e/away-ask-kept-e2e.test.ts`. An ask whose call names a task kept local on the Mac is
refused on the host as kept local and noted the same way; with the `companion_owns_asks` experiment on
in the host's copy of the settings, the four asker ops leave the kept-local check
(`src/replica/kept-local-calls.ts` `KEPT_LOCAL_EXEMPT_OPS`), so a companion that leads the host is
asked first and the note is written only when it took nothing (`docs/reference/approvals.md`).
With the experiment off, a wait, consume or cancel of an ask that companion already made (its
id's shape) still leaves the check (`namesLedAsk`): the switch stops new asks, never one already taken.

**A session's close of its own task while the leader is away is held whole, and the leader runs it
with every online check** (2026-12-08: a session's `task_complete` with a result reached the companion
while the Mac slept, ten seconds after its `usage_watch` was held on its host, and the companion
completed the task at once, on data with no ships or watches; nothing checked it when the Mac came
back). Which task a call closes is ONE rule for the host, the companion and the Mac
(`src/ops/close-call.ts`, bundled into the daemon): the call read as the op executor reads it (an op's own
other names, then a key's spelling or other name: `task_id`, `taskId`, `task`, `ID` and `Phase` close what
`id` and `phase` close; a key the op does not take refuses the call, so `task_update {status: "done"}` is
no close), each side resolving the task as the server does (the whole id wins, else a unique start of any
length). Its samples are generated from the executor's renaming rules (`tests/ops/close-call.test.ts`).
The gateway asks `offline-host-core.ts` holdOwnClose before any door (this host's own server, the
companion, the daemon's own away answer) whenever no leader takes the host's calls or one still drains its
journal. A `task_complete`, a `task_update` to phase COMPLETE, the caller's own rows of
`task_complete_bulk` or `task_update_bulk` (the first held as its single op, every other one taken out and
named as not recorded; the rest goes on and the two answers are one) and an `api` call to a close route
in any letter case (`POST .../tasks/:id/complete`, `/toggle-complete` of a task the host shows open,
`PATCH .../tasks/:id` to COMPLETE or done) become one `op` record marked `held`, with `closes: <task id>`,
`since` (when the Mac last confirmed this host's copy, its clock) and every argument the call gave, after
that session's earlier held calls (Mac drains `held-close`). The task reads open on the host meanwhile.
The session hears that the task is NOT complete yet, that the leader runs the close once as it with every
check it makes online and tells it if it refuses, and not to close again or redo the work. A retry of the
call answers as its first; another close of the task while one is held is not recorded, and its answer
says so: which fields the held close carries and that this call's were not kept. The daemon's own away
answer and its hold of a refused call (a kept-local refusal, the companion's unreachable) ask the same
hold first. The companion refuses an own close (`hub_unreachable`, taking nothing) from a daemon that
says it holds them (`holdsOwnCloses` on the gateway frame, `backup-gateway.ts` ownCloseRefusal); it
reaches the companion only when the host did not hold it (its copy lacks the session, or names the task
otherwise), so its words say only the truth: not completed, nothing saved, complete it again once the
Walnut server answers (`tests/core/own-close-both-sides.test.ts` runs both sides on the same samples).
The Mac runs the record in its seq order (`offline-merge/held-close.ts`): a task store that does not
answer is tried again; a task gone is not applied and its session told; the call's own start of an id
that names another task (or several) on the Mac is refused and its session told to close again with the
whole id; a task already complete (a person closed it) runs the close as online, which keeps the
reviewer's score, writes no report and reopens nothing, and a held toggle of it, which would reopen it,
is dropped. Otherwise what
the session shipped while away is recorded first (`held-close-ships.ts` catchUpShips): the leader reads
the session's transcript through its host's daemon, the whole stretch from `since` (moved to the host's
clock) to the close's call, back window by window past the read ceiling, and each subagent's own
transcript (the stream carries a subagent's calls online, and the runner's hook records them); a team
agent runs as its own session and is not read. A ship is keyed by its tool call id, as the hook keys it;
a key already recorded for another task stays that task's; a land whose result is cut short counts as
shipped unless its head says it failed. Not knowing is no pass: a session the Mac has no record of, a
transcript or a subagent's transcript not found, a stretch not read back to `since`, a read past its
150 s deadline (one for all its files), or one not ended yet makes the close wait apart (`ShipsUnknown`,
a `WaitsApart`): the records after it drain on, its own task's too, and once the Mac's drain took it the
host reads as away no more (`pendingHandover` skips a held close a drain took; still one record there).
One read per close at a time: a try waits 3 s for it, the next try takes its answer, and a read past its
deadline stops at its next step (the daemon's reader cannot be cancelled) before a try reads anew. Each
wait is a line at info. A read that could not be made yet (`notYet`: its host answers no read now, or
the read has not ended) takes none of the close's three tries, up to 20 such waits in one stretch (5 s,
30 s, then a minute each, about 20 minutes); a try that comes 10 minutes or more after the last wait
was due starts the stretch anew (the leader slept or the link was down), up to 200 free waits in all.
A read that was made and
failed takes a try (2026-12-09: a leader back after 135 minutes spent all three in 31 s while its host
answered no read yet, and gave the close up). While only such closes are left on a host, the starts
asked while away of its other tasks do not wait for them; a move of its service set still does. Past
the drain's tries the close is not run, the task stays open, and only its
session is told to complete it again now that the Mac answers: one warn, an entry in the drain's log
marked `held-close-unchecked`, which no letter lists (`letter-rules.ts heldCloseUnchecked`).
Then the real op runs as that session under the call's id with no `replayed` mark,
so `admitSessionClose` checks requests, own work still running and what the user is owed
as online. A refusal is the session's, told to it (it wakes); a success ends the task's
sessions as online; a close given up because an earlier record of its task was given up is told to its
session too. Not held, as before: a person's close, a lead's close of another task, a trigger's or a
job's, a call whose arguments ride in a file (refused while away), every close where the Mac's drains
lack `held-close` (an older Mac: queued or taken as today), and every close from an older daemon (it sends
no `holdsOwnCloses`, so the companion takes it as today). `replayed` stays for the closes still journaled
as `task-fields` (another task's, an older pair). Ratchet: `tests/core/held-close-ratchet.test.ts` (every
close-capable op and close route is held or refused while away, by the one rule, and every door asks the
hold first). E2E: `tests/providers/daemon-gateway-held-close-twins-e2e.test.ts` (a real daemon) and
`tests/e2e/held-close-replay-e2e.test.ts` (the real server's replay and gate).

**A write this host may not queue goes to the companion that leads it** (2026-12-27: a session closed
another task with a result while the Mac slept, on a host with no Walnut server of its own, and the
host refused it though the companion would have taken it). The daemon's own away answer refuses fields
only a leader takes (`needs_leader`, `why: fields`; `offline-host-core.ts`). `sendGatewayRequest` then asks the
companion, as a host's own Walnut server's refusal already does (`follower-gateway-core.ts`), and only
for a Mac whose own-task closes are held here (`holdsOwnCloses`): to an older one the companion would
complete the caller's own task with no check. When the companion takes nothing (`tookNothing`), the session
hears this host's first answer. A field the Mac never takes from the companion (`director`, `report`)
refuses the write there whole (`backup-gateway.ts` TASK_FIELDS_FOR_PRIMARY). The companion's own task routes
refuse the same kind of update, and a task it makes with a field a journal record does not carry (a local-only
mark, `director`, `pure_leader`) goes to the Mac as its whole row (`src/core/leader/primary-task-fields.ts`).
A Mac trusts no record that does not say whether its maker asked for local only: until the companion's drain
answer says its build does (`CREATES_SAY_NOT_LOCAL`), the Mac ends each drain without naming `task-create`, so
that build keeps new tasks in its queue, whole; and a record without the word, from it or from a person on a
host (from before `follower-create-local-v1`, whose quick start drops the choice), makes a task held off outside services until a person sends it
(`apply-v2.ts` localChoiceOf). A session's create on a host that asks for local only is refused there while away. `tests/e2e/companion-close-mac-away-live-e2e.test.ts` runs it whole.

**A start asked while the Mac is away runs once when it is back** (2026-12-03: a session's task_create
reached the companion, the task was made, its start answered "start it with task_start once your Mac
answers", the caller never did, and the task sat not started for 80 minutes after the Mac was back).
A session's start of a task made while away that its writer cannot run is kept in the writer's journal
as `start-asked` (task_start's own arguments with a mode only as named, the create's thread,
the session as actor, `unproven` when its host could not prove the session, and on the companion the
asking host), only for a Mac that drains the
kind: the companion for every start of a task it made (its create's start, or a task_start of it:
`leader/start-kept.ts`, the start route and `backup-gateway.ts`), and a host's own server for a start
of a task its journal made that it cannot run itself (another host, an engine, a field only the Mac
takes: `replica/away-starts.ts` keepForMac, the daemon's `follower.op` task_start). The route answers
202 `kept_for_mac`, and the op says the Mac starts it and not to start it again (`ops/task-execution.ts`
startTaskKeptOutcome). The Mac's drain keeps the record on disk before its ack (`cache/asked-starts.json`)
(a later ask of the same task replaces it) and runs it after the drain, at boot and each minute while it
waits for its task or for its host's drain to end (`offline-merge/asked-starts.ts`): a task closed, or
already with a session or a queued start, is dropped; otherwise task_start as the asking session (unproven
when the record says so, so the start-mode ceiling is the online one), its call id from the record, so a
run after a restart meets the first start in the applied-ops ledger. A start that fails tells its asker,
and so does a task its writer did not make, a task that did not arrive within 30 minutes however old
the ask (look for it, then create it again), and an ask more than 7 days old once its task is here (a
record a rolled-back Mac left undrained, taken by a later upgrade). It starts outside any caller scope
the drain ran in, and a companion record's origin stays the companion's. A newer ask kept
while an older one ran is never dropped with it. Undrained `start-asked` records hold no task row or
queued op on the companion, and records of kinds the Mac's last drain did not name do not count as due.
An older Mac never gets the kind and its caller hears the old words; an older daemon refuses the write
and the host keeps its old refusal. E2E: `tests/e2e/away-asked-start-e2e.test.ts`.

**A run's record and its task may come through two journals** (`offline-merge/made-while-away.ts`): the
companion that leads makes a task, another machine runs it. The two drains have no order, so a `run:
'task'` record whose task is not here yet waits apart, with what its session did behind it
(`offline-handover.ts` Batch.awaited), and other work of the host drains on. A task made by that host or
by the companion is taken, never a third machine's or the Mac's own. Who made it is read from what the
task keeps for good (`created_by_op`, whose shape names the companion: `task-op-id.ts`), since its marks
hold 32 changes and the ledger 30 days; a maker nobody can name any more leaves the process running and
names the session in a letter. Refused at once when its create was decided here and left no task.

Tries never end that wait while a companion is set up: only a read of its journal and its task queue to
their end, asked for after the record came, with the task still not here (`offline-merge/companion-read.ts`;
the companion says in each drain answer how many task writes its queue holds, `taskQueue`; an older one
says nothing, which is not "none"). Until then nothing is acked or ended, and after about 20 minutes one
letter says that the session waits and for what. A session whose task's create this same host still
holds (its maker waits for a task of its own) waits for that create, whatever the companion says. A
companion set up anew has a journal of its own (`journalId` in each drain answer, kept beside the journal):
its empty answer ends no session whose record is older than the first read of it, and the letter says that
what the one before it held may not come; that wait has no end of its own. With no
companion, or once it is turned off, the wait runs out after about 20 minutes.
Then, and for any refused run, its process is asked to end through its owner (again a few times when the
host gives no answer) and the letter says how to go on from its conversation.

What waits hides nothing: a drain reads on past the records it left (`offline.drain {after}`), and the ack
names them (`waits`), so they hold their host away for that session's own calls alone (`pendingHandover`).
A host of an older build knows neither: its first 200 records are read, and it stays away for all.

A start the companion kept also waits, up to 30 minutes, for a machine whose record says it ran the task,
for the journal of the companion's own machine (it may have started the task itself, whatever machine the task
would start on now), and for the one of the machine it would run on (`asked-starts.ts` unreadMachines, `journals-read.ts`). When
the 30 minutes run out it starts all the same, and a letter says which machine could not be read. Test: `tests/core/offline-merge/drain-session-other-journal.test.ts`.

**The leader's message to a session stopped on another host starts it there** (`leader.deliver {start}`,
capability `leader-deliver-start-v1`, experiment `companion_own_machine` read on the companion;
`backup-gateway.ts` routeSend, `offline-host-core.ts` deliverLeaderOnce): the target host starts it by the
rules just below. An answer wakes its asker, a notice nobody. Not started: nothing was taken and the
sender's host holds it. May have run: `hub_timeout`, never held too. An older host answers as before.

**A message to a session stopped on this host starts it here while the Mac is away** (2026-12: three such
messages, two of them with the target's CLI ended by the idle reaper minutes before, waited 78 minutes
for the Mac). `startForMessage` in `src/providers/offline-host-core.ts` is the one way, for a send, for
an answer whose asker is stopped here, and for both callers (the host's own Walnut server asks with
`follower.peer {resume: true}`, capability `follower-peer-resume-v1`; the process manager's own answer
calls it directly). It picks the session by a trigger fire's rule (`triggerTargetOf`,
`host-trigger-target.ts`), starts nothing over the live session limit, with a full journal or for a
quiet note, and journals a `resume` beside the `delivery`, which every Mac already drains without
sending again. A start that may have written is told as `hub_timeout`, never held too; one that wrote
nothing (`not_started`) is held as before. Every away answer passes one fence first (`answeredBefore`), so
its asker reads one, whether it runs, is started, or came up meanwhile; a person's message to a session
being started waits for that one start. Every reason a stopped session is held after all is listed
with why in `tests/replica/away-sends-companion-class.test.ts` (`STOPPED_HERE_HELD`, `NOT_STARTED_WHEN`).

**An answer to a request the Mac opened reaches its asker here even when no copy names the request yet**
(2026-12-26: the Mac left 1 to 2 seconds after it opened two, and both answers waited 17 minutes). The
process manager reads the request's id, target and words from the answer it relays to its own session
(`src/providers/opened-requests-core.ts`, in memory, per Walnut) and looks there last: its own row, then
the slice, then this. The host's own Walnut server gets the same list as `opened` in `follower.pending`
and reads it only while the Mac is away, after its copy, and only when the copy was made before the
request was opened. An older process manager sends none and an older server ignores it, so there is no
capability. It is a copy: an answer writes a `settle`, never a `row`. The leader's next list ends it, and
so do an answer relayed to the leader, one that came from it, a close of the asker's task through this
host, a day, and 200 newer ones. An op whose answer can name a request joins `REQUEST_OPENING_OPS`
(guard: `tests/providers/opened-requests-ops.test.ts`). Away, a request the Mac settled WITHOUT an answer
(`notified`: the target's turn ended with none; `expired`) still takes one here, as it does on the Mac;
`replied` and `withdrawn` stay the Mac's.
An answer this host gave already is never held, alone or in a list and also after a restart, since its
replay would reach the asker again: of a list only the requests with no answer yet are sent or held
(`openOfAnswer`, `opReplies`; the server's twin `replyTo`). Each asker's part of a list has a message
and op id named by the asker (`partMid`), so on a retry after a restart one asker's record never answers
for another. An answer held for the Mac counts as given (`answerHeldHere`). The leader's clock is read from every slice,
probe and ack (`heardAt`), so a host whose clock is minutes off keeps the same rule.

**Why this host's own server did not deliver a message is a code too** (`src/replica/not-delivered-why.ts`),
on its "a message was not delivered here" line, whether the call was then held for the Mac or, while the
companion leads, passed on to it (`refused`).

**Why the companion took nothing of a call is a code** (`src/core/leader/not-taken-why.ts`), in its
answer's `detail.why`, on its own "answered a host" line, and as `takenNot` on the host's "held for the
Mac" and "refusal stands" lines (`not_said`: an older companion). Codes and argument names only, and for
`target_host_unreachable` the host's name (`targetHost`, `takenNotHost`). The same list says of each code
how its cause passes (`passes`), and the host waits by that alone: `no` is held or refused at once, `soon`
(another host's link or lead) is asked again every 5 s within the call's time, `leader` waits for a leader
to speak, as an unknown code or none does.

**A close made while the Mac is away calls off its kept start and carries its report** (2026-12-16:
four tasks made and closed through the companion were started when the Mac came back, and their
closes' reports never reached it). A close on the companion (a complete, a batch, a PATCH of the phase
or status) of a task whose start it kept journals `start-dropped` with the close's time
(`leader/start-kept.ts` dropKeptStartForMac), only for a Mac that drains the kind: past the journal's
cap for a start known kept, one per waiting start (a reopen, a new ask and a second close write a second
one). The Mac drops its kept start of that task from that writer when it was asked before the close
(`offline-merge/asked-starts.ts` applyStartDropped), and reads the start and the task again right before
it runs one. The close's report (its words, its writer, a settle made with it) rides the update op and
the journal record (`offline-merge/carried-report.ts`); the Mac writes it in one row write timed at that
close, only while the close stands and no later report is on the row, so a replay writes the same again
and a store failure leaves the record for a retry. A phase or status write folds in the journal only with
the very same write (`providers/offline-journal-core.ts` coalesceInto). Tests:
`tests/core/offline-merge/drain-companion-journal.test.ts`, `tests/core/offline-merge/carried-report.test.ts`,
`tests/core/leader/start-kept.test.ts`.

**A private or keyed task made on a host is a kind of its own in the journal file** (`keyed:task-create`),
and so is every later record that names it, a session of it or a request of either (`keyed:session`, ...;
`providers/offline-journal-core.ts` lineKindOf). A person may put an older version back while they wait: it
knows `task-create`, not its marks, and would make a plain task of a private one. A kind it does not know
stays in the file, neither handed out nor acked, on an older process manager too; this one hands them only
to a server that says `task-create-keyed`. Rehearsed against the published release:
`scripts/release-rehearsal/keyed-create-downgrade.mjs`.

**A relay that reaches its server after its caller stopped waiting is not run** (2026-12-07). Each
attempt of a relay to the primary names when the host sent it (`sentAtMs`, the host's clock) beside
how long its caller still waits (`callerWaitsMs`). A server that slept after that (its sleep ledger,
`src/lib/sleep-ledger.ts`) and finds the attempt more than 5 s past the caller's wait does not run
it, judged twice: when the frame arrives and again right before the call runs, for a sleep that began
after the arrival (`src/core/peers/relay-late.ts`, `relayCameLateMs` in `src/providers/gateway-core.ts`).
It answers `hub_unreachable` with `detail.late` and that attempt's `sentAtMs`, keeps no memo of it,
and sends it beside the relay's answer (`sendAside`), so a later attempt that ran still gets its answer
up the link. The host has usually answered its caller `hub_timeout` long before and drops the word.
A host that slept as well and still holds the relay drops a refusal about an attempt before its last
one (`lateRefusalOfEarlierAttempt`: the last one may be running) and, refused on its last attempt,
sends the relay once more, never twice (`relayGoesAgainWhenLate`). The two clocks: the server keeps,
per host, the smallest `receivedAt - sentAtMs` of that host's last relays that crossed with no sleep
near them, and moves a send time onto its own clock by it. Before any such relay the clocks are taken
as equal: a host whose clock is ahead has a late relay run as before, and one behind by more than the
caller's wait has a relay sent just after a wake refused, and its one resend too (its caller is told
nothing ran and asks again). Three readings in a row well above the smallest kept (a clock was set)
start the readings afresh. Without a sleep seen by the server, a
relay from an older daemon, or one whose caller named no wait, runs as before. Not covered: a call
whose own run the sleep interrupted (it finishes after the wake), and a frame held back by something
other than this machine's sleep. Incident: a `task_pin_set` sent as the Mac's lid closed was answered
`hub_timeout` after 20 s and ran in a dark wake two minutes later. Tests:
`tests/core/peers/relay-came-late.test.ts`, `tests/providers/daemon-connection-late-relay.test.ts`,
`tests/providers/daemon-gateway-resend-twins-e2e.test.ts`.

**A relay carries two words for a lost call and a long hold** (2026-12-04). A server whose own call to
its API got no answer says `readOnly` on its `hub_timeout` for a core read (`src/core/peers/lost-answer.ts`;
the leader's relay and the companion's), and the daemon passes only the literal `true` on, from the
leader, its bridge and this host's own server (`gatewayReadOnlyOf`); its own timeouts carry none. The
session's client sends such a read again once under its call id (`src/providers/lost-call-follow.ts`).
Every relay attempt names `callerWaitsMs`, how long its caller still waits (the companion's bridge frame
names `answerInMs`); the server cuts a `wait_ms` past it to it (`src/ops/hold-clamp.ts`).

**The caller proof rides both relays, and both hellos say so** (2026-12-11). The `callerProof` a daemon
writes on an approval (`CALLER_PROOF_OPS`, `docs/reference/approvals.md`) goes to the cloud companion
unchanged while it leads (`forwardToBackup`), and the bridge hello says `caller-proof-v1` on the same
condition as the trusted hello (the daemon reads its gateway socket's process), so the companion can
tell a proof-writing daemon from an older one. Nothing on the companion reads it yet. Guard:
`tests/providers/caller-proof-advert-ratchet.test.ts` (one constant, one condition, on every hello).

**The companion's "ask again" is passed on as it is** (`ask-again-v1` in the bridge hello). A wait on
an approval the Mac made, while the Mac is away and the companion leads, is answered by the companion
with `needs_leader` and `detail.ask_again`: the one `needs_leader` of the companion's that is the
caller's answer as it is, where every other one means "it took nothing" and this host's own refusal
stands (`src/providers/follower-gateway-core.ts` `askElsewhere`). The command then asks the step
again, of the companion, and that ask (`supersedes`) is never kept as a note on the host
(`offline-host-core.ts` `holdAwayAsk`). The companion says the word only to a link that named the
capability (`docs/reference/approvals.md`). Guard: `tests/providers/ask-again-host.test.ts`.

**A wait in flight to a leader that went away goes to the companion as soon as it leads**
(`takesWaits` in the companion's `leader.claim`, `src/providers/wait-hand-core.ts`, 2026-12-13). A
relay to the primary with no answer stays in the relay book until its call's own time is over: with
the companion leading, no server may take it again, so the attempt's end only arms the rest of that
time (`relayAttemptEnded`), and the caller hears `hub_timeout` ("primary server timed out") up to
90 s after it called. For one kind of call that wait is pointless: a poll its own caller sends
again, which the companion would answer at once. When the companion's claim says `takesWaits` and
the claim is granted, the process manager answers the grant first, then takes each relay of an op
in `MOVES_WITH_THE_LEAD` (today `approval_wait` alone, with its reason) that is still unanswered
at the primary out of the book and routes its call afresh with what is left of its time
(`handWaitsToBackup`, through `relayRoutedAfresh`, the same step a read that falls to the host's
service takes). The call then meets the rules its caller's next call would meet: this host's own
Walnut server first where it has one, else the companion. An answer of the primary's that comes
later finds no relay and is acknowledged `stale` and dropped, as any answer after a timeout is.
Never moved: any op outside the table (it may have run at the primary), a plugin job's call, a
relay with under 8 s of its call left, anything while this process manager pauses or stops, and
everything when the claim does not say the word (an older companion, one with the experiment
off). The companion counts its lead from the claim's answer, and a wait handed over can be read
there before that answer is: its gateway waits for a claim of that host still on its way before it
judges the lead (`backup-leader.ts` `claimSettled`). Not covered: a call that came while the primary
was already silent and the companion did not lead yet was sent nowhere and waits for a server as
before (`waitForPrimary`); the claim does not wake it. Guards:
`tests/providers/wait-hand-core.test.ts`, `tests/integration/wait-hand-twins.test.ts`.

## A task whose session host is gone is never stuck

**A task whose session host is gone is never stuck** (`src/core/sessions/host-lost.ts`; 2026-11-07:
a task on a laptop that went offline answered 502 to task_move, "already has its active session" to
a start elsewhere, and "its host has not confirmed it yet" to task_stop, for good). A stop on a host
with no live link and no answer to a fresh connect (8 s) stops the session here at once: the record
carries `hostLost` (when, which host, why, who), its stop request stays pending, so nothing is sent
to it from here, and the host's reconnect sends that stop before any redelivery (`sessionStops.flush`),
which ends the old CLI and stamps `hostLost.endedAt`. Carrying the work on elsewhere is stricter
(`hostGone`): the link down 2 minutes or more of this machine's AWAKE time (a down link samples
its own clock, `AWAKE_TICK_MS`, so a Mac's sleep never counts), not for a sign-in failure, and this
machine online (the move's new host answers, or another host does, or with none it has an address
and the failure is not its own network); short of that the move or start answers 409
`host_unreachable` with why and when to try again (it was a 502). Then `task_move` copies nothing
from the old host and starts on the new one with Walnut's own copy of the conversation (the
history cache from the last compaction on) or, with none, the task's summary; a start on another
host (`task_start`, quick start) becomes that move. ACP engines keep the refusal (their thread lives
on the host). What it left there comes later: the move marks the old session (`SessionRecord.workLeft`), and
once that host connects and the old CLI ended, `core/transfer/fetch-left-work.ts` copies the task's work into
`from-<host>` under its task directory where it runs now, beside what is there, and tells its session once,
naming what it could not copy too (a shared checkout's changed files, a folder over the size cap).
Claude Code's memory of the old folder comes with it (`core/transfer/left-memory.ts`): no file already in the new
folder's memory is changed, a note of the same name goes beside it as `<name>.from-<move>`. The same file brings,
once, the memory a move of an older Walnut had left (`engine_switch.records.memoryLate` says it was looked for).
What the lost session wrote on its host after the stop is refused at the journal
replay (`lostSessionWindow` in `offline-handover.ts`). A send to a task, or to its old session,
while any move runs is held and goes with the task, never `target_archived` (2026-11-08).
Ratchet: `tests/core/sessions/host-lost-paths.test.ts` (every refusal on an unreachable host, per
file, with its way out); live: `tests/fleet/host-lost.fleet.ts`.

## A read never brings an archived session back to disk

Old Claude Code sessions are archived on their own host (`src/providers/transcript-archive.ts`):
`<sid>.jsonl` and the larger files under `<sid>/` become `<file>.gz` beside a manifest, and the
`.gz` files may later go to remote storage, leaving only the manifest. **Only three things put
them back as plain files**: a start, resume or fork of the session (`restoreForStart`), the
`transcript.restore` command, and a change of the files themselves (a move of the conversation to
another folder, a line added to the transcript; `restoreArchivedAt`). A read never does
(2026-12-14: reads restored, and one reader that walked every session brought 664 of them back
in a morning, 7.6 GB written; a whole rebuild of the search index would have brought back all
24,315).

A read answers the real content from the archive (`src/providers/transcript-read-through.ts`):

| Command | An archived file answers |
|---|---|
| `fs.stat` | the plain file's size and mtime from the manifest (`archived: true`); nothing is fetched |
| `fs.read`, `fs.readBounded`, `fs.readRange` | the bytes, decompressed as a stream out of the local `.gz`: a range skips to its start and keeps only what was asked. Each command keeps its own ceilings and error words. Ranges of one file that go forward continue one stream. A stream that is asked to seek keeps what it passes, packed again in segments, at most 32 MB for all files (`transcript-seek-store.ts`), so a reader paging backward decompresses the file once, not once per page. A file renamed between a command's look and its open (a pass sets it aside, a restore puts it back) is looked for again, never answered as missing |
| `fs.ls` | archived files under their plain names, with their plain sizes, in a project folder and in a session's `<sid>/...` folders; the archive's own files (`.gz`, manifest, lock, temp, set-aside) are left out |
| `fs.find` | the plain path for a `<sid>.jsonl.gz` or manifest hit, nothing restored |

A file only remote storage holds is read into memory, never to disk: the process manager asks its
server (capability `history.read`; only the server holds the storage's credentials) for the
compressed object a part at a time (`offset`, `length`; 4 MB, `REMOTE_READ_PART_BYTES`, so one
answer fits a process manager frame), decompresses the parts as they arrive and checks the whole
against the manifest's hash when the last one is in (a read that stops before the last part of a
larger object answers bytes checked by length and by inflating only). An object of any size is read this way with a
few parts held. With the storage out of reach the read fails with the reason in words; it never
answers "missing". A failed read is remembered for a minute or more, per file, so a refusing
storage is not asked on every read; that memory is the read's own, so it holds back neither the
other files' reads nor a restore. A server too old to answer a part is said as that, and is asked
again by the next read.

A plain file at the path always wins, and so does the original set aside in the first hour after
a pass (`<file>.walnut-orig`). The lookups (`findLocalJsonlPath`, `resolveJsonlPathHostLocal`)
answer an archived session's plain path with nothing restored, so **no file is at that path**:
read it through the file commands, or on the host with `openForRead`, `statForRead`,
`readdirPlain` and `streamForRead`. Code that must change the file restores first, by name, and
joins the list in `tests/providers/transcript-archive-sites-ratchet.test.ts`, which fails for any
other caller of a restore.

## Daemon restart

**Daemon restart:** old `cleanup()` leaves CLI alive. New daemon reconciles sessions.json then scans `.pgid` files: scan MUST skip sids already adopted (`if (sessions.has(sid)) continue`). All death paths funnel into `reapSession()` in `daemon-core.ts`; it calls `isTurnCompleteExit()` to normalize code to 0 when JSONL tail shows clean turn completion (otherwise every turn-end shows "exit -1" in UI).

**A CLI that ended with nothing in flight is not a crash** (`daemon-fold.ts settledTurnEnd`, read by
`reapSession`). The reap drains the fold first and judges the death by it, the same reading the snapshot
and the status use: the last turn THIS process ran (past its spawn offset, kept across a restart in the
registry's spawn-time `cronMetadataOrigin`) ended with a result that is no failure, and no background
task, team, cron, wakeup or permission prompt is left. Then an exit code that says nothing (-1: an
adopted CLI nobody saw exit; 128 + n: a signal) reads 0; a CLI's own code (1 with its message) is kept.
Until 2026-12-12 it read only the stream's last line, and Claude Code ends every turn with lines after
its result, so every adopted CLI that ended while idle read Error. The stderr quoted as a death's cause
is only what the CLI wrote after its last finished turn (`stderrAtLastResult`, set by the tailer at each
result and kept in the registry): the user's shell start-up noise (a prompt theme's `tput` with no
terminal) is written long before. Tests: `tests/providers/daemon-settled-exit.test.ts`.

## Work survives a daemon restart (experiment `work_survives_restart`)

With the experiment on (its default since 2026-11-24) and a daemon that names the capability, work started on a host outlives the
daemon that started it, and the next daemon follows it. The known exceptions, where the code picks
the safer side or says it does not know:

- A run adopted with no start time recorded (its daemon died a few ms after the spawn) is followed
  but never signalled, and let go at its deadline plus 60 s (`endedBy: 'let-go'`); it may still run.
- An ACP command whose daemon never answered reads `result_unknown`, never a guessed success.
- A trigger fire whose whole line went into the pipe of a CLI that died before reading it counts as
  delivered (no second copy; that fire is lost). A fire being delivered at the moment of an upgrade
  from an older daemon, which wrote it under another uuid, may be delivered again once.

- **host_exec** (`host-exec-detach-v1`): the command runs under a `/bin/sh` wrapper that writes its exit
  status to a file (`detached-run.ts`); the output goes straight to its log. The next daemon adopts it
  from its registry entry (`host-exec-adopt.ts`), so deadline, stop, `wait_for` and the exit code work as
  before. The audit only records: a run whose start line left the audit's 1 MB tail is still adopted.
  A run, detached or not, reads ended only once its end line is in the audit (`endJob` in
  `host-exec-core.ts`), so a daemon that reads the audit never finds a run already answered as ended
  without the line that says how it ended. An append that fails, or does not come back in 10 s, ends
  the run in memory with a warning. The same holds for why a detached run was stopped: its `stopping`
  line and its registry entry are written before the run is signalled and before any answer says
  `killed` or `timedOut` (`stop` in `host-exec-core.ts`); a write that fails or is late is warned of,
  each by name, and the run is stopped all the same; a daemon that is going (a rollback) signals at
  once. A deadline's signal therefore goes that write later than the deadline: when the write held
  it a second or more, the run's end says by how much (`timeoutLateMs`; time that passed before the
  stop was asked, as for a run adopted after its deadline, is not counted).
  A detached run starts only once it can be found again: its wrapper waits on a pipe for one word
  (`GATE` in `detached-run.ts`), said as soon as the run's pid is in the audit (`spawned`) or in its
  registry entry, whichever is written first (`tellToGo` in `host-exec-core.ts`); the next daemon
  adopts it from the audit's pid, else from the entry's (`leftToRegistry` in `host-exec-recall.ts`).
  The pipe is a named pipe made by `mkfifo` through the spawn pool; when the pool has not made it in
  1 s the daemon makes it itself (`FIFO_OFF_LOOP_MS` in `detached-registry.ts`). With neither record
  on disk in 10 s, or its deadline passed while it waited, the run is not started, and the answer says
  so. Only a rollback asked meanwhile refuses it (`daemon_going`): an update leaves a detached run to
  the next daemon, so a start it overtakes goes on. A daemon killed before the word leaves a wrapper
  that reads the end of the pipe, writes its pid to `<exit file>.refused` and ends: nothing ran. The
  next daemon reads that as a run that never started (an end line with only the reason, as a start
  that failed): it answers a read or a stop of it `unknown_job` with that reason, in its words and
  as a field (`neverStarted`), to the task whose run it was and to no other, and the same job id
  may run again there. It answers so from the turn it finds that out, by itself, before the end line
  is in the audit (`endNeverStarted` in `host-exec-core.ts`; 2026-12-18 review: a read in between
  asked the audit, and was answered a job of no kind). When that line cannot be appended it warns
  and holds what the line says where it reads the audit (`neverStarted` in `host-exec-recall.ts`),
  so its answers stay the same and the run is not adopted again. The server hands that fact on (`neverStartedOf` in
  `src/core/hosts/host-exec.ts`; 2026-12-18: it knew only `unknown_job`, and answered the same
  `job_id` sent again "already ran ... Nothing ran again", so a caller took a command that never
  ran for run). A read or a stop of the job answers `unknown_job` with `neverStarted`: the run never
  started, why, nothing ran, and it may be run again (`unknownJob` in `host-exec-jobs.ts`), and the
  server drops its own record of that send: only what a send that was over before the host was
  asked wrote down, of the asking task on that host (`forgetNeverStarted`). A call sending the id
  at that moment, or one that ended since the question went, may be the run the host started after
  it answered (a read and the same call sent again at once), and what is under the id then stays:
  the run's place in the caps, and the id on disk that tells a resend from a first call. The host
  itself refuses an id only while it holds the run and for an hour after its end, so without that
  record the same id sent again after a server restart, past that hour, would run the command a
  second time. The same `job_id` sent again then runs the command, and
  so does one sent again with no read between (`sameJob` in `host-exec.ts`), its answer carrying
  `earlierNeverStarted`. Only a run that started is kept from running twice (`sameJob: true`, and
  `job_gone` once its host no longer holds it). A daemon from before the field is answered as
  before. A wrapper killed before it could write that reads as before (ended with its daemon, or by
  SIGKILL).
  A run's wrapper is the process at its pid that started when the run's entry says; when ps names
  another start (Linux counts it from a boot time read off the wall clock, so a stepped clock moves
  it), it is still the wrapper while its command line carries the run's own exit file
  (`isWrapperLine` in `detached-run.ts`).
  What the gate needs of a machine is asked of the machine by
  `tests/helpers/detached-gate-mac-probe.sh`: a named pipe opened for reading and writing with no
  reader there, the wrapper's text under each sh, ps naming a wrapper that waits, and bun not handing
  the pipe's writing end to a child it starts later. A test runs it on Linux
  (`tests/providers/host-script-gate-killed.test.ts`). No test runs on a Mac; there it was run by
  hand on 2026-12-18, and all 40 checks passed on Darwin 25.6.0 arm64 with bun 1.4.4 (/bin/sh, bash,
  zsh as sh and dash; bun's main thread and a Worker's).
  Four limits are known and left as they are. A stop (a deadline, a rollback, a stop asked for) that
  comes between a wrapper's exit and the daemon's read of its exit file still signals by the
  wrapper's pid: a window one file read wide. The `.refused` file of a host_exec run that never
  started is not removed: it stays beside the run's log, so every daemon that follows the run reads
  the same from it. And a run whose daemon died with neither record of its pid on disk is read by
  the next daemon as ended with its daemon until its wrapper has written that file, which it does as
  it reads the pipe's end; from then on it reads as never started (`jobFor` in
  `host-exec-recall.ts`: with no pid there is no wrapper to wait for). And a run with its pid on
  record is adopted by the next daemon before that daemon has read its wrapper's word: for that
  moment a read that does not wait is answered with a run that goes, and the next read says it
  never started (a read that waits is answered only then).
- **Plugin scripts** (`host-script-detach-v1`): the server asks again with the same `scriptId` after a
  lost link and gets that run's result (`host-script-detached.ts`, `src/core/hosts/host-script.ts`).
  A run's files are never there half written (`writeWhole` in `detached-registry.ts`: a temp file, then
  a rename), so a daemon killed inside a write leaves a run the next one reads back. A script starts
  only once it can be found again. Its folder is made under a temp name, its wrapper is started on it
  and waits on a pipe for one word (`GATE` in `detached-run.ts`), `meta.json` goes in with the
  wrapper's pid and start time, the folder is renamed into its place, and only then the word is said
  (`record` and `release` in `host-script-detached.ts`). The rename is what takes the id: with a
  folder of the id already there it fails, and that daemon's wrapper is not told. So a folder in its
  place always names its wrapper's pid. A daemon killed before the rename leaves nothing in the run's
  place and a wrapper that reads the end of the pipe and ends; asked for the same id, the next daemon
  starts it. One killed between the rename and the word leaves a script that never ran: its wrapper
  says so in `exit.refused`, and the next daemon answers `the script was not started` and keeps that
  as the run's result for `RESULT_KEEP_MS` (10 minutes, the time any result is kept for a late ask
  of the same call; every call has its own id, so a kept answer never blocks a new run). A wrapper
  killed before it could say so reads as before (255). The wrapper's start time is asked of ps for
  at most 1 s before the pid is written (`PS_WAIT_MS`); with none the run is recorded by its pid
  alone and ps is asked again after the word. A run adopted by its command line after a clock step
  gets the start ps names now written back to `meta.json` and its registry entry, so a rollback's
  stop script still finds it. What is left under a temp name is only removed as litter: a cleanup
  that is wrong about whether its writer still lives makes that one start fail, answered as not
  started, never a script run twice or a run answered as not run. A deadline or a stop that comes
  before the word is answered as not started too, not as timed out. A folder made by a version older
  than the gate may be in its place with no pid: it is never started again, and is read as before
  (255).
- **ACP workers** (`acp-survive-v1`): stdin is a FIFO, stdout and stderr are files, request ids never
  repeat and the read offset is saved (`acp-survive.ts`). A lost command is asked again with the same
  command id, which the worker answers once; when no daemon answers in time the caller gets
  `result_unknown`, never a guessed success (`acp-ask-once.ts`).
- **Trigger fires**: every fire has a persistent id (`fireMessageId` in `trigger-check-core.ts`), saved
  with its batch before the write; a retry sends that same batch and the receiver keeps it once. A fire
  that resumes a stopped session is checked against that session's own records first and written as
  one marked line under a uuid derived from its id (`lineReachedSession`, `lineUuidOf` in
  `line-fate-core.ts`). This part is not behind the experiment (with it off, ids only stop being random
  and a resume is not repeated).

**Rollback.** New-way work is listed in `<state>/detached/` (`detached-registry.ts`), one shell-readable
file per run. `stop-detached.sh <dir> [kind ...]` ends the listed runs whose process still started when
the listed one did, and records why. Every service of this version writes `<dir>/adopts` (the kinds it
adopts) before it tells the launcher it is ready, and ends listed runs of any kind it cannot adopt. The
launcher removes `adopts` before it starts any version and runs the stop script when a ready version
did not write it (a version older than this file adopts nothing). It keeps what a ready version wrote in
`launcher/adopts`, for the running version and the good one, and a put-back ends only the kinds the
version going back did not name there (2026-12-27: a build that died before it owned anything was put
back, and three host_exec runs the good version had started itself were ended with it). A handover from an older CLI names
no `adopts`, and the outgoing daemon ends that work itself. A server older than detached runs reads
hello `execHolding`, which counts them, so it waits for them to end before it puts its own daemon in
place; a newer server reads `execHoldsUpdate`, which does not.

**Trigger checks that cannot catch up.** A check interrupted by a restart runs again, and a fire is
delivered once. What a check missed while no daemon ran is caught up only when the check can see it
afterwards:

| Kind of check | What happens across a restart |
|---|---|
| Compares the current value with the last one | A change that came and went while no daemon ran is never seen |
| Reads a source that keeps data for a limited time | Data that expired during the gap is gone |
| Consumes what it reads at the source | A restart after the check consumed items but before its state was saved loses them |
| Fires (`fire: true`) without items | Whether it fires again depends only on the script's own state |
| First run, or its state was lost | Unreadable state is replaced by empty state; state unused for 30 days is deleted; a failed save is only logged; nothing is fsynced |
| A save still being written | Saves are written off the event loop (`state-file-writer-core.ts`), newest content per file; reads take the unsaved state first; a fire, a check report, a host delivery and the replies to configure, claim and ack wait for their save; a stop writes what is queued. A kill or a power cut before a save lands loses it, and nothing that waits for it has gone out yet: the next daemon goes on from the state before it. A save that fails is logged and what waited for it goes on, as before |
| Clock routines | Missed runs catch up once, merged into one run |
| Ids pushed out of the `seen` list | Fire again (a duplicate, never a loss) |
| More than 50 undelivered fires (`PENDING_FIRES_MAX`) | The oldest are dropped |
| Throttled checks | Keep the cursor they had |
| Check state over 16 KB (`CHECK_STATE_CAP`) | The run is refused as an error; the last saved state stays |

Tests: `tests/providers/host-exec-detach.test.ts`, `tests/providers/acp-survive.test.ts`,
`tests/providers/acp-ask-once.test.ts`, `tests/providers/trigger-restart-once.test.ts`,
`tests/providers/oneshot-mcp-restart.test.ts`, `tests/core/hosts/host-script-reask.test.ts`.

## An app a session opens gets no session env

An agent session's shell carries the session: Claude Code puts `CLAUDECODE`,
`CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID` and `CLAUDE_PID` on every Bash child,
and the daemon adds `WALNUT_SESSION_ID`, `WALNUT_CALL_TOKEN`, the task dir, the secrets the
user let sessions have and the page silencer in `NODE_OPTIONS`. macOS `open` hands the
caller's env to the app it launches, so an app an agent opened kept all of it, and every
window the user opened in it later too (2026-11-29: a terminal an agent opened with `open -a`
made the user's own `claude` say "Transcript saving is off: inherited
CLAUDE_CODE_CHILD_SESSION marker"). One module owns the rule: `src/providers/session-env.ts`.

- **Launch shims.** (On macOS `git` sits there too, for another reason: `src/providers/checkout-share.ts`.) The daemon writes `open`, `osascript`, `xdg-open`, and the editors' CLIs
  this host has (`code`, `cursor`, `subl`, `zed`: they start their app themselves), into
  `launch-bin` beside the gateway socket's `bin` and puts that dir first on every session's
  PATH (the native preamble, an ACP worker's PATH, host_exec runs). Each drops the session's
  variables (engine and Walnut prefixes, the names the daemon lists in
  `WALNUT_SESSION_ADDED_ENV`, the silencer), takes Walnut's dirs off PATH and runs the real
  command. Not tmux or screen: a server an agent starts is its own work (its jobs, Claude
  Code's tmux teammates) and needs the session's env, and Claude Code reads a marker it finds
  in tmux's global env as ambient and keeps saving transcripts.
- **Walnut's own launches.** Every `open` or `xdg-open` the server or CLI runs passes
  `env: appLaunchEnv(process.env)`; `tests/providers/session-env.test.ts` finds each one in
  `src/` and fails on one without it.
- **Servers, daemons and new CLIs** drop only the session's identity (`SESSION_IDENTITY_KEYS`,
  operator config kept): `web` forgets it at boot, and a daemon started inside a session never
  hands it to the CLIs, ACP workers, host_exec runs and plugin jobs it starts.
- **Not covered:** a program an agent runs by its full path in the background
  (`/Applications/X.app/Contents/MacOS/X &`) is a plain child of its shell and keeps its env
  (a PATH shim sees only bare names, and catching every exec would take ptrace or library
  injection, which macOS refuses for signed apps; an agent starts an app with `open`, which is covered),
  and a login shell on macOS (`zsh -lc ...`) puts /usr/bin ahead of the shims (path_helper).
  Claude Code's Bash tool is not one: it sets its own PATH after its login-shell snapshot.

## A session's stdin FIFO is write-only (mode 0200), and nothing but its CLI may read it

**A session's stdin FIFO is write-only (mode 0200), and nothing but its CLI may read it.** A FIFO
has one byte stream and any reader takes from it. On 2026-10-05 an agent ran
`grep … $(ls -t)` in the streams dir; Claude Code's `grep` is its embedded ugrep, which reads a
FIFO named on its command line, so for 12 minutes every line written to every live session on
that host went to grep. The daemon locks each FIFO right after it opens it for the CLI, on every
adopt path, and in its startup permission repair (`LIVE_FIFO_MODE`, `daemon-core.ts`); the CLI
keeps its fd 0 and the daemon writes O_WRONLY, so neither notices. Behind it,
`send-lost-line-v1`: a line the CLI has not named after 30 s is challenged with a `get_settings`
written after it. Claude Code reads stdin in order, so an ANSWER with still no word on the line
proves the process read past it, and only then is the line written again under its uuid
(`lostPid`, after a lone newline that ends any fragment the CLI holds). No answer proves nothing;
a marker out of the daemon's scan window proves nothing either. Ratchets:
`tests/providers/daemon-send-dedupe-twins-e2e.test.ts`, `tests/providers/line-read-past-rewrite.test.ts`.

## A machine has one id, whichever alias reaches it

Each OS account on a machine keeps one stable id in `~/.local/state/open-walnut/machine-id` (32
random hex digits, made once and never rewritten; never under `XDG_STATE_HOME`, the same rule as
the net key). It lives outside every Walnut data dir, so it survives a reinstall that keeps the home,
a new port, a new or moved data dir and a renamed alias; a copy of the data dir on another machine
does not carry it. The first one is seeded from the id an older build kept in a data dir's
`local/machine-id`: the served data dir's first (the server's `WALNUT_HOME`, a daemon's
`OPEN_WALNUT_HOME` when it has one), then `~/.open-walnut`'s; one rule for the server and both
twins. The daemon update stores still read an entry kept under the data dir's older id and move it
under the stable one, so a stable id another process seeded first orphans none. Where the file
system has no hard links the file is made with an exclusive create. The server reads it through `src/core/machine-id.ts`; both daemon twins send it in
their hello as `machineId` (`src/providers/machine-id-core.ts`). The Mac records the id each alias's
hello gave in that alias's host profile (`~/.open-walnut/hosts/<alias>.json`, `machine`, with what
the row connected to then), and the `hosts` aliases with one id are one machine in every list
(`src/core/hosts/daemon-twins.ts`), though their links were never up at once. A daemon older than
the id sends none, and its aliases are joined only by the pair both links confirmed together, as
before. The backup writer keeps an existing `local/backup/machine-id` and uses the stable id only
where none exists. Known limit: the id is a file in the account's home, not read from the system, so a
machine cloned from a disk image of another (a VM template, a restored home) carries the same id.
Walnut then counts the two as one machine: their aliases join into one row, usage reads one of them,
and the offer of the one Walnut service to one of them (or `service_offer: false` on one) goes for the other too (the one-service lock is not affected: it
is a lock per machine and daemon dir); the id is also the holder id of a switchable leader's write
permission, so two clones read as one holder there. Walnut does not tell clones apart by a second fact:
the facts that would (the host name, a disk id, `/etc/machine-id`) also change on one machine in
normal life, and a changed id makes a data dir read as copied to another machine
(`src/core/home-move.ts`). Tests: `tests/core/machine-id.test.ts`, `tests/core/hosts/machine-id-twins.test.ts`,
`tests/providers/daemon-machine-id-twins-e2e.test.ts`.

## A Walnut has one key on a host, whatever its data dir

A host's daemon keys each Walnut's state by its first home there (`walnut-scope-core.ts`,
`walnutScope.keyOf`, the ONE key every core takes). A home move is declared, never inferred: the
server keeps `local/home.json` (`src/core/home-move.ts`: this machine's id and the data dir's path).
Same machine, another path, and the old path no longer holds a data dir with this Walnut's id: the
data dir moved, and `leader.configure` carries `movedFrom` (the old path) and `formerHomes` (every
path it used on this machine, newest first, at most 8) as the first per-home frame of every connect
(`daemon-connection.ts` holds the other commands for it). An old path that still holds the id is a
copy and declares nothing, unless it is the same folder (realpath: a symlink, HOME spelled two
ways), which is a move from the other spelling; a copy or a restore on another machine declares
nothing. A restore switch carries the record with the data folder. The record is kept whatever the
one-service experiment (`in_process_daemon`) says, off the connect path; only the declaration waits
for it, and with it known off a connect waits on nothing of this. A leader switch that committed
(`docs/reference/leader-switch.md`, "Hosts follow the new leader") is the one move across machines:
the new leader declares the old holder's data dir, as that server spelled it, with the experiment
off too, and its connects wait until its commit stands.

On the host, `movedFrom` makes the new home an alias of the first one (`<leader dir>/homes.json`
v2, which older daemons never read; land 1's v1 entries are dropped at first read) only when the
host's leader record for the first former home it knows names the same Walnut id (a host that
missed some moves follows from the one it knows), that home is where the Walnut is now there, the
id is not volatile, and the new home has no record of its own. A declaration from a home that is
not where the Walnut is now (a backup started after the move) is refused for good (`contested`):
the first copy to move keeps the Walnut, and the two never take turns. A move the host keeps
under a folder it cannot follow (`lost_trail`, `own_record`, ...) is said on the answer
(`moveNotTaken`), and its server shows one Walnut Health item for that host. From then on every command's `home` (and the `home` inside a `spec`
or `template`, a copy's `home`, a trigger def's `deliver`/`start` home) is read as the first home:
the leader book's epoch, trigger memory (epoch, seq, seen), journals, copies, plugin jobs, the host
server and the bridge link go on. The home the Walnut left is refused for good: a server socket that
still speaks as it gets `walnut_home_busy` with `movedTo`, so two diverged copies never take turns on
one Walnut's state, and its server shows one Walnut Health item for that host
(`src/core/leader/home-busy-health.ts`). The refusal judges the home a command's socket speaks as
(`daemon-standalone.ts speakerHomeOf`): `server.configure` and `server.status` name the follower they set
or read, which may be another home of the socket's Walnut (`host-server-other-home-v1`, a leader switch's
old machine), so they speak as the home the socket's `leader.configure` named, and another home they name
is kept as named, never read as the first home; `follower.hello` names the leader its server follows and
is judged by its token alone ([leader switch](./leader-switch.md)). Another Walnut (another id) at a path one left gets
`walnut_home_taken`, and its item says to run it from another data folder: the host keeps the
first Walnut's state under that path, so it cannot be let in there. Known limit: that other Walnut
cannot use this host under that path at all (sessions, host_exec and the follower there all refuse it)
until it runs from another data folder, or the first Walnut declares a move back; letting it in would
mix two Walnuts' state under one key. A declared move back flips it. A copy that declares nothing
is a Walnut of its own by its path. No file is moved or rewritten, and every file's embedded `home`
still hashes to its name, so a rollback reads every file as before; a rollback to a daemon without
aliases reads the new home as a separate Walnut (its epoch starts at 0 and its trigger memory is
empty). The served record (`daemon.serves.json`) keys the home the Walnut speaks from now. Tests:
`tests/providers/walnut-scope-alias.test.ts`, `tests/providers/daemon-home-alias-twins-e2e.test.ts`,
`tests/core/home-move.test.ts`.

## The Walnut service on a host

With the experiment `service_launcher` (on by default) and the offer on for the host (every host,
unless the config keeps one on two programs, below), a host can run its session daemon and one
Walnut's follower server as ONE process: the Walnut service. A host kept off the offer runs two
programs, the daemon and the follower child it starts, as before.

**One process.** The launcher still runs `<install root>/versions/<sha>/<file> --service`, the same
command line. That entry first reads `<install root>/service-mode.json` (`src/binary/service-entry.ts`,
`{ v: 1, home, exe, role?, walnutId? }`). With no file, or any doubt (another version's file, no follower spec for that
home, a spec that is not the replica program, a spec running its fallback), it runs the daemon as
always and logs why. Otherwise it runs the follower server of that home (`runWeb({ replica: true })`,
the same entry as `walnut web --replica`) from the spec the daemon keeps for it
(`host-server/server-<key>.json`, with its token), and the server holds the daemon runtime in its
own process (`src/providers/in-process-daemon.ts`, mode `service`). Before it takes the data dir's
lock it ends the follower child an older daemon left (`stopRecordedServer`, by pid and start time);
the spec stays, for a rollback. The server is the one writer of the launcher's marks
(`src/web/serve-launcher-beat.ts`): `ready` once the runtime adopted its sessions, the door answers
and `GET /api/v1/instance` does. `service.update` and `service.handover` from `walnut daemon update`
end the whole process, as they end a daemon. Agent CLIs stay detached and adopted from the registry,
so their pids never change across the switch.

**A role: replica or leader.** The mode file also carries `role` (`src/binary/service-mode.ts`, absent =
`replica`) and `walnutId`. `replica` is the above: `home` is the Walnut this service follows. `leader`
(a machine the leader switch promoted) runs the leader server on `home`, this machine's data dir,
with the runtime in the same process (`runLeaderService`, `runWeb({ replica: false })`); no follower
of that Walnut starts there (the runtime's supervisor skips its spec, `leads`), and the server asks
for its own permit at boot as on any leader. One writer changes the role: `setServiceRole` (by
Walnut id, never by path; idempotent; it checks the follower spec or the home at write time and
sends no signal); `walnut daemon update` keeps the role and leaves a leading machine's mode alone.
Before any home opens, the start hooks of `src/binary/service-start-hooks.ts` run (5 s in all, local
files only; the switch's resume lives there and may add env for this one start). A leader that is not
ready (the launcher's ready mark names it) within `WALNUT_SERVICE_LEAD_READY_SECONDS` (180) writes
`service-role.fallback` and stops the planned way; the next start runs the daemon only until a new
mode write or version. The planned stop writes its release record well inside the launcher's 60 s stop
wait. The compiled file says which roles it can take (`<exe> __daemon --service-roles`); the hello
carries `serviceRoles` and, for the launcher's good version, `goodRoles`, which host_get shows.
Tests: `tests/binary/service-role.test.ts`, `tests/binary/service-start.test.ts`,
`tests/providers/service-roles.test.ts`, `tests/providers/one-service-lead-e2e.test.ts`.

**Two Walnuts on one machine: one service each** (experiment `host_service_sets`, off by default).
A service belongs to one Walnut. The Walnut that already holds the default places keeps them; a later
Walnut on the same OS account gets its own set under `~/.open-walnut-host/walnuts/<id16>/`
(`src/providers/service-set.ts`): install root `daemon/`, runtime `rt/` (or
`/tmp/open-walnut-set-<uid>-<id16>` when its sockets would not fit), its own boot item
(`open-walnut-daemon-<id16>.service`, `dev.openwalnut.session-daemon.<id16>`, cron tag
`# open-walnut-daemon <id16>`), registry, streams and ports. The host's CLI chooses
(`walnut daemon install|update --walnut <id> --walnut-home <home>`, `src/providers/service-set-choice.ts`:
a set already installed, then the claim file `set-owner.json`, then the default's mode owner, then
another Walnut in `daemon.serves.json`) and prints `service set: default|<id16>`; an uninstall of the
default removes the claim file (no service, no owner: `src/providers/daemon-service-uninstall-tail.ts`). A set's runtime keeps
its sessions like the default one (`WALNUT_SERVICE_SET`, `KEEPS_SESSIONS`); the machine's single copies
(the user PATH shim, `~/.open-walnut/tmp`) stay with the default set. Shared on purpose, and only:
the machine id and the cli-owner records (one CLI per session on the host, whichever service asks).
walnut-net is not shared: a set's daemon runs its own, with its own key, address, config, control
socket and UDP port in `walnuts/<id16>/net/` (`netStateDir`), and the machine's
(`~/.local/state/open-walnut/net`) stays exactly as it is, so a machine with one Walnut changes
nothing. A host-network leader pairs with its set over the link it already holds to the shared daemon
(`walnut daemon net-id`: the set's daemon takes the leader's member list and answers its endpoint;
`src/providers/service-set-net-pair.ts`), keeps the endpoint on the host's record and lists it in its
own walnut-net (with a cloud companion also on its relay list); no pairing, no move. A port stream
never reaches another set's daemon door. Moving off a
shared daemon does not carry live CLIs over (`src/providers/service-set-move.ts`): the leader waits
(bounded) for a moment when nothing of it works there (no session in a turn or with work that outlives
its turn, judged from the host's fresh `getState` and the runner; no host_exec run of its tasks; no
command under way: `service-set-move-checks.ts`), holds every command that would start work there in
`DaemonConnection.send` (`service-set-hold.ts`), stops its follower there, stops each session the normal
way and proves its CLI gone (the daemon's `cli.holder`: pid and start time), empties its triggers and
plugin jobs there (`triggers.configure`, `jobs.configure` for its home), flips the link (SSH: the set's
runtime dir; net: the set's endpoint, the shared one put back when the set does not answer) and resumes
them in its own service on their next message; once a net move is confirmed the leader drops the shared
endpoint from its own list and takes only itself off the machine's walnut-net list (`walnut daemon
net-forget`), never another's key or member; when the list held only the leaver, no phone, and relays
that are all its own, that walnut-net is turned off too (the machine's daemon checks its list again
right before, `net-off-if-v1`); a move that cannot finish gives back what it took and is reported, and failures in a row back
off and end after four tries. A host whose move is done stays this Walnut's set whatever the experiment
says later (its lines keep `--walnut`, SSH keeps dialling the set's runtime dir).
The shared daemon, its launcher and boot item stay as they are, the other Walnut's.

**A move is done only when nothing of this Walnut still acts in the program it left, read back on that
machine** (2026-12-30: five weeks after a move the shared daemon still dialled the companion with this
Walnut's token, and its walnut-net still dialled this Walnut's relay). Every setting a daemon acts on by
itself is a leaving duty in `src/providers/daemon-leave.ts` (triggers, plugin jobs, follower, companion
bridge), turned off there by the move; the network is `net-forget`'s. What may stay is listed there with
the reason, and a new per-home state fails `tests/providers/daemon-leave-ratchet.test.ts` until it is
listed. The code does not read all of it back, so whoever moves a machine does: in the old daemon, the
bridge off for this home, `net.status` off when nobody else is on its list, no follower, no armed
trigger. A daemon older than `net-off-if-v1` loses only the list entry: turn its walnut-net off by hand
(`net.configure` with `enabled: false`) when nobody else is on it. Read copies left in its state dir act
on nothing, and deleting them is the user's call.

**A machine that still runs an old program says so itself; nobody has to notice it first.** Cleaning up at a
move or a start covers only what that code knew of, so each connected machine also looks at what really runs
on it (`host.oldPrograms`, capability `old-programs-v1`, `src/providers/old-programs-core.ts`), when it
connects and every 30 minutes, the primary included. Two things are a find: a second process manager of the same
Walnut, and another Walnut's server that still does something for this one (each leaving duty, or the
host network). A find that stayed 10 minutes is one Walnut Health item for the machine, counted again at each look so that Health
puts an agent on it, recovered when it is gone, and host_get's `daemon.oldPrograms`
(`src/core/hosts/old-programs-health.ts`). A machine still on two programs has
one process manager and is no find; another Walnut's server is named there and never reported for running. A
machine that is away, runs an older build or failed its look reads as not looked at, never as clean. It only
looks: nothing is stopped. A new leaving duty, a new dir a process manager runs from and a new way one is started
each fail `tests/providers/old-programs.test.ts` until the look covers them.

Leaving a host
(`leaveServiceSet`) stops this Walnut's follower there, then runs
`walnut daemon uninstall --yes --walnut <id>`: the set's boot item goes, and its whole dir
(`walnuts/<id16>/`, the staged versions and its walnut-net state included) goes too once its daemon,
every CLI in its registry and its follower are gone (`src/providers/service-set-remove.ts`); otherwise
the answer's `setDir` says what still runs. Then the set's own walnut-net is stopped if its daemon still
answers (never the machine's), and the leader forgets its endpoint here and on the companion's relay list.

**The follower calls the runtime directly.** In the service the follower link is
`createDirectFollowerLink` (`src/core/link/follower-link-direct.ts`): it calls the runtime's
`follower` seat (`DaemonRuntime.follower`, a `FollowerSeat`), the same `FollowerEntry` functions
(`src/providers/follower-entry-core.ts`) the `follower.*` commands run on a socket. No socket, no
`follower.hello`, no frame is built; the daemon log says `follower: the server in this process
follows its leader`. A call the runtime's drain refuses (a `service.update` pauses it, and an update
that fails resumes it) is sent again inside the caller's timeout, as on the socket link
(`swapResender` in `src/host-server/daemon-link.ts`, which both links share with `preflightFrame`).

**The door still serves everyone else**, with the same commands and handlers as a daemon program:
`daemon.port`, `daemon.pid` (naming the service) and `daemon.stamp` (`src/providers/daemon-door.ts`).
Its hello says `serves: 'walnut-serve'` and `serviceHome`; an older leader sees a daemon, since the
command line is still `--service`. Through it:

- old and new leaders (their session links, list, attach, send, `server.configure`, updates);
- walnut-net: the net supervisor (`net-core.ts`) runs it on a config naming the door's port file;
- hub forwards: a port in the machine's `hub-forwards.json` becomes a stream over a leader's link;
- a second Walnut's follower server: the supervisor (`host-server-core.ts`) starts it as a child, as
  before, and it says `follower.hello` with its token. The supervisor starts no child for the
  service's own home (`selfHome`); a spec change for that home saves the spec and ends the service,
  so the launcher starts it again on the new spec.

One service per machine and daemon dir: a second one on the same dirs is refused with the reason
(`AnotherServiceError`, or the data dir's instance lock naming the first) and the first is never
stopped. Two services on two dir sets of one account are separate: neither lists, adopts or stops
the other's sessions.

**How the leader offers the switch** (`src/providers/one-service-mode.ts`). It wants the service on
a host only when both experiments are on, the host's daemon already runs under the launcher (hello
`launcher`), this Walnut already runs its full follower there (`web --replica`, the spec the
service starts from), and this build's walnut file can go to the host (the daemon-only binary holds
no server). Otherwise there is no offer, and Walnut Health says why, one item per host
(`src/core/hosts/one-service-health.ts`, never a popup). A wanted mode that differs from the hello's
`serves` is an update due, with the same holds and probation as a new build: the update line
carries `--serve <home>` (only under the launcher) or `--no-serve <home>`
(`daemon-service-update.ts`). Only the Walnut whose home the mode file names may change it; another
Walnut's update is told `not_service_owner` and carries the mode over to the new version. For a host
that serves as this Walnut's service, the host-server manager starts no separate follower there, and
the hosts page and Settings say "Walnut service" (only for this Walnut's own: `servesThisWalnut`).

The offer is per host, read live from the config (`hostServiceOfferWanted(hostKey)` in
`src/providers/service-launcher-flag.ts`, the one function every part of the offer reads): every host
by default, a host the config keeps off it goes back to two programs at its next update. This
computer's own daemon (`__local__`) is never offered it, and a follower never offers anything (the
offer's config is not in its copy). `in_process_daemon`, which runs the Mac's own sessions in process, offers no host
anything (2026-11-23: with it on, every host under the launcher was offered at its next update, a
macOS host that had never run the service among them, and no host could be put back alone).
`WALNUT_HOST_SERVICE_OFFER=1|0` decides the offer alone for one process. A switch whose update ran is recorded per host and build
(`daemon-update-mode-asked.json` in `WALNUT_HOME/local/`, `daemon-update-store.ts`): a host whose service chose the other mode, or whose update failed after
its swap, is not asked again with that build, across leader restarts; a try the host held, deferred
or refused as busy is asked again. A host replica never holds a `__local__` DaemonConnection
(`assertLocalDialAllowed` in daemon-connection.ts): in the service that would be a full-trust
client of the runtime with no owner scope, so its reads of its own host stay on the seat. The one
exception is the own-sessions link: while a service runs and judges its own sessions
(`src/core/session-channel/host-boot.ts`, behind the host-runs-sessions switch), its session runner
reaches the runtime in its own process, at the in-process address only. That link does no leader
work: its hello names no Walnut, and no command in `LEADER_ONLY_COMMANDS` (leader.configure, the
host copy, triggers, hooks, bridge, skills, servers, jobs, secrets, the network, task-dir sweeps)
leaves it (`tests/providers/replica-own-sessions-link.test.ts`).

**Keeping one host on two programs: `hosts.<name>.service_offer` and `host_service_offer`.** Leader
config items (not experiments), read in this order by `serviceOfferFor`:
`hosts.<name>.service_offer: false` keeps that host on two programs (true offers it); while a
`host_service_offer: [<host key>, ...]` list is there (the keys of `hosts`, set with `PUT /api/config`,
kept from when the offer went to chosen hosts only), only the hosts it names are offered, and `[]`
offers none; with neither, every host is. Two config names of one machine get one answer, a false of
either wins, but only for a name proven to be that machine (both machine ids known and equal): an
opt-out row whose machine is not known (offline, asleep) and a row with `enabled: false` hold no
other host. Only a listed name that may be this machine leaves the answer open ("not sure": the mode
stays as it is), with one Walnut Health item saying so. The offer goes to Linux hosts only (the
walnut file goes only into a Linux daemon slot): a host whose hello or connect probe says another
system (a macOS laptop joined as a host) is decided up front, never asked to switch, with the reason
in Walnut Health; one whose system is not known yet is left as it is. An offered host gets all of the offer, whatever `in_process_daemon` says (still with
`service_launcher` on): the walnut file staged in its slot, `--serve`, and its Walnut Health items. The
offer turns nothing else on: with `in_process_daemon` off the Mac's own runtime stays a program, and
home-move declarations and same-machine aliases stay off (so move the data dir only with the host kept
off the offer, or the moved Walnut cannot switch the old home's service back). A host the config takes
the offer from gets `--no-serve` at its next update. An older leader keeps both keys: config reads and
writes carry keys they do not know. Both are temporary, until the step that removes the old
two-program path on a host.

**Upgrade and rollback.** An update with `--serve` stages the walnut file, proves it boots as a
service in throwaway dirs (`daemon-boot-proof.ts`), writes the mode file naming that version, and
the launcher runs it as a trial; the service adopts every session from the registry. Each way back
uses machinery that already exists:

- a trial that fails, or a crash in probation: the launcher puts the good version back; the mode
  file names the new version only, so the old one runs as a daemon and starts the follower child
  from the kept spec;
- the experiments turned off: the next update carries `--no-serve`, the file goes, and the same
  build restarts as daemon plus follower;
- an older leader or binary: it never reads the file, so the host runs two programs again.

**A switch by handover** (request `mode=handover`, written only by the Mac's deploy,
`scripts/lib/devprod-launcher.sh`, when the running server's ready mark says `handover=1` and the
experiment `restart_handover` is on): the launcher starts the new version beside the running one
(`WALNUT_HANDOVER_FROM`), keeps the old one as its previous service (`launcher/handover.prev`, which the
deploy's listener checks read as the launcher's), and lets it end by itself once it let go (its
leaving mark); one still running `K_STOP` s after that is KILLed with its process group, and one that
never got that mark is not: `handover.prev` also holds the state to go back to, so a launcher that comes
up in the middle ends the new version still loading and leaves the old one serving as current. The new
version is a trial as before. When it ends, or is not ready in time, before the old one let go, the
old one serves on as current (result `failed`, no refusal for a day); after, it is today's put-back.
The in-process process manager hands over as on any restart: the old server's stop saves its registry
and releases its dir lock before it says `released`, and the new one adopts the sessions
(`docs/reference/production-server.md`, "Restart by handover"). Tests:
`tests/providers/service-launcher-handover.test.ts`, `tests/e2e/restart-handover-e2e.test.ts`.

**The machine id.** The service's hello carries the same `machineId` as the daemon it replaces
(`~/.local/state/open-walnut/machine-id`, above), so the leader sees one machine before and after
the switch, and the host keeps each Walnut's state by its Walnut id, as a daemon program does.

Tests: `tests/binary/service-entry.test.ts`, `tests/providers/one-service-host-e2e.test.ts`,
`tests/providers/one-service-lock.test.ts`, `tests/providers/one-service-door.test.ts`,
`tests/providers/one-service-mode.test.ts`, `tests/providers/one-service-switch-chain.test.ts`,
`tests/replica/follower-link-both.test.ts`.

## A session run and judged by its host: the switch, per host

A service on a host can run and judge the sessions started there itself (phase 2 of
`docs/plan/one-service-every-host.md`, `src/core/session-channel/`). Two levels decide it, read in one
place (`src/core/session-channel/switch.ts`):

- the experiment `host_runs_sessions` (Settings, on by default: its registry default is `true`): on
  for every host; a stored `false` turns it off for every host, and "Every experiment on" changes
  neither (it keeps its own switch);
- `hosts.<name>.runs_sessions` in the leader's config.yaml (config only, no Settings control): `true` turns that one host on even with the experiment off,
  `false` keeps it off even with the experiment on, absent follows the experiment. A person's stored
  `false` at either level stays off across the upgrade that made the default on; nothing is written
  for a person who stored nothing.

The switch alone moves nothing: a host takes a session only from its one Walnut service (the
follower and the session runtime in one process), which a host runs only when the leader offers it
(`service_launcher` and the per-host offer, below). A host on the plain daemon keeps today's path
whatever the switch says. An older release reads the unset experiment as unknown: 0.6.37 has no
session channel at all, and judges every session itself (the downgrade in
`docs/plan/one-service-every-host.md`). A host replica with no config copy yet reads the switch as off
(`switch.ts` configNow): it starts its session side only after the leader's first copy round says
on, so a stored `false` never starts one there, not even for the moments after a boot. Its door and
companion dialers read the same: a host that ran sessions before (its fact log keeps the session
side up) but has no copy on disk dials neither until the first round. The copy is kept on disk
(`cache/replica/config.json`), so only a deleted cache file or a forced `WALNUT_HOST_RUNS_SESSIONS`
reaches that. With the default on, every leader's copy names `leader_capabilities`, which a host
replica older than the row refuses alone: it logs "config copy: refused a row" and the round runs
again after 35 s, on every such round, until the leader updates that host's server to its own build.

Only the leader's start decision reads it per host (`hostRunsSessionsFor`, the start probe of
`judge-of.ts`): a new start on a host goes to its service when the switch is on for that host and the
service names `session-judge-v1`. Every other reader asks "on for any host" (`hostRunsSessionsAny`):
the host's session routes and its dialers, the leader's door and credential issuer, the companion's
listener door and the heartbeat. `tests/core/session-channel/switch-readers.test.ts` lists every
caller of each and fails on a new one. A config write takes effect without a restart on either side: the
leader reads the switch again at every write, and a host's service whose session side is not up
starts it after the first config copy round that turns the switch on (`host-switch-follow.ts`
`followHostSwitch`); the leader links its channel once the host's report names `session-judge-v1`.
A host service that keeps no config copy (the old leader's machine after a leader switch) follows the
switch's word in its own service settings instead (`dialLeaderDoor`, `switch.ts noteServiceSettings`).
Turned off again, the host keeps its session side: a new start there answers
`host_runs_sessions_off`, its door and companion dialers do not dial again once their link drops, and
the sessions it runs keep running and reporting over the leader's link.

A host reads the leader's config through the config copy, which never names `hosts.*.runs_sessions`
(an older replica refuses a whole row that names a field it does not know): the leader's copy says the
hosts turned on in a row of its own, `hosts_run_sessions` (`config-allowlist.ts`), which an older
replica refuses alone. An older leader keeps the field (config reads and writes keep host fields
they do not know) and ignores it.

Turning a host off (`runs_sessions: false`): its new starts take today's path at once; the sessions it
already runs keep running and reporting through the channel until they end, as with the experiment.
The full rollback order, and what a straight downgrade does, are in "A session a host runs" of
`docs/plan/one-service-every-host.md`. Going back to a leader older than the ban lifts every ban: it
reads a revoked host's record as never issued and issues it a fresh key. Remove a revoked host from the
config before going back, or revoke it again after going forward.

What a revoke ends and what it keeps is one table, `src/core/session-channel/revoked-reach.ts`, and
the revoke's answer reads it back (`refused`, `stillReaches`). In short: a ban is of the machine
under every config key it had when it was made, and every key a link to the same daemon tied to it
since, whatever its daemon says later; a key whose hello only claims the banned machine id is banned
while it says so, never made part of the ban. Only the key the ban was made as lifts it (another
name answers 409 `banned_as`). It runs no new process there (`gateSessionCommand` refuses each
start, cold `--resume`, ACP start and one-shot run), moves no work there (task start, move,
transfer, subagent), pushes it none of this Walnut's copies, secrets or plugin jobs, pushes the
bridge turned off and deletes its machine tokens at the companion (`bridgeTokens` in the answer; one
the companion did not answer for is tried again each minute), and moves the tunnel back here. A
process there or this Walnut's data handed to it (exec, file writes, commits, HTTP, MCP, a trigger's
run, a terminal, a service update) and a tool allowed in a session there go only for a person's own
call (`core/session-channel/person-call.ts`), never a session's, a routine's, a trigger's or a
peer's. Only a person's own lines and a stop reach a session already running there; every other row
is parked with why. Reads that only bring an answer back stay.

**Reading a host-run session while the leader is away.** Reads go by the session's Walnut or by
the host's own word; operations go by the server that runs the session. With the host linked to
the companion's listener door, the phone's stream, detail, queue (the rows the host keeps parked,
lifecycle `readParkedRows` in `listener-wire.ts` LISTENER_CALLS) and controls (its row's mode,
changed through the host's `changeSessionModeOf`; an ACP session's own controls answer 409, read
and change, since no listener call changes them) answer from the host, in the leader's own answer shape
(`core/session-channel/companion-host-rows.ts`). A parked row's Withdraw and Send now go to the
host (`discardQueuedRow` with who asked, so the host's ledger step says so; `sendQueuedRowNow`); an edit is refused as the leader refuses an edit of a
host's row. The fresh transcript's pages, the newest and every older one (`before`), are built by
the host itself (lifecycle `readTranscriptPage`, a read call on the listener link: the leader's own
builder on the host's own row and the CLI's own transcript, at most 512 KB, within 8 s), so the
rows, their order, their cursors and `truncated` are the leader's on every page. Two things are not: no row has a `thread` (a host is a follower, and
its copy of some Threads is read only for its own `thread_list` and `thread_get`), and a send's `sentTo` is named from
the host's copy of the tasks, so a task that copy does not hold yet stays a bare ref
(`tests/web/routes/companion-busy-transcript-parity.test.ts` reads one busy session both ways, the
host's side as a follower through its own route). The host builds one page per session and page at
a time: a second ask joins the build that runs, so a build slower than the companion's wait is not
started again by each poll. On the companion the page waits on the listener link's own permits
(four per host), never on the two of the host's bridge. A host that gives a newest page no answer
for a reason of its own (no answer in time, its link dropped under the call, a Walnut server older
than the call, its session side off) is not asked again for 45 s or until it links anew: its
sessions' reads go straight to the tail meanwhile, so such a host costs one wait, not one per poll.
A reason about one session (not that host's own, a refusal, an empty newest page) is kept only for
the read cache's few seconds. The host's page says `pageable`, and its older pages are asked of the
host the same way (2026-12-12; before, an older page was read from the stream file's tail, a second
builder whose rows and times are its own, and a row where the two pages met could be in neither).
An older page is the leader's answer for the same cursor: rows strictly older than it, and no rows
when nothing is older. When a host that builds pages does not give an older one (no answer inside
the deadline, a build that threw), the answer is `503 page_unavailable` to retry, never the tail in
its place: the phone asked with the cursor of a row the host built, and a page of another builder
filed against it can repeat a row or leave one out; a retry cannot.

An older page is a person's click, not a poll, so two rules of the 45 s do not hold for it
(2026-12-12 review: one older page slower than the host's wait sent every session of that host to
its tail for 45 s, and every older page answered a 503 that no retry could fix). It is asked of a
host that gave a poll no answer lately, on what the request has left; only a host that builds no
pages at all (a Walnut server older than the call, its session side off) is not asked. And an
older page that gets no answer is that page's miss alone: nothing is recorded about the host.

An older page the host built empty is "nothing older" only where the host reads the session's
transcript. A host that cannot read it (the stream file is there, the CLI's own transcript is not)
builds every page empty, the newest too, which is why that session's newest page comes from the
tail. So the companion settles an empty older page by the host's own newest page of the session,
asked like any newest page (shared, reused when asked a moment ago, inside the request's deadline)
and as part of the same click: with rows there, the empty page stands; empty there too, the older
page is read from the stream file's tail, where the newest came from; with no answer, the 503 to
retry (2026-12-12 review: the empty page passed as "nothing older", and the phone's Load earlier
was gone for good with 40 rows above its page). The tail is not read with the same cursor in place
of that second ask: the two builders can give one message times that differ inside the same
second, so a short session paged to its start would get its first message a second time
(`web/routes/session-host-page.ts`, `tests/web/routes/companion-host-page-polls.test.ts`).

For a session whose pages no host builds (no linked host, a host whose Walnut server is older than
the call or whose session side is off, a session the host refuses), newest and older pages alike,
and for a newest page a host did not give this time, the session is read from its stream file over
the host's bridge, which the process manager allows by Walnut (above): a tail window that grows
(512 KB, 1 MB, 2 MB) until it holds the page asked for (`core/sessions/transcript-tail-window.ts`),
each window bounded by the bridge request's own deadline. The two reads together take 18 s at most
(`FRESH_VIA_HOST_BUDGET_MS`): past it the page is answered from the windows already read, and with
none read the copy answers, marked `slow_source`; a read that still runs is kept for the next
poll. One phone request ends within 28 s of the phone's own 30 s on every path: whatever was asked
of the leader first (the 10 s relay of a newest page, the 20 s relay of an older one) and the read
of the host together take 25.5 s at most (`PHONE_READ_BUDGET_MS`), which leaves the 2.5 s the
answer may still wait for its progress lines' translations. The wait for the host's page is never
longer than what the request has left, and a request with less than 2 s left does not read the
host at all (the copy answers a newest page, marked; an older page says 503).

That file holds every token delta, so in a busy turn its raw tail is minutes of the conversation
(2026-12-11: the last 512 KB was 12 rows marked whole where the leader's page had 152, the phone
dropped the rows it had, and megabytes of deltas sat after the person's last message, more than
the largest window). Three things keep such a tail honest and useful. Each window is asked lean
(`read-history {sid, tailBytes, lean: true}`, capability `read-history-lean-v1`,
`providers/stream-lean-tail-core.ts`): its bytes are the newest lines a reader of the conversation
uses, found by reading the file backwards past the token deltas and thinking counters between
them, at most 32 MB of it in 1 MB reads off the event loop; a process manager older than it ignores
`lean` and answers the raw tail. Every reader of a tail (the companion, a host replica on an older
process manager, a host server answering alone) builds its page with that one growing read and
says `truncated` whenever its window cut the file: by the process manager's own word (`cut` in
every tail reply); for one from before `cut`, by the size of what it sent, and for a short window
by the file's size from `status`, and always when `status` gives none (`tailReadOf` there;
`tests/core/sessions/transcript-tail-window-ratchet.test.ts` lists every reader). A row's time
comes from the window's own lines, never from the clock, so the same row has the same time on
every read: a line with a `timestamp` keeps it; a line without one (an older CLI, another writer)
takes the time of the nearest stamped line before it in the window plus 1 ms per row, never past
the next stamped line; a cut window begins at its first stamped line (the lines before it are
older rows not reached, and a cut window with no stamped line holds no row, so a larger one is
read); in a whole file the rows before the first stamped line count back from it. A reply's row
is the reply as a person reads it, the leader's row text for text (2026-12-12: the tail's row held
the reply as written, two thread card lines longer, so a phone did not recognise the row as the
reply it had drawn while it streamed, kept its temporary row and drew the person's next message
above it): Walnut's own lines are out of it, the about line leaves the text and is the row's
`about` with `aboutTagged`, and a reply of nothing but such lines is no row
(`core/sessions/reply-as-read.ts`; `tests/core/sessions/reply-as-read-parity.test.ts` reads one
conversation with both parsers and lists every file that writes an assistant row). A reply is the
API message as the leader groups it (`core/sessions/reply-messages.ts`): the lines that carry one
message id, their text blocks joined with a newline before Walnut's lines are looked for, so a
message is one text row. The leader gives every row of a message the time and place of its first
line; a window may begin after that line, and a row's time is the same on every read, so a tail's
row has the time and place of the line that first gave it something: the text row the message's
first line of words, a tool row its own line (a call written on a line before the first words
stays above them). A cut window that begins between two text blocks of a message has only the
later ones, at the time of the first of them, until a larger window holds the message whole. Not on a tail's row: the
`about` the leader derives from the turn when the reply named no task, and a `thinking` row. And on the
companion a newest page whose windows were cut and hold no row (a scan that met only token deltas)
is no answer while there is a copy: the synced copy is served marked `degraded`, never unmarked.
Only with no copy at all is the window's own answer given: no rows, `truncated`.
A live read asked of a host that did not
come (refused, failed, timed out, or the bridge down while the session runs or idles) serves the
synced copy marked `degraded`, as on the leader; where no live read applies (the companion's own
session, an ACP stream keyed by another id, a stopped session, no host) the copy is unmarked. A
row, a turn's end or a state the listener link tells moves the read cache's generation
(`web/ws/bridge-read-history.ts`), as a line the bridge forwards does. A host or daemon older than
this answers as before (a call refused `not_callable`, the history read `not_owner`), and the
companion answers as before: the 503 or 501, or the copy, now marked. Every session read route says
how it answers such a session: `tests/core/session-channel/host-run-reads-ratchet.test.ts`.

**The same reads while the leader is heard but does not answer.** A heartbeat and a connected
bridge say only that the leader is up: after a restart it may take its hosts back for a while and
answer nothing (2026-12-10: the phone's queue read of a session on a dev host waited 10 to 20 s
after each of two deploys). The leader is slow (`companion-host-ops.ts` `macSlow`) while a restart
it announced has not ended, or while it is suspect: a cheap read (detail, controls, queue) of any
session went out and got no answer, and no answer of any call has arrived since that read was
asked (`core/leader/primary-answers.ts`, told by the control relay; a call the forward carried on a stream and got answered clears it
too; 30 s at most; a heavy
read, a write and a call never sent mark nothing).

- **Detail and controls** of a session a linked host stands for go through one read
  (`web/routes/host-run-read.ts`): the host answers at once when the leader is away or slow; a
  leader that answers is asked for `HOST_RUN_MAC_READ_MS` (5 s), then the host answers. A refusal
  the leader answered stands. Controls only the leader reads (an ACP session's) keep the old relay.
- **The queue**, of every session and not only a host-run one, is whole only on the leader,
  which holds the rows on their way to the host, and the phone reads a send missing from the list
  as delivered (it does not read `partial`). So the host answers it only while the leader is
  away. A slow leader is not asked (503 `bridge_offline` at once); one that is asked gets 8 s,
  not the relay's 30, then the same 503. Neither answer is a list, even when the companion
  holds rows for the session: the phone keeps the list it has and asks again. A suspect
  leader's queue is asked again once any other call is answered or the 30 s end. Only a leader
  that could not be reached at all, or that refused the read, still gets the companion's held
  rows as a list, `partial: true`.
- **The transcript's newest page** skips its relay and reads the host for a leader away, or slow
  while the session's host is linked.
  **An older page**, which only the leader builds, answers 503 `page_unavailable` at once while
  the leader is away, or restarting with the host linked; a leader only suspect is still asked.

Operations do not change: a send, an interrupt and a prompt's answer keep one road at a time.

**A read of a host's session crosses the link once before the host's server has it.** Each call of
a session on its host is one HTTP request on a stream of its own (`leader-links.ts`
`requestOverStream`). A stream's opener used to wait for the host's server to accept it before it
sent anything: two round trips a call. 2026-12-21, on a link of 65 to 70 ms: no history read's link
time was under 129 ms, and 3,685 reads a day of one host took over 0.3 s. A read (the `history`
target, purpose `session-read`) now sends its request with the open, and the host's process manager
holds it until the accept (`stream-early-data-v1`, `stream-relay-core.ts`: at most 512 KiB, dropped
at a refusal, so the host's server never sees a refused stream's bytes). A send, a start, an
interrupt and a control (`session-call`) still wait for the accept: an open that got no accept may
or may not have reached the host's server, and those are never sent twice. A host whose process
manager lacks the capability is asked as before. `tests/providers/stream-early-data.test.ts`
counts the crossings.

**A large answer of a host's session routes crosses the link gzipped.** A stream sends 256 KiB before
its far end acknowledged (`lib/link-window.ts`), so an answer over that waited for acknowledgements
to cross the link before the rest went: one more round trip, or two. A read's answer is a
transcript's text, often larger. 2026-12-22, after the change above: no answer of 200,000
characters or more crossed in under 227 ms on a link whose small answers took 68 (45 of the 116
reads that took over 0.3 s in six hours). The leader now says it takes gzip on every call over a
stream (`leader-links.ts` `requestOverStream`), and the host packs an answer of 16 KiB of characters
or more on zlib's own threads (`host-json-answer.ts` `sendJson`); the leader unpacks it off its event
loop (`lib/gunzip-capped.ts`: 1 MiB chunks, since each chunk is a turn of a loop that may be busy).
Fewer bytes cross, so fewer windows are waited for; a page of several megabytes is still more than
one window packed.
Either end alone talks as before: a host that does not pack answers plain, a leader that does not
ask is answered plain. `tests/core/session-channel/host-call-gzip.test.ts` holds both ends and
counts the crossings of a made-up answer three windows long.

### A task the host's copy does not hold is not a completed task

A local task (`sync_hold`) is copied to the user's own machines like any other: local says "not to an outside
service", nothing else. The exception is a host other people use too (`shared_hosts: { <host>: true }`, a pod, a host
nobody knows, every host while the settings cannot be read: `src/core/hosts/shared-host.ts`). There a held task is copied only while a session of its own runs
on that host (`src/core/replication/host-private.ts` `privacyOnHost`, `keptOn`; one with no session yet goes where its parent
runs; a session of it that runs elsewhere stays off). The hold says where a task may be sent, never
where it lives: 2026-12-29, a lead and its workers, held for a tracker alone and all run on one dev
host, could read none of their own tasks there while the leader was away. Every copy of a host asks for
that host's part of the kept set (`privacyForTarget`, `privacyOnHost`; guard:
`tests/core/replication/host-private-guard.test.ts`).

A change of the setting, or of which names are one machine, is a change of the kept set: the rows leave or come within seconds.
A round that is sending then stops and starts over by the new rule: what a host may hold is asked before each thing sent
(`src/core/replication/rule-gate.ts` `underRule`, which every sender of rows goes through; the file copies ask the same word),
and a machine that must give something up is served before another one's long copy goes on. Guard:
`tests/core/replication/rule-gate.test.ts`.
The files of held tasks (memory files, notes, pictures) leave with them, however much of the copy they are. The name of a file
says what its task is about, so a name is sent only to take away what is there: a round names the tasks' folders
(`opts.keepExclude`, `exclude`), a copy that refuses says which rows it would lose (`sayGoing`, `going`) and gets back those of
them that go by the rule (`leftOut`), and the search docs go by the hash of their keys (`dropHashes`). A process manager from
before that gets the removal in steps its half rule takes (`src/core/replication/left-out-steps.ts`), once its own count says it
holds what would be named.
`shared_hosts` is read through `marksOf` (`src/core/hosts/shared-marks.ts`): only `false` is off, and a value written by hand
that is not understood is a mark, which the settings page shows as on.
While the marked machine has a row, the mark is that row's: the names its links prove now and its address (with the port:
two machines may share one address), nothing else's. Once it has no row, every name once proven one machine with it and the
addresses it had count, kept in the host profiles (`oneMachine`, `src/core/hosts/kept-names.ts`), so the other name stays
shared when the marked row is deleted or renamed. A save that takes the row away moves the mark. Taking a mark off takes it
off that machine alone: where the mark of a gone row counted for others too, each of them keeps one of its own. The page and the companion read the marks as they count, by
the rows there are (`sharedHostsNow`); a mark that names no machine is said beside the hosts. What a marked machine still holds
because it is away is kept per copy (`localHeld`, `src/core/hosts/local-held.ts`) and shown until the round that removes it.

So a shared host lacks a held task that runs elsewhere, and any host lacks a task made a moment ago. Code a host runs asks `src/core/sessions/task-standing.ts` whether a
session's task is open: the copy's own row when it has one, else the leader over the host's link
(`host/task-open`, `task-standing-door.ts`: one id out, one boolean back, only about a task with a
session on that host). No answer (away, an older leader, 5 s) reads as open, with a line in the log.
2026-12-23: read as completed, 45 of a user's 253 open tasks were skipped on a dev host by the idle
compaction, and two turns a restart cut were never resumed. Ratchet:
`tests/core/sessions/missing-task-is-not-complete-ratchet.test.ts`; E2E:
`tests/e2e/kept-local-task-on-host-e2e.test.ts`.

The same holds for a copy of a conversation (a fork, a rewind into a copy, an untouched fork forked
again by a send or a Restart). Whether a session's conversation may be copied is said once, in
`src/core/sessions/copy-scope.ts`: a router's is never copied, and a scope nobody could read
withholds the copy. A host that cannot read the session's task takes the leader's word: the one
that came with the start (`StartBundle.sourceScope`), else asked over its link (`host/copy-scope`,
`copy-scope-door.ts`: one session id out, one word back, only about a session that host runs or
one a session it runs is a copy of). No answer (away, an older leader, 5 s) withholds the copy, and
the message waits parked for the next try. 2026-12-23: read as "scoped", a copy of a session made
seconds after its task was refused on its host. Tests: `tests/core/sessions/copy-scope.test.ts`.

### What a session is bound to is written by the host that runs it

A session's lane, its task and that task's project are host fields of its row
(`src/core/sessions/session-row-owner.ts`), so a leader's own write of them is left out. Whoever
changes one goes through `src/core/sessions/session-binding.ts`:

- `bindSession(sid, { lane?, taskId?, project? })` writes a session this server judges on its own
  row and its live session. For one its host judges, the leader writes its own copy first (as the
  host's writer, because the leader's copy of a session's task never follows the host's records),
  then asks the host with the `bindSession` lifecycle member, and takes its own write back when the
  host did not confirm. The refusal says which: `host_needs_update`, `host_unreachable`,
  `host_not_ready`, `host_unconfirmed`.
- `hostBindingOf(sid)` asks the host what the row is bound to and writes nothing: the check a
  caller makes before it creates anything the binding must follow.
- A session whose start is still on its way to its host (`startOnItsWay`: seeded on the leader
  moments ago and not handed over, or handed over and unanswered) is bound by nobody, and answers
  `host_not_ready`: that host holds no session of it yet, and a binding written on the leader would
  be overwritten by the row the host is about to send.
- Every write is judged in its own section (`updateSessionRecordConditionally`), since a row can
  change hands between a caller's read and the write.
- A host names `SESSION_BIND_CAP` (`session-bind-v1`) when it answers the member. Without it a
  side question on its sessions is answered by a fresh fork (no prewarmed copy is made), and a
  promote is refused with nothing written.
- A task deleted or merged away changes its sessions' task on the leader (`retaskSessionRows`), and
  each session a host runs is told to that host (`src/core/sessions/host-task-told.ts`). A host that
  was away, or whose record names another task than the leader's row, is told again; the leader's
  row is kept meanwhile. Only a host that took the task twice and still names another, or that
  answers five asks with a refusal, counts in Walnut Health (`host-session-ownership:<host>`). 2026-12-28: the host was never told, sent its row
  three days after the delete, and the health alarm rang.

Two callers today: a side question that takes the prewarmed copy renames its lane
(`side-thread-manager.ts`), and a side thread made a task takes the task and loses the lane
(`side-thread-promote.ts`). 2026-12-25: both wrote on the leader only. The prewarmed copy stayed
"the standby" on its host and the page's next prewarm retired it under the question it was
answering (5 of 5 on a host); a promoted session stayed a hidden side thread with no task. A
promote stamps its thread before the bind, so one the host did not confirm is listed as not
promoted and the next promote finishes it with the same task. A copy a thread holds is never a
standby again, whatever its lane reads (`heldByThread`). Guard:
`tests/core/sessions/session-binding-guard.test.ts` (no record update names `lane`; the files that
name `taskId` or `project` in one are listed). Tests: `tests/core/sessions/session-binding.test.ts`,
`tests/core/sessions/host-task-told.test.ts`, `tests/core/side-thread-promote-host.test.ts`,
`tests/core/side-thread-manager.test.ts`.

## One daemon source, and auto-deploy

**One daemon source:** `daemon-standalone.ts` and the modules it imports. It is compiled into the daemon binaries and into the walnut file (`walnut __daemon`), and a checkout with no built daemon runs it directly under bun. Build: `bash scripts/build-daemon.sh`. (Until 2026-11 a second, hand-synced copy, `daemon-source.ts`, ran on hosts under bun or node; it is gone, and so is the `ws` install and the bun probe.)

**The runtime is split by area:** `createDaemonRuntime` (`daemon-standalone.ts`) keeps the state it
shares, the dispatcher and its name tables, and creates one area module per area
(`daemon-git.ts`, `daemon-skills.ts`, `daemon-fs-read.ts`, `daemon-fs-write.ts`, `daemon-changes.ts`,
`daemon-transcripts.ts`, `daemon-process-groups.ts`, `daemon-hooks.ts`, the four `daemon-trigger-*.ts`
(store, runs and clock, set, commands), `daemon-host-transfer.ts`, `daemon-host-services.ts`): `create<Area>(deps)`, where deps carry only the
runtime names the area uses, under the same names (`daemon-module-deps.ts`), and the dispatcher calls
`area.cmdX(ws, id, cmd)`. A module reads no env and starts children only through the
`childUse` it is handed. Each new module goes in both version lists (`scripts/build-daemon.sh`,
`daemon-version-check.ts`). A check that scans the whole runtime reads `daemonRuntimeText()`
(`tests/helpers/daemon-runtime-text.ts`), never `daemon-standalone.ts` alone.

**Auto-deploy (use this):** `DaemonConnection` compares local `.version` vs remote `binary --version`; if differs, it puts the new daemon on the host while the old one still serves: this build's `daemon-linux-<arch>` binary (gzipped, one stream, else 256 KB chunks each over its own SSH connection, which bypasses proxies that kill large transfers), else the walnut file in the same slot (the host downloads it from the release itself, else a delta, else an upload that resumes). The new daemon's fold checkpoints are prepared from that staged file (`--prewarm-folds`) before the swap, and the staged daemon runs in a trial first. A host where neither file can be had gets an error that says why (a Walnut that runs from an uncommitted checkout, a host that is not Linux, no room); a host needs no bun, node or `ws`. Just `bun run build && bash scripts/build-daemon.sh && bun run dev:prod`: the next UI send to that host auto-upgrades (old CLI processes survive via Phase C).

## A host's daemon is replaced automatically at most once every 2 hours

**A host's daemon is replaced automatically at most once every 2 hours** (`src/providers/daemon-update-gap.ts`;
2026-11-24: one host's daemon was replaced 19 times in 24 hours, each swap cutting both of its links). This
is the one rule; other docs point here. A daemon that started less than 2 hours ago keeps serving after a
deploy, and its update is decided again when the gap ends, with the build the server runs then, so the
builds in between are never pushed. The same rule on both paths that replace a remote daemon from here,
SSH and the host network, whether the host runs the daemon or its one Walnut service; while it waits the
host's status and `host_get` (the daemon row's `expected` and `update`) say why and until when. One build
is held one gap at most in all (a crash loop always looks young), and a held update is decided again every
15 minutes so the 3 hour bound below keeps its clock. Not held: a host with no daemon (a start); an update
past the 3 hour bound; a capability a feature refuses or degrades without (`needCapability`,
`src/providers/daemon-capability-need.ts`; a plain `hasCapability` is only a read) or a required one the
handshake misses, which this build's daemon has and the running one lacks (decided again at once, once per
running build); and an update someone asked for, which stays asked for its build until it runs there (an ask whose grant
is revoked before the swap is dropped). That state (the ask, the held-since clock, a capability needed) lives in one place
per host for the server's life (`hostUpdateGap`), never on a connection object: 2026-11-25, an ask refused as busy was lost
when the link came back on a new connection, and the gap held the asked build again
(`tests/providers/daemon-update-gap-place.test.ts`).

**A server that stops says why, once, in its own log**, before it drains: the line
`the Walnut server here stops` with `why` (`src/providers/daemon-command-drain.ts` `STOP_WHY`: an update,
a handover, its own restart, a trial's end, another server that took its dir, a parent or a lease that
is gone; a signal names itself; a runtime inside a server says the reason that server gave; a crash
says none, it writes its FATAL line), its uptime and how many sessions it held. 2026-12-20: a busy host got a new
build at the end of every gap, twelve times that day, and each ended instance's log stopped with no
reason, only refusals and the gateway's "the leader's link dropped with no notice", written as it closed
its own sockets; that was read as an outage of the link. The gateway no longer writes that line for a
link this server closes as it stops. Every ask to stop names a reason
(`tests/providers/daemon-stop-why.test.ts` reads every module for one that does not).

**A signal is the server's to handle from the moment its entry begins** (`stopOnSignals`, installed
before the runtime is created). The port is printed inside `start()`: while the handlers went on only
after it returned, a parent that read the port and sent SIGTERM at once ended the process by the
signal's default action, with no stop line and no cleanup (2026-12-20: 35 of 40 tries). A signal that
comes while the server still starts is kept and asked when the start has ended, so what the start made
is stopped the normal way; a start that does not end within 10 s of the handler's run ends the process
by that signal, as the signal alone would have (a service manager reads a death by SIGTERM as a clean
stop, an exit code 143 as a failure).

To have it now (a task that just fixed host-side code): `host_daemon_update <host>` (POST
`/api/v1/hosts/:host/daemon-update`), for an SSH host and a host network machine alike, a session's own
host included (a service hands over only after that call's answer; without one the link may close first, and asking again tells). It goes past the
gap, a shared daemon kept, the busy clock, the cooldown after a try and a build's day off, never past
an update still running there, its probation or another host name of the same daemon updating it. It
waits for the host's work (writes in flight, host_exec runs, open ACP turns, the daemon's own requests
and relays), and a busy refusal's answer names what the daemon counted open (`busyOpenWords`, said by
the daemon since 2026-11-25; an older one's refusal as it said it). With `over_busy: true` the asked
build goes over that work by the overdue update's own path below (`--over-busy`), on that try and the
next ones of that build; a later plain ask, and any other build, wait again (2026-11-25: a host with
about 95 CLIs and constant gateway relays refused every asked update as busy). The ask ends once a
decision reads the build running there (`UpdateGapHold.runs`: the host back on another build later is an
automatic decision, never forced), and the asker's gate (the task's grant) is read at every later read of
it, so a revoked grant or a host closed to tasks drops it. `over_busy` rides the grant the task already
has for the host: no new letter when it has one. On both paths a swap over the host's work counts
against `MAX_FORCED_TRIES` (3) per build in the host's gap state; once spent, the ask waits for the work
again until someone asks with `over_busy` once more. Asked with it while an update of the build already
runs, the answer adds that it counts from the next try. Its answer names
`running` (the build there now), `expected` (this server's build), and while it waits `message` and `until`. This Mac's own daemon is replaced when
Walnut restarts, and the cloud box's by the companion's own build (`daemonUpdateHowSentence`);
`tests/providers/daemon-update-paths-ratchet.test.ts` fails for a new kind of link that neither waits out
the gap with a request path nor says why not. `WALNUT_DAEMON_UPDATE_MIN_GAP_MS` sets the gap (0 turns it off).

**The requests that hold an update are work, never the leader's own reads.** A request still open
on a host's Walnut server refuses the pause for an update only when it is something a person or an
agent started (an MCP call, a git commit, a oneshot run); the leader's own reads, waits and polls
(history reads, host_exec polls, status and file reads: `REPEATABLE_READS` in
`src/providers/daemon-repeatable-commands.ts`, the same table the leader's resend after a lost reply
reads) get `PASSING_GRACE_MS` (3 s) to finish. One still open then is answered the drain's refusal
before the socket closes, which every leader sends again to the next Walnut server, and the shutdown
ends its work. A poll that only waits for news (`exec.read` with a `wait`: `waitsForNews`) gets no such
time: 2026-12-27, two of them held a dev host's drained update for the whole 3 s, every command refused
meanwhile. A refusal logs the commands that held it (`service.handover: refused while requests are
open`). 2026-12-10: a dev host's update was refused as busy ("open: 1 to 5 requests") 14 times in one
day of its log, and landed only when forced, because a busy pair always has one of the leader's reads
open. `tests/providers/daemon-update-busy-commands.test.ts` puts every command on one side, and fails
for a command named like a read that holds an update with no reason. Only a Walnut server with this
change judges so: the update into it is judged by the one it replaces.

**A host's update can hand over** (experiment `host_update_handover`, default off, a host that runs as
one Walnut service). The leader's update line says `--serve <home> --handover` (`--handover` alone while a
leader that just restarted does not know the host's mode yet: the kept mode counts), and the update writes
`handover` into the host's `service-mode.json`: the version it starts opens a handover door
(`src/web/handover/`, as `restart_handover` does on the Mac), so the first update after the switch is
still stop, then start, and the ones after it hand over. Then `service.update` with `handover` only
notes the ask, the launcher starts the new version beside the old one, which loads what needs no
ownership (`src/web/handover/preload.ts`) and asks it to prepare; only then does the old one drain as it
always did (`prepareSwap` in `daemon-standalone.ts`), still the only one on the server's port, and answer
`prepared`. Then the new one binds that port beside it and says `go`, and the old one stops and lets go of
the locks, the stores and the door. Nothing the new one owns is read before that. Work that keeps the
drain from beginning for 20 s (commands are still taken meanwhile), a drain that runs out of its 15 s, a
new version that dies or cannot take over (exit 76), and any other failure before `go` leave the old one
serving, its commands taken again, and the update goes on the plain way by itself. One that crashes while
it loads is refused for a day, as after a plain update. A service that leads arms no such swap.
Both ways say what they cost: the new one's `daemon started` line has `refusedMs` (the first
refusal to the open door, `daemon-swap-gap.ts`) and `bootSteps`, the leader's log `the host takes
commands again after its Walnut server was replaced`. After the locks a start reads the cron
supervision records beside the adoption of the sessions, 32 at once (one after another, 1,493 of them
kept a host's door shut 1.45 s, 2026-12-27); the adoption itself stays before the door, for a command
about a session it had not taken yet would be answered `not_found`, which a leader reads as an ended
process (`direct-host-send.ts`).

Such a service keeps walnut-net through the swap as `net_survives_restart` does (`netSurvivesRestartWanted`
in `in-process-daemon.ts`; [host network](./host-network.md)): the old one leaves it running on its lease
and waits for none of its exit, the new one, or the version put back, takes it over. When nobody does
within the 45 s lease it ends by itself, the host's links go with it, and the next server to start there
starts a new one. The server that goes tells every server linked to it first (event `swap-ahead`), so its
host reads as updating (`hostUpdating`) before anything was refused, and what is safe to repeat
(`REPEATABLE_COMMANDS`) and lost from there on is asked again; an older leader ignores it. A read of a
host_exec run (`RESEND_AFTER_ANY_LOSS` in `daemon-drain-resend.ts`) is asked again once the link is back,
within the call's own time, whatever cut it: only that host has the answer. Any other read lost with no
update known of fails at once, as it did, so that its caller goes on with this server's copy.
`tests/e2e/host-update-handover-e2e.test.ts` runs both ways through the real launcher.

**A task-dir sweep never holds an update, and never overlaps itself.** The sweeps (`taskdir.remove`,
`prune`, `pruneBuilds`, `pruneRepos`, `pruneCaches`, and `workspace.pruneBuilds`: `SWEEP_YIELDS` in
`daemon-repeatable-commands.ts`) yield to a pause: it aborts their stop signal and waits for them to
stop at their next checkpoint (between directories, repos, build folders and cache entries) and
answer what they did. A host runs one at a time (`src/providers/task-dir-sweep-gate.ts`): a second
is answered `sweep_busy` at once. Each stops when the `budgetMs` the leader names is spent and
answers the ids it left (`unfinished`); the leader waits that plus a margin, starts no later step on
a host after a timeout or a `sweep_busy` that round, and asks the least recently looked at first
(the markers' `removeCheckedAt`, `prunedAt`, `buildsCheckedAt`, `reposPrunedAt`). A git call or an `lsof` a sweep started is
ended by the pause too, and bounded by what is left of the budget. Which repos borrow which objects
is kept per task directory, on disk under the root (`.walnut-borrow-index.json`), and walked again
only when one may have changed (`task-dir-borrow-index.ts`); a walk gets half of what is left of
its sweep's budget, and one too big for that goes on in the next call from its kept cursor while the
directory shows no sign of change (2026-12-13: two directories of 431,547 and 601,426 folders read
unknown on every call under a fixed folder budget, and the host freed nothing); a directory that cannot be read is
unknown, never "no borrows", and while anything is unknown a prune removes no repo and a removal
keeps every directory with an object store of its own; a known borrower keeps its lender wherever the
store sits. What is unknown comes back in the answer (`borrowsUnknown`), and the leader warns once a
round per host. A repo with an unfinished rebase, merge, cherry-pick or revert (its `rebase-merge`,
`rebase-apply`, `MERGE_AUTOSTASH`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` or `sequencer`, read through `rev-parse --git-path`)
keeps its directory: an autostash is held only there. 2026-12-12: on a dev host with 1,588 task directories, commands ran 20
minutes, the leader gave up after 2 to 5 and sent them again while they ran, and four of them
refused the host's update for an hour. `tests/providers/task-dir-sweep-gate.test.ts` fails for a
sweep command that can overlap itself or holds the pause.

## Every hold on that update has an end

**Every hold on that update has an end** (`src/providers/daemon-update-behind.ts`; 2026-11-05: a host
whose sessions always run stayed on an old daemon for about 17.6 hours, the reasons taking turns).
One clock per host and running build, kept on disk. Once a host has run another build for 3 hours
the waiting stops: every hold gives way (host_exec runs, open ACP turns, the update gap; this
server's writes in flight get 30 s), and the swap passes `walnut daemon update --over-busy`
(`daemon-over-busy.ts`): plain asks for 30 s, then `force` (a daemon with `service-update-force-v1`
goes over its requests, relays, ACP workers and host_exec runs, each run's log saying why), and at
a minute, or when the daemon does not answer (its hello or the update), a restart by its service.
That restart's SIGTERM shutdown drains for at most 45 s, then ends by SIGKILL to itself, and the cron
supervisor SIGKILLs the daemon pid alone after 60 s (systemd and launchd have their own stop
timeouts). The CLI sessions are their own process groups and keep running; an ACP turn or a
host_exec run open at that moment ends. An older daemon's shutdown does not wait for file writes, so
from the swap's start (after the upload, on the SSH path, the host network path and this Mac's own
managed daemon alike: `daemon-file-fence.ts`) this server holds its file changes back, at most 3 minutes in all (`SWAP_FILE_HOLD_MAX_MS`); writes from
another client of that daemon are not covered. A host that still runs another build after 3 such
swaps (a broken version stamp) is not forced again for that build (`MAX_FORCED_TRIES`). 3 hours is when the waiting stops, not a bound on the whole update, and on a
host that is never quiet a forced swap can come about every 3 hours while builds keep landing. An
update not done with no clock to ask again is listed in `DAEMON_UPDATE_STOPS` with why. `DAEMON_UPDATE_HOLDS` lists every place an update is put off;
`tests/providers/daemon-update-holds-ratchet.test.ts` fails on one not listed.

**One Walnut server is one updater, whichever host name asks** (`src/providers/daemon-update-server.ts`;
2026-12-10: clouddev and newdev, one machine, stayed on one build from 18:30Z to 02:22Z while five new
builds came, every plain swap refused as busy). The overdue clock and the busy clock go by the server's
one name (`updateServerName`: the first of its names in sort order, from the links up on its process and
the recorded twins, no I/O), so a refusal one name meets holds the other on the same clock with the
server's own reason, and its claim is freed at once (`'busy'` in `daemon-update-claim.ts`); only a try
really under way holds the other name. The overdue clock runs while any build is due, a walnut file
build alone included, so a new daemon version that follows is overdue 3 hours after the host first fell
behind (that day: about 23:01Z instead of 02:21Z); a walnut file build alone is still never forced. An
update still put off once the host has been behind for an hour says so in one warn line per server at
most every 30 minutes ("a host's Walnut server update is late"): what holds it, and when it goes over the
work. Guard: `tests/providers/daemon-update-one-server.test.ts`.

A host_exec run marked `resumable` (it only waits or reads, and its caller runs it again) never
holds the update (`src/providers/exec-runs-hold.ts` `holdingJobs`, the daemon's `holding()`; 2026-11-17:
a chain of 2-hour waits kept one host's daemon about 3 hours behind), and neither does a waiting read
of it. The daemon's stop (a handover's or a SIGTERM's) ends it, its log saying to run it again; other
runs outlive a SIGTERM stop as before. An older daemon ignores the field, so its runs still hold.

## A service's swap reconnects when the new daemon answers

A reconnect waits for a daemon swap this connection runs, so it never deploys, starts, stops or
rebuilds the ControlMaster under the swap. A service-managed swap is the one exception
(`attachDuringSwap` in `daemon-connection.ts`; 2026-11-13: every service update left the host down
for 55 to 60 s although the new daemon served within 8 s, because the update answers only after the
host watched the new daemon stay serving for 30 s). The service starts the new daemon, so the
reconnect looks in the daemon dir (a read-only scan, every 2 s at first and backing off to 10 s) and
attaches only to a daemon that stayed: the same pid, port and runtime-dir instance in two looks a
step apart, whose hello names that instance and not the one that dropped. It still deploys, starts
and stops nothing while the swap runs. The handover stays armed until the update answers, so a
drop before then (a build in a crash loop, or the old build put back after a failed one) reopens
the window, is not counted as a link drop, and reconnects again the same way; the swap ends as
"swap done" when the link is up at its end, else with the failure. A handover that ends with the
link still down puts the outage in the host-link ledger from the drop on (and one link drop when
its window ran out), since later failed redials make no new down edge. An unmanaged swap needs none of
this: it ends at its stop, and the reconnect itself starts the new daemon. Tests: `tests/providers/daemon-connection-deferred-upgrade.test.ts`.

## Never scp manually

**Never scp manually**: some corporate SSH proxies kills large transfers. That's exactly what the chunked auto-deploy solves.

**An SSH upload never starves the host links** (2026-12-09: an update's unpaced 36 MB stream, then 88 MB,
left the link to the same machine silent for two minutes at a time): every SSH upload (the one stream and
every chunk) goes through one pacer per process that follows the round trip of every host link, pinged
every 2 s (`upload-yield.ts`, delay based like LEDBAT: it grows while the links are quiet and halves when
their frames queue or a link that answered goes quiet; unpaced only while no host connection exists;
`WALNUT_UPLOAD_YIELD=0` turns it off). The single stream's 180 s and a chunk's 30 s count only their own time, not
their waits for the pace (`paced-stdin.ts`); the stream's wall clock is capped at 9 minutes. A host whose single stream the path failed (cut, stalled, too slow, short)
gets chunks from the start for 24 h (`ssh-upload-route.ts`, machine-local). A delta whose chunks ran out of
retries is not followed by the whole file: the step fails, and the next try resumes the delta's chunks.

**A file written over a host network link takes the same pace** (2026-12-10: a dev host's update went up
its link as 256 KB fs.writePart frames, 48 MB of base64 a try, and that host's history reads took 8 to 9 s
while it ran): on a host network machine every fs.writePart part goes as slices of about 250 ms of the one
shared pace, each written only once the pace lets its bytes go, and the host appends them to the part's
staging file at their offsets; only the last slice carries the part's `final`, size and sha256
(`link-upload-pace.ts`). The parts go as bytes to a host Walnut server that reads binary parts (`fs-write-part-raw-v1`),
base64 to an older one. The update's delta goes up as content pieces (`content-pieces.ts`: cut where the
bytes say, 32 KB on average, each its own gzip member named by its sha256) into one piece store per user on
the host (`daemon-update-pieces.ts`), so a try cut by a Mac restart, or the next build's try, sends only
the pieces the host does not hold yet (about 60% of a delta stays between two builds an hour apart); the
join reads them in the update's order, checks the payload's sha256, and prunes the store to them.
`WALNUT_DAEMON_PIECES=0` sends the delta as one gzip stream in 256 KB chunks, as before. An SSH host's
delta keeps those chunks (one SSH connection per chunk is too few for pieces).

## CLI scheduled tasks (crons) are DIRECTORY-scoped, not session-scoped

Upstream docs say "session-scoped". They are wrong, and a 2026-08-09 incident here proved it: session A's recurring cron fired *inside session B* (same cwd) as a bare user message, running a multi-hour unattended job under `bypassPermissions` with zero provenance. Behavior model, established by controlled experiment (CLI 2.1.224):

| `durable` | Where it lives | Creator killed | Creator `--resume`d |
|---|---|---|---|
| `false` (CLI default) | in-memory | job dies, **no** other session can adopt it | **REVIVES** from history replay and immediately fires anything overdue |
| `true` | `{cwd}/.claude/scheduled_tasks.json` | the current **directory** lock holder (`scheduled_tasks.lock`) ADOPTS and executes it | creator reclaims it |

Consequences to keep in mind: killing a process is *never* a reliable way to stop a cron (only `CronDelete` is); recurring tasks auto-expire after 7 days; a creator schedules its own tasks without holding the lock (the lock only gates adopting *foreign* tasks); `CLAUDE_CODE_DISABLE_CRON=1` stops a bystander from ever adopting.

**Walnut can enforce `durable:false`: OPT-IN, delivered as daemon hooks (hooks-v1)**. Default posture is ZERO hooks: a generic install denies nothing, injects nothing, and never rewrites the user's `scheduled_tasks.json`. Two ways to opt in: (a) config sugar `session.cron_policy: 'session-only'` compiles the built-in rule set, or (b) install the self-contained template `src/data/hook-templates/session-only-cron.yaml` into `~/.open-walnut/hooks/` and edit freely (your file wins over the sugar by id). The server compiles `~/.open-walnut/hooks/*.yaml` with `runtime: daemon` into ONE rules JSON (`src/core/hooks/daemon-hooks.ts`) and pushes it via the `hooks.configure` RPC (NOT bridge-reachable; hash-skipped no-ops) at connect + hot on config change: no daemon restart needed on `hooks-v1` daemons; older daemons fall back to `WALNUT_ENFORCE_SESSION_CRON=1` set at spawn. The daemon interprets rules (never executes pushed code) at four points (`src/providers/daemon-core.ts` `evalDaemonHookRules`), in order of how much they can be argued with: (1) `cron.create` → `deny` the durable `CronCreate` at the `can_use_tool` intercept; (2) `cron.created` → `inject` a fixed "CronDelete + recreate non-durable" correction for bypass sessions which never ask: **advisory, and a live CLI verifiably refused it** on 2026-08-11, reasoning that an automated message is not user authorization (correct reasoning, which is why it can't be the guarantee); (3) `cron.fire` (foreign) → `evict` the orphaned row from disk: a foreign fire proves nobody in this process will ever CronDelete it, and eviction is the only thing that ends the hourly hijack loop (2026-08-13: 22 fires); (4) `session.reap` → `strip-own-rows` from `scheduled_tasks.json`: the model has no say, and death is exactly when a durable row becomes adoptable. Foreign fires always get a `scheduled_task_fire` stream marker for the HUMAN (observation), but deliberately NO model-visible message (the old injected warning burned a turn + context per fire and stopped nothing). Idle reapers treat a cron-armed session as long-lived (`hasDiskCronInterest`, 7d), and terminating one needs `force:true` (409 `cron_owner`). `WALNUT_ALLOW_DURABLE_CRON=1` on the daemon is the emergency kill-all override: better yet use crontab/launchd starting its own dedicated session for cross-session jobs.
