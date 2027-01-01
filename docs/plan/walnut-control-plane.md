# Walnut control plane: every host runs itself, the Mac leads, the cloud companion stands in

## Summary

Every host does its own work through its daemon. A host keeps a read copy of
what its sessions need and answers from it, writes its own things first and
hands them to the leader later (docs/plan/daemon-first-hosts.md). What a host
cannot answer alone (a message to a session on another host, a task outside its
copy) goes to the **leader**.

The leader is the Mac (the primary). While the Mac is away (asleep, offline),
the cloud companion leads instead, if the user allows it. When the Mac comes
back it takes back what the hosts did alone and then takes the lead back.

The rule, for every feature: **if a feature can be self-managed, self-manage it
in the daemon; when it cannot, go to the leader.**

## Roles

```
control plane (leader)                     data plane (every host's daemon)
  Mac        primary, no public address      owns: its sessions, their tasks, triggers,
  companion  backup, reached by every host         the team Board, reply requests
                                             reads: its own copy, always
                                             writes: its own things first, journaled
                                             global: to the leader, or queued
```

Only one leader at a time writes for a host. The daemons are witnesses and
fences, never leaders.

## Who leads

Each daemon keeps a **leader book** per Walnut (`src/providers/leader-core.ts`,
on disk, so a daemon restart keeps it): which Walnut it is (the primary's
instance id), whether the user allows the companion to lead, the current
**epoch**, and who holds it (`primary` or `backup`).

The companion takes the lead of a host only when **both views agree**:

1. its own: the primary's heartbeat (a `leader-heartbeat` frame every 15s down
   the primary's own bridge) has been silent for the takeover window (60s), or
   for the longer window the primary announced when it went down for a restart;
2. every host it can reach: each daemon reports how long ago it last heard the
   primary on its trusted socket. One host that still hears the primary is
   enough to wait: only the link between the primary and the companion is down.

The decision is pure (`src/core/leader/takeover.ts`); the loop that asks and
claims is `src/core/leader/backup-leader.ts`. A daemon grants a claim
(`leader.claim` over the bridge) only when the user allowed it, the epoch is
higher than the one it holds, and the daemon itself has not heard the primary
for the window. Silence is judged on frames, not on the TCP socket: a sleeping
Mac keeps its sockets open.

Every command the companion sends while it leads carries the epoch. When the
primary takes the lead back the epoch goes up, and anything the companion still
sends at the old epoch is refused.

## While the companion leads

- A gateway call a host cannot answer from its copy is handed to the companion
  (`gateway-request` over the bridge, answered with `gateway-result`). A
  primary socket that is open but silent is not a target meanwhile.
