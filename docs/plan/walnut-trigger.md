# walnut-trigger: a session attaches a check script to itself, the daemon runs it

## Executive summary

A trigger is a routine plus a `check` script. From any session, `/walnut-trigger` lets the agent write a small script that says whether something happened, and tell Walnut what to do when it does. The daemon on the session's host owns the clock and runs the script; the server stores the routine, pushes it to the daemon, receives fire events, and delivers the prompt into the session (restarting it on the same task if it died). Nothing new is invented on the outcome side: fires reuse the existing executors, so "Trigger is a superset of Routine" is literally true. The model-driven watcher executor (v1) stays as the fallback for sources that have no script-able API.

Four calls made here:

1. **The daemon owns the clock and the run.** A check is host work: it reads that host's files, runs that host's `gh`/`curl`, and must keep polling while the server restarts or the tunnel flaps. The server never runs a script and never ticks a check job; it only stores, pushes, receives, delivers, and displays.
2. **The server owns delivery and policy.** Task-to-session resolution, mid-turn queueing, restart-on-task, notifications, run history and auto-disable already live in one place. Duplicating them in two daemon twins would be the anti-pattern this repo keeps paying for. A fire crosses the tunnel as a few hundred bytes of JSON.
3. **Short scripts run repeatedly; no long-running scripts.** A resident process is something to babysit (crashes, sleeps, daemon restarts, pid leaks). `every: 30s` covers "keep watching"; a script that must block can `timeout 25s wait ...` and return.
4. **A trigger is stored as a routine.** No new store, no new page. The Routines page shows it, the enable toggle is the kill switch, run history is the existing history.

This supersedes the `command` probe half of `docs/plan/task-watchers.md`; the `agent` probe half shipped as the watcher executor.

## Architecture

```
 agent in a session                      Walnut server                          daemon on the session's host
 ──────────────────                ────────────────────────────────            ─────────────────────────────
 /walnut-trigger "tell me when             (API, storage, delivery, UI)              (clock, run, dedup state)
   someone comments on my PR"
   │ reads the skill, writes check.sh
   │ trigger_test ─────────────────▶ POST /routines/check-test ──▶ triggers.test ──▶ sh -c run (no state write)
   │                                 ◀── parsed output, wouldFire ◀──────────────────
   │ trigger_create ───────────────▶ POST /routines {schedule, check, executor, description}
                                     │ store; push set to that host ──▶ triggers.configure {triggers:[...]}
                                     │                                    │ persist triggers.json, arm timers
                                     │                                    │ every N: sh -c run, stdin {state}
                                     │                                    │   fire:false → trigger.checked quiet
                                     │                                    │   fire:true  → dedup items[].id (seen)
                                     │                                    │      nothing new → quiet
                                     │ ◀── trigger.fired {items,input} ◀──┘      new → mark seen, queue, send
                                     │ build <walnut-message kind="trigger">
                                     │ runExecutor(job, executor, message)
                                     │   session    : live or stopped session on task → send (stopped = cold resume); none → new session on task
                                     │   claude-code: a new session per fire
                                     │   watcher    : the model looks itself (no check; v1 fallback)
                                     │ applyJobResult, history, auto-disable ──▶ triggers.ack {triggerId, seq}
```

Ownership in one line: **daemon = when and whether, server = who and what.**

## The interface (three things)

### when

The existing `schedule`. A check trigger uses `every` (a poll is an interval, not a wall clock). `cron` expressions stay on the server engine for time-only routines; a check trigger with a `cron` schedule is refused at save time with the reason. Phase 2 may bundle a cron parser into the daemon.

### check

```jsonc
{
  "run": "bash ~/.open-walnut/triggers/pr-comments/check.sh",   // any shell command; keep credentials in the script, never in run
  "cwd": "/path/to/repo",        // default: the creating session's cwd
  "host": "__local__",           // default: the creating session's host; the daemon that runs it
  "timeoutSeconds": 30           // max 300
}
```

The script receives on stdin one JSON object: `{"state": <last state or null>, "lastFireAt": "<ISO>" | null, "now": "<ISO>"}`. It prints one JSON object as the LAST line of stdout:

```jsonc
{"fire": true,
 "items": [{"id": "PR-123#c9", "title": "...", "url": "..."}],   // optional; ids are deduped by the daemon
 "input": "free text the AI receives with the prompt this run",   // optional, max 8 KB
 "state": {"cursor": "2026-09-11T10:00:00Z"}}                      // optional; stored verbatim, fed to the next check
{"fire": false, "state": {...}}
{"fire": false, "idle": true}                                     // optional: nothing it watches is in flight now
```

