# Approvals

Put one line in a script, a git hook, a CI step or an agent's plan, and it stops until you say
yes on your Mac or your phone:

```bash
walnut approve "Deploy web to prod" --detail release-notes.md && ./deploy.sh
walnut approve "Publish v2.3.0 to npm" --timeout 30m || exit 1
```

| Exit code | Meaning |
|---|---|
| 0 | approved |
| 1 | denied, or its answer was already used |
| 2 | it was withdrawn; or, from no task and no session, nobody answered before `--timeout` (default 10 minutes) |
| 3 | it could not ask (bad usage, Walnut not reachable) |
| 4 | asked, not answered yet: `--request-only` (below), or a task's or a session's ask still open after `--timeout` or a SIGTERM (the same command run again picks it up), or a single-use ask Walnut holds until the person is back ("Walnut holds this ask", on stderr; its session is told when to take the step again, below) |
| 130 | the script was stopped with Ctrl-C; the request is withdrawn on every device (an ask an earlier run made stays open and the run exits 4) |

Options: `--timeout 90s|10m|2h` (10 seconds to 24 hours), `--detail <file>` (`-` reads stdin; up
to 32,000 characters), `--from <label>` (a short name for the asking script), `--json` (prints the
decided record on stdout). An older script's `--biometric`, `--face-id`, `--touch-id` and
`--signing-key` are taken and have no effect: every approval is one tap on any device you are
signed in on (below). It works on every machine with the `walnut` CLI: on a remote host the call goes through
that host's daemon to your Mac, so the request shows which host asked. `--why "<one line>"` is the
sentence the person reads first (without it, the asking session's last words before it asked).

### Two ways to wait

| Mode | How | Exit codes |
|---|---|---|
| Wait in place (the default, and the better one) | `walnut approve "<what>" && ./step.sh`: the script pauses until a person answers | as above |
| Ask and end | `walnut approve "<what>" --request-only` asks, prints the approval id and exits **4**; the session ends its turn; once it is answered, Walnut tells the session to run the same command again with `--approval <id>` added, which waits for (or reads) that answer and goes on only on Approve | 4 = asked, not answered yet; then as above |

Waiting in place survives a Walnut restart (a deploy restarts it many times a day): the
approval is in `approvals.json`, and a poll that gets no answer is made again with a growing pause
(1 s up to 10 s) until the deadline, with one line on stderr, "lost Walnut for a moment; still
waiting". A definite refusal (used, unknown id, bad token) still ends it at once. The same helper
waits for `walnut pass`, `walnut browser` and `walnut wait` (`src/lib/wait-through-restart.ts`).

The ask itself is asked once, even when its answer is lost on the way (2026-12-02: a Git push's
ask was made, the server's own call to its API gave up on the answer after 10.9 s, the asker
asked anew, and the person approved the same push twice). `walnut approve` and `walnut pass` send
their ask through `askOnce`: every copy is the same call (`_call_id`), sent again while no
definite answer came; Ctrl-C sends nothing more, and withdraws the ask if its answer still comes. Each write an op call sends carries an op id made from its call id, and the
store keeps the hash of the op id that made an ask (`src/core/approvals/ask-again.ts`): a copy of
that write, for the same asker and the same request, is answered with that ask (open, answered or
used) and a wait token of its own, never a second ask. The same asker means one Walnut saw inside
its session (identity `verified`): an op id is no secret, so a copy from a process in no session,
or one only naming a session, asks anew as before. An agent that resends a lost
`approval_request` (or a vault ask) with its `_call_id`, as Walnut tells it, gets the same. The
create stays out of the applied-ops ledger, which would keep its wait token in the clear; the
store answers the copies. `approval_request` gets 30 s, not 10, for its route (it reads the
asking session's last steps). Guard: `tests/core/approvals/ask-again-guard.test.ts`.

`--request-only` saves what it asked (the wait token, the detail, for a single-use one the
envelope Walnut built) in `${XDG_STATE_HOME:-~/.local/state}/open-walnut/approvals/<id>.json` (mode 0600).
The rerun refuses when `what`, the detail or the mode changed since: ask again.

From Python, one line in each mode:

```python
import subprocess
# Wait in place: blocks until a person answers; True only on Approve.
ok = subprocess.run(["walnut", "approve", "Publish 1.2 to the store", "--why", "Tests pass on main"]).returncode == 0
# Ask and end: 4 means asked; the session reruns this script, which passes --approval <id> through.
code = subprocess.run(["walnut", "approve", "Publish 1.2 to the store", "--request-only"]).returncode
```

### What the person sees, and who asked

The card and its dialog read the request in plain words: **Why** (the `--why` line, else the
session's last words before it asked), **Task** (a link that opens the task and its chat),
**Goal** (the task description's first sentence), **Just before** (the session's last three
steps: commands run, files edited, words said, the approval call itself left out), **Runs** (the
command and its folder) and **Session**. A part Walnut does not know says so (`Session: unknown`,
`Task: unknown`, `Why: not given`); it is never left blank and never guessed
(`src/core/approvals/asker-context.ts`, `web/src/components/approvals/approval-context.tsx`).

Above every Approve the lead is the same and read whole, with no click: the asker's own line and
its `--why`, else the summary Walnut writes from the asking session (`src/core/approvals/summary.ts`)
with the request's own line, the one approved, under it; until that summary arrives, the request's
line, replaced where it stands when it comes. The request in words (a browser step, a password
ask) is read whole too. Only a technical detail (a command's context, a single-use envelope) waits
in Details. That holds on Home's card, the dialog, a thread's card, the browser panel and its Tasks
view, a task's Action needed card, and on the phone's sheet, thread card and Action needed line
(`leadLines`, `Approval.underLead`); `tests/web/approval-lead-guard.test.ts` fails on a place with
Approve that leads with anything else.

A session id is a name: any process of the account could put one in `WALNUT_SESSION_ID`. So
Walnut checks the process on the other end of the request itself
(`src/core/approvals/caller-proof.ts`): `lsof` (macOS) or `ss`, else `lsof` (Linux) names the process holding
the connection. Whether that process runs inside the session is the word of the daemon that runs
the session, which holds its processes in memory: the Claude Code CLI, an ACP worker (Codex and
every other ACP engine), each with the start time it read when it started it (`caller.check`,
caller-proof-v1). Walnut never takes them from a file, since any process of the account can write
one. A local task terminal's shell is the one exception (`WALNUT_TERMINAL_SESSION_ID`): its dtach
master records its pid and start time in a pid file, which only ever names a task for a plain ask,
never a session, so it cannot get a single-use approval. A person's own commands there never count
as a session's. The result is the requester's `identity`:

| identity | When | The screen says |
|---|---|---|
| `verified` | the asking process descends from that session's process | "seen inside this task's session" |
| `unverified`, `check: outside` | Walnut looked, and the asking process is not inside that session (another session's id, a forged one) | "unverified: the asking process is not inside this session" |
| `unverified`, `check: unchecked` | Walnut could not look: no `lsof`/`ss`, a timeout, the session has no live process the daemon recorded, a daemon too old to say (below) | "not checked: Walnut could not look at the asking process" |
| `none` | no session named: a cron job, a hand-started script | "Session: unknown", with the host, folder, command, the process that started it and the user |

The match is on the whole connection (both addresses, both ports), so a process that binds the
same port number on another loopback address is not taken for the caller; a stopped session's
recorded pid, this server and the processes above it, and the local daemon never count as a
session's process.

A pid is checked as the process it was, never only as a number, since the kernel gives a pid out
again once its process ends (`src/providers/caller-proof-core.ts`). One `ps` snapshot names each
process's parent and start time. A session's process counts only while it is the one recorded: the
CLI under the start time the daemon read at spawn (and this boot's, for a host's system service),
the ACP worker under the start time read after starting it (a worker with none read yet does not
count), each read again by the reader that recorded it, so a locale never makes them differ; the
terminal's dtach master under the start time it recorded. The asking process must have started
before Walnut looked (the HTTP check) or before the daemon's socket connection opened (the gateway
check): a process given the asker's pid after it exited started later. `ps` gives start times in
whole seconds and Linux's may drift by one with the clock, so only a pid given out again within
about two seconds would pass, and both systems hand pids out in turn.

A request that claims a host's relay (`x-walnut-origin: host:<name>`) and is not
the server's own self-call is read as the sending process's own ask on this machine, with no
session.

A call through a host daemon's gateway socket (a remote host, the gateway `walnut` on a session's
PATH, a session's Walnut tools) is checked by that daemon (`caller-proof-v1`,
`src/providers/socket-peer-pid.ts`): it reads the process on the other end of its socket from the
kernel (`LOCAL_PEERPID` on macOS, `SO_PEERCRED` on Linux), walks its parents to the CLI or ACP
worker it runs for that session (each checked by its start time, above), and puts its answer on the relayed call as `callerProof`. Only the
daemon writes it: both daemon builds drop one the caller sent, the server reads it only from a daemon
that advertises the capability, and the approvals route reads it only by a token the relay made in
the server's own memory (`src/core/approvals/relay-proof.ts`), never from a header another process
can send. A daemon too old for it, or one that cannot load libc (the JS build), reads "not checked".

A plain approval asks in every case, the screen saying which. A single-use approval (below) fails
closed: creating it and spending it (`approval_consume`) each need the asking process seen inside
its session, checked again on each call, else `403 unverified_session`, so a check Walnut could not
make refuses too.

## Off by default: one switch

Settings › General › **Ask me before agents act** (`config.approvals.ask_me`, `src/core/approvals/ask-me.ts`)
decides whether an agent's step waits for the person. It is off unless the person turns it on.

The switch changes only what Walnut stops, never whose decision a step is: an
agent must not make a commitment for the user or send a reply in the user's name because the switch is
off. Anything that involves other people or takes their time, speaks or publishes in the user's
name, or cannot be undone waits for the user's own explicit yes either way: the charter says so in
every session's prompt (`USERS_OWN_YES_RULE`, `src/core/approval-kinds.ts`), and `answers_ask` on
an ask of any approval kind needs `user_words` with the switch on or off (`SWITCH_OFF_SETTLES` is
empty). Guard: `tests/core/users-own-yes-guard.test.ts`.

Off, these go ahead at once with no card, letter or wait, and each is recorded (an approved approval
marked `unasked` with its gate, or the plugin's own sent log, or a host grant `via: approvals-off`):

| Gate | Where |
|---|---|
| `walnut approve` / `approval_request` | `src/web/routes/approvals-v1.ts` |
| A browser step that sends, buys or deletes | `src/web/routes/browser-v1.ts` (askIfHeld) |
| A fresh sign-in on a site open in the person's own tab | `src/web/routes/browser-v1.ts`, `src/core/browser-control/fresh-sign-in.ts` |
| An agent using a saved password | `src/core/vault/agent.ts` |
| A mail send, a mailing-list unsubscribe | `src/integrations/mail/approvals.ts`, `unsubscribe.ts` |
| A task's first command on another host | `src/core/hosts/host-exec-grant.ts` |
| A plugin's own ask (a Slack post) | the plugin reads `walnut.letters.asksPerson()` |

What the switch never turns off: a single-use approval (a script that wants one reads the switch
itself), a password the person marked never or sensitive, the Browser extension's approved-sites list when the person chose it,
a change to a calendar event other people are in (the native helper's own confirmation), an OS dialog,
the person's own doors (Settings, answering), and an engine's own tool permission prompts (a session's
permission mode, which is not a Walnut approval). A draft whose last send may have landed (`unknown`)
is still shown to the person before another try. A host grant the switch made counts only while it
stays off, and a Passwords use it released is logged `via: approvals-off`. Only a person moves the switch, on any device they are
signed in on (the same check as answering, `src/web/routes/person-caller.ts`): a session or a
`walnut tools call` gets `403 human_only` and a test run `409 test_run`. On, every gate asks as before.
`tests/core/approvals/ask-me-gates-guard.test.ts` lists every ask from the source and fails on a new one
that does not read the switch or say why it stays.

## Where the ask shows up

- **The web console and the Mac app**, in three places that answer together:
  - **Needs you**: one line first in Home's Needs you section (counted there), in the
    notification center, and in the Org page's Needs you, on the CEO (Main) for every approval and on a
    project's lead for one its own work asked for. It says how many wait; a click opens them,
    in the order they came. The title and the buttons are on the card.
  - **A system notification**, `Approve? <what>`: in the Mac app a macOS notification (allow it
    once when macOS asks; System Settings, Notifications, Walnut turns it back on), in a browser a
    web notification once you allowed those ("Notify me on this computer" in the opened request). It shows
    whether or not Walnut is in front, and a click brings Walnut forward with the request open.
    Quiet mode holds it back unless quiet lets permission prompts through, and an answer anywhere
    takes it back.
  - **A card** at the bottom left of every window, on every page (the one stack every Walnut
    notice shares, just right of the sidebar's icon rail, the card nearest the corner), three short lines: "Approve?" with how many wait ("3 waiting", the
    count the Needs you line gives, which opens the list of them) and the time left, what is asked, then who asked (the task,
    or the script and its host) with Deny and Approve. It shows the request that came first and
    stays until that one is answered; the answer shows a moment over the next one. Its title
    opens the whole request (the folder and the detail too) in a dialog that lists every request
    waiting by its title, the one shown marked, and shows another at a click. Its "–" puts it down to two short lines (what is
    asked; how many, the time left and the buttons) until another request comes, and its "+"
    shows it whole again; in a crowded stack and beside Home's Needs you line it is those two
    lines by itself. There its "–"
    puts it down once more, to one line that opens the request, until another request comes. On
    a phone it is those two lines at the top of the screen, and a tap opens the dialog. It
    pops up on every page, Home and the Org page included; while the notification center is
    open, which lists the approvals itself, the card steps aside, and while the dialog is open
    the whole stack does.
  The web side is `web/src/components/approvals/` (one store, `approvals-store.ts`, for all of
  them); the Mac app's notification is `desktop/NotificationBridge.swift`.
- **The iPhone app**: a push with Approve and Deny on the banner, for every
  approval; a tap opens the full request, with Approve and Deny live at its foot. The app also opens it when you bring it forward.
  Pushes need an APNs key on your Mac (see [iOS push notifications](ios-push-notifications.md)).

## One tap, on any device you are signed in on

Every approval is answered the same way: Approve or Deny, one tap, on any device you are signed in
on (the web console, the Mac app, the iPhone app, through the cloud companion too). There is no
device key, no device an approval is bound to, and Approve is never greyed out for want of
one. The phone's
banner asks for its own passcode or Face ID before it answers, as iOS does for any banner action;
Walnut asks for nothing more.

Until 2026-11-21 a `--biometric` or single-use approval needed a signature from a device key
(Secure Enclave on the phone, Touch ID in the Mac app), and the Git gate pinned the keys it took.
A phone re-paired after its key was pinned could then never approve again: its new key was not the
pinned one, and its Approve stayed grey. All of that is gone: on upgrade, an ask still waiting to
add or remove a device key, or to turn approvals off with a signature, is withdrawn
(`store.ts withdrawDeviceKeyAsks`), and `approvals/keys.json` is no longer read. A record an older
Walnut wrote with `mode: "biometric"` or pinned keys is answered with a tap like any other.

## Rules

- **Only a person answers.** The answer route refuses any Walnut session, any `walnut tools call`
  automation and any session on another host (`403 human_only`); there is no op that answers an
  approval. This is one of the team charter's approval gates
  (`tests/core/agent-parity-ratchet.test.ts`).
- **At most 20 waiting at once.** A script in a loop cannot flood your phone: past 20 pending
  approvals a new ask is refused (`429 too_many_pending`) until some are answered or withdrawn.
- **An agent never approves itself.** The session or script that asks holds only the wait token;
  it can read the answer, never give it. Its own calls carry its session (or the CLI's automation
  mark), and the answer route refuses them, as it refuses a browser under automation on the
  person's own install (Playwright, headless Chromium: routes/person-caller.ts
  `isPersonCaller`, which reads a browser under automation as no person). The Approvals switch takes the same check. A session's Bash that sends
  an answer or the switch through a web client (curl, a script's HTTP call) is refused by the
  sessions' hook (`providers/approvals-guard-hook.ts`), and by the server too: a request from this
  computer counts as the person only with what his own clients send, a browser's fetch metadata
  (`Sec-Fetch-Site`, `Origin`) or the person's `walnut` CLI mark (`routes/local-person-proof.ts`;
  `WALNUT_LOCAL_PERSON_PROOF=enforce|observe|off`, `enforce` suits an install where `observe` shows no client without proof). Plugins get
  the same verdict as `x-walnut-caller-kind: unproven-local` from the dispatcher. The decisions
  that used to read a missing session id as the person (a route's sender source, the caller handed
  to a core rule, an action card's run, a socket send) follow it only in `enforce`
  (`noSessionIsPerson`); in `observe` they keep the old reading and log what would change. A
  loopback call that claims to be for the phone counts only with this server's own forward proof
  (`lib/forward-proof.ts`), which the `/api` middleware checks and takes off before any route or
  plugin sees it.
- **Bound and used once.** A request's digest covers its id, mode, times, host, task, what and
  detail. An answer names the digest of the request its screen showed (the web console, the Mac app
  and the current iPhone app always do; an older iPhone app sends none, and a record never changes
  after it is made), and one that does not match is refused (`409 changed`), so a request changed
  after you read it is never approved unseen. The
  first answer wins; the asking process (holding the wait token only it got) reads the decision
  once, and a second read is refused.
- **An ask never expires on a clock.** Every ask of a task or a session (a browser step that buys,
  sends or deletes, a new site, a new sign-in, an upload, a password, a locked note,
  `approval_request`, and `walnut approve` in a script, single-use ones such as the Git gate's too)
  stays on your devices until you answer, while you are away too; its screens show "Waits for you",
  no countdown (`untilBack` on the record, `store.ts`; `expiresAt` is only a 30-day keep limit). It
  ends when you answer, or when its asker takes it back: its task finished or was deleted, a newer
  single-use ask of the same task replaced it, or its script was stopped with Ctrl-C. The agent ends
  its turn and Walnut tells its session your answer; the same browser step asked again (a new ref
  after a reload, the same page at the same address in another of the task's tabs) is the same ask,
  so you are asked once, and one yes lets one step through, within an hour of your tap. A blocking
  `walnut approve` waits its own `--timeout`, then exits 4 and leaves the ask open with its request
  saved (31 days); the same command run again in the same session (or task terminal) picks that ask
  up instead of asking twice, and goes on at your tap (a single-use one is checked and used once
  then). Your yes is taken within an hour of your tap (`ANSWER_TAKE_MS`, on Walnut's own clock: a
  read later than that answers `stale` and uses nothing), and one yes lets one run through (each run
  names itself on its reads, `reader`, so only its own re-read after a lost answer is told it used
  it): a rerun later than that, or a second run on the same ask, asks you anew, so an old yes never
  lets a later run through; an old no stays a no. A run in no session and no task terminal saves nothing and withdraws its ask
  when it stops waiting. A tool's timeout (SIGTERM) leaves it open too. A task has at most 5 asks
  waiting at once; past that a new one is refused, never given a clock. A single-use ask holds
  another task's single-use ask off your devices only for its first 5 minutes (`RING_MS`); after
  that both wait there. Only an ask from no task and no session (a bare script, a CI
  step) keeps its own `--timeout`. With a short clock, a task's ask could expire while
  the person is away, and a Git gate's single-use ask could expire before Walnut has
  restarted. Guard:
  `tests/core/approvals/until-back.test.ts`.
- **Answer it in its thread too.** A thread whose work waits on an approval shows it on its card,
  on the web and the phone: its line opens the whole request, and Deny / Approve answer it there as
  they do everywhere else (`ThreadApprovals.tsx`, `OrgThreadApprovals.swift`; the card is the open
  thread whose tasks hold the task that asked, else the nearest task above it). A folded group
  holding that card (Working, Waiting) opens by itself once for each new approval.
- **Expired is not approved.** An answer after the deadline is refused (`409 already_expired`), and a
  single-use approval spent after it is refused too.
- **Recorded.** Every decision keeps who asked, who answered, when and on which device
  (`walnut approvals list --all`, kept 30 days).

What this guards: an agent or a script answering through Walnut's tools (its sessions and
`walnut tools call` are refused), and an answer you did not give. Known limit, the same as every
person-only route: an answer is a click in Walnut's own screens, so a program running as you on
this computer that calls the console's route directly without Walnut's session headers can answer
too, and so can a holder of a paired device's token (an API key and the token the leader's own
server syncs with are read as a program's: `src/web/middleware/credential-class.ts`; a device paired
with one of them, and the token of a second computer's server, count as a person's). A Git gate that runs a `walnut` found on
`PATH` trusts that program.

## API

| Route | Who | |
|---|---|---|
| `POST /api/v1/approvals` | anyone | `{ what, detail?, timeout_ms?, cwd?, command?, why?, single_use?, request_only? }` → `{ approval, waitToken }` (an older asker's `mode` and `signing_key_id(s)` are ignored; a task's or a session's ask stays open until answered, `approval.untilBack`, and `timeout_ms` is only how long its asker waits) |
| `GET /api/v1/approvals[?status=all]` | anyone | `{ approvals, keys: [], askMe }`: `keys` is always empty, kept for older iPhone apps that read it |
| `GET /api/v1/approvals/:id` | anyone | one approval |
| `POST /api/v1/approvals/:id/wait` | the asker | `{ token, wait_ms? }` → `{ approval, used }`, holds at most 12 s |
| `POST /api/v1/approvals/:id/consume` | the asker's session | `{ token, digest, detail }` → `{ approval, used: true }` (single-use, below) |
| `POST /api/v1/approvals/:id/cancel` | the asker | `{ token, reason? }` |
| `POST /api/v1/approvals/:id/answer` | a person | `{ decision, digest?, device? }` (an older app's `keyId` and `signature` are ignored) |

The routes `/api/v1/approvals/keys` are gone: an older iPhone app that still sends its key there
gets a 404 it ignores, and its Approve works as a tap.

Ops for agents: `approval_request`, `approval_wait`, `approval_consume`, `approval_cancel`, `approval_list`.

### While the Mac is away: asks the cloud companion keeps (experimental)

Approvals live on the Mac, so while it was away a session on a host had nobody to ask: the phone
got 503 from the companion, and the host could only keep a note of the step for later. With the
experiment `companion_owns_asks` on, and on a companion that names the capability
`lead-approvals`, the companion keeps such an ask itself while it leads the asking host
(`src/core/approvals/led-asks.ts`). Off, or without the capability, every answer is as before.
The switch decides new asks only: turned off while the companion keeps an ask, that ask is still
served until it ends ("The switch turned off while a led ask is open", below).

```
phone ──/api/v1/approvals──► companion: its own store (local/led-asks.json, ids apr-C1…)
host: walnut approve ─► its Walnut server ─► companion (leads the host) ─► the same store
Mac, the experiment on: an id apr-C1… ─► its own checks ─► POST /bridge/approvals on the companion ─► the same store
```

The rules, each kept by `tests/core/approvals/approval-owner-ratchet.test.ts`:

- **One owner per ask, for its whole life.** The owner is fixed when the ask is made and read
  from the id's shape by one function (`ownerOfApprovalId`, `src/core/approvals/approval-owner.ts`):
  the Mac's ids are 16 characters, a led ask's 22 with `C1` after `apr-`. The Mac never mints the
  second shape and never answers one from its own store: with the experiment on in its settings,
  or with a mirror of that very ask (it was taken while the experiment was on), it relays the call
  to the companion (below); with it off and no mirror the id is unknown to its store, 404 as
  any unknown id, so off is the answer of before. The companion never waits on, spends or decides an id of the Mac's (503 `leader_only`,
  as before; the person can read one and answer it there while the Mac is away, and the Mac's store
  records his answer: "An ask of the Mac's, answered while the Mac is away", below; while it takes led asks its words say that the Mac owns that ask, with `owner: "leader"`,
  never a 404 and never another ask in its place). A leader keeps the leader's store whatever capability it has: only a follower keeps
  led asks. A follower that becomes the leader with led asks still open leaves them where they
  are (`local/led-asks.json`): nobody answers or spends them while it leads (never a second
  spend, never a silent yes), and it serves them again once it follows again. A switch of the
  leader to such a box should refuse while one is open.
- **No store on the asking host.** It holds no record and decides nothing.
- **When the companion takes an ask** (`src/core/leader/led-asks-gateway.ts`): the experiment and
  the capability; it leads the asking host at the call's epoch; the Mac it stands in for drains
  the journal kind that carries the ask's state back (`approval-state`), which a Mac names only
  with the experiment on in its own settings, a build that relays (below), and after this
  companion said it writes the kind (the roll-out brake, below), so for any other
  Mac it takes nothing (a Mac whose switch is off names the kind only while an ask is still open,
  and says beside it that it takes no new one: `LED_ASKS_CLOSING`); a session asks, one its copy of the
  sessions places on that host and running, or one its copy does not hold, on the host's word
  (next point); and, for a single-use ask, the host's link said
  `caller-proof-v1` and its Walnut server saw the asking process inside the session. Anything
  missing, a cap, and a refusal of the fence that is only "not now" (another single-use ask is on
  his devices; the Mac would hold such an ask, the companion holds none): it takes nothing and
  answers as before, so the host keeps its note of the step.
- **A session the companion's copy does not hold** (its host started it while the Mac was away)
  is taken on the host's word: the host's Walnut server names the session's task in its own frame
  (`caller.taskId`), its link said `caller-proof-v1`, and it saw the asking process inside the
  session, which stands in for the copy's "it runs". This holds for a plain ask too. The gateway
  keeps the named task in the same in-memory hold as the caller proof
  (`relay-proof.ts` `holdLedAsk`, `led.hostNames`), and only the asker resolution of a led ask
  reads it (`approvals-led.ts` `ledAsker`): no header and no argument can name it. The record
  marks it (`requester.hostWord: true`); the
  task's title, when the companion's copy holds the task, is the companion's own. A session the
  copy places on another host, or under another task than the frame names, is never taken, and a
  consume is still compared with the ask's own asker (session, task and host).
- **A host's word speaks for its own session only, never for the task.** A host can name any task
  for a session nobody else knows, so wherever an asker and an ask are matched as "the same
  asker", and the asker or the ask carries `hostWord`, they match only as the same session on the
  same host under the same task (`src/core/approvals/same-asker.ts` `sameAsker`, the one function
  of every such place: a newer single-use ask replacing its task's older one, a withdrawal with no
  token, a consume, the fence's "this task already has", the count of a task's asks waiting, a
  kept step asked since). Those are the places that act on an ask: the match lets the caller
  replace it, withdraw it, spend it or learn its id. A session named by its host alone replaces
  and withdraws only its own ask, and no other session of the task, on that host or another,
  replaces or withdraws that one. From the fence such a session hears only that another single-use
  approval is pending: no id, no task and no end of an ask that is not its own. After the Mac is
  back, the answer of such an ask is told to the named session only, when the Mac's own record
  places it on that host under that task (`tell-asker.ts` `targetSession`): the task's other
  sessions never asked. While the Mac holds no record of that session yet, the telling is tried
  again on the few waits of a companion not reached, then given up.
  Neither side carrying the mark, the task speaks, as before.
- **A step's memory is the task's, for every asker.** What became of a step (the person denied it,
  or left it unanswered twice) is matched by the task alone, a host's word or not (`sameAsker`
  with `memory`, used only by the fence's `stepHistory`): the place only remembers and can only
  refuse the new ask, so the most a host gets by naming a task is that its own step is refused. A
  step he denied to one session of a task is refused for good to every session of that task, and
  never goes back to its host as "nothing taken" to be asked again on the Mac. A session named by
  its host alone reads that he denied the step, and the id of the denied ask only when it is its
  own session's.
  `tests/core/approvals/same-asker-ratchet.test.ts` lists every place in the approvals source that
  compares a task id, each with its reason; a new one is red until it calls the function, and a
  new place that matches by `memory` is red until it is listed as one that only remembers.
- **The card says it.** The web console's card (and the Mac app, which shows the console's pages)
  reads `requester.hostWord` and adds one quiet line under who asks: "Task name from <host> (not
  verified by Walnut)", on the corner card, its two-line form, a thread's card and the dialog's
  Task row (`web/src/components/approvals/approval-marks.tsx` `HostWordLine`; in a phone-sized window the short
  card, which has no buttons, leaves it to the dialog). An ask without the mark draws exactly as
  before. Not built yet: the phone app's card, and the Action needed card on a task row and the
  browser extension's panel, which show the ask without the line.
- **A task kept local on the Mac** is in the companion's copy and not on its host. On the host, a
  call that names such a task (a working directory under a folder named after it is enough) is
  refused as `task_kept_local` and waits for the Mac alone (`src/replica/kept-local-calls.ts`).
  With the experiment on in the host's copy of the settings, the four asker ops leave that check
  (`KEPT_LOCAL_EXEMPT_OPS`, each with its reason): the host's server answers their route's plain
  final `needs_leader`, which its process manager relays to a companion that leads the host, as
  for any other task. With the experiment off they are refused as before.
- **His no stays his no.** A refusal the Mac would not hold either (he denied this same step and
  did nothing since, it went unanswered, the same step is already pending, or his list is full
  and the step is one he denied) goes back to the host as a final 409. Answered "nothing taken", the host would keep a note of the step and the Mac
  would have the session ask him again.
- **Who answers.** A person on a paired device, by the same check the Mac's route makes. No
  session, agent or host reaches the answer route, and no op answers.
- **What goes back to the host** is the host view (`hostViewOf`): what its CLI reads. The task's
  title, the asker context and the summary stay on the companion, so a task kept local on the Mac
  never reaches its host by this way. The view is built from one table of every field of the ask,
  its asker and its answer (`HOST_VIEW_FIELDS` and its three siblings in `led-asks.ts`): a field
  is sent, or says why it stays, and a field with no row is left out. A read of one led ask and
  the list answer a host's caller with the host view too, on the companion as through the Mac.
  `tests/core/approvals/host-view.test.ts` reads the record's fields from the types and fails on a
  new one without a row. A single-use ask's detail is its envelope, which repeats the asker's own
  why; on the companion the context is only what the asker sent.
- **Its own ids, whoever leads.** A wait, consume or cancel of a led ask is answered by the
  companion also after the Mac took the host back, and the phone's read and answer of one stay on
  the companion (`ownAskIdOf`, `src/web/v1-forward/policy.ts`), with the experiment on or, for an
  ask its store still holds, off (`servesLedAsk`).

The companion rings the phone for a new ask it keeps when it holds an APNs key of its own
(`src/core/approvals/notify.ts`, boot policy `led-ask-ring` of the `lead-approvals` capability):
the same push as the Mac's, sent to its copy of the Mac's phone rows (the `push-targets` copy
kind, which the Mac sends only while the experiment is on in its own settings;
docs/reference/ios-push-notifications.md, "The companion rings while the Mac is away"). Without a
key nothing is sent and its log says why once. The companion rings only while it keeps a copy of
the Mac's settings (the "Settings and speech vocabulary" copy choice), where it reads that switch.
The Mac's quiet mode holds the push: the same copy carries the Mac's quiet holds, and the companion
judges by them (each ending by its `until` on the companion's clock), and by any hold it keeps
itself; either one holds the push. Since the companion sends no reminder after quiet, a held push
is not sent at all. Nothing rings on the Mac for an ask the companion keeps (its
mirror is announced to the screens only), so one ask rings once. When the Mac makes its own ask
from the same asking write (the companion's answer to the host was lost) and the companion's ask
has already reached it, its push takes the companion's ask id as its collapse id, so the phone shows
one banner, not two. When the Mac's ask rings before the companion's ask reaches it, the phone keeps
both banners: the companion's is withdrawn with no push, and its banner opens a withdrawn ask.
Either way the person also finds the ask in the list he opens, which carries
`macAway: true` while the Mac does not answer. The companion's ring does not ask whether he is at
hand: the fence does not ask for presence there; one single-use ask at a time and the retry rule
stay, with "he did something since" read as the last request a paired device made on the
companion. A refused ask is never held on the companion. The card's summary is the asker's own
`--why`, else its request line.

#### An ask of the Mac's, answered while the Mac is away

An ask made on the Mac a moment before it goes to sleep rings the phone, and the person opens it when
only the companion answers. With the experiment on he reads it there and his answer counts, whoever
asked: a command on the Mac itself, or a session on a host.

```
Mac: a new, answered or withdrawn ask ─► a round of the `open-asks` copy ─► companion: cache/replica/open-asks.json
phone: Approve ─► companion ─► its journal, `approval-answer` ─► the Mac, back, drains it ─► the Mac's store ─► the command goes on
```

- **The copy** (`src/core/replication/kinds/open-asks.ts`) holds the Mac's asks that wait now, as the
  person's screens read them, with no wait token's hash. Companion only, never a host; none of a
  test run's. It is used under the same rule as the phone rows: while the Mac's word is recent enough
  and the switch was on in it.
- **His answer** (`src/core/approvals/mac-asks-away.ts`) is a journal record: the first
  answer stands, and a later press reads "already approved". The route answers
  200, with `waitsForMac: true` unless the step was asked again there and goes on at once. The person check of the route comes first, as everywhere. An
  approval that needs the Passwords master password is refused there (401): only the Mac checks it.
- **The screens say that nothing ran yet.** While his yes waits for the Mac, the ask reads
  `waitsForMac: true` there and the web says "Approved. It runs when your Mac is back". The installed
  phone app writes "Approved on <device>" and no more, so the companion puts those words behind the
  phone's name in that view (`RUNS_WHEN_BACK`); the record for the Mac keeps the plain name. A press
  on the notification itself opens no screen, so it says nothing: that needs a new app.
- **He can still say no.** A yes that waits for the Mac has run nothing, and can wait for days, so a
  Deny after it counts (`takeYesBack`): both records stay in the journal, the yes is handed to the Mac
  marked `withdrawn` and lets nothing run, and the no is recorded. If the Mac had taken the yes just
  before, the no takes it back while no command used it (`changesYes`); used already, the letter of
  that drain tells him it had run. The new ask of the same step that got his yes loses it too, unless
  its command took it (409 `already_approved`). A no is never changed into a yes. No screen shows a
  Deny under an approved ask yet: only one that still shows the ask as waiting reaches this.
- **On the Mac** (`src/core/offline-merge/apply-approval-answer.ts`) it is recorded by the store's own
  rules: the digest he saw, first answer wins, an ask that ended meanwhile stays ended. `answer.at` is
  when the Mac recorded it, so every limit on using a yes (the store's, a browser step's, a script's
  own check of the record) counts from the moment something could use it. When he tapped is
  `answer.tappedAt`. A host's journal can never carry an answer.
- **A yes that lets nothing run is told him**, in the letter of that drain: the ask's time ran out,
  it was withdrawn, its task asked for something else in its place, it is not the request he saw (it
  then still waits for him), or he had denied it before. Not when the step was asked again as another ask, which has his answer or waits for
  it. The letter names the ask; the log and the drain's ledger do not.
- **Until the Mac took it**, the approvals list and that ask are still answered by the companion after
  the Mac is back (`HELD_FOR_MAC`, `src/web/v1-forward/policy.ts`): the Mac would show it waiting.
- **Nobody waits on it there.** A wait, consume or withdrawal of the Mac's id stays 503 on the
  companion. A command on a host asks the step again as an ask of the companion's (`supersedes`).
  When its claim is proven, by a proof the copy carries, that ask stands in the list in place of the
  Mac's, and he answers the step once, in either order: his answer to the Mac's ask is given to the
  new one, or the new one is made with the answer he gave before it existed. While
  the command has not waited on the new ask, the Mac hears the answer for its own ask too, since
  the command may never have heard of the new one. A yes both have is used once: the Mac withdraws
  its own, not used, once the command waits on the new ask, and the new one once the command waits
  on the Mac's. An answer is given to a new ask whenever he gave it while the Mac was away, once.
- **Not covered:** an ask the Mac could not copy before it went away (it lost its network first) is
  refused as before. A session on the Mac, or one whose turn ended, hears the answer once the Mac is back.
- **A tap that was already on its way to the Mac** when it stopped answering is kept on the companion
  too, when it holds the ask (`src/web/v1-forward/proxy.ts`), instead of a 504.

#### Once the Mac leads the host again: it relays

An ask's authority never moves. After the Mac took the host back, the host's `approval_wait`,
`approval_consume` and `approval_cancel` reach the Mac, and a person may answer in the Mac's
console. For an id of a led ask's shape the Mac reads nothing of its own store: each route runs
its own checks, then relays the call to the companion's door and hands back what the companion's
store answered (`src/web/routes/approvals-relay.ts`, `src/core/approvals/led-relay.ts`).

| Route on the Mac | The Mac's own check first | Relayed as |
|---|---|---|
| `GET /approvals/:id` | none | `get` (a host's caller gets the host view) |
| `POST …/wait` | none: the token is checked where its hash is kept | `wait`, held at most 12 s there |
| `POST …/consume` | who asks, and that the asking process was seen inside its session (the host's caller proof) | `consume`, with the asker the Mac judged |
| `POST …/cancel` | with no token: who asks | `cancel` |
| `POST …/answer` | a person, as for the Mac's own asks | `answer`, with the device's name |

- **The door** is `POST /bridge/approvals` on the companion (`src/web/routes/bridge-approvals.ts`):
  only the paired Mac's own machine credential passes, the check of every `/bridge/*` write, before
  the body is read. No session, agent, host or phone reaches it. On a box without the
  capability the door is not there (the answer of an unknown path). With the capability it is
  there whatever the experiment says: the store answers each id, 404 `not_found` for one it does
  not hold, which the Mac tells its asker as lost.
- **What the asker hears when no answer comes.** Nothing left the Mac, or the door refused before
  its store was touched: 503 `owner_unreachable` with `notRun: true`, which the CLI waits out (a
  404 would read as "the ask is gone", and it would withdraw). The call left and no answer came:
  503 `owner_unreachable` without `notRun`, since it may have run; a consume answered so is not
  sent again (exit 3, ask again, as for any lost consume). The same for a 2xx whose body cannot
  be read (it was cut on the way): the call ran or may have, so it is never told as "nothing was
  run". The companion's store has no such ask
  (it lost its data, or the ask aged out): 410 `ask_lost`, definite, with the id named.
- **What the person reads.** A click in the Mac's console that meets a companion that does not
  answer gets the same 503 `owner_unreachable`, in words for a person: the cloud companion keeps
  this approval and cannot be reached right now, nothing was decided, try again in a little while
  (or, when the click left and no answer came, that it may or may not have reached it and the card
  shows what the companion says once it is back). The card stays in his list. A session's or a
  host's command keeps the command's words.
- **Deadlines.** A relayed wait holds at most as long as the companion's own wait plus 4 s; every
  other op 8 s. A consume and a withdrawal are sent by a command that waits 10 s for one call
  and never sends a consume again, so the Mac's own checks, the read of the host's name and the
  relayed call take at most 8 s together: the relayed call gets what is left of it. A consume the
  command gave up on is never still on its way to be spent.
- **What goes back to a host** through the relay is the host view too, whatever the companion sent.
- **The asking host's name.** The companion wrote the name of the link that carried the ask (its
  bridge alias, the name the Mac minted that host's machine credential for, so the Mac's own host
  key). The Mac names a caller's host by the link its call came in over: the same key, unless one
  Walnut server is reached under two host names or the asker is on the Mac itself (`__local__` on
  the bridge). For those two the relay takes the ask's own host and sends that name when
  the Mac knows both as one machine; any other difference is sent as judged and refused there.
  The ask's own host comes from the Mac's mirror of the ask, with no call to the companion; only
  for an ask the Mac holds no mirror of yet it asks the companion first, with 2 s for that.

#### What the Mac knows of a led ask: a read-only mirror

The companion writes every change of a led ask into its journal for the Mac, kind
`approval-state` (`src/core/approvals/led-state.ts`): the ask's view (never a wait token's hash or
the run that used the answer), whether it ended, the lead it was made under, the hash of the write
that asked, and a count of the ask's changes that only grows. One record per change. The Mac's
drain applies it (`src/core/offline-merge/apply-approval-state.ts`) to a mirror in
`approvals/led-mirrors.json` (`src/core/approvals/led-mirrors.ts`).

The count (`stateRev`) is kept with the ask in the companion's store: the same locked write that
changes the ask sets it (the clock at the change, or one past the last count, whichever is
higher), and the journal record carries that write's state under that write's count. So it grows
across a restart of the companion and across a clock that was set back, and an older snapshot is
never written under a newer count. Every led ask is written again, each under its own stored
count (the Mac skips a count it has): when the companion starts, since a process that ended
between the store's write and the journal's append left that state out; and when the Mac names
the kind after a time it did not, since nothing was written meanwhile.

- **A mirror is never decided on the Mac.** Its view is written by one function, from a record
  of the companion's journal whose count is higher than the mirror's: the same record again (a
  drain that stopped halfway and repeats), or an older one, changes nothing, in whatever order
  they arrive. A click in the Mac's console is relayed (above); the Mac's clock ends no mirror. A
  record of this kind from a host's journal is refused.
- **Lost.** The one other mark: the companion's own store answered that it has no such ask. The
  view stays as the companion last said it; an ask still open is then shown as withdrawn, "Lost
  with the cloud companion's data", and counts no more. A later record of the ask clears the mark.
- **One list.** The console, the phone's `GET /api/v1/approvals` while the Mac answers it, and the
  Needs you line read the Mac's own asks and the mirrors together
  (`src/core/approvals/approval-lists.ts`). A caller on a host gets a mirror as the host view.
- **Never a push.** A mirror's change reaches the screens, not the push channel.
- **The fence and the caps count it** from the drain that brings it: one single-use ask on his
  devices at a time across both boxes, the retry rule, the list's cap and a task's own cap. As
  any ask open until he answers, an open mirror holds the next single-use ask back for five
  minutes from when it was made (`RING_MS`); the caps count it until it ends. A
  single-use ask of the same task made on the Mac while its led ask is still open is held behind
  it for that time (a mirror is not replaced by a newer ask, as the Mac's own older ask is):
  within those five minutes the session's new step goes on only once the person answers the old
  card or its asker withdraws it; past them it is asked beside the old card, which stays open on
  the companion.
- **A mirror the Mac cannot refresh holds none of the Mac's own asks back.** An open mirror is
  counted only while the Mac can still hear how it ends. It stops counting for the fence, the caps
  and the held sweep (`mirrorsOnHisDevices`, `src/core/approvals/led-mirror-effects.ts`) when
  it is past its own end (`expiresAt`: counted as expired, as the store counts its own), or when
  the companion does not answer now: the last relay to it got `owner_unreachable` and no relay or
  drain of its journal went through since. That knowledge is kept in memory; when it is older
  than a minute and an open mirror is about to be counted, the Mac asks the companion for that
  ask first, with 3 s for it. The mirror's view is not changed by any of this, the card stays in
  his lists and on the Needs you line, and the ask is as open as the companion says. It counts
  again from the next contact that goes through.
- **The asking session hears an answer nothing read, once.** While the companion still leads the
  asking host it hands the note to the host's Walnut server (`leader.deliver`,
  `src/core/leader/led-asks-tell.ts`), after the same 15 s grace a waiting command has to read
  the answer itself. Once it does not lead, the Mac tells the session when it takes a decided
  state that nobody read and nobody was told (`src/core/approvals/led-mirror-effects.ts`). The
  companion's store decides which: whoever tells first takes the ask's one telling there (the
  door's `tell` op for the Mac), the other sends nothing. The companion gives its telling back
  only when its note was not written for certain (it no longer leads the host, the host refused
  the lead's epoch, the host judges the session itself, or it has no such running session). A
  send whose fate it does not know (no answer in time, a link that broke under it) keeps the
  telling: the note may be in the session, the host cannot tell a second note from the first, and
  an answer told twice could have the step taken twice. The Mac tells only an answer that is
  less than 30 minutes old (the limit of its own asks at a restart), never one from weeks ago
  that reaches it late. The companion not reached: the Mac asks again after 1 and 5 minutes, and
  at its next start, inside that half hour.
- **The same asking write on both boxes.** The companion took a request, its answer was lost,
  and the asker's copy of that call reached the Mac, which made an ask of its own (the Mac holds
  no ask key of the companion's). Nobody holds the companion's wait token then. When the Mac
  holds an ask from the same asking write (the same hash), for the same session, task and
  request, it relays a withdrawal of the companion's ask, "Asked again on the Mac", which the
  companion's store accepts only with the hash of the write that asked that very ask. Such a
  mirror never stands in the way of its own step on the Mac.
- **The experiment off on the Mac, with no led ask open.** Its drain does not name
  `approval-state`, so the companion writes none and takes no new ask. The Mac's lists, fence,
  caps and routes are as before; the mirrors file is left as it is; a record already in the
  companion's journal stays there, not handed out. Turned on again, the Mac names the kind and the
  companion writes every led ask's state again in that same drain, so nothing is lost for good.
- **Turned off while a led ask is open.** The switch stops new asks only; see the next section.
- **The order of the two upgrades is kept by the server.** The companion's answer to a drain names
  the switched kinds its build writes (`writes`, `SWITCHED_KINDS_WRITTEN` in
  `src/core/companion-journal.ts`). The Mac names `approval-state` in a drain of the companion's
  journal only after the companion said so (`drainedV2Kinds`,
  `src/core/offline-merge/apply-v2.ts`). A companion from before the kind's writer existed says
  nothing, so a newer Mac never names the kind to it and it takes no ask it could not hand back.
  What the Mac was told is kept in memory: after a restart of the Mac its first drain names the
  kind from its second round on, once the first answer came (the same drain; the companion then
  writes every led ask again, which the Mac skips by count). A host's journal never carries the
  kind.
- **An older Mac.** A release from before this never names the kind, so the companion takes no
  ask for it. A Mac rolled back to such a release with a led ask open: the mirrors are in a file
  that release never reads, so it lists none as its own, answers none and tells no session; a
  host's call on the led ask is 404 there, and the ask waits on the phone until its asker
  withdraws it.

Row by row (who serves a wait and a consume, where the answer is spent, what a lost answer
ends in): `tests/core/approvals/led-handback-table.test.ts`.

#### The switch turned off while a led ask is open

The switch decides whether a NEW ask is taken. An ask the companion already took has one owner
for its whole life and nobody else can answer it, so turning the switch off never takes it from
its asker or from the person (2026-12-20: every reader of the switch answered "off" for such an
ask too, so its command's wait, consume and cancel were refused, the Mac stopped relaying and
listing it, the phone got 503, and the command waited until it ran out of time).

| Where | Off, nothing held | Off, an ask still held |
|---|---|---|
| The companion's gateway (`planLedAsk`, `ownsLedAskCall`) | `needsPrimary`, as before | a new ask: `needsPrimary`. A wait, consume or cancel of an id its store holds: served (`servesLedAsk`) |
| The companion's approvals routes (`approvalOwnerRule`) | 503 `leader_only` | that id: its store. The list: its store while an ask waits for the person (`listsLedAsks`). A new ask and every other id: 503 `leader_only` |
| The phone's read and answer of that id through the forward | carried to the Mac | answered on the companion |
| The Mac's door on the companion (`/bridge/approvals`) | there on a box with the capability; the store has no such ask (404 `not_found`, told as 410 `ask_lost`) | there; the store answers each id |
| The Mac's routes for a led ask's id | 404, as any unknown id | relayed, for an id it holds a mirror of (`holdsLedMirror`) |
| The Mac's lists, the Needs you line, the fence and the caps | its own asks alone | the mirrors too, while one is still open (`keepsLedMirrors`): the ask is on his devices |
| The Mac's drain of the companion's journal | does not name `approval-state` | names it while a mirror is still open, or while the companion's last drain answer said it holds an ask that is not over for its asker (`holds`), with `LED_ASKS_CLOSING` beside it: the companion writes how those asks end and takes no new one (`macTakesLedAsksBack`) |
| A host's own check of a kept-local task's asker ops | refused `task_kept_local` | a wait, consume or cancel of a led ask's id leaves the check (`namesLedAsk`); a new ask is refused as before |

- **Open** for the Mac means: not lost, pending as the companion last said, and not past its own
  end. Once the last one ended the Mac stops naming the kind and keeps no mirrors; an ended ask is
  still relayed by its id (a yes he gave is read and spent by its command) and its answer nothing
  read is still told to the asking session, once.
- **An ask the Mac has no mirror of yet** (it was taken while the Mac was away, and the switch
  was turned off before the Mac's first drain, or the Mac went away right after it was turned
  off and the companion kept taking asks): every drain answer of the companion names the switched
  kinds it still holds something open of (`holds`, `onDrainSaysHeld` in
  `src/core/companion-journal.ts`: for `approval-state`, a led ask that is still open, or whose
  yes its command has not taken yet while the store would still give it, `holdsUnfinishedLedAsk`;
  and any state of the kind that still waits in its journal, so the answer that carries an ask's
  last state never says "nothing held"). The Mac takes each round's records under the kinds
  that round named. The Mac names the kind from the next round of that same drain, the companion writes
  every led ask's state again, and the mirror is there. Kept in memory on the Mac, as what the
  companion writes: after a restart the first answer says it again.
- **The companion lost the ask** (its data is gone) while the Mac still mirrors it: the door is
  there, the store says it has no such ask, and its command hears 410 `ask_lost`, never "wait".
- **Off is still "before" where nothing was taken**: an id of a led ask's shape that the
  companion's store does not hold is answered by its gateway and its routes as with the switch
  off before this rule, and one the Mac holds no mirror of is unknown to it (404). A mirror of an
  ask that ended is kept as history (30 days): a call on that id is still relayed and answered
  with the ask's final state.
- **A host's kept-local check goes by the id's shape alone** (it holds no approvals): a session
  of a kept-local task that sends a wait, consume or cancel under a made-up led id reaches the
  companion with the switch off, where the store refuses an id it does not hold. The call carries
  only what that session wrote into it.
- **How the companion learns the switch.** It reads its copy of the Mac's settings, which only
  the Mac changes; the copy follows while the Mac is connected. A Mac that turns the switch off
  and goes away before the next copy round leaves the companion's copy on: it keeps taking asks
  for that Mac, which named the kind in its last drain, until the Mac is back.
- **Two builds.** An older companion does not know `LED_ASKS_CLOSING` and judges by its own copy
  of the switch alone, as before; with that copy off it serves no ask it holds until it is
  upgraded. Its copy still on while this Mac's switch is off and a mirror is open (the copy has
  not followed yet): the Mac names the kind, so that companion may take one more ask for it; that
  ask is mirrored and served like the others. An older companion's answer has no `holds`. An older Mac never names the kind with its switch off and answers a led ask's id 404,
  as before; the companion still serves the ask to the phone and to a host it leads.
- **A retry of the asking call after the switch was turned off** (its first answer was lost) is
  a new ask for the gateway and is not taken: its host keeps the step for the Mac, as for every
  ask not taken. The ask its first try made stays in the companion's store, listed and served
  as any ask it holds, until he answers it, it is withdrawn or it ends.
- **Every reader of the switch is listed**, with whether it decides a new ask or an ask that
  exists passes through it, in `tests/core/approvals/led-asks-switch-ratchet.test.ts`: a new
  reader is red there until it says which. The two stores with the switch off:
  `tests/core/approvals/led-asks-switch-off.test.ts`; a real companion server:
  `tests/e2e/led-asks-companion-e2e.test.ts`.

#### Asked on the Mac, and the Mac goes away mid-wait: asked again on the companion

The first case of the incident (2026-12-11): a session on a host ran `walnut approve`, the ask X
was made on the Mac, the command waited, and the Mac went away. Every `approval_wait` then ended
at the host's own server (`needs_leader`), nobody could answer X, and the wait ended "not
approved". The command now waits such an outage out (`src/lib/wait-through-restart.ts`). With led
asks on, the person can also answer on the phone, in the same run:

```
host: walnut approve ── approval_wait X ─► its Walnut server ─► companion (leads the host)
        ◄── needs_leader { why: ask_on_mac, ask_again: true } ── passed on as it is ◄──┘
      ── approval_request { the same step, supersedes: X, supersedes_proof } ─► companion: ask Y (apr-C1…)
      ── approval_wait Y / approval_consume Y ─► companion          phone: answers Y
                          (the first wait marks Y "its command waits on it")
Mac back: takes Y's state (its claim, its proof, that mark) ─► withdraws X, bound to Y
```

- **The companion says "ask again"** (`src/core/leader/led-asks-gateway.ts` `askAgainRefusal`) to
  an `approval_wait` on an id of the Mac's shape, and only where a new ask of that caller would be
  considered: it takes led asks, leads the asking host at the call's epoch, the Mac it stands in
  for takes the asks back, a session asks, and the host's link named `ask-again-v1` in its hello.
  The answer keeps the code `needs_leader`, so a command that does not know the word waits as
  before. A consume or a cancel of the Mac's ask, any caller without one of those conditions, and
  every call with the experiment off, get the answer they always got.
- **The host's Walnut server passes it on as it is** (`src/providers/follower-gateway-core.ts`
  `ASK_AGAIN_CAPABILITY`): every other `needs_leader` of the companion's still means "it took
  nothing". An older one never names the capability, so the companion never says the word to it.
- **The wait that was at the Mac goes to the companion the moment it leads**
  (`src/providers/wait-hand-core.ts`, 2026-12-13). The poll in flight when the Mac went used to stay
  in the host's relay book until the call's own time ran out (the command gives one call 90 s),
  and only the command's next poll reached the companion. Now the companion's claim of the lead
  says `takesWaits` when it would answer such a wait with "ask again" (`led-asks-gateway.ts`
  `answersWaitsOnMacAsks`: it takes led asks, the host's link named `ask-again-v1`, the Mac takes
  the asks back), and the host's process manager, as it grants that claim, takes each
  `approval_wait` still unanswered at the Mac out of its relay book and routes it afresh, the way
  the command's next poll would have gone (`daemon-standalone.ts` `handWaitsToBackup`). Only an op
  in the table `MOVES_WITH_THE_LEAD` moves, each with its reason. A wait is a poll its own command
  repeats; an ask the Mac keeps is never read or spent on the companion; and for an ask the
  companion keeps, the one thing a wait writes is the first read of an answer, under the reading
  run's own id, which a second read by that run gets again. A consume, a request, a cancel and
  every other call stay the Mac's relay until their own end: a call that may have run on one box
  is never run on another. The Mac's answer to a wait that moved, when it comes after all (it was
  slow, not away), finds no relay and is dropped as every late answer is, so the command hears one
  answer; if that answer was a yes the command never read, the step is asked again like any other
  and the Mac, back, settles the two asks as below; if it was a no, the step is asked again too,
  and a yes on the phone before the Mac's state reaches the companion runs it (as with any answer
  lost on the way; the hand widens that to a Mac that answers within what was left of the call).
  A claim that does not say the word (the experiment off, no `lead-approvals`, an older
  companion), a process manager that does not know it (an older one), a wait whose caller hung
  up, and a wait with under 8 s of its call left move nothing: the relay waits out its time as
  before. Guards: `tests/providers/wait-hand-core.test.ts` (the table and where the
  hand runs), `tests/integration/wait-hand-twins.test.ts` (a real process manager),
  `tests/core/backup-leader.test.ts` (the claim, and a wait read before the grant).
- **The command asks the same step again, once in a run** (`src/core/approvals/cli-ask-again.ts`
  `askAgainFor`): the same words, as one call however often its answer is lost, with
  `supersedes: X` and `supersedes_proof`, a hash made from X's wait token through the hash the
  Mac's store keeps of it (`cli-token.ts` `supersedesProofOf`). The proof is neither the token nor
  that stored hash, so a box that only carries it reads no answer with it. It is not a secret from
  the servers on the command's own path: every `approval_wait` carries the wait token in the clear
  through the host's Walnut server to the leader, and to the companion while it leads the host, so
  each of them could make the proof. That gives the companion nothing new: the proof only withdraws
  X, for the same asker and the same step, in favour of an ask the companion keeps, and a box that
  leads a host already has that host's asks answered in the Mac's place. The command then waits on
  Y alone, saves Y in place of X for a rerun, and spends Y as any led ask. Nothing took the new ask
  (the lead moved on, no server took the call, a refusal): it goes back to waiting on X at once.
- **Y is a led ask like any other**, with the claim on its record (`supersedes`) and the proof
  beside it, in no view. The companion acts on the claim only when it holds a copy of X that
  proves it ("An ask of the Mac's, answered while the Mac is away"); without one it never shows Y
  in X's place, and a read of X there is the refusal above.
- **A claim counts only when it is proven** (`src/core/approvals/supersedes.ts` `claimProblem`),
  whatever state either ask is in: Y's asker is X's own (`sameAsker`: the task, and for a session
  known only by its host's word that very session on that host), the step is the same (request
  line, context, kind of ask) and the proof is made from one of X's own wait tokens. Any other
  claim changes nothing and is logged.
- **One of the two stays open: the one the command waits on** (`settleOf`). Each store knows that
  only of its own ask. The companion's store marks Y at the first wait that carries Y's token
  (`askerWaitedAt`): the command took Y. Only then does the Mac withdraw X, which reads "Asked
  again by its own command while your Mac was away (Y)" and names Y. A Y its command never waited
  on (its answer was lost on the way, or the command withdrew it after a failed check) withdraws
  nothing: the command still waits on X, and X stays.
- **A Y nobody waits on is withdrawn once the Mac knows the command waits on X**: a wait with X's
  token reached the Mac, or the Mac answered the asking call itself (below). The Mac relays the
  withdrawal, and the companion's store decides it (`store.ts` `withdrawAskedAgain`): only an ask
  that names X, and only while no wait with Y's token was seen. That mark and the withdrawal are one
  locked write, so exactly one of them holds. Both orders at the Mac's return end the same: Y's
  state before the wait on X (X stays, then Y goes at that wait), or after it (Y goes when its
  state arrives). A command that holds Y's token and reads Y withdrawn this way (`earlierStands`)
  goes back to X in the same run, never "not approved".
- **The Mac came back as the command asked again.** The asking call then reaches the Mac, which
  holds X: it makes no second ask and answers 409 `ask_is_here`; the command waits on X, which
  answers again. For a proven claim the Mac notes the call's hash on X (`hereKeyHashes`), so a Y the
  companion made from that same call, its answer lost on the way, is withdrawn as its state arrives.
- **His answer to one of the two is his answer to the step.** He denied X on the Mac (in the
  moment it is back, or while the Mac is alive and split from the host): an open Y is withdrawn on
  the companion whoever waits on it ("Denied on your Mac as the same step (X)"), and the withdrawn
  Y says his no itself (`deniedElsewhere`, beside `earlierStands`). Every run that reads Y ends
  "denied" on that record and asks nothing again: the run that asked again, with no further read of
  X (the Mac may be out of the host's reach), and the same command run again later, which holds
  only Y's saved request and would read a Y that says only "X stands" as ended and ask the step
  anew. A later yes to Y cannot run the step. X can still be open for him to deny after the command
  took Y: that mark reaches the Mac with the companion's next state pass (about a minute), so X and
  Y are both open that long. He denied a Y nobody waits
  on: X is withdrawn the same way and its command ends "denied". He approved X while the command
  waits on Y: nobody approves Y in his place, so Y stays and X names it (`askedAgainAs` on X, in
  `GET /api/v1/approvals/X` and the list): he is asked the step once more, on Y. Never two spends.
- **The note a host keeps is never written for such a step.** The host's note of an ask nobody
  can take (`offline-host-core.ts` `holdAwayAsk`) is not written for an ask that names
  `supersedes`: that step has its ask on the Mac and its command still waits on it. So one step is
  never both waited on as the Mac's ask and told to be taken again
  (`tests/providers/ask-again-host.test.ts`, `tests/core/approvals/approve-ask-again.test.ts`).

Not built, and what happens instead:

- **Only the web console's dialog draws `askedAgainAs`.** Opened on an ask he approved while its
  command waits on the companion's ask (a Mac app notification, a link), the dialog reads that one
  ask (`GET /api/v1/approvals/X`) and says under "Approved": "Asked again while your Mac was away.
  Your approval did not apply to the new request.", then "Open the new request" while Y waits, or
  "The new request is no longer waiting." once it does not (`approval-marks.tsx`
  `AskedAgainLine`, `tests/e2e/browser/approval-marks.spec.ts`). The phone app does not show it yet.
- **A yes to a Y nobody waits on, with no copy of X on the companion.** Its answer was lost on the
  way and he approved it on the phone before the Mac was back: nobody holds Y's token, so nothing
  spends it, X stays open for the command that waits on it, and he is asked the step once more, on
  X. Never two spends. With a copy of X, X gets the same answer.
- **A wait on X at most 12 s after Y's state.** When Y's state reaches the Mac before the command's
  next wait on X does, X and Y are both open until that wait (the command sends one every 12 s).
- **The Mac and the companion naming one host differently.** For a session known only by its
  host's word the two asks match by the host's name too; names that differ leave X open beside Y
  until its command or its task ends it.
- **A wait with no session behind it** (a bare script) is not told to ask again: its new ask
  would not be taken.
- **The Mac's own reading of a note against the mirrors** (a step noted on a host and later asked
  on the companion by another run of the command) is not built: such a step can still be asked
  twice once the Mac is back.
- **The proof on real processes** is `tests/e2e/led-asks-mac-away-live-e2e.test.ts`: a real Mac
  server stopped mid-run, a real cloud companion that leads the dev box, a real process manager
  there, and the real `walnut approve`. It covers an ask made while the Mac is away, an ask made
  on the Mac that goes away mid-wait, one answered on the phone meanwhile, a denial, the hand-back and the experiment off; its header
  says how the experiment and the capability are turned on. Not covered there: a host that runs
  its own follower Walnut server (its server answers first, then relays), single-use asks, a Mac
  that is offline or shut down instead of stopped, a companion restart mid-ask.
- **Measured there, not promised:** an ask made on the Mac that goes away mid-wait is on the
  phone list the test reads about 12 s after the Mac goes. About 6 s of that is the takeover
  window of that test's world (60 s by default); the wait is handed in the same millisecond the
  companion leads and the step is asked again within 0.1 s; the rest is the test waiting for the
  companion's next presence tick (5 s) before it reads the list, so the time from the lead to
  the ask being listed was not measured apart. Before 2026-12-13 the wait
  in flight was held for the rest of its call's 90 s first, and the ask reached the phone 91 s
  after the Mac went. With the experiment off the command takes about 80 s to end "kept"; the
  companion's list can lack `macAway` for one presence tick (5 s) after it starts leading.

### Strict single-use steps

`approval_request` also accepts `single_use: true`, with the operation context in `detail` and a
wait of at most five minutes (the ask itself stays open until answered, above). It requires a task session, with the asking process seen inside
it. The server wraps the context in a JSON detail: `{version:"walnut-single-use-v1", sessionId,
taskId, host, nonce, context}` (and `why`, `context_summary` when given). Identity comes from the
caller, the nonce is 32 random bytes, and the approval digest covers the entire envelope and its
expiry. The person answers it with a tap like any other.

For these requests, `approval_wait` reads the answer without spending it (`used: false`). The
asker rebuilds the original operation context from the current state and checks the record: its
digest, the envelope's fields, that a person approved it (`decision: approve`, not marked
`unasked`), and its expiry. Then `approval_consume` calls `POST /api/v1/approvals/:id/consume`
with `{token, digest, detail}`, where `detail` is that rebuilt context, not the envelope. The
store checks the same task session and host, the context, that it was approved by a person and its
expiry under its file lock. Success returns `{approval, used:true}` and durably spends the nonce.
Every later consume is `409 approval_used`, including a retry within a second. A lost response is
not permission to run: ask again. Deny, timeout, an answer the switch gave instead of a person, and
mismatches never grant a use.

A script that checks the record itself before it runs a step (a Git gate's own verifier) reads how
fresh the person's yes is, never how long the record lives: a task's single-use ask carries
`untilBack: true` and an `expiresAt` up to 30 days after `createdAt`, so a check that the lifetime is
no longer than the asker's own timeout throws a real tap away (2026-11-30: a yes given 8 seconds
after the ask was refused for its 30-day lifetime). Check instead that `answer.at` comes after
`createdAt`, that `consumedAt` is within an hour of `answer.at` (`ANSWER_TAKE_MS`), and that the use
was just now.

#### Only to a person who is there, and held until he is back

A single-use ask rings every device the person is signed in on, so only one is out at a time and
only while he is there: he did something in Walnut in the last 10 minutes (typed in a chat, or a
window or the phone app reported attention, on any screen, the phone's Inbox tab too) or a phone
streams a session; after one ended unanswered, he must have done something since
(`src/core/approvals/single-use-fence.ts`). An ask that fails that, or finds 20 asks already
waiting, is refused with nothing sent (`user_away`, `presence_unknown`, `unanswered_retry`,
`biometric_pending`, `too_many_pending`), and since 2026-11-25 it is not dropped: Walnut holds it
(`src/core/approvals/held-asks.ts`, `held.json` beside the approvals) and the refusal says
"Walnut holds this ask (held-…)"; a newer `walnut approve` exits 4 on it, with no approval id
(`--json` prints `{"status":"held","held":"held-…"}`; an older one exits 3 and prints the same
words). Once a fresh ask of it would be let through (the sweep makes createApproval's own checks:
he is back, the other ask ended, the cap has room), the oldest held ask is released: its task's
session gets one notice (`ask_again`) to take the step again, and for 10 minutes the fence keeps
his devices for that ask, so it goes to him, one tap. One at a time; one held ask per step of a
task (the command and folder it runs, else its line: asking again finds it, a new commit's line
takes its place); at most 3 per task and 20 in all; a release whose ask is refused again waits
again, and after 3 releases it ends. A held ask lapses after 72 hours
(`WALNUT_APPROVAL_HOLD_HOURS`): it is void, its task is told (`lapsed`) to report that the step
waits for his approval, and the same step is not held again for another 72 hours (unless it was
released: he did come back). A task told nothing is a closed one, so an asker keeps its task open
while its ask is held. Never held, and dropped when held: a step the person denied, or one that
reached him twice and got no answer, within 72 hours and since he last approved that step; a
second ask of a step already on his devices.

This step guards scripts that call it. It does not prevent a process from deleting the call,
rewriting user-owned code or using credentials it already holds. Strong enforcement of a Git
push additionally needs credentials isolated from the agent and an executor that verifies and
pushes only the approved SHA to the approved remote and ref.

The asking session hears the answer (`src/core/approvals/tell-asker.ts`). A `walnut approve` still waiting reads the decision itself; when nothing of the asker read it within 15 seconds of an Approve, a Deny or the deadline (a session that asked with `approval_request` and ended its turn, a command stopped meanwhile), Walnut sends that session one Walnut note with the decision, which wakes it when idle. Every way of answering ends in the store's `announce()`, so the web notice, the Mac app, the phone and expiry all tell it; a withdrawal tells no one. `tests/core/approvals/tell-asker.test.ts` fails on a store path that ends an approval without announcing it.

The digest is the SHA-256 hex of these lines joined with `\n` (base64 of UTF-8 where marked):
`walnut-approval-v1`, `id=<id>`, `mode=<tap|biometric>`, `created=<iso>`, `expires=<iso>`,
`host=<b64>`, `task=<task id or empty>`, `what=<b64>`, `detail=<b64 or empty>`
(`src/core/approvals/digest.ts`). Every new approval is `mode=tap`; a record an older Walnut wrote
keeps the mode it was made with, so its digest still matches. A device's answer names the digest it
read from the record it showed; it never computes one.

`tests/core/approvals/no-device-keys-ratchet.test.ts` fails when a device key, a signature check or
an Approve that a signed-in device cannot press comes back anywhere in the server, the web console,
the Mac app or the iPhone app.