- A message to a session on another host is routed with `leader.deliver` to that
  host's daemon, which delivers it as task_send does and owns the reply request
  beside the session that answers it. The answer and the "finished without
  replying" notice go back the same way (`leader.deliverText`), whichever of the host's
  daemon or its own Walnut server decided the answer (`follower-peer-relay-v1`); the
  replier's host settles the request once, under the call's op id. Each host writes a
  delivered message once per message id, so a resend after a lost answer is harmless.
  A delivery sent with no answer back reads "may have been delivered" (`hub_timeout`):
  it is never held for the Mac or sent again. A message with a field the plain note
  would drop (an answer for the user, a hand-off, a structured reply, a thread, the
  user's words) is refused whole, and the host holds it for the Mac.
- Reads and task writes outside every copy run on the companion's copy of the
  task store ("The companion's copy of the tasks" below) through the op
  registry, on the same routes the phone's calls reach; its task queue carries
  the writes to the Mac. A cloud-mode server has no loopback
  waiver, so its own op calls carry a credential that lives only in that
  process (`src/lib/self-api-root.ts`).
- What needs the Mac itself (starting a session, a session on the Mac) says so.
- An approval a session asks for (experimental, `companion_owns_asks` with the `lead-approvals`
  capability): the companion makes the ask in its own store while it leads the asking host, the
  phone answers it there, and the host's waiting command reads and spends the answer there. One
  owner per ask, told by the id's shape; without the experiment the call needs the Mac, as before
  (`docs/reference/approvals.md`, "While the Mac is away"; `src/core/leader/led-asks-gateway.ts`).
  The ask stays the companion's when the Mac leads the host again: the Mac relays every call on
  it to the companion's door, keeps a read-only mirror of its state from the companion's journal
  (kind `approval-state`), and tells the asking session an answer nothing read unless the
  companion already did through the host it led.
- The team Board stays the host's own: each host answers and writes its copy and
  journals the write for the Mac.

The bridge allowlist grows by four commands: `leader.witness`, `leader.claim`,
`leader.deliver` and `gateway-result`. The last two are honoured only for the
current epoch, and only for a relay that went to the bridge. `leader.configure`
stays trusted-only.

## The Mac comes back

On every connect, after the offline handover (it drains each host's journal:
request rows, deliveries, queued task and Board writes), the Mac describes the
Walnut (`leader.configure`) and, when the companion holds the lead, takes it
back (`leader.claim`, epoch + 1). A Mac that wakes on sockets that outlived its
sleep is told at once: the daemon sends `leader-lost` on the first frame it
hears from it. The companion sees the higher epoch on its next look and lets
the host go.

## What a host keeps

Every host keeps a read copy of what its sessions read, so a read answers the
same whether the Mac is there or not. Its own work (its sessions, their tasks
and team, triggers, the team Board, reply requests) is always kept: that is the
`host.slice`. On top of it, by default:

| Kind | What is copied | Answers |
|---|---|---|
| notes | the `.md` text of the vault; no dot folders, no `_attachment`, nothing over 1 MB, none of the folders or notes the user left out | `note_read` (by path, id or title), `note_search` (keyword, every word, title first; the server's search exclusions apply) |
| memory | the global and user memory documents, and the rest of the memory dir (`f/<path>`, `r/<repo>`, the `files.v1` marker) | `memory_read` (the two documents) |
| skills | every skill `skill_read` can open, and each skill's reference files (`<skill>/references/<file>`) | `skill_read` (a name without a slash) |
| attachments | the pictures and files the notes embed (the files the attachment route serves, at most 50 MB each), on a daemon with `attachment-copy-v1` | a host replica's picture reads while the Mac is away (`attachments.list`, `attachments.read`) |

Every replica keeps the same copy: the cloud companion's round is this one over HTTPS
(docs/plan/walnut-companion-unified-replica.md, stage 4e), with the same defaults.

The Mac sends each kind as a manifest of `{key, sha256 head, size, metadata}`
(`replica.sync`); the host names the bodies it lacks, and the Mac sends those
on the bulk channel (`replica.put`, at most 512 KB a frame). The host stores a
body only when its hash is the one the manifest named, so a note edited between
the two steps is sent on the next round, never a mixed one. A note keeps its old
text until its new one arrives; a key gone from the manifest leaves the host.
The copy lives in the daemon's state dir (`~/.open-walnut/tmp/host-replica` on
the Mac, the daemon's own dir elsewhere), files 0600, file names hashed from the
keys, never the keys themselves. A round runs when the host connects, a few
seconds after a note, memory or the settings change, and every 5 minutes; a
round that finds nothing changed sends nothing.
The attachments go the same way with their own commands (`attachments.sync`, then
`attachments.put` in 2 MB chunks that resume where the host stopped; the whole sha256
checked before a file is kept, one blob per hash; `providers/attachment-copy-core.ts`).

When the copy answers: the host has no server, or the server has missed 3
keepalive beats (a Mac asleep with its sockets still open), or a relayed read
timed out. Beats are counted, not wall time, so a daemon that was itself
suspended does not judge the server by the time it slept. A server that missed
3 beats is away for every call, not only reads: the host's own task and Board
writes are made on the host and journaled at once, messages between its
sessions are delivered by the host, and what needs the leader goes to the
companion while it leads or is refused at once instead of after a 20 s
timeout. A relayed write that times out is never answered from the host: the
server may have applied it. Every answer says it came from the copy and how
old it is (`offline: true`, `as_of`); note search from the copy says
`degraded: 'offline-keyword'`.

`hosts.<alias>.keep` (Settings, Remote Hosts, Edit; the companion's is
`cloud_bridge.keep`, Settings, Phones & Cloud): `notes`, `attachments`, `memory`,
`skills` switches and `notes_exclude`, folders or single notes (with or without
`.md`, any letter case: `core/replication/keep-rule.ts`). They are plain keys of
config.yaml, so an edit by hand or by an AI session's file tools works as a
Settings save does: the Mac sees the file change within about 2 s
(`core/config-file-watch.ts`) and the host's next round starts 3 s later. A kind turned off is
removed from the host (`replica.drop`, which leaves an off marker), and so is a
note left out. What a host does not keep is never answered from its copy: while
the server answers, the read goes there; while it is away, `note_read`,
`note_search` misses, `memory_read` and `skill_read` answer `needs_leader` with
why `not_kept_here`, never "not found". A `note_search` over a copy the user
keeps less on says so (`partial`); a note over 1 MB is no choice and makes no
search partial (the search copy keeps it). The commands are trusted-socket only:
the companion's bridge can neither send nor read a copy. An old daemon (no
`host-replica-v1`) keeps no copy and is never sent one. The same rule for every
replica and every copy kind: docs/plan/walnut-companion-unified-replica.md, 4f.

A machine added while the experiment `new_hosts_keep_no_notes` is on keeps no notes and runs no
Walnut of its own (which would copy the tasks, conversations, inbox and search index) until the person
turns either on. What its row leaves unsaid is off, however the row was made, and so is a machine with no
row. Which machines are not new is a list of addresses, taken when the experiment came on
(`hosts_found.kept_as_before`, `core/hosts/new-host-keep.ts`): they keep what they had. A task's pod
keeps no memory either (`core/pods/host.ts` POD_ROW).

**Which machines hold notes is read from what each took, never from a list of hosts**: the lists leave
out pods, machines asleep and rows that are gone, whose disks may still hold a copy.
`GET /api/replicas/status` answers it as `noteCopies` (`core/host-replica.ts`), and
`host-replica/<walnut>/notes/index.json` in the host's data folder is what one disk holds.

A host replica (a Walnut server on the host, `WALNUT_ROLE=replica`) reads its
memory and skills from this copy too, through the follower link
(`replica.list/readMany {kind}`, `replica-reads-v1`; `replica/host-copy-reads.ts`),
never from its own data dir. Its sessions copy, when the user turns it off, keeps
the rows of the sessions that run on the host, so its own sessions stay listed
(marked `partial`) and readable while the Mac is away; they are the rows as of the
purge. The cloud companion's host row (`__cloudbox__`) follows `cloud_bridge.keep`,
and no host may take the alias `companion`.

## A routine runs where its work runs

A scheduled routine is host work when its work runs on a host: a `session` routine
whose task's session is there, a `claude-code` routine whose `host` is there. Its clock
then moves to that host's daemon, which fires on the schedule while the Mac sleeps,
delivers a session routine's run into the session there, and starts a claude-code
routine's run itself from the Mac's own clock def and routine spawn template, journaling
its task and session for the Mac to adopt (docs/plan/walnut-trigger.md "Clock
routines"). Everything else, and every routine of the Mac's own, stays on the
server's timer. The Mac decides where each clock lives and hands it over or takes it
back through the daemon's own reply, so no slot runs on both sides; a host that is not
connected loses a clock only when the routine plainly no longer belongs there, and a
config that could not be read moves none. A daemon keeps the runs of a clock it gave
back until the Mac has recorded each one, so a run made on the host while the Mac slept
is never lost and never run again.

## The companion's copy of the tasks

The companion keeps an exact copy of the Mac's task store: every task with
every field (description, notes, parent, folder, session links), done tasks of
any age, the projects, folders and custom tiers, and the store's order. It is
kept the way a host's copy is (`src/core/replication/task-replica.ts` on the
Mac, `task-replica-store.ts` on the companion):

1. The Mac sends a manifest, every task id with the sha256 head of its row in
   store order, to `POST /bridge/replica` (same machine credential and gzip as
   `/bridge/ingest`).
2. The companion removes the rows the manifest no longer names, follows its
   order, and answers the ids it lacks or holds at another hash.
3. The Mac sends those rows, at most 512 KB a request. The registry rides
   beside them as one document.

A round runs a few seconds after a task or registry change, and every 5
minutes. An unchanged manifest is sent again only by the 5-minute round, which
is how a companion that lost its copy is found. The Mac hashes a row once per
change (an unchanged row keeps its object in the store's cache), so a round
over thousands of tasks costs only what changed.

A row the companion wrote itself is **held**: it is neither replaced nor
removed while its op waits in the companion's task queue, while a delete
tombstone covers it, or for 30 seconds after the write (its relay to the Mac
may still be in flight). The companion says how many rows it held; the Mac then
sends the manifest again 35 seconds later, and once the Mac applied the write,
the Mac's row comes back. A manifest that would remove more than half of a
store of 50 or more rows is refused: a Mac that lost its store must not empty
the copy, which may then be the only one left.

What it replaces: the import of the slim task projection into the companion's
store (no description or notes, done tasks for 14 days only, deletes guessed
from absence). That import stands down while the copy is fresh (a manifest in
the last 15 minutes), and for any projection older than the copy, so an old
projection cannot bring back a removed row. An older Mac that sends only
projections is still imported. The phone's task list there is built from the
copy (as it was from the imported rows), and task detail answers from it
instead of asking the Mac (which waited 5 s and gave up while the Mac slept). The copy is kept in `cache/task-replica.json` (row hashes, order, the
Mac's clock), so a companion restart asks for nothing again. A companion
without the route answers 404, and the Mac rests the lane for 10 minutes.

## One request path on the companion

The companion is the same Walnut server with a public address. While the Mac
answers, a phone's `/api/v1` call to the companion is carried to the Mac and
answered there; while it does not, the companion's own route answers it. The
phone keeps one address, and no route needs its own relay to reach the Mac.

```
phone ──HTTPS──► companion  /api/v1 forward (src/web/v1-forward/proxy.ts)
                   │ the Mac answers?  yes: session.control "server.http" over /bridge
                   │                   no:  the companion's own route
                   ▼
                 Mac's daemon ──► Mac server: runForwardedCall (target.ts)
                                  loopback call to its own /api/v1, as a paired client
```

**When the Mac answers** (all of them, from the companion's view):

- the Mac's bridge is connected and its heartbeat is fresh (less than
  min(three beats, the takeover window) old);
- the companion leads no host;
- the user allows the companion to stand in (`cloud_bridge.backup_leader`,
  carried on every heartbeat as `backup`). Off: the companion answers every call
  itself, as it did before;
- the Mac knows `server.http` (an older Mac answers "unknown control action",
  and it is not asked again for 10 minutes);
- no forward since the Mac was last heard went out and got no answer.

**Routes the companion keeps**, whatever the Mac does (`policy.ts`, one table
both boxes read): event and session streams; message sends (they have their own
lane); the Personal AI chat (its own relay to the Mac carries the turns the
companion answered alone, so the Mac adopts them); identity (`devices`, `setup`, `status`, `canary`, `me`, `instance`,
`routes`); bytes (media, voice, file content, images, note attachments, a
letter's document); the phone's own health and places data; the task copy
(`tasks`, `focus`, except a task's Board); paged session lists and
transcripts; session launch. A call to
any of these is answered there and never sent. The companion's own op calls (its
Personal AI, its gateway) keep their own path too: they are the companion
answering itself, never a phone on the Mac.

**What crosses**: the method, the path under `/api/v1` with its query, a JSON
body of at most 1 MB, and the content and cache headers. No credential, no
cookie, no Walnut caller header. The Mac refuses a path outside `/api/v1`, a dot
segment (encoded or not), a doubled slash, a line break, a body whose size does
not match, and any route the companion keeps, before any route runs. It runs the
call against its own server over loopback with `x-walnut-origin: remote-http`,
so the call has exactly the rights of a paired phone: an op only this Mac may
run (`health_status`, a `remote: 'deny'` op) is refused as it is for any phone.
A reply of at most 256 KB comes back with its status and headers (content,
cache, `x-walnut-*`); the companion marks every reply `X-Walnut-Answered-By:
primary` or `companion`.

**When a forward fails**:

| What happened | Read | Write |
|---|---|---|
| Never sent (no bridge lane) | answered here | answered here |
| The Mac refused it before the route ran | answered here | answered here |
| The Mac is too old | answered here, 10 minutes rest | answered here, 10 minutes rest |
| Sent, no answer in time (8 s read, 25 s write) | answered here; the Mac is not asked again until it is heard | 504 `primary_timeout`: it may have been applied, check before trying again |
| The reply is over 256 KB | answered here | the Mac's status, and a note that it was applied |

A write is never run on both boxes: once it was sent, only the Mac's answer or
"it may have been applied" comes back. At most 16 reads are in flight; more are
answered here.

**What it costs**: while the Mac answers, a read takes one bridge round trip
more than before. A Mac that falls asleep makes the first call wait out its
budget (8 s for a read); every later call is answered at once, and after
min(three beats, the takeover window) of silence nothing waits at all.

**Trust**: the forward gives the companion the rights of a paired phone on the
Mac, never more (a Mac-only op stays refused). Every phone call already passes
through the companion, so a companion that is broken into already sees what the
phone sends. The forward is gated on the user's backup leader setting all the
same.

`GET /api/leader` on the companion shows `forward`: how many calls went to the
Mac, how many were answered here and why, writes left unanswered, and the last
decision. `WALNUT_COMPANION_FORWARD=0` turns the forward off. Each box's request
log says it too: on the Mac a forwarded call carries `origin: remote-http`, on
the companion every `/api/v1` line carries `answeredBy`.

## Model and effort while the Mac is away

The phone's model picker for a session is a session control
(`/api/v1/sessions/:id/model-options`, `/model`, `/effort`). While the Mac
answers, it is the Mac's, as every other call. While the Mac is away the
companion answers from what it holds (`src/core/sessions/model-options-copy.ts`):

```
phone ──► companion ──(Mac away)──► the session's row in its copy of the Mac's
                                     sessions, else the Mac's last push
                                     (cli_model, effort, host) + that host's
                                     model catalog (host_model_catalogs)
       change, while it leads the host:
          companion ──/bridge──► host daemon: leader.settings {walnutId, epoch, sid, model|effort}
                                  │ fence: this lead's epoch, a session of this Walnut
                                  ├─ the CLI's own control_request apply_flag_settings,
                                  │  written into the live session, its answer awaited (10 s)
                                  └─ journaled as a `settings` record
          Mac wakes ──► offline.drain ──► the session record keeps the values (cold resume)
```

- **Away** is the forward's own view: no bridge, the Mac silent, a forward since
  its last beat unanswered, or the companion leading a host. Unknown (never
  heard) is not away: the call goes to the Mac as before.
- **Reading**: the session's row carries its CLI model and the effort in effect;
  the push to the companion carries each host's catalog beside the rows (only
  the models and their age; the Mac's own cache and the phone's projection stay
  without them). A companion holding its copies of the Mac's sessions and of the
  `model-catalogs` kind reads both from those instead (stage 2c of
  `walnut-companion-unified-replica.md`). A host with no catalog gets the static model list. The answer
  is the Mac's shape plus `offline: true` and `asOf`. A session the copy does not
  list is asked of the Mac as before.
- **Changing**: only while the companion leads the session's host, and only for
  a session that runs there. A session on the Mac itself, or a host nothing
  leads yet, gets a 503 that says why and when to try again. A refused epoch lets
  the lead go. An older daemon (no `leader-settings-v1`) answers "not permitted
  over bridge", which the phone sees as `session_control_needs_upgrade`. A
  session that is not running is not woken: the values are journaled and
  `appliedLive: false` says so. Until the Mac pushes again, the picker shows what
  the companion applied.
- **The Mac wakes**: it takes the `settings` records with the rest of the host's
  journal and writes them into the session record; a live session object on the
  Mac adopts them without sending anything, so it never writes older values
  back.

## Session controls while the Mac is away

A session on a host that waits on a permission prompt, runs in the wrong mode,
or has to stop does not wait for the Mac either. While the companion leads the
session's host, the phone's answer, mode change and stop go to that host's
daemon (`src/core/leader/host-session-control.ts`, command `leader.control`,
capability `leader-control-v1`), with the same fence as `leader.settings`: this
lead's epoch, a session of this Walnut on that host.

```
phone ──► companion ──(leads the host)──► host daemon: leader.control {walnutId, epoch, sid, action}
   permission {requestId, allow, message?, answers?}
        the control_response the Mac writes, for the can_use_tool the daemon
        keeps (pendingCtrl); the same request id only, once
   mode {mode}
        set_permission_mode (its answer echoes the mode), then the daemon's own
        auto-answer policy (a prompt the new mode allows is answered there);
        journaled as a `settings` record with `mode`
   stop {stopRequestId, requestedAt, by?, force?}
        scheduled jobs need force, the stop names this Walnut (owner-home-v1),
        journaled as a `stop` record with who asked (`by`), then the stop the Mac's terminate sends
   interrupt {actId, requestedAt, person?}                      (leader-control-v2)
        the CLI's own interrupt line, answered once the turn is over; the process
        stays. A person's is journaled as `session-act` first
   queue {actId, requestedAt, messageId, change, text?}         (leader-control-v2)
        a message the Mac still queues, removed or reworded: refused when the
        session has it, else journaled as `session-act`
Mac wakes ──► offline.drain ──► mode: the Mac's own mode write (plan and exec slots follow)
                               stop: its own pending stop request, same id and time,
                                     run through its stop path (queued messages
                                     parked, the process found gone, confirmed)
                               session-act: interrupt: the session waits for the
                                     person's next word; a removed message leaves the
                                     queue unsent; a reworded one goes in its new words
```

- **One door for every host**: the routes ask `leadHostOf`, and where the session
  runs decides; the companion's own machine is a host like the others.
- **Each press once**: `actId` names it, and the host answers it again without
  making it again (`src/providers/session-act-core.ts`). A client that sends
  `x-walnut-op-id` gives its press the same `actId` when it asks again; without
  one, each call is a press of its own. The lead's epoch is asked for again where
  the act is made, for it may have waited behind another one.
- **The old words never pass the change**: until the Mac has drained the record,
  the host answers a write of the Mac's that carries the removed or reworded
  message with "send again" (`budget_checking`, `why: session_act`), however long
  that takes; its other writes into that session, for a minute at most. A copy of
  the message that reaches the Mac after the record is not taken, or goes in the
  new words (`src/core/relay-fates.ts` settleAbsent).
- **A message the companion itself still holds** is changed there
  (`src/core/send-queue-change.ts`); one the Mac may hold a copy of asks the host too.
- **An older side**: a host without `leader-control-v2` is not asked, the call goes
  to the Mac as before; a Mac that does not drain `session-act` gets no queue
  change (it would send the old words), and an interrupt it hears nothing of.

- **Seeing the prompt**: the session detail the companion answers while the Mac
  is away (`degraded: true`) lists the prompt the host's daemon keeps, from the
  `status` it already asks, so the phone can answer it. The mode it shows is
  the one the companion applied, until the Mac pushes again.
- **The stop's id** is made by the companion. The companion's stop fence keeps
  it, so the phone's next message is fenced by the stop it saw; the Mac records
  the same id when it drains the host, so a message sent under it is not taken
  for one that predates the stop.
- **A session of any engine** (`engine-direct-v1`, `src/providers/engine-direct.ts`): the
  projection names another agent's engine (`engine`), and the companion reaches such a
  session where the host's process manager says it can. The host's own copy names the
  worker behind the session; `status`, `send`, `bridgeResume`, `markers.find`,
  `leader.deliver` and `leader.control` then go to that worker, and what it can do (words
  into a running turn, an interrupt that keeps it) is asked of it, never read off the
  engine's name. A message goes in under the command id the server itself uses, so a
  second copy, the server's own included, is answered from the worker's journal; the
  server reads that journal when it is back. A turn that takes no words answers
  `turn_active`, and the message waits at the companion.
  - **Its switch**: experiment `engine_direct` ("Reach every engine's sessions while your Mac is
    away"), off by default, no restart needed. The companion reads it in one place
    (`engineDirectOn`, `src/core/leader/companion-own-server.ts`), puts it on each request it makes
    of a host for such a session (`engineDirect: true`), and says it with its `leader.claim` and
    again with each `leader.witness`, as it does `liveLimit`. The process manager answers messages
    between sessions of one machine and `leader.deliver` by that word, so after a change of the
    switch the older word holds until the next renewal. Off, or never said: as before it existed,
    for messages held already too. The look-up of markers and the worker's own duplicate check stay
    on, so nothing delivered this way is given a second time.
  - **Not delivered, and nothing written** (a turn that takes no words, a budget on hold, a worker
    being recovered, a start that failed) is one answer, `notWritten`: another session's message, an
    answer and an approval's telling are kept for the Mac, the companion tries its own again, a
    trigger's message waits. Only words that may have been written are `internal`, and never sent again.
    It holds for a Claude Code session too, with the switch off as well: when its pipe is full, its
    budget is on hold or it just died, the message is certainly not written, and is kept until the
    Mac is back (`notDelivered`, `src/providers/offline-host-core.ts`); before, its sender was told
    `internal` and nothing kept it.
  - **Each such reason names who the message waits for** (`REFUSAL_WAITS`, `src/providers/engine-direct.ts`;
    a new reason does not compile without it), and the answer carries it (`waits`). `passes`: it ends by
    itself (a turn, a budget, a worker being recovered), and the companion asks the host again.
    `primary`: only the Mac can start the session or put it right (its start is not known here, its
    conversation does not load, a setting is refused, its folder is gone). Nothing was given to an
    engine for any of these. The phone reads that only the Mac can start it, the message goes to the Mac as
    soon as it answers, and those behind it follow. If the Mac had given the message back and fenced
    its id, the companion first makes it relay-only on its own disk and then asks the Mac to take it
    again (`message.retake`); a Mac that does not know the question leaves it as it was. `final`: a
    stop came after it.
  - **A stopped session is started with the settings it last ran with**, read off its worker (when it
    is taken back alive, at its first prompt, after each change). A worker that does not end up with
    each of them, its permission mode among them, is stopped before it is given a word; settings that
    could not be read start nothing (`no_start_kept`). A start that failed rests ten minutes. A start
    made here that ends with no conversation ends its worker too, so the Mac finds none in its way.
  - **A mode changed meanwhile**: the Mac says a session's mode with each message it sends, and once it
    has taken a live worker back. The companion says the mode its own copy names, for every such session
    with its claim (`engineModes`) and for one with a message that may start it. When the two differ,
    nothing is started here (`mode_changed`): what the new mode means to the engine only the Mac knows.
  - **A stop is a fence here too**: a message that names no stop, or an older one, is refused
    `session_stopped`.
- **What waits for the Mac, and says so**: a mode or model change of another engine's
  session (what one means to an engine is kept on the server); a stopped one whose host's
  process manager was itself restarted since it stopped (how it was started is kept in
  memory only, for it can hold keys); a session on the Mac itself, or on a host nothing leads. A host
  without the capability is not asked: the call is relayed to the Mac as before. The
  refusals read as the Mac's own (`not_found`, `cron_owner`, `stop_pending`,
  `conflict`); an older daemon answers "not permitted over bridge"
  (`session_control_needs_upgrade`).
- **Not here**: a card's seen mark, a thread's marks and a Board choice (the Mac's own records), and
  restart, retry and fork, which spawn a CLI: only the Mac validates a spawn.

## Search while the Mac is away

While the Mac answers, search is the Mac's, for a phone and for a session on
any host: its index has the semantic ranking and every transcript. While it is
away, each side searches what it holds; the companion with semantic search
when it keeps its copy of the Mac's index (next section), everything else by
keyword:

| Who asks | The Mac answers | The Mac away, the companion leads | The Mac away, nobody leads |
|---|---|---|---|
| A session on a host (`search`) | the Mac | the companion's copy of every task (its `search` op on its own store) | this host's copy: its tasks (with the writes made here), its sessions, its memory copy (`offline-search-core.ts`) |
| The phone (`GET /api/v1/search`) | the Mac (the forward) | the companion's copy of the Mac's index (tasks, sessions, notes, memory, skills, semantic search included), else its task copy by keyword, at once | the same |

- On a host, `search` goes to the companion first while it leads, and is
  answered from the host's own copy when the companion cannot. A Mac that is
  heard but does not answer gets the read from the copy at the timeout, as
  every read does. Notes keep their own `note_search`, from the host's copy.
- On the companion, a phone's search while the Mac is away (or when the relay
  cannot serve) runs the Mac's own hybrid search over the companion's copy of
  the Mac's index, marked `offline` with the copy's `asOf`. Without that copy it
  is a keyword search of its task copy, marked `offline` and
  `degraded: 'offline-keyword'`, whose session lane holds only the sessions the
  companion runs itself. The notes search's semantic leg follows the same rule.
- Ranking on a host follows `note_search`: every word first, then the rows with
  the most words; a title hit over a body hit, the whole phrase over scattered
  words; a finished task below an open one.

## The companion's copy of the search index

The Mac embeds every passage once (about 0.4 to 0.6 s each; days of work on a
fresh index). Every follower (the cloud companion, and each server on a host,
[servers everywhere](./walnut-servers-everywhere.md)) takes the Mac's docs and
vectors as they are and only ever embeds a query, with the same model, so what
the phone finds while the Mac is away is what it would find on the Mac. Code:
`core/replication/search-replica.ts` (the Mac), `search-replica-store.ts` (a
follower), `search-replica-wire.ts` (the steps and the on/off rule), the
library's index-to-index copy (`lib/hybrid-search/replica.ts`), and
`core/replication/replica-targets.ts` (the followers and how a step reaches
each) with `core/server-role.ts` (which role this server plays, and whether the
leader answers).

- **Rounds**, every 2 minutes and a few seconds after the setting changes or a
  follower joins, one follower after another (a first copy never goes to two at
  once), over each follower's `POST /bridge/replica` with kind `search`: `status` (the setting, the
  Mac's model and its digest) → `sync` (keys and values; once both sides
  matched, only what changed since and the keys removed since) → `put` (those
  docs with their vectors, about 1 MB per request; the last one carries the
  digest). A round with nothing new is one small status step. The Mac's map of
  its own docs is shared; what each follower last matched, its rest after an
  older build and its status are kept per follower, so one that fails or rests
  never holds another back.
- **A doc's key** is its id for tasks and sessions, and its place under the data
  home for notes, memory and skills (`note:~/notes/a.md`), so each side maps it
  to its own path. A file outside the data home is not copied. Its value is the
  first 16 hex of its content hash and its vector state; the digest is the count
  and the sum of a hash of every entry, kept current one doc at a time from the
  index's change listener, so the Mac reads no index row for a quiet round.
- **Vectors**: a doc whose text did not change keeps the vectors it has when
  the Mac sends it with fewer (a Mac re-embedding after a rebuild does not blind
  the copy for hours); a complete set always wins.
- **On or off**: `search.companion_semantic`, one setting for every follower,
  decided by each follower for itself. Auto (default) turns the copy on only on
  a follower with the memory for the model (2.6 GB of footprint plus 3 GB of
  headroom: 5.6 GB total); On turns it on anyway, after a warning in Settings;
  Off closes it and stops its model. A follower with another model keeps it
  off. While the kernel reports memory pressure, the model is released
  and the copy ranks by keyword.
- **It embeds for the leader** (step `embed`, `search-embed-wire.ts`; `search-embed-leader.ts`
  asks, `search-embed-follower.ts` answers). While the leader's query model is cold or given back
  for memory pressure, a query gets its vector from the companion, never from a host; passages go
  to the companion or a host with the `always-on` tag, never to a laptop: the fastest of them whose
  copy may hold that doc (`search-copy-filter.ts`, the rounds' own rule), one batch at a time, while
  the leader sheds memory too. The follower's own user goes
  first, a small box asks for a rest as long as each batch, and a follower's vectors are compared
  with a few the index already has (cosine 0.999) before its first ones are stored, and again each
  day; an index with none yet makes its first ones itself. An older
  follower answers `unknown_op` and is left alone for 30 minutes, for this step only.
- **The copy** lives in `cache/search-replica.sqlite` (machine-local, like the
  model cache) and survives a restart: it is opened at boot, before any round,
  and the first round finds it level. The model loads once after the first
  match (so the first search while away does not wait for a 600 MB download)
  and stays loaded while the Mac is away; it is loaded at once when the leader
  stops answering (`onLeaderPresence`).
- **Writes on a follower**: while the Mac is away, a task written there goes
  into the copy at once (by keyword; the Mac embeds it later), unstamped, so the
  Mac's own version replaces it after the write reaches the Mac. While the Mac
  answers, its rounds bring every change.
- **Guards**: a manifest that would remove more than half of a copy of 200 docs
  or more is refused (a damaged Mac index must not empty the only other copy);
  an older follower (no kind `search`) rests its lane for 30 minutes; only the
  Mac's credential reaches the route (the machine credential on the companion,
  the per-host secret on a host server).

Measured on the companion (t4g.large, 2 Graviton2 cores, 2026-10-09): model
load 2.1 s from the local cache (7.7 s with the first download), query embed
p50 122 ms / p90 147 ms / max 155 ms, worker RSS 2.3 to 2.6 GB. The same
benchmark on the Mac: 42 ms / 47 ms. A passage costs 1.4 s there against 0.4 s
on the Mac, which is why the copy never embeds one.

## Settings

`cloud_bridge.backup_leader` (Settings, Phones & Cloud, "Cloud companion takes
over"), default on. Off: every host keeps to what it can do alone while the Mac
is away, and the companion answers every phone call itself. A change reaches
every host and the companion at once.

`search.companion_semantic` (Settings, Search, Other servers, "Semantic search
while this Mac is away"): Auto, On, Off; shown once the Mac reaches a follower,
with one row per follower giving its copy's state in one sentence. Choosing On
warns, naming them, unless every listed follower is known to have the memory
Auto asks for.

## Scenarios

| Scenario | Expected |
|---|---|
| Mac lid closed mid-turn, companion allowed | after the window the companion leads every host; messages between hosts keep flowing |
| Only the Mac to companion link is down | a host still hears the Mac, so nothing is taken over |
| Mac deploy restart | the restart notice holds the takeover off for 5 minutes |
| Mac wakes on the same sockets | the daemon tells it; it drains and, once it stayed awake for 45 s (a closed lid wakes for seconds every minute), takes the lead back; the companion lets go |
| Mac wakes after the daemons closed its sockets | it reconnects, drains, takes the lead back |
| The companion sends at an old epoch | refused by the host |
| A test server on a shared host | another walnut id: it gets no lead and no copy of the real Walnut |
| No companion | no takeover; every host keeps working alone, global writes wait |
| Mac asleep, a session reads a note | answered from the host's copy after 3 missed beats, with its age |
| Mac up but stuck, a session reads a note | the relay times out, then the copy answers; a write still times out |
| Mac asleep, a session updates its own task | written on the host at once and journaled; the Mac takes it when it wakes, on the same socket or a new one |
| Mac asleep, a session writes a note | refused at once (the note is the leader's), or done by the companion while it leads |
| Mac asleep, a session's context is compacted | `open_items` is answered from the copy, so the list of what is open comes back |
| Notes turned off for a host | its copy of the notes is removed; `note_read` there needs the server |
| The Mac creates or edits a task | the companion holds the new row within seconds, every field |
| Mac asleep, the phone or the leader opens a task | the companion answers from its copy at once, description and notes included |
| Mac asleep, the companion writes a task | written there and queued; the Mac's next manifest does not undo it; the Mac's row comes back once the Mac applied it |
| The companion lost its copy | the 5-minute round finds it and sends every row again |
| An older companion (no `/bridge/replica`) | the Mac rests the lane; the companion keeps importing the projection |
| Mac up, the phone asks the companion for usage | the Mac answers (the companion alone has no usage data) |
| Mac up, the phone writes the heartbeat checklist | written once, on the Mac; the companion's file is not touched |
| Mac up, the phone runs an op only the Mac may run | refused by the Mac, as for any phone |
| Mac asleep, the phone reads | the first read waits up to 8 s, then the companion answers; later ones at once |
| Mac asleep mid-write | 504 that says it may have been applied; never run a second time on the companion |
| "Cloud companion takes over" off | the companion answers every call itself |
| An older Mac (no `server.http`) | the companion answers, and asks again 10 minutes later |
| Mac asleep, the phone opens a session's model picker | the companion answers from the Mac's last push at once, marked `offline` |
| Mac asleep, the phone switches a remote session's model or effort | the companion has the host apply it to the live CLI; the Mac keeps it when it wakes |
| Mac asleep, a session on the Mac itself | the picker reads from the copy; a change says the Mac is offline |
| Mac asleep, the companion not leading yet | a change says it takes over within about a minute |
| Mac asleep, a remote session waits on a permission prompt | the phone sees the prompt in the session's detail and answers it; the host writes the CLI's answer |
| Mac asleep, the phone changes a remote session's mode or stops it | the host applies it; the Mac keeps the mode and records the stop under the same id when it wakes |
| Mac asleep, a session searches, the companion leads | the companion's copy of every task answers |
| Mac asleep, a session searches, no companion | its host's copy answers by keyword: its tasks, sessions and memory |
| Mac asleep, the phone searches | the companion's copy of the Mac's index answers at once with semantic search, marked offline; without the copy, its task copy by keyword |
| The Mac edits a task or a note | the next round sends that doc alone; the companion's copy matches again |
| A companion with too little memory, Auto | nothing is copied; Settings says how much Auto needs |
| The user chooses On anyway | a warning first; then the copy is filled and Settings says it runs with little memory |
| The Mac's index is damaged and comes up empty | the companion refuses the manifest and keeps its copy |
| The companion restarts | its copy is searchable at boot; the first round sends nothing |

## Tests

- Unit: `tests/providers/leader-core.test.ts`, `tests/core/leader-takeover.test.ts`,
  `tests/core/backup-leader.test.ts`, `tests/core/backup-gateway.test.ts`,
  `tests/providers/offline-host-leader.test.ts`, `tests/providers/offline-board.test.ts`,
  `tests/providers/leader-twins.test.ts` (both daemon twins).
- Simulated cluster, every core real: `tests/core/leader-cluster-sim.test.ts`.
- Real daemon processes (both twins, a SIGSTOPped primary):
  `tests/integration/leader-takeover-twins.test.ts`.
- Real servers (a primary and a cloud-mode companion, three daemons):
  `tests/e2e/leader-takeover-live-e2e.test.ts`; the companion's own op calls:
  `tests/web/self-call-auth.test.ts`.
- The setting, both engines: `tests/e2e/browser/devices-backup-leader.spec.ts`.
- Approvals the companion keeps while it leads: `tests/core/approvals/approval-owner-ratchet.test.ts`
  (one owner per ask), `tests/e2e/led-asks-companion-e2e.test.ts` (a real cloud-mode server, a
  stand-in host on its bridge, a paired device); the hand-back, on the companion's and the Mac's
  real stores with the companion's doors between them: `tests/core/approvals/led-handback-table.test.ts`
  (every interleaving of the Mac leaving and returning), `tests/core/approvals/led-handback-mac.test.ts`
  (the Mac's lists, fence, caps and the one telling), `tests/core/approvals/led-handback-outage.test.ts`
  (the companion unreachable, restarted, or behind its own store), `tests/core/offline-merge/drain-approval-state.test.ts`
  (the journal kind), `tests/core/offline-merge/drain-kinds-confirmed.test.ts` (the kind is named only
  to a companion that said it writes it), `tests/e2e/led-asks-mac-e2e.test.ts` (a real Mac-mode
  server against a stand-in companion); a task kept local on the Mac and a session the companion's
  copy does not hold: `tests/e2e/led-asks-host-word-e2e.test.ts` (the ask taken on its host's word,
  nothing of the task back to the host), `tests/replica/kept-local-calls.test.ts` (the asker ops
  leave the host's kept-local check), `tests/core/approvals/host-view.test.ts` (every field of the
  record is sent to a host or says why it stays).
- The host's copy: `tests/providers/host-replica-core.test.ts` (the daemon
  core), `tests/core/host-replica.test.ts` (the Mac's rounds against the real
  core), `tests/providers/host-replica-twins.test.ts` (both twins),
  `tests/integration/host-replica-twins.test.ts` (real daemon processes behind
  a freezable link: asleep, stuck, gone, restarted, notes turned off; asleep
  also covers an own write journaled and taken on wake, and a write only the
  leader can make refused at once), `tests/providers/offline-open-items.test.ts`
  (`open_items` from the copy, worded as the server words it), and the
  per-host list, both engines: `tests/e2e/browser/remote-hosts-keep.spec.ts`.
- The companion's copy of the tasks: `tests/core/task-replica.test.ts` (the
  Mac's rounds against the real companion store: every field, only what
  changed, removals, order, held rows, restart, the projection standing down),
  `tests/web/routes/bridge-replica-cloud.test.ts` (the route on a real
  cloud-mode server, over the real client), and the live e2e above (every task
  on the companion, a new one within seconds, task detail from the copy while
  the Mac sleeps, the companion's own write delivered and its row the Mac's
  again after the wake).
- One request path: `tests/web/routes/v1-forward-policy.test.ts` (the route
  table, paths, headers), `tests/web/routes/v1-forward-target.test.ts` (the
  Mac's half against a real HTTP server and through the relay entry),
  `tests/web/routes/v1-forward-proxy.test.ts` (every decision of the
  companion's half), and `tests/e2e/companion-forward-live-e2e.test.ts` (a real
  Mac server and daemon, a real cloud-mode companion: usage, a read and a write
  answered by the Mac, a Mac-only op refused, the setting off and on, the Mac
  asleep and awake), `tests/web/request-logger-forward-fields.test.ts` (the log
  fields).
- Model and effort while the Mac is away: `tests/providers/live-settings-core.test.ts`
  (the daemon core: the CLI's line, its answer, a session not running, bad
  values), `tests/core/model-options-copy.test.ts` (reading and changing from
  the copy), `tests/core/session-projection-model-fields.test.ts` (the push),
  `tests/web/routes/api-v1-session-control-mac-away.test.ts` (the routes),
  `tests/core/offline-handover-settings.test.ts` (the Mac keeps them on wake),
  `tests/providers/leader-twins.test.ts` (both twins),
  `tests/integration/leader-takeover-twins.test.ts` (real daemon processes: a
  live session's CLI gets the change, an old epoch is refused), and the live
  e2e above (the phone's picker and switch on a real companion while the Mac
  sleeps, the Mac's record after the wake), and
  `tests/core/projection-self-heal-catalogs.test.ts` (the 5-minute sweep keeps
  the catalogs on the companion's copy).
- Session controls while the Mac is away: `tests/providers/live-settings-core.test.ts`
  (the mode and the permission answer: the CLI's words, the echo, the server's
  own line), `tests/web/routes/api-v1-session-host-control-mac-away.test.ts`
  (the routes: the prompt in the detail, the answer, the mode in both shapes, a
  stop and its fence, what stays the Mac's), `tests/core/offline-handover-settings.test.ts`
  (the Mac keeps the mode and runs the stop under its id),
  `tests/providers/leader-twins.test.ts` (both twins: the fence, the order of a
  stop's checks), and `tests/integration/leader-takeover-twins.test.ts` (real
  daemon processes: a prompt answered once, a mode that answers a waiting
  prompt, a stop with the companion's id, an interrupt once per press, a queued
  message removed and reworded, the journal the Mac drains, an old epoch refused).
  The interrupt and the queue also: `tests/providers/session-act-core.test.ts`,
  `tests/core/send-queue-change.test.ts`, `tests/core/offline-merge/apply-session-act.test.ts`
  and `tests/e2e/companion-own-machine-controls-e2e.test.ts` (the companion's own machine).
- Search while the Mac is away: `tests/providers/offline-search-core.test.ts`
  (the ranking), `tests/providers/offline-host-core.test.ts` (the host's op),
  `tests/providers/leader-twins.test.ts` (both twins: the companion first),
  `tests/integration/host-replica-twins.test.ts` (real daemon processes: the Mac
  asleep and stuck), `tests/web/routes/api-v1-search-mac-away.test.ts` and
  `tests/web/routes/api-v1-search-memory-cloud.test.ts` (the phone's route),
  and the live e2e above (a session's search and the phone's reach the
  companion's copy of a task no host holds).
- The copy of the search index: `tests/lib/hybrid-search-replica.test.ts` (the
  library: a copy answers keyword and semantic searches without embedding a
  passage, stamps, the vector rule), `tests/core/search-replica.test.ts` (the
  Mac's rounds against the real companion store: every doc, the delta, memory
  and the setting, restart, local writes, the refusal, an older companion, two
  followers that each get their own round),
  `tests/core/search-replica-host-follower.test.ts` (a server on a host keeps
  the same copy and searches it),
  `tests/web/routes/bridge-replica-search-cloud.test.ts` (the route on a real
  cloud-mode server over the real client, and the phone's search from the copy),
  `tests/web/companion-search-copy.test.ts` (the Settings wording and warning),
  `tests/e2e/browser/settings-companion-search.spec.ts` (the Settings rows in
  both engines).
- A git backend never outlives its request: `tests/web/routes/git-http-backend-lifetime.test.ts`.

## Not yet

- The companion's copy of the other stores (sessions, reply requests, inbox,
  routines), retiring the task projection push once every companion takes the
  copy, and retiring the companion's special-purpose queues.
- Writes to a host's own work made on the host even while the Mac answers.
  Messages between a host's sessions already are (docs/plan/daemon-first-hosts.md
  "Same-host messages while the server answers").
- A daemon as a leader (a host that reaches every other host).
- Answers the companion gives alone while the Mac is away for what only the Mac
  holds today (usage): a copy of that store. Of the session controls, a
  restart, a retry and a fork still need the Mac (they spawn a CLI).
- Semantic search on a host that runs only a daemon (every follower server has
  it: the companion and a host server; a daemon-only host still searches its own
  copy by keyword), and notes written on a follower while the Mac is away in its
  search copy before the Mac is back.
- Calls the forward cannot carry yet: a device's own identity (`devices/self`,
  `instance`, `routes` stay the companion's), replies over 256 KB, and non-JSON
  bodies.