`idle` (`checkIdleOf` in `src/providers/trigger-check-core.ts`): `"idle": true` on a quiet run (`fire:false`, or `fire:true` whose items are all seen; never a fire, never one the budget holds back) says nothing the trigger watches is in flight; it is not sent while an earlier fire still waits for its ack (`pendingFires`). The daemon sends it on that run's `trigger.checked` event only, never in the host's state file (an older daemon's snapshot check would refuse an unknown field, as for `fault`); the server keeps it on the job's `lastCheck.idle` until the next check or fire replaces it. A `watches:"own"` trigger counts as the task's own work going on (Working, and an idle reap leaves the task In Progress) unless its latest check said idle and ran after the task's sessions last did work (`sessionWorkEndedAtMs`; an unknown time never honours it, so a request queued by the turn that just ended is never read as idle by a check from before it) (`ownWorkInFlight` in `src/core/task-wait-wake.ts`; ratchet `tests/core/own-work-in-flight-ratchet.test.ts`). A non-boolean `idle` is dropped with a warning; an older daemon drops the field, so its triggers read as before.

`input` and `state` point in opposite directions and are never merged: `state` is the script talking to its next run, `input` is the script talking to the AI this run. Non-zero exit, timeout, no JSON on the last line, or stdout over 64 KB is a check error.

Dedup: `items[].id` goes into a per-trigger `seen` set (2000 ids, 30 days). `fire:true` with items that are all seen is quiet. `fire:true` with no `items` fires every time (the script did its own judging). A NEW id joins the set only after the fire is queued for delivery, never on a quiet run; an id already in it that the script still reports is stamped again on every run, quiet or not (`refreshSeen`), so only an id the script stopped reporting ages out (2026-11-16: an item reported on every run used to age out at 30 days, or fall out of the 2000 newest, and fire again as new). The fire's `input` drops each line about a seen item and keeps the script's other words (`inputForNewItems`): a line names an item by its id (a seen one's only when it is 6 characters or more), never by its title, and a line that names a new item always stays. Where a line that stays may be about a seen item (no line of its own was left out, and a line names no item), one line under the text lists the seen items still reported, so the reader sees which are old (`toldLine`); `trigger_test` warns of items whose id is on no line (`inputLinesWarning`). Where the set lives: a `--service` daemon keeps it in its install root (`$WALNUT_DAEMON_STATE_DIR/trigger-state/`, a named Walnut's under `walnuts/<key>/`), an unmanaged production daemon under `~/.open-walnut/tmp/trigger-state/`; never in the runtime dir, so a reboot or a binary replace keeps it (`tests/providers/daemon-trigger-service-replace-twins-e2e.test.ts`).

### then

`then` is the executor. New `session` executor:

```jsonc
{"type": "session", "config": {"target": "<taskId>", "prompt": "New review comments. Read each one; change code where it asks."}}
```

`trigger_create` accepts `session: "this"` and resolves it at creation time to the caller's task id (`x-walnut-caller-sid`, stamped by the ops executor from `WALNUT_SESSION_ID`), so the routine card shows what it points at and a fork or rewind cannot lose it. On fire: the session on that task gets `sendMessageToSession`, whether its CLI is alive (running or idle: the FIFO delivers into the turn) or STOPPED (the idle reaper killed the CLI after a couple of quiet hours; the transcript is intact and the send cold-resumes it, exactly as the user's own next message would). This matters because a trigger typically fires hours after the session that created it went quiet, and the conversation that asked for the watch is the one that should hear the result. Only when no resumable session exists (never had one, or the last one ended in `error`) and the task is still open does it get `quickStartSession({existingTaskId})`, a new session on the same task; a completed or deleted task is an error plus a notification, never a resurrected task. The pick is `pickDeliverySession` in `src/core/routines/session-target.ts`, shared with the watcher's singleton. "Open a small session per fire" is the existing `claude-code` executor.

The message is one envelope v2 tag, `<walnut-message kind="trigger" from="Trigger: <name>" note="fired <ISO>, N new items">`, body = `then.prompt`, then the items as JSON and `input` inside one `<external-content source="trigger check" trust="untrusted">` block with the untrusted-data reminder after it (src/core/outside-content.ts), so what the watched source wrote never reads as the instruction. The web parser (`web/src/components/sessions/session-envelope.ts`) knows the `trigger` kind: the card's head reads "Trigger fired" (or "Routine ran on schedule" for a plain `session` run, `note="scheduled"`), the title is the routine's name, the status line is the daemon's note, the body is the delivery, and there is no session chip because a routine is not a session. Without that entry the tag degrades to raw text in the bubble on purpose (unknown kinds must never be guessed), which is exactly how a missing renderer would show.

The prompt goes into a conversation once (`src/core/routines/trigger-fire-text.ts`). A later fire the server delivers into the same session carries one line in its place (`Same instruction as this trigger's earlier fire in this conversation (trigger <id> "<name>"): do it again for what is new below. Its full text: trigger_list {"name":"<id>","full":true}.`), then the timing line, items and `input` as always. What was told is on the session's record (`triggerPromptsTold`, by trigger id, at most 50), written by the leader only after the row is stored. Stored is not read: a fire goes short only once the row that carried the prompt has left the queue and the delivery ledger says the session read it, so a parked, cancelled, edited or discarded one never counts. The prompt goes whole again after a compaction or an in-place rewind, when a resume or an engine started a new conversation under the same record, when its text changed, on every 10th repeat, and in any doubt. A prompt no longer than the line always goes whole. A host's own delivery (a fire no server claimed) keeps no such record and is always whole, and so is a fire that starts a new session.

## Server to daemon protocol

| Direction | Message | Purpose |
|---|---|---|
| server → daemon | `triggers.configure {config: {version: 1, triggers: [{id, name, everyMs, check: {run, cwd, timeoutSeconds}, limits: {maxFiresPerDay}, deliver?: {home, taskId, prompt}}]}}` | The authoritative set for that host. Sent on daemon connect and after every routine mutation that touches a check job on that host; hash-skipped when nothing changed (the `hooks.configure` precedent). A trigger missing from the set is disarmed but its state file is kept (pruned by age after 30 days), so disable then enable, or a foreign empty push, does not lose `seen`, the cursor, or unacked fires. A def the daemon cannot take is refused alone: the reply is `{applied, changed, count, clocks, released, refused?: [{id?, error}]}` and the rest of the set is armed. |
| server → daemon | `triggers.test {check, triggerId?}` | Run once with no state read or write; returns `{ok, exitCode, durationMs, stdoutTail, stderrTail, parsed, wouldFire, newItemCount}`. Backs `trigger_test` and the form's Test button. |
| server → daemon | `triggers.run {triggerId}` | Start one armed trigger's check now, through the normal path (state, dedup, events); answers `{ran, started}` at once and the outcome arrives as an event. Backs "Run now". |
| server → daemon | `triggers.ack {triggerId, seq}` | The fire was processed; the daemon drops it from `pendingFires`. Withheld for a fire whose delivery failed transiently (the daemon then replays it) and for a fire whose routine this server never pushed (it may be another server's). |
| server → daemon | `triggers.claim {triggerId, epoch?, seqs}` | Sent the moment a fire arrives (capability `trigger-claim-v1`). Answers `{claimed, unknown, host, busy, foreign?}`: a claimed or unknown seq is this server's to deliver; a `host` seq was already delivered by the host (record it); `busy` is being written by the host right now and `foreign` means another Walnut's socket asked, so the server neither delivers nor acks and the replay asks again. A claim that gets no answer is treated the same way, never as permission. |
| daemon → server | `trigger.checked {id, atMs, outcome: "quiet" \| "error", reason?, error?, durationMs, nextRunAtMs, consecutiveErrors}` | History, the card's "checked 3m ago, quiet", consecutive-error counting. `reason` is `fire-false`, `all-seen`, or `rate-limited`. |
| daemon → server | `trigger.fired {id, epoch, seq, atMs, items, input?, itemsTruncated?, durationMs, nextRunAtMs?, host?, clock?, replay?}` | The fire, sent to every trusted client. `host: {atMs, sessionId, messageId, seqs}` marks a fire the host delivered itself (below). At-least-once: persisted in the daemon's `pendingFires` until acked, replayed after `triggers.configure` and about once a minute while unacked. The server dedups on `(id, epoch, seq)`; `epoch` is minted with the state file, so a daemon whose counter restarted (the file was recreated) does not have its next fires swallowed as replays. |

The trigger id rides `triggerId`, never `id`: a daemon frame is `{id, cmd, ...params}` where `id` is the RPC correlation slot, so a trigger id sent as `id` overwrites it and the reply can never be matched.

Daemon state lives in its own directory (`triggers.json` for the set, `trigger-state/<id>.json` for `seen`, `state`, `fires today`, `pendingFires`, `consecutiveErrors`). Loaded at boot so checks keep running while the server is down; the next `triggers.configure` replaces the set. The per-trigger files must outlive a reboot, which the production runtime dir (`/tmp/open-walnut`) does not: the production daemon keeps them in `~/.open-walnut/tmp/trigger-state/`, a service daemon in its state dir, an isolated daemon dir inside itself. A file still in the old dir is moved the first time its trigger is armed. (2026-10-06: a reboot emptied `/tmp`, and a watch re-reported every item it had already reported and restarted the week its script was counting.) Capability `triggers-v1`; an older daemon makes `trigger_create` for that host answer 400 with "upgrade the daemon on <host> (it auto-deploys on the next send)".

### Several host aliases, one daemon

The daemon keeps ONE set per Walnut, whichever socket pushed it, so two host aliases that reach
the same daemon (an SSH row and the `-net` row of one machine) must push the same set: one alias's
own set would disarm the other's (2026-11-15: the net row's empty push replaced the SSH row's 78
triggers). `sameDaemonHosts` (daemon-connection.ts) names the aliases of one daemon from the
daemon's own word only, the instance id each live link's successful hello gave. Such a pair is
recorded in both host profiles (`sameDaemon`, core/hosts/same-daemon-record.ts) only when each
link's target at that hello still matches its current row. Each edge records what that dial reaches (its
network key, or the user, host and port `ssh -G` resolves for it with ~/.ssh/config applied; a
name ssh cannot resolve is never recorded), so a daemon restart or a server that just started
keeps the pair while only one of its links is up, in either order. A row that now connects
anywhere else voids the record; two aliases up on different daemon processes refuse it and drop
it. Valid edges are followed transitively, so three aliases seen in overlapping pairs also return
as one set. Hello carries no stable machine id, so nothing is joined from a hostname or an address.

Every push under any of them is the set of all of them (`compileTriggersForHost` `sameDaemon`:
every alias's checks, and each alias's clocks placed and settled under its own alias from the one
reply). Pushes to one daemon process run one at a time and compile once their turn comes, so a
set compiled before a sibling's push landed never replaces it; a link that comes up makes each
sibling ask the daemon again (a probe) instead of trusting the hash it sent last; a change of an
alias whose link is down goes through a sibling. One link of the daemon (the first of its
aliases with a link up) speaks for its routine template and whether it starts runs, so every
alias's push compiles the same starts, each start still naming its own alias. The daemon sends
each fire to every link, so a clock fire is judged under the alias holding that clock when that
alias is one of the same daemon (trigger-events.ts clockOwnerAlias), never under another daemon's.

Not covered: two aliases never up on one daemon process together since their rows last changed.
Until they are, nothing says they are one daemon, and the first to push sends its own set.

### Reconnect also restores quiet check status

A disconnected server cannot tell that a quiet host kept checking. The daemon keeps its latest
non-firing report as optional `lastCheck` in each trigger's state file. A configure or held probe
with `replayChecks: true` sends that report again, marked `replay: true`, with the current next
check time. Older servers do not request it; older daemons ignore the request. A fire clears an
older quiet report. Only the newest check is replayed, not a backlog of quiet checks.

The server ignores duplicate and older reports, so reconnects cannot add failed checks, audit
rows or notices twice. A latest error replay updates the check status, not the failure budget or
stop policy: the outage may have caused it. A returning host whose latest check failed while no
server took its report retries within one interval instead of waiting out its failure backoff; a
failure a server already read waits for its slot. A deliberate re-arm (a resume, a set that held the
trigger again) starts its error budget over and checks within seconds. A restart never checks
early: the same trigger, armed again from the set on disk or from the server's push after a reboot
emptied the runtime dir, keeps the slot its last run set (last run plus its cadence); a slot that
passed while nothing ran is caught up once, within one polling interval (the minimum ten-second
interval too), and a trigger that never ran runs within seconds. Nothing resets the script's
cursor, seen ids, fire budget or pending fires. (2026-12-11: every deploy armed checks 15 s out, so
a 2 h check on the Mac ran six times in 2.5 h.)

### Who delivers a fire: the daemon decides

Delivery used to need the server, so a fire waited in `pendingFires` while the Mac slept, even when the target session ran on the same host. On 2026-10-05 a one-minute chat monitor fired five times between 20:59Z and 21:33Z while the Mac was in clamshell sleep; its target session sat idle on that host the whole time, and the fires arrived together at 21:40 during one dark wake, up to 42 minutes late.

Now every fire has one owner, chosen by the daemon (`trigger-claim-v1`):

1. The server claims each fire as it arrives (`triggers.claim`, batched per trigger). A claimed fire is the server's for good; the host never delivers it, however late the ack.
2. A fire no server claimed within `HOST_DELIVERY_GRACE_MS` (30s from the fire, or from when this daemon armed the trigger after a restart) is delivered by the host when the def carries `deliver` and the target task has a live session of that Walnut on this host (the offline host's copy, `deliverTrigger`). Every due fire of one trigger goes as one envelope, built by the same `buildTriggerMessage` the server uses (`src/providers/trigger-envelope-core.ts`, shipped to the source twin in the `trigger-check-core.cjs` sidecar). The fire stays in `pendingFires` with `host` set.
3. The replay carries `host`, so the server records the fire (history row "<host> sent it to session …", the host's time, a WAITING target woken unless it was parked again after that delivery) and acks it. Nothing is delivered twice.

**A stopped session is started again on its host** (`trigger-host-resume-v1`). The idle reaper stops a quiet CLI after two hours, so an overnight fire almost always finds its session stopped: on 2026-10-09 the host logs held 606 "no live session" retries against 13 deliveries, and one fire waited six hours for the Mac. Now, with no live session of the task here, the host resumes the stopped one with the fire as its first message, with the command that session last ran:

- **Which session**: the task's own session (its slot) when that runs on this host; else the newest of the task's sessions here. A slot on another host is left to the server, and so is a session the server would never wake (an error of its own making, another agent's engine: `noResume` in the host copy).
- **Proof**: the spawn journal names this Walnut as the one that started the session, and its transcript is in this host's streams dir. A session started before the journal existed (its first line was backfilled from the older ledger and names no Walnut) is proven by its latest spawn instead: the Walnut that asked for it, as the in-memory record or the resume record keeps it. A journal line that names another Walnut always refuses. On 2026-10-11 the strict rule refused 164 fires for a leader session from 2026-09-23 (573 of clouddev's 663 journal lines are backfilled).
- **The command**: the in-memory record while this daemon has it, else the session's resume record (`src/providers/host-resume-core.ts`: the last spawn's argv, cwd and mode, written at every spawn, at its end and at a mode change, its command kept 30 days beside the trigger state so a reboot keeps it). Turned into a resume the way the server builds one: `--resume <sid>` without `--session-id` or `--fork-session` (the CLI refuses `--session-id` beside `--resume`), the permission mode the session has now, the bypass capability only. The companion's `bridgeResume` builds its command the same way now. Right after the start it writes the turn-start marker the server writes after its own resume start (the CLI never echoes its stdin): without it the fire never showed in the session's chat and the reconciler had no start for that turn (seen 2026-10-13 on the first real resumes).
- **Limits**: two starting at once, one per session every 10 minutes (a CLI that dies at once is not started again every minute), none while 20 sessions on the host are mid-turn.
- **The server's record** of that session still says stopped, so the host journals a `resume` record; the returning server's handover looks at those sessions as a reconnect does (live CLI: `idle`, its stream subscribed again), whoever stopped them and however long ago. The fire's history row says "<host> resumed session ...".

What stays with the server: a target with no session here (starting one needs the launch recipe), a COMPLETE target (the server refuses and tells the user), and any fire made while the def had no `deliver` (`arbitrated` is unset on it: an older server may have delivered it without claiming). A failed host write is retried after `HOST_DELIVERY_RETRY_MS`. Covered by `tests/integration/trigger-host-delivery-daemon.test.ts` (both twins), `tests/e2e/trigger-host-delivery.test.ts` and `tests/providers/trigger-host-delivery.test.ts`.

Server side, a check job is never ticked by the cron timer (`findMissedJobs` skips jobs with `check`); its `nextRunAtMs` is whatever the daemon last reported. Fires and check errors go through the existing `applyJobResult`, so run history, `consecutiveErrors` and the events feed are the same as every other routine. Quiet checks update `state.lastCheck` only. Five consecutive check errors disable the routine; the next push removes it from the daemon.

Telling people (`src/core/routines/trigger-health.ts`, decided under the store lock by `checkHealth` in `src/core/cron/trigger-apply.ts`; a stopped trigger must reach a session that can act on it, because a bell notification alone can go unseen): the first error of a run goes into the target task's session as a `kind="notification"` envelope with the error, the trigger id, the run time and a `trigger_test` line (at most once per 6 hours); errors that go on for 3 checks or 30 minutes tell the owning task again, once per run; a stop tells it once more and hands a WAITING task back as Needs Action. When the owner is complete or has no session, the first open task above it with a session hears instead (its lead, its project's VP, Main last), and the user is never told (a completed task's stopped trigger needs nothing from the user); a completed task's triggers are paused at the completion and resumed on a reopen (`src/core/routines/trigger-completion-pause.ts`).

One bad item never fails a run (`parseCheckStdout`, `src/providers/trigger-check-core.ts`): an id over `CHECK_ITEM_ID_MAX` (200) is shortened to its head plus 16 hex of its sha256 (stable across runs, so the seen set still dedups it; the original rides as `fullId`), and an item with no string id is dropped. Each repair is a warning that rides the fire (its envelope ends with them), the quiet check's report, and the audit row; a quiet check's warnings reach a live session once a day. Output with no usable item left is still an error.

A trigger message that sat in a session's queue over an hour gets a line under its opening tag saying when it was queued and how late it is, rewritten on every later write (`src/core/routines/trigger-stale.ts`, applied when the queue picks the row). Without it, a fire whose first CLI process never took the line can be written into a new process days later and read as current.

### Trigger calls while the Walnut is away

The checks run on the host, so the host answers its sessions' trigger calls while their Walnut server does not (`offline-triggers-v1`, `src/providers/offline-host-core.ts`). If they needed the server, `trigger_list`, `trigger_test`, `trigger_delete` and `trigger_pause` would all be answered "needs the Walnut server" while the Mac sleeps, and a watch could not even be switched off.

- `trigger_list`: the triggers this host checks for that Walnut (those whose def names its data dir in `deliver`), with the daemon's last check, next run, error count and unacked fires.
- `trigger_test`: run once here through the same runner as `triggers.test` (one cap of 4 for both), in the caller's folder when the call names none.
- `trigger_pause`, `trigger_resume`, `trigger_delete`: take effect at once and are journaled as `op` records carrying the trigger's def. The daemon arms the server's last set with these **holds** applied (`triggerHolds()`, the last record per id the server has not taken), so a pause holds against a set the returning Mac pushes before its journal drains, and across a daemon restart. The server replays each record through the same op, in order, as the caller (`offline-handover.ts`), then pushes its own set. A resume here works only for a trigger paused here, from the def its record kept.
- `trigger_create` (when the leading Mac's `leader.configure {drains}` names `trigger-create`): checked here as the server checks it, the routine's id given here (`<time36>-<8 hex>`; the server's ids have 4 hex, `HOST_TRIGGER_ID_RE`), journaled as an `op` record whose def is a hold that is on, so the check runs at once and its fires are delivered by this host like any fire no server claimed. The replay stores it under that id (`createTriggerRoutine`, idempotent: the same run and task return the stored routine, anything else under the id is 409), and the drain waits for the set that carries it before it acks the record, so the hold is never lifted under a set without it. The fires the host delivered meanwhile are recorded from the trigger's replay once the routine exists. `wait:true` is its own queued `task_update` after it, its clock turned into a time on the host (so a session can arm a time-bound trigger while the Mac's server is down).

## Limits (they prevent cron storms)

| Limit | Default | On breach |
|---|---|---|
| check timeout | 30s (max 300) | kill the process group, check error |
| stdout | 64 KB | check error (never guess from a truncated line) |
| `input` | 8 KB | truncated with a marker |
| fire budget per trigger (`maxFiresPerDay`) | 24 in a burst, refilling 24 per 24h (0 = no cap) | daemon reports `quiet` with `reason: "rate-limited"` and holds the fire: no delivery, no seen ids, and the script's `state` from that run is NOT saved, so the next allowed check reports the same items again; the server notifies the user once a day |
| consecutive check errors | 5 | server disables the routine and notifies |
| overlapping runs | never | a check still running when the next tick lands is skipped |
| delivery attempts per fire | 3 | a transient delivery failure (throw, timeout, host unreachable) leaves the fire unacked so the daemon replays it; after three the fire is recorded as failed, acked, and the user notified |
| `seen` set | 2000 ids, 30 days since the script last reported the id | least recently reported evicted |
| `pendingFires` | 50 | the oldest fire the host already delivered is dropped first, then the oldest |
| host out of reach | 6 h of this Walnut's awake, running time, with a run due and nothing reported since the link dropped | the owner chain is told once per outage (`src/core/routines/host-away.ts`), never through a session on that host, so an owner living there is passed over for its lead; the job is not moved, since only its team knows where its script can run. Covers check triggers and clock routines a host holds |

The fire budget used to be a counter per calendar day on the host, and a held fire still saved the script's new cursor. With such a counter, a frequently checked trigger on a busy source can spend its whole budget early in the host's day; it then stays silent until the host's midnight, and every item in that window is lost, because the cursor has already moved past it. The budget (`budget: {used, atMs}` in the state file, `fireBudgetNextAtMs` in `trigger-check-core.ts`) now drains continuously, the spend is clamped to the cap so a lowered cap holds a trigger for one refill rather than days, and a held run keeps the old cursor. Holding makes backlogs longer, so the per-fire item cap (200) now applies to NEW items after dedup, and a fire that could not carry them all keeps the old cursor as well: the next check reports the rest. A stored `0` ("no limit") is sent to the daemon as `FIRE_BUDGET_UNLIMITED` (`wireFireCap` in `trigger-push.ts`), since every daemon refuses a cap below 1; a cap sized to the cadence would hold a once-a-day trigger after a Run now.

## The skill: `/walnut-trigger`

Shipped at `src/data/skills/walnut-trigger/SKILL.md`. The `/` palette lists every shipped skill by directory name and sends "Apply your walnut-trigger skill now. Request: ...", so no CLI-side install is needed. The skill tells the agent: the contract above, two templates (bash + jq, node), and the order of operations: write the script under `~/.open-walnut/triggers/<slug>/`, run `trigger_test` until it parses, tell the user in one line what will be watched and how often, then `trigger_create` with a required `description` (one or two sentences for the user: what is watched, when it fires, what the session does; at most 600 characters, shown on the trigger card), then report the id and the next check time. Default cadence when the user gave none: every 5 minutes. The composer's "+" menu has a "Set up a trigger" row that starts the message with `/walnut-trigger `.

Ops (`src/ops/triggers.ts`, rendered as CLI, MCP and the in-session gateway by the registry): `trigger_create`, `trigger_list`, `trigger_test`, `trigger_pause`, `trigger_resume`, `trigger_delete`.

## UI

Routines card: a Trigger badge when `check` is set, the `run` command (truncated), host, and the last check (`fired, 2 items, 3m ago` / `quiet, 3m ago` / `error: ...`). The form gains an optional Check section (run, timeout, host) with a Test button, so the manual path exists next to the agent path.

## Pause and resume

A trigger is armed (polling), paused (switched off by a person or an agent: `enabled:false` with `state.pausedAtMs`, stamped by the cron service's `toggle` and `update`), stopped (switched off by the server after `MAX_CONSECUTIVE_CHECK_ERRORS` failed checks in a row, which never passes through `toggle`/`update`, so it carries no `pausedAtMs`), or wait-ended (switched off by the snooze wait it ended, `state.waitEndedAtMs`; `task_wait` with the same `routine_id` re-arms it, and the task card never shows it). A trigger switched off before `pausedAtMs` existed reads as paused unless its errors reached the limit. The one rule is `triggerRunState` (`src/core/cron/trigger-run-state.ts`, shared by `trigger_list` and the web).

Pausing only drops the trigger from the host's `triggers.configure` set, so the daemon disarms it and KEEPS its state file (seen ids, script cursor, unacked fires). A check already running when the pause lands still reports; the server records it but shows no next run and never stops (auto-disables) a paused trigger for it.

Resume: deliver once, no storm. Re-arming reads the kept state file, so the first check (about 5 seconds after resume) runs with the saved cursor and sees everything that appeared while paused; `decideCheck` turns it into ONE fire carrying all the new items (up to `CHECK_ITEMS_CAP` = 200; the unseen rest fire on the next check), drops ids seen in the last 30 days (`SEEN_TTL_MS`, 2000 ids), and still spends the fire budget (a spent budget holds the backlog, unseen and with the old cursor, until the next allowed check). Unacked fires from before the pause are replayed once and deduped on `(id, epoch, seq)`. The state file is pruned when it has not been written for 30 days, counted from the last check before the pause and applied at the next configure or daemon start, so a pause past that may lose the memory: the trigger then starts over like a new one (its first check may fire on everything the script reports). Resuming starts the error count over, for a paused trigger (a late failing check from before the pause does not count) and for a stopped one (2026-10-10: it used to keep the count, so one more failure stopped it again with no first-failure notice; now the fixed check gets the full count, and its first failure is reported to the session again).

UI: the task keeps showing a paused or stopped trigger. The TRIGGER pill always reads `TRIGGER` (no count, no PAUSED): solid while something on the task polls, dashed and muted when nothing does, and in a narrow task column it folds to `T`; the flyout row carries a Paused/Stopped badge, no next run, and Resume in place of Pause and Run check now. The routine behind an ended snooze wait is switched off by the wait itself and stays hidden, as before. The Routines card's switch reads On / Paused / Stopped.

## Clock routines: a routine runs where its work runs

A scheduled routine whose work runs on a host keeps its clock in that host's daemon
(capability `clock-routine-v1`), so it runs while the Mac sleeps:

- a `session` routine whose task's session runs on a host: the daemon fires on the
  schedule and delivers the run into that session, the way it delivers a trigger fire;
- a `claude-code` routine whose `host` is a remote host: the daemon decides when it
  runs; the Mac starts the session when it takes the run, and while the Mac is away
  the host starts it itself (capability `clock-host-start-v1`, below).

Everything else stays on the server's timer: main-agent, walnut-agent and watcher
routines, a `claude-code` routine on the Mac, a routine whose host is unknown or is
the Mac's own, one with a `check` (a trigger), a `wake` or an init processor, an
`every` under 10 s, a cron pattern the daemon cannot run (it stays with croner), a
session routine whose prompt is too long to carry, and one whose task is complete or
has no session on a host. A daemon without `clock-routine-v1` holds no clock.

Placement (`src/core/routines/clock-placement.ts`) runs on the Mac, at every trigger
push: a session routine follows its task's transfers and takes the host of the session
a delivery would pick. A new session, a task change and a routine edit place it again
(3 s debounce, one push per host).

The clock is a def in the same `triggers.configure` set, with no `check` and
`clock: {schedule, fromMs, notBeforeMs?}`. Both twins tick it with the schedule core the server uses
(`src/providers/clock-schedule-core.ts`: croner's matching and time zones, no
dependency; parity tested against croner on random patterns and the DST edges). A run
is a fire carrying `clock: {slotMs, fromMs}`, so it reuses everything a fire has:
pending fires, (epoch, seq) dedupe, replay, the claim, delivery on the host after the
grace, the ack and the fire log. Missed slots give one run for all of them, the
timer's catch-up rule; while one run is owed, a later slot only moves the clock on.

A slot never runs twice across a handover, in either direction
(`src/core/cron/clock-handover.ts`, `src/core/cron/clock-fire.ts`):

- Server to host: under the cron lock, BEFORE the push, the server sets
  `state.clockHost` and `clockFromMs` (the first slot it has not run); its timer never
  runs the routine after that. A routine the timer is running is handed over on a
  later push. The def also carries `notBeforeMs`, the routine's last run: the daemon
  runs no slot at or before it (a Run now on the server, an older Mac that ran the
  routine itself without knowing the clock had moved).
- A refused push hands nothing over. A def the daemon cannot take is refused alone
  (`refused` in the configure reply; the rest of the set is armed): that routine comes
  back to the server, and placement does not hand it to that host again until its def
  changes or the host connects anew, so the push never loops.
- Host to server: the server takes a clock back from the daemon's configure reply
  (`released`; a reply that no longer holds it; an old daemon's reply), when the host
  is gone from the config, or when the host is not connected and the routine plainly
  no longer belongs there (below). It takes the daemon's next slot (a past one stays
  due; no recompute moves an unrun slot) and records the clock that came back in
  `state.clockReturned` (`{host, fromMs, beforeMs}`: slots before `beforeMs` were
  the host's).
- A released clock's daemon keeps every fire the server has not acked (its draining
  set, kept in `triggers.json` across a restart), and goes on replaying them, answering
  claims and acks, and delivering them on the host after the grace, but runs no slot.
  `released` says how many (`pending`). So every run the host made reaches the server:
  one it delivered is recorded (history, last run, a one-shot done, a parked task
  woken); one nobody took is run once by the server when it was the host's slot; a
  claim whose answer was lost is asked again on the replay.
- What the server does with a host's run nobody took (`owedClockVerdict`): a paused
  routine runs nothing; a routine that ran at or after that slot (Run now, its own
  timer) has it covered; a run made under the current handover or under the clock that
  came back before `beforeMs` is run; anything else is acked and not run (a slot the
  server's timer owns, a handover the schedule started over since, another host).
  While the routine is running on the server the run waits for its replay. A run the
  host delivered that covers the server's due slot moves that slot on.
- A new `fromMs` (a handover, a schedule edit, a resume) starts the daemon's clock over
  and drops the runs nobody took under the old one (a released clock's are kept: the
  server still records them).
- A clock on a host that is not connected (`takeBackStrandedClocks`, after each
  placement round): it comes back when the routine stopped qualifying (now
  main-agent, a cron only croner reads, a check or a wake added), its `claude-code`
  host changed, its task is complete, or the task's live session is now on the Mac or
  another host. A session that only reads as unreachable keeps the clock where it is.
  The host gives the clock back when it reconnects, and its runs of that time are
  matched by their slot as above.
- A config that could not be read (`isFallbackConfig`) names no hosts: no clock moves
  and none comes back, at boot or at a push.
- Pause keeps the clock's host: the push goes out at once and the daemon disarms it;
  a run it still holds is acked and not run. Resume starts it over there from its next
  slot, or on the server when its work moved. An edit and a delete push at once too.
- Run now stays on the server: it is an explicit run, not a slot. It leaves a History
  row (`manual`), as every run of a session routine on the server's timer does.

### A `claude-code` run started on its host while the Mac is away

A claude-code routine's run that comes due while no server for its Walnut answers the
host is started by the host itself (`clock-host-start-v1`,
`src/providers/clock-host-start-core.ts`), once, as the Mac's executor would have
started it:

- What the host runs comes from the Mac's own clock def and nowhere else: the def's
  `start` (`ClockStartSpec` in `src/providers/trigger-clock-core.ts`) carries the
  instructions as the first message, the routine's folder, the task's title
  (`taskTitle`, else "Routine: <name>", sent as the literal text) and project
  (`project`, else "Routines"), the mode the Mac runs a routine in (none named, so
  `DEFAULT_SESSION_MODE`), the model, the configured session effort, and the session
  context the Mac appends, built for the run's task with `START_TASK_TOKEN` where its
  id goes. The argv is the Mac's ROUTINE spawn template (`leader.spawnTemplate
  {use:'routine'}`, `buildRoutineSpawnTemplate` in `src/providers/spawn-template.ts`,
  filled by `planRoutine` in `src/providers/host-start-core.ts`): the ask template's
  argv with the routine modes (`hostRoutineModes`), no agents and no tool lists. The
  ask template and its `ask_bypass` rule never serve a routine, and the routine
  template never serves a follower's start. The daemon checks every field again (the
  folder is absolute and exists there, the mode is one the template allows, the model
  is one CLI value, the message and context sizes), and shares the ask limits.
- Which routines get a `start` (`routineStartOf` in `clock-placement.ts`): a
  claude-code routine on a configured remote host with no console agent and no title
  template, instructions short enough to go inline (25 000 characters, where the Mac
  spills to a file) with no task or project pill (the Mac adds their cards), an
  absolute folder, the Claude Code engine for that host, and no SDK session server.
  The def carries it only for a daemon with `clock-host-start-v1` and
  `replica-start-v1` that this Mac described its Walnut to on that connection
  (`leader.configure`) and pushed its routine template to (`DaemonConnection`
  `routineHostStart`, the template re-sent when its content changes). Without a
  `start` nothing changes: the run waits on the host for the Mac.
- The order on the host: every check first (no server answers this Walnut, the
  daemon owns its dir, the Mac's drains include `routine-run`, the journal has room,
  the template fills), then the start kept on disk with its task (the pending-start
  file a host ask uses), then the CLI, then the run's `task-create` (actor: the
  routine) and its `session` record (with `routine: {id, slotMs}`), then the fire
  marked `host: {started: true, taskId, sessionId, messageId}`. A CLI whose records
  cannot be kept is stopped. A daemon that dies between the CLI and the records
  journals both at its next boot from the kept start, as a host ask does.
- One run per slot: the session id, the task id and both op ids are derived from
  (Walnut, routine id, slot). A second attempt for a slot finds the session record
  and only marks the fire; a record written twice is one record (the journal's op id,
  the Mac's ledger and `created_by_op`); a server's claim of a fire whose mark a
  daemon death cut is answered with the run (`startedRun`), never handed over to start
  again. The Mac checks too: before it runs a slot the host offers as owed, it derives
  the slot's session id the same way (`core/routines/routine-run-ids.ts`) and, when it
  already adopted that session from the journal (it always adopts before it acks),
  records the run instead of starting it.
- A start that cannot be made leaves the run owed, as before, and is tried again after
  a minute; each reason is logged once per run. While a server answers the Walnut, the
  host tries nothing: that server claims the run and starts it.
- The Mac records the run from the fire (`recordHostDelivery`: History row and last
  run, "<host> started it in session <name>", the executor never called) and adopts the
  session from the journal (`apply-session.ts`: no ask stamp and no persona, the task's
  folder set, the session context, the mode checked against the routine modes, no
  title or organize pass), in either order.

What a host run does not do that a Mac run does: the host start gate (readiness
checks) is not consulted, and the Mac's prompt spill and reference cards make a
routine ineligible instead of being reproduced.

The server's timer keeps the same rules: a recompute never moves an enabled routine's
due slot that has not run (only a run or the boot catch-up does), the timer never
wakes for a slot it would refuse (the replay guard's slot, a run in flight), and
inside the hour a fall daylight saving change repeats it looks for the next slot an
hour later, as the daemon's `afterRun` does, so a routine finer than an hour never
stops there.

A run counts from the moment its work goes out, not from when its executor returns
(`src/core/cron/sent-run.ts`). The executor calls `markSent` from its run context the
moment the work is durable: the session executor when its message row is stored in the
session's queue (`sendMessageToSession`'s `onStored`) or its session launch is accepted,
`claude-code` and `walnut-agent` when their start is launched (`RoutineRunStarter`'s
`onLaunched`), and a main-agent routine through the session delivery it uses. The timer
then writes `state.sentRun` (the run's start, slot, and session) at once, under the store's
lock. A run that throws or times out after that is recorded ok, with the error as a note
in its summary: no backoff, no retry, no missed run. A mark that comes after the timeout
already recorded the run failed (a process that slept through the run wakes with both
due at once) turns that record into ok. A mark left with no run in flight (the process
stopped before the record) is recorded as that run at the next boot, tick, or Run, and
the slot is not run again; a run with a running marker and no mark did nothing durable
and runs again. The mark is a write of its own, so a stop can fall between the work and
the mark. That window is closed only for a session run's send into an existing session:
its message has one id per routine and slot (`routineRunIdsOf(...).messageId`), so a rerun
meets the row still queued, and a resend of a row already delivered keeps its line id. It
stays open for a launch (a `claude-code` or `walnut-agent` start, keyed by its dispatch
time, and the session executor's start of a new session on its task): a stop there starts
the run again. A session send is marked only once its row is on disk (`onStored` stores the
row strictly), never for a notice held in memory. The watcher has nothing to mark: each of its outcomes is deduped by its own key in
the trigger state. A main-agent routine with wake mode `next-cycle` hands its text on
without waiting, so it returns at once and is recorded right away. Ratchet:
`tests/core/routines/executor-sent-mark-ratchet.test.ts`. (Without the
mark, a routine that sends its message during a short macOS DarkWake sends it again when
the Mac sleeps and the server restarts before the run is recorded; a run can also be
recorded "timed out", then missed, although its message went out.)

UI: the Routines card shows `clock @ <host>` under the timing, the label a trigger
uses for its check's host; for a `claude-code` routine the hover says a run that comes
due while the Mac sleeps waits on the host, and a slot that has passed reads "Due 2h
ago: waiting on <host> for this Mac to start it". A routine the host starts itself
(`state.clockStarts`, set when the daemon took a def with `start` and cleared when a
push carries none or the clock comes back) says its run "starts there on time", and a
passed slot reads "Due 2h ago: waiting on <host>". The task's TRIGGER pill lists every
session routine on the task wherever its clock is (with the host label when it is on
a host), `Run now`, and its History; the replica copy carries `clockHost`.

## Boundaries (not in this slice)

Long-running scripts; webhook or event sources; an MCP client; `cron` schedules on check triggers; resuming or starting a session from the host when the server is down (a fire for a task with no live session on its host waits for the server; so does a `claude-code` clock routine's run the host cannot start as the Mac would, see above, which the Mac starts once when it answers).

## Phases

1. Contract and daemon: shared pure logic in `src/providers/trigger-check-core.ts` (parse, dedup, limits), then both daemon twins (`triggers.configure`, `triggers.test`, `triggers.run`, `triggers.ack`, the scheduler, the runner, events, persistence, boot reload), capability `triggers-v1`.
2. Server: `check` on `CronJob` with save-time validation, the timer skip, the push module, the event handlers, the `session` executor, `POST /routines/check-test`, ops, the skill.
3. UI: card badge and last check, form Check section.
4. Later: daemon-side cron parsing, showing the last fire's items on the card. (`trigger_pause` / `trigger_resume` shipped; see Pause and resume below.)

## Acceptance matrix

| Layer | Scenarios |
|---|---|
| unit (core) | parse: valid / multi-line stdout takes the last JSON line / not JSON / empty / 64 KB cap; dedup: all seen → quiet, some new → only new delivered, no items → fire; state round trip; `input` cap; 24 fires per day; consecutive errors; overlap skip |
| daemon (real binary, isolated dir) | configure → tick → `trigger.fired` arrives; quiet second tick on the same items; timeout kills the process group; boot reload from `triggers.json`; pending fire replayed after reconnect; ack clears it |
| API e2e (`startServer`, mock CLI, real local daemon) | `trigger_create` with `this` resolves to the caller's task; a fire delivers the envelope to the mock CLI's stdin; session stopped → resumed, not replaced; no resumable session → a new one on the same task; task COMPLETE → error + notification; `cron` schedule on a check job → 400; old daemon → 400 with the upgrade hint; `check-test` writes no state; 5 errors → disabled + notified |
| Playwright (Chromium + WebKit) | `/` palette lists `walnut-trigger` and sends the skill message; the card shows the badge and all three last-check states; the form's Check section round-trips; a fire envelope in a transcript renders as a trigger card, never as a raw tag (`session-provenance-card.spec.ts`) |
| live | a real session runs `/walnut-trigger`, the agent writes and tests a script, a file appears in the watched directory, the card lands in the session transcript |
