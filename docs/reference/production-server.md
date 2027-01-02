# Production server: deploys and live verification

How a change reaches the server on :3456, how that deploy protects production, and how to verify a change on a throwaway server instead of production. The short rules are in the root `AGENTS.md` under "Production Server Safety".

_The root `AGENTS.md` keeps a one-line summary of each rule._

## Done means live on prod: how a deploy goes out

**Done means live on prod, and you saw it there.** A change is finished only when it is
committed, deployed to the live server on :3456, and you opened live prod yourself and
watched it work (the real UI for a UI change, a read-only check for the rest). After the
review, commit and deploy on your own; don't stop and wait to be asked. The shared tree
almost always holds other agents' uncommitted work, so deploy the commit, not the tree:
`bash scripts/deploy-committed.sh` builds the committed HEAD in a clean clone and serves
it as this checkout: the compiled walnut file for this Mac (plus the Linux files host servers
take, from the same build), run directly with no node. Once it serves, the dist of that build is
copied into this checkout's `dist/`, because the local `walnut` CLI runs the op registry
(descriptions, schemas, outcomes) from there (`scripts/publish-serve-root-dist.mjs`);
without the copy, sessions read op text from an older deploy. It skips the deploy (exit 0, no restart) when production
already serves that commit or a later one containing it from a clean build, because every restart
costs open windows seconds of timeouts; `WALNUT_DEVPROD_FORCE=1`
deploys anyway. A commit that changes nothing production runs since the code it runs (tests, docs,
the iOS app, CI) restarts nothing, and one that changes only the web app (`web/`) restarts nothing
either: the queue's runner builds it at once, outside the gap, and swaps it under the running server
(`scripts/deploy-web.sh`, `scripts/web-swap.mjs`, 2026-11-27: 22% of the deploys that restarted).
The swap copies the new build into the stage tree the server serves from, additively (an open window
keeps its old chunks) and index.html last; the server names the new bundle within 60 s and pushes
`web:bundle`, and each open window says a newer build is there and moves to it at the reader's press, or by itself once it was hidden ten minutes (`stale-assets.ts`, `self-move.ts`). Such a commit counts as live
while production serves that web app: its bundle and the mark the swap leaves (`.walnut-web-swap`, the
web id, `dq_config_line`, `dq_runtime_same`); a tree unpacked again or a rollback serves the file's own; one that cannot be swapped (no stage tree, a
bundle that does not match) restarts after the gap. The host servers' Linux files keep the web app
they were built with until the next full deploy. Which paths are which: `dq_change_kind`, ratchet
`tests/scripts/deploy-change-kind.test.ts`. Deploys are queued (`scripts/lib/deploy-queue.sh`, 2026-11-03: 31 restarts in a
day). While someone works at the machine production runs on (a key or the mouse in the last 10 minutes, the system's own idle time), what lands goes live together, at most one deploy an hour, swaps of the web app included (`WALNUT_DEPLOY_MAC_USE_GAP_SECS` 3600, `dq_use_read`; 2026-12-28: a restart about every 13 minutes, each with a build, made that Mac lag); away for 10 minutes, the batch goes at once. So "landed, not live yet" is normal for up to about an hour: report it as it is. A commit trailer skips that hour (`dq_urgent`), and what it lets through is decided from records, not from its words. `Deploy-Urgent: data: <why>` (the user's words or data are being lost) or `security: <why>` (what is private or secret can get out) waits only for the shortest gap (5 minutes since the last restart, whoever is there) and for a task move that runs, once an hour (`WALNUT_DEPLOY_URGENT_GAP_SECS` 3600, `last-urgent` in the queue's directory); the next one in that hour waits as `asked` does. `Deploy-Urgent: broken: <why>` does the same only while production does not answer, or in the 15 minutes after it crashed (`dq_down`); while it answers, the fix goes with the batch, so a card or list that shows the wrong thing never restarts it on its own. `Deploy-Urgent: asked <message id>`, the fix the user waits for in a chat right now, goes 20 minutes after the last restart, still waits for a pause in their typing, takes along everything that landed, and works once per message. Any other wording goes with the batch: each such deploy is a restart and a build under that person's hands. While anyone uses Walnut, from a phone too, production restarts at most once per 20 minutes (`WALNUT_DEPLOY_IN_USE_GAP_SECS` 1200), and also with nobody there, except the first deploy after they left: that one goes once they have been away 10 minutes, 5 since the last restart (`WALNUT_DEPLOY_AWAY_NEXT_GAP_SECS` 1200, `dq_left_before`; `WALNUT_DEPLOY_AWAY_GAP_SECS` 300, `WALNUT_DEPLOY_MIN_GAP_SECS` 600 the base; someone who comes back while it builds gets the whole gap, `dq_hold_in_use`; commits that land meanwhile go out together), and the next build starts up to 8 minutes before that, as late as the last five builds allow (`WALNUT_DEPLOY_PREBUILD_SECS`, `dq_prebuild_fit`), only its stop waiting for the gap to pass. A Mac whose load is over 4 per CPU with under 20% of its CPU idle (`WALNUT_DEPLOY_BUSY_IDLE`: one booted simulator alone reads as load) holds that start a minute at most (`WALNUT_DEPLOY_BUSY_GAP_SECS`), critical memory pressure until 12 minutes after the restart or two past the commit (`WALNUT_DEPLOY_MEM_GAP_SECS`), or for two minutes more after a longer wait, and five minutes after a wake (`WALNUT_DEPLOY_WAKE_SETTLE_SECS`: no build in a dark wake). Once the build is ready, everything it still waits for shares one cap of three minutes (`WALNUT_DEPLOY_STOP_MAX_SECS`, `dq_stop_clock`): a pause in the user's input (`dq_wait_quiet`, read once more right before the switch) and a dictation; then it restarts anyway. While he types or clicks, the pause may hold it longer, until 15 minutes after the last restart (`WALNUT_DEPLOY_QUIET_GAP_SECS`, `dq_quiet_left`). A dictation holds it past that until it ends, up to 30 minutes after the last restart (`WALNUT_DEPLOY_TAKE_GAP_SECS`, `dq_take_holds`; 15 from the wait's start when those are over): nobody can pause mid-sentence. One cut after that goes on: the recorder keeps the clip and sends it again. Before 2026-12-23 each of those waited within a bound of its own, one after another: a build ready at 00:54Z stopped production at 01:32Z. A task move waits outside the cap, for up to 30 minutes (`WALNUT_DEPLOY_MOVE_HOLD_SECS`), since one that takes 15 minutes would be cut by every restart; a freeze and a sleeping Mac are outside it too, and a trailer that counts at once (`broken:` with production down, the hour's first `data:` or `security:`) waits for no pause, dictation or busy Mac; a call
inside the gap waits and goes out with the newest commit of then, and it exits 0 only once
production serves a build containing its commit (it says which); a host's daemon is replaced
automatically at most once every 2 hours, `host_daemon_update <host>` to have it now (`docs/reference/session-daemon.md`). Never wait for the tree to be clean, and never stash, revert or commit
their files to get there. If a deploy guard refuses (type-check, smoke boot, cooldown), fix
what it names or report it as the blocker. Never end with "committed, not deployed, say
deploy". Scope the commit to your own changes only (never sweep up other agents'
uncommitted files), and run the usual pre-commit sensitive-content scan. Push still only
happens on request.

**Is the server up, and which build runs?** `GET /api/system/health` answers both (its `build`
field names the commit). The addresses scripts and agents guess (`/api/health`,
`/api/v1/health`, `/api/status`, `/api/version`, `/api/v1/version`, `/api/build-info`) answer
the same (on a cloud box they need a credential; only `/api/system/health` is public there), so a
wait loop that guesses one still sees the server come up (2026-11-19: a deploy's
loop polled the then missing `/api/v1/health` 30 times, and every 404 counted toward a log-spike
alarm). After a land, `walnut-cloud live <commit>` says whether production serves it.

**Does the person's window run it?** The same answer's `webWindows` counts the open windows on the
bundle served (`current`) and on another one (`older`); `webWindows.bundle` is the bundle SERVED.
`windows` lists each one: `bundle` (its own), `older` (not the one served), `client` (`browser` or
`mac-app`), `hidden`, and `behindMs`, how long ago it found a newer build (null for a page older than
the report), and `selfMoveOff` (below). Read it before telling the person a web fix is there: a window keeps the build it loaded.

**A hidden window moves itself to the build served** (`web/src/utils/self-move.ts`, 2026-12-28): after
ten minutes hidden without a break, with nothing unsent, spoken, recorded or open on it and no page
inside it (a plugin's, a Web view, an HTML file), and the server answering with another build right
then. A few minutes more, by chance, lie between hearing of a build and the move, so that windows hidden for
long do not all load at once from a server that just started. Time the machine slept counts for nothing: both
waits begin again as it wakes. He is back while the reload is under way: it is ended and the page stays. The page it loads counts its own ten minutes, so a window hidden all day follows each deploy that
far behind; a build whose reload brought the old one again is not tried twice. A window in view moves only
after an hour with no input in it while it had the keyboard the whole time; one without it stays. Two seconds after it is looked at again it checks that
the same session panels stand in the same order, and each chat's row, each Threads list's card, the one card of
its Card view and the row of Home's and the Org list stand where the reader last saw them, however many
moves ago. A panel whose session is no more, or a card that needs him no more, is said as not known. Anything else elsewhere or missing turns this off in that window and in that browser for that build,
with one error line that names it, and the next build, which the reader's own reload brings, tries again. To
turn it on by hand: remove `walnut.selfMove.off` from localStorage and sessionStorage. What every window of the
browser shares (columns, views) comes back as this window showed it (`web/src/utils/window-own.ts`).
**One switch for every window**: the file `self-move` in the server's home (`src/web/self-move-switch.ts`), a word
written by hand. Nothing in Walnut writes it and no browser can, so a prefs sync, a crash recovery or a window on an
older build cannot turn it. On the machine the server runs on:

```bash
echo off > ~/.open-walnut/self-move        # no window moves itself
echo on  > ~/.open-walnut/self-move        # windows move themselves
rm ~/.open-walnut/self-move                # nobody set it: SELF_MOVE_DEFAULT in web/src/utils/self-move.ts decides
curl -s <server>/api/config | jq .selfMove # what windows are told now: "on", "off" or "unset"
```

No restart: `GET /api/config` reads the file for each answer, and a window asks for that answer right before it
moves, so `off` stops every open window at once, with no reload. Any other word, a file that cannot be read, a server
older than the switch and a server that does not answer all count as off. Only `unset` leaves it to the default (off
since 2026-12-30). A companion or a host server passes on its leader's answer; while it answers for itself it says
`off`, whatever its own home holds, and git sync leaves the file out. A backup holds it: after restoring one, read the
current value back with the `curl` above, since an older `on` may have come with it. Two reloads are not under this switch, since both repair a page that no longer works:
the Mac app on WebKit loads the console again when it finds its server again (`desktop/main.swift` `loadWebUI`), and a
hidden page whose own files are gone from the server loads again (`initStaleAssetRecovery` in `stale-assets.ts`).
A WebKit window (Safari, the Mac app, every iPhone and iPad browser) does not move itself yet, whatever the switch says
(`movesItselfHere` in `self-move.ts`): on a heavy page the Org list came back a row's growth off there and a full-screen chat
narrow for a moment, and Chromium did neither. Its `selfMoveOff` is `true`.
`selfMoveOff` is what a window heard last, so it can be behind the switch until that window asks again; it is `true` also after
a failed check. While it is off a window keeps the notice and the reader's own reload.

**Which commit is live: `build.webCommit`, not `build.commit` alone.** `build.commit` is the
running server's own build. A deploy that changes only the web app swaps the bundle under that
server with no restart, so `build.commit` stays at the last restart while `build.webCommit` names
the web app served; every commit between the two changed only the web app, so the code the user
runs is `build.webCommit`'s (2026-12-18: `build.commit` c094a8867 read as "production lacks
357ae4a10e" while it served it). `walnut-cloud live <commit>` reads it this way; a reader of
`/api/config` or `/api/system/health` does too. The companion keeps builds by `build.commit`, which
is right for it: it is the build of the binary.

## Deploy commands, dry run and rehearsal

```bash
bash scripts/deploy-committed.sh  # Deploy the committed HEAD (clean clone) → restart 3456
bun run dev:prod        # Build the working tree as it is → restart 3456
bun run dev:ephemeral   # Ephemeral server (random port, temp data, auto-cleans)
bun run dev:ephemeral -- --file [<walnut file>]   # the same, running a compiled file

# Verify the deploy script itself WITHOUT deploying: runs every guard, then stops
# before build / server kill / launch. WALNUT_DEVPROD_PORT is honoured only here
# and in a rehearsal.
WALNUT_DEVPROD_DRY_RUN=1 WALNUT_DEVPROD_PORT=35999 TMPDIR=/tmp/dry bash scripts/dev-prod.sh

# Rehearse the WHOLE real deploy (build, smoke, kill and launch, LKG, rollback) away
# from production: its own port, data dir, daemon dir and launchd label, and a state
# dir it makes, <dir>/rehearsal-state (lock, stamps, stages, LKG, log, the CLI publish
# stand-in), with the build clone beside it in <dir>. It writes only into those dirs
# (and the daemon's <daemon dir>-streams), except that its servers, like every Walnut
# server, append their exit line to /tmp/open-walnut-exit.log, and on a Mac with
# Walnut.app it adds its server's command to the session host's approvals (the others
# kept) and runs it under the app, as the real deploy does (WALNUT_SESSION_HOST=0: not). Refuses :3456, :3457,
# a port served by anything it did not start, ~/.open-walnut, /tmp/open-walnut,
# ~/.cache/open-walnut, the production log and any WALNUT_DEVPROD_LKG_DIR.
# Clean up after: bootout com.open-walnut.dev-prod-rehearsal.<port>, then remove the dirs.
WALNUT_DEVPROD_REHEARSAL=1 WALNUT_DEVPROD_PORT=35871 WALNUT_DEVPROD_REHEARSAL_DIR=/tmp/rh \
  OPEN_WALNUT_HOME=/tmp/rh/home WALNUT_DAEMON_DIR=/tmp/rh/daemon bash scripts/deploy-committed.sh
```

## Live verification runs on an ephemeral server, never on :3456

Anything that creates tasks, sessions, notes or cron jobs to prove a change works (a real-CLI
turn, a Playwright click path, a `curl` or `walnut tools call` against the API) runs on
`bun run dev:ephemeral`. Reading :3456 is fine; writing to it for a test is not: every probe
task an agent made there stayed on the user's board (a 2026-09-23 audit found dozens).
`bun run dev:ephemeral -- --file <path>` runs a compiled walnut file instead of the source build
(`--file` alone builds this tree's file first, about a minute): the same launcher code, so the
same isolation below, and the file's runtime tree goes to `$TMPDIR/walnut-ephemeral-runtime`,
never into the real data home (`scripts/dev-ephemeral.sh`).

**A test run only reads there, unless its label says it means that Walnut** (2026-12-27: a voice rig on
a dev host sent 1,324 clips to the user's speech engine, and a practice `claude -p` made 49
`thread_create` calls, each from a script nobody meant to go there). On the user's own install every
write that carries `x-walnut-test-run: <label>` is refused, `409 test_run`, by HTTP
(`src/web/middleware/test-run.ts`) and on the page's socket (`src/web/ws/handler.ts`), so a new route
needs no guard of its own; a session host leaves such a call to the server instead of answering it itself
(`src/providers/offline-host-core.ts`). What a look at the page needs still passes: a read whose request is
a POST, a read-only op, and the page's layout, which goes to the run's own copy. `production:<label>` lets
a write through; the speech engine stays refused even
then. A `walnut` call from a Claude Code run inside a session, with that session taken out of its
environment, labels itself `practice-in-<session>` (`src/lib/practice-run.ts`). A script that sends
plain HTTP with no label cannot be told from any other program: give a test script the label.

**When a check must write on :3456, it runs as a test run** (`src/core/test-run.ts`; 2026-10-27:
an Org chart acceptance run made 9 tasks and 6 projects there, which showed on the user's board
and Org page, and its cleanup left 3 session records with no task). A request carrying
`x-walnut-test-run: production:<label>` makes test objects: every task it creates (and every subtask of
one, whoever files it later) is kept off the board, task lists, Org and its counts, search, the
Brief and the phone the way a plugin's own task is (`plugin_only` = `@test-run`, local, unpinned);
every project it creates carries `metadata.test_run` and is in no project list while only test
work lives in it. The test run's own requests still see them, unmarked, so a UI check finds what
it made. Who sends the header: the web app whenever a browser is under automation
(`navigator.webdriver`, so every Playwright run, MCP included, without asking) or was opened with
`?walnut-test-run=production:<label>` (for the tab; `=0` ends it), the `walnut` CLI with
`WALNUT_TEST_RUN=production:<label>` in its env, and `curl -H 'x-walnut-test-run: production:<label>'`. A plain `curl`
or `walnut` call without it is a real write. Main and the lead of a real project are never test
objects. Deleting a test task removes its session records too, and the primary's sweep
(`src/core/test-run-sweep.ts`, every 30 min) deletes test tasks idle for
`WALNUT_TEST_RUN_TTL_HOURS` (6) with their sessions, then their empty projects, with no tombstone.
Still delete what you made when you are done, and never touch the user's own objects from a test
run: the marker covers what you create, not what you edit. Its preference writes (the synced
layout in ui-prefs, favorites, project order, the mail Grouped switch, a push choice) are kept
apart (`src/core/test-run-prefs.ts`; a task panel hidden by a test in the synced prefs would
leave every fresh browser on an empty Home): only its own changes, in memory under its label, laid
over the user's live values in its reads, gone 30 minutes after its last write; an automated
browser's label names its browser context (`webdriver-<id>`), so a fresh browser opens on the
user's layout. `tests/core/test-run-prefs-gate.test.ts` lists every preference write route and
fails on one that does not go through it. What a plugin does outside Walnut (the person's Mac,
an outside account, its own timers) no copy holds, so a plugin op reads `walnut.testRun?.()`, the
request's label, carried through the companion's op relay too, and refuses such a change (a Rhythm
focus block started by a test browser would quiet the real Walnut and phone and turn on the Mac's
Do Not Disturb, so Rhythm refuses every write op in a test run); the same gate test fails on a plugin
that takes the person's quiet hold or runs Shortcuts, AppleScript or `open` without reading it.
Throwaway servers (ephemeral, the test
runner, a data home in a temp or task dir) ignore the header; `WALNUT_TEST_RUN_MARK=1` (and `WALNUT_TEST_RUN_GUARD=1` for the refusal) turns it on
there, as `tests/e2e/test-run-objects.test.ts` does.

**A test run does not use the person's speech engine** (`src/web/middleware/stt-test-run.ts`;
a voice test rig can send clips in bulk, and on a real install they would all go through the engine
that live speech depends on). On the user's own install every request of a test run under
`/api/stt`, `/api/v1/stt` and `/api/audio` that is not a read answers 409 `test_run`. A test keeps
its clips and reads them afterwards (`scripts/voice/real-page`, `--stt defer`), or runs against a
throwaway Walnut on a machine where the person's engine does not run (a dev host), started with
`WALNUT_STT_AUTO_SETUP=1` for an engine of its own. Not on the person's own Mac: a throwaway server
opted in there takes over the engine already loaded on the shared ports
(`src/core/stt/voice-here.ts`). `tests/web/middleware/stt-test-run.test.ts` fails on a speech router
mounted where the guard does not stand.

**A test run reaches what the user does and never writes as him** (`src/core/sessions/stand-in-client.ts`,
the one question both this and a browser under automation answer; 2026-12-25: a check's script asked 27
side-thread questions that went into their sessions as the user's own typing). On the user's own
install its words are an agent's, framed with the run's label, and its writes are not kept as his;
the reach forms and the words forms are in `src/web/routes/person-caller.ts`. One place where the two
meet: a task's record names a test run as an agent, so when it settles an open item or sets a task's
report it meets an agent's checks (it may be asked to say why, `src/web/routes/task-v1.ts`). A message recorded under
his name by mistake is put right with `POST /api/delivery/mark-test {ids, run}` (`{ids, undo: true}`
takes a wrong mark back), which adds a line to the delivery ledger and edits none (`src/core/sessions/delivery-ledger-mark.ts`).
A stand-in (a test run or a browser under automation) never answers, replies to or settles a letter,
and presses no button of a letter's item: each of those doors answers 403 `stand_in` and records
nothing, since a letter's answer is the user's own decision (`src/core/human-inbox/letter-ops.ts`
refuseStandIn, `item-execution.ts` refuseStandInItem). A script that is no stand-in, such as a
trigger's check reporting a renewed sign-in, still settles as an outside caller; a button that it or
a task's session presses is told to the letter's sender as that caller's, in the user's place, never
as the user's own choice. Reviewing a button's action (`prepare`) only saves a plan that expires, so
it is refused to nobody. Not covered: a letter's state marks (`/read`, `/pin`, `/archive`) read no
caller, so a stand-in's mark is kept like the user's own, and its archive reads as his close
(`letter-threads.ts`: an archive with no reason is his). The user's own turn replayed from a
replica's journal runs outside every request's scope (`stand-in-client.ts` outsideStandIn): a
stand-in's request open at that moment neither refuses it nor sends it on as its own. A message a
stand-in lines up for after the running turn, and a reply it writes on a task's thread that is held
the same way (`ThreadDelivery.standIn`), keeps which stand-in wrote it on its row, so it goes out
later as that stand-in's own source, never as a task's send, which would reopen a finished task
(`src/core/sessions/send-sent-by.ts` releasedRowSource). The same holds for a row someone edits
while it is held: a stand-in's edit makes the row its own, anyone else's edit takes that mark off.

**A browser under automation is never the user** (`src/core/sessions/automated-client.ts`;
text that automation types into a task's composer would otherwise be recorded as `sentBy: "person"`,
and the "the user is using this task" guard would then hold that task's completion). On the user's
own install, a request or
socket call from a window with `navigator.webdriver` (the web app adds `x-walnut-automated:
webdriver` to its `/api/` calls and `?automated=webdriver` to its socket) or with a `HeadlessChrome/`
user agent runs in the automated-client scope: every person source reads as an agent's, its text is
framed as Walnut's ("browser automation"), it answers no permission prompt, files no Thread and
marks no task as one the user is using. `?walnut-test-run=0` never turns this off. A person's
browsers and the Mac app's web view set neither mark. Throwaway servers let the automation stand
in for the person (their specs type as "the person"); `WALNUT_AUTOMATED_CLIENT_AGENT=1` turns the
rule on there (`tests/e2e/browser/automated-client-sender.spec.ts`), `=0` off anywhere.

**A proof video that types into Walnut's UI is recorded on clouddev's isolated Walnut**, never in
the Mac's live UI: `walnut-dev run --bg <name> bun run dev:ephemeral`, `walnut-dev logs <name>` for
its port, `walnut-dev expose <name> <port>` for a URL, and the recording drives that. The Mac gets
only the short read-only look after the land (no typing, no clicks that write).

The launcher prints `{pid, port, tmpDir, daemonDir, pausedCronJobs, removedPushTokens}`. The
server is isolated by construction, so nothing it does reaches the real Walnut:

- its own data copy and its own local daemon in `daemonDir` (its logs are there too); the copy is
  copy-on-write where the volume clones (APFS: notes and plugin data cost nothing until changed),
  else a real copy that leaves the largest folders a test does not need empty to stay under
  `WALNUT_EPHEMERAL_COPY_CAP_MB` (2048, `0` = all) and says which (`snapshot` in the printed
  JSON; `src/commands/ephemeral-snapshot-copy.ts`; 2026-11-04: a 6.15 GB full copy filled the
  Mac's disk). The server ends with the process it works for (`owner`: the first ancestor that
  is not a shell or script runner, the agent CLI as a rule; `WALNUT_EPHEMERAL_OWNER_PID`, `0` =
  none) as well as on its idle timer, and the reaper takes a snapshot whose server stopped
  heartbeating (`src/commands/ephemeral-owner.ts`);
- its own op executor and every local session it launches talk to it, never the :3456 default
  (`OPEN_WALNUT_API_URL`, see `src/lib/self-api-root.ts`);
- the copied cron jobs are paused (jobs created there still run) and Inbox Triage is off in the
  copied config (its bootstrap would re-enable its paused routine), the copied Board reminders
  never fire (ones set there do), the copied phone push tokens
  are removed, no plugin syncs tasks (installed ones included), and there is no cloud bridge
  push and no heartbeat;
- remote hosts stay off unless it is started with `WALNUT_EPHEMERAL_REMOTE_HOSTS=1`, and then
  each ssh host gets an isolated daemon of the test server's own, never the host's production
  daemon (which hands relayed work to whichever server it sees first)
  (`src/providers/remote-isolation.ts`): everything it writes there is under
  `/tmp/open-walnut-test-<key>` (else `~/.cache/open-walnut-test/<key>`): its daemon dir,
  streams, task dirs, installs (bun, host fixes, dtach run with HOME in its `home/`, bun's transpiler cache too) and terminal
  sockets. Both daemon twins say their dir and the test server's key in their hello; a test
  server refuses any other daemon, a real server refuses a test server's, and the daemon refuses
  to start in a production dir. The test server stops it and removes the root when it exits, and
  a daemon left with no server for 30 minutes ends itself the same way. Exceptions that stay in
  the real home on purpose: what a session's CLI writes (`~/.claude`) and the shared spawn
  journal and CLI owner records. Ratchet: `tests/providers/remote-write-paths-ratchet.test.ts`
  lists every remote-exec site in `src/` and why it stays in the root;
- search is keyword only and voice is not set up: no isolated server (an ephemeral child, the
  test runner, a data home in a temp dir or a task dir, a HOME that is not the account's own)
  loads the embedding model, about 2.2 GB per worker lane plus a full re-embed of the copied
  data, or downloads the Qwen3-ASR voice model (2.3 to 3.2 GB) into its HOME
  (`src/core/search/semantic-default.ts`). Nor does it start, adopt or call a speech process, load
  a speech model or record the microphone or system audio, even on a Mac that has the model
  (`src/core/stt/voice-here.ts`, ratchet `tests/core/stt-voice-here-ratchet.test.ts`). Opt in with
  `WALNUT_SEARCH_V2_SEMANTIC=1` and `WALNUT_STT_AUTO_SETUP=1`.

- it never writes to the person's real accounts, although it holds the copy's mail accounts,
  calendars, trackers and plugins with their live credentials: every outward door that reaches an
  account (mail read flags, moves, rules, invite answers, unsubscribes and sends; calendar writes;
  pushes; task sync; a plugin's write requests; an MCP tool the server does not mark
  `readOnlyHint`, which is how the Slack plugin posts; any `host_mcp_call`; the data repo; the
  companion) is closed for the life of the process and answers 503 (`isolated`) with a sentence
  saying this Walnut is an isolated test server
  (`closeAccountDoors` in `src/core/leader/switch/doors.ts`, decided at boot by
  `accountIsolationReason` in `src/core/remote-sync-isolation.ts`: a snapshot the launcher marked
  with `data-copy.json`, or an ephemeral server; a server on a home of its own, a Playwright
  fixture server, the Demo or `scripts/walnut-sandbox.sh`, keeps its doors open with
  `--_own-accounts`; the plugins installed in such a home sync there too, the Demo's included,
  while a shipped or bundled plugin stays off on every test server: `loadPlugin` in
  `src/core/integration-loader.ts`). A copy of the data dir made by hand on the same machine and served by a plain
  `walnut web` closes them too while the Walnut it was copied from runs here
  (`copyOfLiveHomeOnThisMachine` in `src/core/home-move.ts`: its `local/home.json` names another
  folder on this machine, by device and inode, that holds the same Walnut id and has a live server).
  It is judged on every boot and never kept as a mark, so a copy made to move opens once the old one
  stops. That check cannot see a copy of a Walnut on another machine or of one not running now, so
  serve a hand copy with `bun run dev:ephemeral`. The snapshot mark also keeps plugin jobs off, even with
  `WALNUT_PLUGIN_JOBS_IN_TEST=1`. Reading still works: mail
  syncs in, a message opens, a Slack channel reads. Ratchet:
  `tests/core/leader/switch/account-doors-isolation.test.ts` (2026-11-27: opening messages in an
  ephemeral server's Mail page marked them read in the person's real Gmail).

Plugins still load with the copied settings. A plugin's own `fetch` and `node:http(s)` writes to a
host off this machine are refused there (`src/core/plugins/copy-network-guard.ts`), but a child
process a plugin starts itself is not watched. A Claude Code session started there runs with
`--strict-mcp-config` (every `claude -p` Walnut starts there: sessions, subagents, model calls), so
it loads none of your MCP servers from `~/.claude` (only those Walnut hands it); its Bash still runs
your signed-in CLIs (`gh`, `aws` and the like), the hooks in your Claude Code settings still run, and
another engine (Codex and the rest) still reads its own MCP settings. So a test must still never
drive such a send.

**Testing a task sync plugin.** No plugin syncs tasks on a test server, so tasks made there stay
local, which is what almost every test wants. To test a sync plugin against its real service
(Microsoft To Do, or one the user installed), start the server with
`WALNUT_ALLOW_REMOTE_SYNC_IN_TEST=1 bun run dev:ephemeral` (it opens the task sync door only;
mail, calendar and every other account door stay closed). It then writes to the user's real
account, and the real Walnut pulls those items back onto the user's board. Change only tasks you
created there: the copied tasks are linked to real items, so editing, completing or deleting one
changes the real item. Before you finish, clean up: delete each item you created from the test
server while sync is still on (that removes it from the real service too), then check the real
board and delete any copy it already pulled in. Removing your own leftovers is the one write to
:3456 a test may make. Report what you removed.

## dev-prod.sh must stay portable

**dev-prod.sh must stay portable.** Issue #11: the server log was pinned to `/private/tmp`,
a macOS-only path, so a Linux deploy killed the live server and then failed to start its
replacement. Two rules it now encodes: prove every external prerequisite (a writable log)
BEFORE the first destructive step, and never assume a macOS-only tool (listener detection
probes `lsof` → `ss` → `fuser`, and refuses to run when none exists rather than failing
open and starting a second server against the same data dir; a BusyBox applet under one of
those names, or a BusyBox `ps`, does not count: they take none of the options used). Ratchets:
`tests/scripts/dev-prod-portability.test.ts` (the dry run executes the whole script, on
Linux too, in CI's quick tier) and `tests/scripts/cross-platform-ratchet.test.ts`.

## Deploys smoke-test before killing prod, and roll back on failure

**Deploys smoke-test before killing prod, and roll back on failure.** dev-prod.sh boots the
freshly built dist ONCE in full isolation (temp data dir + temp daemon dir + probe port) and
requires it to serve `/api/config` BEFORE touching the running server: a dist that hangs in
module init (2026-08-22/23 outages) now fails the deploy while prod keeps serving. After a
successful readiness check the dist is snapshotted as last-known-good; a post-kill readiness
failure re-launches that snapshot instead of leaving :3456 dark. Knobs:
`WALNUT_DEVPROD_SMOKE_SECS` (default 180), `WALNUT_DEVPROD_SKIP_SMOKE=1`,
`WALNUT_DEVPROD_LKG_DIR`. Ratchets: `tests/scripts/dev-prod-smoke-rollback.test.ts`.

A rollback, or a launcher put-back, first asks the older build whether it reads the data
(`scripts/lib/rollback-data-check.mjs`): a newer task schema, or session prompts kept in
`session_prompts` that a build before the prompt split (b7ef669d75) cannot read, refuses it. A
deploy of an older commit is not checked: once the strip has run (the `prompt-split-v1` marker in
`session_migrations`), never deploy a build from before the split; run
`walnut sessions-prompts unsplit` with the server stopped first.

## Deploys also load the installed plugins before the kill

**Deploys also load the installed plugins before the kill.** The smoke boot's data home is
empty, so it never loads an external plugin (2026-10-25: every one failed to bundle for almost
two hours after a deploy). Beside it, `<new file> __plugin-check` (`src/core/plugins/plugin-load-check.ts`)
loads each plugin in the server's `plugins/` dir that `:$PORT/api/plugin-runtime` reports
`active`, with a temp data home, and never activates it, so nothing syncs, sends or posts. One
that loads there and fails here aborts the deploy; one broken there too, no answer from the
running server, or a check that runs out of time only warns. Knobs:
`WALNUT_DEVPROD_SKIP_PLUGIN_CHECK=1`, `WALNUT_DEVPROD_PLUGIN_CHECK_SECS` (180),
`WALNUT_DEVPROD_PLUGIN_STRICT=1`. Ratchet: `tests/scripts/dev-prod-plugin-check.test.ts`.

**Plugins load from the stage's own copy, never the checkout.** An external plugin is bundled
at load time onto Walnut's source, and the npm packages it and that source import resolve from
the node_modules beside it. Each stage carries `plugin-source/` (the built `src/`, `packages/`,
`package.json` and a snapshot of the build's node_modules, copy-on-write on APFS) named by
`.walnut-plugin-source`, and the LKG carries its own copy. It used to link the checkout's
node_modules, so a plugin reload while another task reinstalled there failed (2026-11-17: an
external tracker plugin could not find chalk and a plugin store update rolled back). A rollback
stage, made while production is down, borrows the LKG's copy, and the LKG is kept while it runs.
Ratchet: `tests/scripts/dev-prod-lkg-stages.test.ts`.

## The task store's cached rows are frozen; one switch turns it off

The server's cache of the task rows is deep-frozen, and a whole-store write tells the tasks its
caller changed from the ones it did not by comparing each with the cached row it was copied from
(`src/core/task-cache-rows.ts`): about 30 ms of JS per write on the user's 8.9k tasks to judge them,
then a transaction under 10 ms, where encoding every task took 150 to 220 ms inside the write's
transaction. Code that changes a cached task or one of its nested values in place now throws a
TypeError at that line. Wherever it is caught (the write lock, a route's error handler, a timer's
catch that logs it), it is logged once as a line starting `frozen task store:`, with `where` it was
caught and `frame`, the line that did it. A write the lock caught still drops the cache, since some
cached parts are not frozen.

Each write also re-encodes 8 of the rows it judged unchanged, walking through the store (about
0.2 ms), and logs `task store: a row judged unchanged differs` with the task's id and the names of
the columns that differ (never their values) when one does not match the stored row; that row is
rewritten in the same write. The 10-minute `task store: rows judged unchanged that differed` line
counts them.

If either line shows in production, set `WALNUT_STORE_FREEZE=0` in the server's environment and
restart it: nothing is frozen, no row shadow is built at load, every whole-store write encodes and
compares every task (no judgement, no sample), the slim task list and the lists derived from it
(digest, picker, counts, summaries) read the table, and plugins get the tasks as they did before (no
copies) (`tests/core/task-store-freeze-off.test.ts`).
(`WALNUT_STORE_CACHE=0` turns the whole cache off, the freeze with it.)

**A server's first full load of the task store reads its rows on a worker thread.** `startServer`
arms it at its very start, so whoever asks for the tasks first (a boot step, a host replica's
first round, a route) waits for that one load, and every reader and writer that comes meanwhile
joins it; a writer waits before it takes the store's cross-process file lock. A writer already
inside that lock (it took it before the store's init was done) starts no worker load and loads in
place, as before; one that meets a load in flight there waits for it at most 5 s, then loads in
place (the warn `task store boot load: a write section waited its bound`). Only the start's first
load is armed: a cache made stale later reloads in place. The worker sends the rows 500 at a time
from one read transaction, with each query's row count at the end (an answer short of it is an
error, never a short store), and the loop decodes them in 8 ms slices (`BOOT_DECODE_SLICE_MS`, a
leader's start and a follower's), the first only after the loop's timers and I/O have run (the
callback that brought the rows is a turn's work already; one immediate from it would run before
them, two do not). Each slice gives the loop one turn, and on a start each turn waits behind the
start's own steps: 4 ms slices took 4 to 9.5 s of wall time on clouddev's host replica for under
330 ms of decoding. A commit that lands while the
rows are read makes it read again, three times at most; after the third, the warn
`task store boot load: a commit landed under every read` (with each read's time). A load that
applied nothing (that, a failed read, or one past its deadline) arms one more load off the
loop, which the readers waiting for it join (`task store boot load applied nothing; another load
off the loop is armed`); only when that one applies nothing too, or the two loads' 90 s of reads in
all are spent (each read's deadline is what is left, 30 s at most), does a reader load in place, on
the loop (`... applied nothing again, or its time is out; the next reader loads in place on the
loop`). A write section waits for a load once, at most 5 s, never for the one more. Measured on a host replica's start at the user's size
(8,853 tasks, 35 MB of text, a 43 MB file, cold): the longest hold of the loop went from 389 ms of
wall time (245 ms of loop CPU) to 18 ms (17 ms).
A follower (a host replica, the companion) listens without waiting for that load
(`task-manager.ts` `startTaskStoreLoad`, logged as `startup: task store ready before listen` with
`loading`) when it runs on the folders layout, as clouddev's host replica does (no `.unified.json`
under its data dir, 2026-12-14); on the tree layout its one-tree step needs every task's home, so it
waits for the load before listen as before: the store's init (its open,
migrations and repairs) is done before listen, and a request that reads tasks while the load runs
joins it and answers with the whole store once it is in (`tests/e2e/task-store-listen-before-load.test.ts`).
A host replica's start at that size, first log line to listening, median of 5 interleaved runs:
764 ms before the load moved to a worker, 1,030 ms with it on the worker and waited for, 404 ms
now (the load lands at about 878 ms). A host replica starts that load (its init, then the read) at
the step before the one-tree step, where the one-tree step's read of the tasks used to start it,
and goes on; the step before listen joins it (`server.ts`, `tests/e2e/task-store-load-starts-early.test.ts`).
Started first at the step before listen, the read waited behind the session daemon's start (3.9 to
8.7 s after the first log line on clouddev's host replica, 2026-12-14 to 15). The companion's load
still starts at the step before listen. A leader's start reads every task at the one-tree step and
waits for the load before listen, as before (`startup: task store prewarmed before listen`).
With `WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0` every start loads in place on the loop before listen.

**A reload after the boot load reads only the rows that changed** (`task-manager.ts`
`reloadsOffLoop` and `changeLogOn`, set by `enterTaskStoreServerMode`). The cache empties when
another connection commits (any process that opens the file through `task-db.ts` checkpoints its WAL
with TRUNCATE at the open, which moves `data_version` with no row changed; the on-stop hook writes a
task row), when a write section throws, or when one writes rows with SQL of its own and does not
patch the cache. Before the change log each such reload read every task on the loop: the Mac's
server log of 2026-12-15 has 13 stall lines naming `loadStore` (3,928 ms in all, the longest
879 ms), and 2 more inside probe timeouts (424 ms).

Triggers on `tasks` (`task-db.ts` `taskChangeLogStatements`) append each changed row's id to
`task_row_changes`, numbered without gaps by its rowid (no delete removes the newest entry, so no
number is given twice), and every insert drops the entry 20,000 before it (`TASK_CHANGE_LOG_CAP`),
so the log stays at about 1 MB whoever writes; nothing else prunes it. The triggers live in the file,
so every writer fires them (a CLI, a hook's raw UPDATE, an older build, the sqlite3 shell). Their
names carry their version (`task_row_changes_v1_insert`, `_update`, `_delete`, `_keep_newest`): an
open (`ensureTaskChangeLog`, at every open that is not a host replica's) makes this build's where they
are missing or the table is broken, drops a lower version's, and changes nothing when a higher
version's are in the file, so two builds on one file never rewrite each other's. A trigger is taken by
its name, never by its text, so a build reads only its own version's log: with a higher version's
triggers in the file it makes none of its own, and its server reads every row at each reload (through
the worker), as with the log off. The log's `id` takes NULL and the table has no other constraint, so on a
sound file a trigger cannot fail, and no write is ever retried without them.

If something outside Walnut breaks the table (drops it, puts a view, other columns, a unique index
or a CHECK in its place), every task write of every process, this build's and older ones', fails
with an error naming `task_row_changes` (or the constraint) and changes nothing, until a process of
this build opens the file (the open mends it, unless a higher version's triggers are in the file:
that build owns the table's shape) or the triggers are dropped by hand, with the server stopped. This
drops every version's, and is also what brings the log back after a rollback across a log version
(the open then warns `task change log of a newer build in the file`, and the server reads every row
at each reload):

```sh
sqlite3 ~/.open-walnut/tasks/tasks.sqlite \
  "SELECT 'DROP TRIGGER \"' || name || '\";' FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'task_row_changes_*'" \
  | sqlite3 ~/.open-walnut/tasks/tasks.sqlite
```

`WALNUT_TASK_CHANGE_LOG=0` is the
switch for both sides, in the process that has it: its open drops this build's triggers and every
lower version's and makes none (a warning says so), and its server's reloads read every row through
the worker. The log is off only while every process that opens the file has the setting: a process
without it (a CLI, a hook, another server) makes the triggers again at its next open. With the
setting in some processes only, the triggers come and go with their opens; each drop and each make
changes the schema, so a server reading the log reads every row at its next reload after either, and
reads every row in place at each reload while the triggers are gone: no write made without them is
missed, but those reloads cost what they did before the log. An older build has no such switch:
there, the commands above.

The cache remembers the number it is complete through; a reload (`planCatchUp`, `catchUp`) reads the
ids logged since, the table's ids from its id index (a REPLACE that deletes a row on another unique
key logs no delete), and only those rows by rowid (a run of them as a range), 16 a statement and
about 8 ms a turn of the loop, then applies them with the registry while no commit landed meanwhile
(else one more plan). More rows to read again than `CATCH_UP_IN_PLACE_ABOVE_ROWS` (2,000, a safe value
below the measured crossover of the two ways), and the reload reads every row in place on the loop as
before the log, so its reader waits about as long as it did then. The plan reads the log 512 entries
at a time and stops once they name more rows than the threshold; that load in place reads the rest in
the same read transaction as the rows, decodes the rows the log names and keeps the others with no
compare. As many entries as cached tasks (and over the threshold), most of the newest 512 of rows of
their own: the entries are not read one by one, and every row is decoded, as before the log; the
server's own writes of the same few rows again and again do not count as every row changed. More than 20,000 entries since the position, a gap in the numbers, an
entry with no id, a changed schema (an older build that rebuilt the table drops the triggers) or a
version's triggers not all there: every row in place too, each compared with the task kept for it.

A reload is bounded (`runReload`): the ways off the loop (a catch-up, or with the log off one read of
every row through the worker) get `RELOAD_BUDGET_MS` (2 s) from when the cache was found stale; when
a commit beats them (the catch-up twice, the worker's read once), their read fails or their time is
out, the same reload reads every row in place, the one load no commit can overtake. A write section
that finds the cache stale under its file lock waits for a reload at most 1.5 s
(`RELOAD_JOIN_IN_LOCK_MS`), then loads in place. Every server reload says in one line (`task store
reloaded`) its `path` (`change log`, `in place`, `worker`), `why`, `entries`, `rowsRead`,
`rowsChanged`, `tasks`, `waitMs` (the reader that started it), `longestTurnMs` and `loopMs` (the
loop's time in its own steps), and never a task's content; with `WALNUT_TASK_RELOAD_OFF_LOOP=0` there
is no such line. The position moves only with a load or a catch-up, so a catch-up reads the server's
own rows written since too (kept when still stored as cached): a cached row gone wrong is read again.

The log is a hint, checked: once after the first reload of a server's start, then an hour after the
last compare that finished (a timer, or a reload, whichever comes first), every row is checked against
the task kept for it (`compareEveryRow`). A worker reads every row and sends the loop only each row's
id and a 64-bit digest of its values (about 25 bytes a row, where the rows are 35 MB for 8,853
tasks); the loop compares those with the digests of the cached tasks' stored rows and reads only the
rows whose digests differ, to compare them value by value. The line `task store compared with every
row` gives `rows`, `compared`, `unknown` (cached tasks with no stored row to compare), `digestsDiffered`,
`rowsRead`, `differed`, `added`, `gone`, `sameOrder`, `bytesToLoop`, `longestTurnMs`, `loopMs` and `ms`
(a warning when any row differed, and the table's rows become the cache). A compare that finds the
cache stale at its start reads nothing and waits for the next reload. A compare that gives up (a
write landed under it, a write section of the server was open at its apply, its read failed) says why in `task store full compare gave up`, and the next
starts 5 minutes later, twice as long after each give-up in a row, at most an hour; when none has
finished for 3 hours a warning says so. A project's settings, a new project and a
folder's or launch's project no longer empty the cache: the registry is read again into it
(`registryWritten`). `WALNUT_TASK_RELOAD_OFF_LOOP=0` puts the reloads back on the loop
(`tests/core/task-store-reload-off-loop.test.ts`); every place that still empties the cache is listed
in `tests/core/task-store-cache-drops-ratchet.test.ts`.

**A leader's start does the open's whole-file work off the loop too** (`task-db.ts` `openOffLoop`,
set with the boot load by `task-manager.ts` `enterTaskStoreServerMode` at the top of `startServer`).
Only the start's first open defers it; a reopen in a running server (`closeDb` then `getDb`, a
wiped file) repairs at the open, as before. The row repairs (NULL timestamps, tags not in key:value
form) find their rows with one read of their ids on a worker in the init, at every start; with
nothing found no lock is taken and nothing more is read (the measured store below, cold: 0.9 to
1.2 s, against 1.4 to 1.7 s while the warm-up read ran at every start). Else a second read there pulls those rows'
records and the indexes the rewrite touches into the OS cache, and only those rows are rewritten,
each judged again by its repair's predicate, 25 to a transaction, each transaction under the write
lock (and the cross-process file lock) taken for it alone, with a turn of the loop between two, and
logged in one line with the batches, the total time and the longest hold. A failed scan or rewrite
is logged with what is left, which waits for the next start. The start's workers have 10 s each
(the truncation, the scan, the warm-up) and the seed's look 5 s; each has its fallback (the WAL left to a later checkpoint, the repairs left for the next start, a rewrite that reads its
pages on the loop, the seed's transaction on the loop). Those bounds assume the cross-process
file lock is free: each of the rewrite's batches can wait up to 10 s for it, as any writer can. The WAL's `wal_checkpoint(TRUNCATE)` runs on a
worker's connection just before the open when there is a WAL; when another connection still reads
the WAL the worker waits its 5 s and answers busy, which counts for this start (a warning with the
frames left; the periodic checkpoint and the next start move the rest). A failed worker, or one
past its deadline, counts the same way: the open runs no truncation of its own on the loop. On Apple silicon a WAL a
restart left (`src/lib/exit-leaving-wals.ts`) is not truncated at the open at all; the periodic
checkpoint takes it in its turn (`walLeftAtOpen`). The Inbox migration's plan reads through the
`tasks_project` index, the JSON migration asks for one row instead of a count, and the projects
seed first looks on a worker, before any lock and with a 5 s deadline, whether anything is missing
(nothing missing: no lock, no transaction; missing, or the look failed: the seed's transaction on
the loop, as before). The init runs once, whoever asks first: a writer waits for it before it
takes the lock, like a reader, so no section holds the lock while the init's steps take it. Before, on a leader's start at
that size, cold: the backfill held the loop 0.8 to 1.1 s and the open's truncation of a 1.3 MB WAL
28 to 341 ms; the rewrite of 1,551 rows owed (the count found on 2026-08-20) was one 295 ms
transaction (3.2 MB from storage); after, 63 transactions in 361 to 766 ms, the longest hold of
the lock 18 to 32 ms, and no SQLite call on the task store's file goes over the
loop budget before listen (`tests/core/task-store-leader-boot-budget.test.ts`, which judges every
call on that file, whatever its caller). A CLI command still does it all at its open; a hook process
opens the raw file (`src/hooks/shared.ts`) and repairs nothing; a host replica's copy is left as it
is. The same switch, `WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0`, puts them back at the open.
Set `WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0` in the server's environment and restart it to load on the
loop again (`tests/core/task-store-boot-load-off.test.ts`). A host server gets only the variables
the leader lists for it (`hostServerEnvOf`, `src/core/host-server/replica-run.ts`); this switch is
not among them.

**A server's first read of every Threads node reads its rows on a worker thread too**
(`src/core/org/threads-sync.ts`, the boot read). The Threads database's store keeps a loaded node in
memory only, so a start finds nothing kept, and the first pass over every node (the thread follow
pass and the like) loaded each node in place; the pass sends every node's file check at once, so
nothing it waits for between two nodes gave the loop a turn, and all the loads were one hold. On the
Mac on 2026-12-17: one stall of 250 to 701 ms at each of 12 starts (227 nodes, 13 M chars of JSON,
one node 3.7 MB of it, single statements of 23 to 198 ms). `startServer` arms the boot read once it
holds the instance lock and its check for another holder of the task database, where that runs,
found none (`src/core/org/threads-boot-arm.ts`), never before, and every place that lets go of the
lock (a refused start, a stop) takes the arm back. Neither the lock nor that check says the server
before this one has stopped writing Threads: a stopping server lets go of the lock before its last
Threads writes, and the check looks at another file, lets a handover's old server be, and passes
when it cannot look. What keeps a node read here from standing in for rows another process wrote
later is the store's own check, at every kind of start: it reads `PRAGMA data_version` on its own
connection when the read begins, before it puts a node in the cache, and at each use of a node the
read kept, for as long as the entry is the read's (until this server writes the node or loads it in
place). A read asks at most once until the loop's next immediate phase, so a pass over every node
asks once and a read may be an iteration behind another process; whatever stores something asks
anew: a write inside its transaction, an export, and a merge of a file changed outside. The start's
hold is a saving, not that guard: while the process a handover took over from still answers, no
read starts (each node used loads in place, as it always did), and the next use after it is gone
starts the read (`org threads: the server this one took over from still runs`). By the handover's
own steps that process ended its stop before the new server took the lock, so the hold mostly
waits for a process with nothing left to write; a plain restart has no hold. A hold of 30 s gives
the read up for this start, and its line says how long it held, the pid waited for, whether it
still answered, and the loads in place by then (`heldMs`, `peerPid`, `peerAnswers`,
`loadsInPlace`): a process that ended and was not reaped, or another one that took the pid, holds
that long too, and costs that start the old loads in place on the loop, never other data. Every transaction of the Threads
database begins IMMEDIATE (`threads-db.ts` `open`, as the task store's): it takes the write lock at
BEGIN, waiting up to the busy timeout (5 s), so no other connection can commit between what a write
reads and what it stores, a write's step runs once, and a write that read first is not refused at
once because another connection held the lock at that moment
(`tests/core/org/threads-db-immediate-transactions.test.ts`). A lock another process kept for the
whole wait is answered 503 with nothing stored (`org threads: a write waited for the database's
write lock until the wait ran out`); the wait itself shows in the blocking-call ledger, from 20 ms
on, as a `transaction` of `mutateNow threads-sync.ts` (the name a Threads write had there before
too) whose CPU time is far under its length, where a write slow by its own work has CPU time near
its length, and in `sqlite calls over the loop budget` from 25 ms on. Measured 2026-12-18 (Linux, bun
1.4.4, SQLite 3.53.4) with one other thread checkpointing with no pause, where the server's
checkpointer runs one checkpoint a file every 10 s at most: of 27,740 writes BEGIN took 0.010 ms
at the median and 7.0 ms at most, 4 of them 1 ms or more, and a whole write took no longer than
a deferred one (5.6 against 6.1 ms at the 99th in a hundred); with three such threads, 0.011 ms,
20.3 ms at most, 163 of 18,994 at 1 ms or more. The
number moves when any other connection committed, never for a commit of this server's own or the
checkpointer's PASSIVE checkpoint (`tests/lib/sqlite-data-version.test.ts`). Once it moved, the
read ends, every entry that is still the read's goes, whoever read it meanwhile, each node
loading in place at its next use, and every node's version mark moves so a reader that kept one
asks again (`org threads: another connection wrote the database after the read of every node off
the loop thread began`). Two limits of that check. It covers the entries a boot read made and no
other: an entry this server made by a load in place or a write of its own is never asked again, as
before the boot read, so a commit of another process to that node after it is not seen and this
server's next write of the same thread starts from the entry. And one commit of any other
connection, at any time in the server's life, lets go of every entry that is still the read's;
the next pass over every node then loads them in place in one hold, once (no connection in `src`
commits to this file but the loop's). The first read or write of a node
after the arm starts the read, and so does a file write-back while the database is the store or is
being made ready as one (a crash's changes going out at the start); with the experiment off, or the
database given up at its making ready, that write-back loads its node in place, as it always did,
and no read of every node starts. A worker reads every node's rows from one snapshot, 200 rows a message
(`threads-db.ts` `readEveryNodeOffThread`), and the loop decodes them a thread at a time in 8 ms
slices with the load's own decode (`loadNode`), each node put in the cache as a load in place leaves
it. A read, a write or a file write-back waits for its own node only, and a node somebody waits for
is decoded before the rest (the others biggest first), so that wait is the worker's read and the
node's own decode, however many nodes there are. A store larger than the cache's bound (16 M chars;
13.6 M on the Mac on 2026-12-17): a node with no room left is not kept, so nothing is pushed out of
the cache for it, and what is left out is the smallest nodes, each loading in place when first used
(`org threads: the store is larger than the cache of loaded nodes`). A node the bound pushes out
later is said at most once in ten minutes (`org threads: the cache of loaded nodes is full`): its
next use loads it in place, in one hold. A node whose rows or cache entry change in this server while the read runs (a
write, a file changed outside taken in, the sweep's delete) is never put in the cache from the
snapshot: it loads in place, as before. One thing a start does differently: a write that is a node's
first use after the start, with nothing having read the node, is made from the cache, as a write
after a read always was. It stores the threads it changes; a write that loads the node itself also
stores again every thread that reads otherwise than its rows hold it (an older shape the load
fixes), and that no longer happens at such a write. Both read back the same, field by field
(`tests/core/org/threads-boot-read.test.ts`, "a write that is a node's first use at a start"). A
failed read (a worker that does not start, a busy or
missing file, lost rows, no answer in 15 s), a reopened
database and a stopping server end it, and every node not yet in the cache loads in place; a
reopened database and a stop leave the worker to read on to its end, with its answer dropped. The
15 s sit between two waits: the worker waits 5 s on a busy file, so a busy file ends the read as
busy, and a session's call relayed through the gateway gives up at 20 s and may be sent again, so
a write never waits here past that (`tests/core/org/threads-boot-read.test.ts` holds both). A
worker ended at the bound
with its read open leaves no read mark on the WAL once its thread ends
(`tests/lib/sqlite-worker-ended-read-mark.test.ts`, bun 1.4.4 on Linux; the same probe on the Mac
on 2026-12-18 with bun 1.4.4 and the server's SQLite library: the mark was gone 23 ms after a
worker running JS was ended; a worker inside a statement is not cut short on either system, its
thread ends when the statement returns, 4,830 ms after it was ended in the probe, and the mark
was gone 7 ms later; the compiled server's own runtime was not measured). A failed
read says so once, with how long it waited
(`org threads: the read of every node off the loop thread failed; each node loads in place on the
loop`). A read, a write or a file write-back that waited a second or more for its node is said,
the first three of a read, with how long (`org threads: a read or write of a node waited for the
read of every node off the loop thread`). A read that ran to its end logs
`org threads: every node read off the loop thread` with its
nodes, the read's and the decode's time, the longest slice, and how many such waits there were and
the longest. Measured on a made-up database of
that size on clouddev at load 63 to 97 (`tests/core/org/threads-boot-read-budget.test.ts`, five
restarts each way, turn about, in two runs): the first pass's longest hold of the loop went from 545
to 621 ms of loop CPU to 10 to 30 ms; the whole read takes 0.44 to 0.66 s, and a read asked for as
the server starts waits 0.27 to 0.40 s for the biggest node and 0.20 to 0.34 s for a small one, of
which 0.19 to 0.33 s is the worker's read of every row. `tests/core/org/threads-boot-read.test.ts`
holds the waits and each change during the read, and `tests/core/org/threads-boot-read-fuzz.test.ts`
runs 200 seeded mixes of them (reads, writes, the sweep, files changed outside, cache entries let
go, passes and a stop, the worker's answer let go or failed at a drawn step), each beside the same
changes with every node loaded in place. Only the start's read is
moved: a node whose cache entry goes later (a closed thread in it passes its week, its file changed
outside, the sweep deleted from it, the cache is over its bound) loads in place again, the biggest
node in one hold. With `WALNUT_THREADS_BOOT_READ_OFF_LOOP=0` every node loads in place on the loop
(`tests/core/org/threads-boot-read-off.test.ts`). A real `startServer` on that database is held in
`tests/core/org/threads-boot-read-start.test.ts`: nothing arms or starts the boot read before the
start holds the instance lock and made its check for another holder, and from the start's first
line until every node was read no statement on the loop thread returns a thread's or a message's
body, whatever step asked; a second start beside a living process it took over from starts no read
until that process is gone, and a stop takes the arm back. What that guard does not see is written
at its top (a pass that first runs after its drive, a read in many small calls on a connection of
its own). `tests/core/org/threads-boot-arm.test.ts` holds, in the quick tier, where `startServer`
arms and that each release of the lock disarms, read from the source's syntax tree.

## What a deploy runs: the compiled file, and nothing else

**What a deploy runs: the compiled file, and nothing else.** After `bun run web:build` (the dist: the
CLI publish above needs it, and the file reuses its web assets, so the asset mirror sees one
build either way), `bun scripts/build-binary.mjs --deploy --reuse-web` (`--deploy`: the archive packed fast
and no size report; a release packs as small as it can) builds this machine's file and the
Linux ones (`linux-x64`, `linux-arm64`; a musl host's file is built when it asks, since 2026-12-11) in ONE run, so every file names the same
commit; a failed sibling only warns, a failed file for this machine aborts before the kill. The
files are staged as `<stage>/dist-bin/walnut-<target>`, where host servers pick the siblings up
(`path.dirname(process.execPath)`). `walnut __selftest` runs first (it also unpacks the runtime
tree into `<stage>/runtime/<build>`, on the temp volume, never the data home), then the smoke
boot runs `<file> web` with its own data, daemon and runtime dirs. Every run of the file (the
self-test, the smoke boot, the plugin check, the launchd job, a rollback) goes under Walnut.app's
session host on a Mac that has the app (`host_prefix_for`; the file approves each argv with
`__session-host-approve`), because macOS keys an unbundled program's Local Network choice on its
path and Mach-O UUID, and each stage path asked again (2026-11-04; 2026-11-12 from the land queue,
whose smoke boot and rollback still ran the file on its own); only the host's refusal (exit 125)
runs it directly, `tests/scripts/dev-prod-file-runs-under-host.test.ts` fails on a run that skips
the host, and every darwin file carries a fixed UUID and identifier, checked before the kill (`scripts/lib/macho-identity.mjs`,
`docs/reference/macos-session-identity.md`); the LKG holds `dist-bin/` and `runtime/`, and a rollback starts the last good build's
file, from a fresh stage cloned from the LKG (`open-walnut-stage.rollback.*`), never from
the LKG itself, and a snapshot never replaces an LKG a process still runs from: the next good
deploy replaces the LKG whole, and would delete a rollback server's file and tree (or those of
the daemon it respawned from its own path) from under it. A stage kept only for a daemon or a
session's child loses the Linux files (most of its size; only a serving server reads them), and a
build clone an interrupted `deploy-committed.sh` left in TMPDIR is removed once nothing runs from
it. With TMPDIR unset (over ssh) the deploy uses the per-user temp dir on macOS, `/tmp` elsewhere.
`WALNUT_RUNTIME_DIR` names the parent of the per-build trees, so a child of the server that runs
another build unpacks beside it, never over it (`src/binary/runtime-tree.ts`); sessions and
terminals never inherit it, and `dev:ephemeral --file` keeps the newest 3 trees (and any from the
last day) in `$TMPDIR/walnut-ephemeral-runtime` (`WALNUT_EPHEMERAL_KEEP_TREES`). A file runs
nested copies of a package from their own nested path in the tree, so a nested copy of another
version reads its own files (`scripts/binary-build-checks.mjs`).
The way back from a bad file is that rollback to the last good one; there is no other runtime
to deploy (`WALNUT_DEVPROD_RUNTIME` other than `file` is refused). An LKG an older deploy left as a
Node build is never started; a deploy with no file to roll back to says so before the kill. Knobs: `WALNUT_DEVPROD_FILE_TARGETS` (default `linux-x64 linux-arm64`, `""` for none),
`WALNUT_DEVPROD_SKIP_SELFTEST=1`, `WALNUT_BUN` (the build needs bun at least the
`packageManager` pin; an older one is refused before any step). `WALNUT_DEVPROD_REHEARSAL=1` runs
the whole deploy on a private port and data dir (block above); its
`WALNUT_DEVPROD_REHEARSAL_FAIL_LAUNCH=1` / `_FAIL_SMOKE=1` drive the rollback and the pre-kill abort.

## A deploy must not pull the floor out from under an open window

**A deploy must not pull the floor out from under an open window.** Every deploy re-hashes and
WIPES `dist/web/static/assets`, so a window that was open before it still runs the old entry
bundle and 404s the first time it reaches for a chunk it had not loaded yet. That fetch happens
inside a click (opening a `.go` file asks for its CodeMirror grammar), `vite:preloadError` fires,
and `stale-assets.ts` reloads the page ON TOP of the click. Seen in the Mac app on 2026-09-03: the
first click on a file path only reloaded the page, and the file opened on the second. The Mac app is the
only surface that hits this, because its window is the one that lives across every deploy. Two answers, in
`src/web/static-mirror.ts` + `web/src/utils/stale-assets.ts`: the durable asset mirror now keeps
ONE DIRECTORY PER BUILD (`<mirror>/gens/<entryHash>/`, newest served first, all of them mounted as
fallthrough static roots), so a replaced build's chunks stay fetchable; and a window whose bundle no
longer matches the server's is never loaded again for that alone, by the page or by either Mac app
shell (a reload loses the reader's place): the page shows "Walnut updated · Reload" and the reload is
the reader's press. Only a page that needs it is loaded again by the app: one whose own chunks are
gone from the server (the recovery above, never over unsaved text), one whose process ended, and one
that holds too much memory. One exception stands: the Mac app on WebKit loads the console's root again
in its open page when a server it owns restarts, without asking about unsaved text
(`desktop/main.swift` `loadWebUI`); the Mac app on Chromium leaves the page to connect again. A name no build ever had still 404s: the client's reload recovery needs that to stay
loud. **A build a connected window runs is not evicted** (`src/web/static-mirror-eviction.ts`
`planEviction`, 2026-12-24): the windows are `webWindowBundles()`, each socket's `?bundle=`, forgotten
when the socket closes or misses a 30 s ping. A window that is not connected (a lid closed, a phone in
the background) pins nothing: its build is kept like any build no window runs, for 72 hours after the
last pass that saw the window, within 80 builds and 1,280 MB (72 hours of 25 deploys a day at 16 MB
each). One exception: the whole mirror is capped at 2 GiB (`MAX_MIRROR_BYTES`); over it the builds no
window runs go first and a build in use last, logged at warn with its id. `refreshStaticMirror` (the
start, `scripts/web-swap.mjs`) only copies the build in; `evictStaticMirror` must be given the windows
and the time since the start, and the server runs it 5 minutes after its start, once its windows have
connected again (`RECONNECT_GRACE_MS`), then every 30 minutes. Two traps the mirror's shape encodes: eviction counts BUILDS (of those no window runs: keep the newest 80, floor 2, then
72h / 1,280MB, a file two builds share being one hard link counted once), never file mtimes, because `cpSync` stamps copy time and an mtime clock deletes a
build's chunks in the very refresh that makes them previous; and eviction NEVER consults the primary,
because the failure this mirror exists for (a deploy stage swept from under a live server) removes
FILES while the directory still lists, and a pruner diffing against that would delete almost
everything including the mirror's own `index.html`. Ratchets:
`tests/web/static-mirror-{retention,previous-build,eviction}.test.ts`,
`tests/web/stale-build-upgrade.test.ts`, `tests/e2e/browser/stale-build-no-flash.spec.ts`,
`tests/desktop/no-self-reload-for-new-build.test.ts`.
Note when testing: the Playwright fixture serves the SPA through Vite in DEV mode, so it has NO
hashed chunks: the hashed half can only be pinned against a real `startServer({dev:false})`.

## A restart closes page sockets with a reason, and can hand over

**Every restart closes the page sockets with code 1012** (service restart, `closeWss` in
`src/web/ws/handler.ts`), and a socket still open 200 ms later is cut. On 1012 the web client
(`web/src/api/ws.ts`) connects again at once and then every 250 ms for up to 20 s, after which its
plain backoff resumes. Before 2026-12-11 a restart cut them with no close frame (1006), and the
page's 1, 2, 4 s backoff kept its socket down a median 7.1 s for a port dark about 5 s. This part is
not behind the experiment below: it fixes today's restart (the page reconnects sooner; nothing new shows).

**Restart by handover** (experiment `restart_handover`, default off; `src/web/handover/`): the new
version starts beside the old one and no connection is refused. With the experiment on, a leader
serves through a port front (`front.ts`: a `node:net` listener feeding the `node:http` server, since
Bun's own `node:http` ignores SO_REUSEPORT on macOS) and opens a door (`door.ts`, a unix socket and a
token in `<home>/local/handover/`); its launcher ready mark then says
`handover=1`. A deploy that finds that mark and the experiment on in `/api/config` asks the launcher
for `mode=handover`, and the launcher starts the new version with `WALNUT_HANDOVER_FROM` while the
old one runs on. The new server boots to just before the instance lock (it writes nothing of the home
before that: `tests/e2e/restart-handover-e2e.test.ts`) and says hello. The port is exclusive (no other
socket, of any user, may bind it) except in a handover's window: at hello the old server swaps its
listener for one with SO_REUSEPORT before it says ok, the new one binds beside it with its gate closed
(connections wait there, a 503 after 30 s) and says go, and once the old one let go the new one swaps
its listener back to an exclusive one; a new server that goes without go closes the window too. A swap
is a close and a bind, about a millisecond (measured on macOS and Linux: 0.6 to 1.1 ms, at most 2.3 ms),
in which a connection still queued at the closed listener may be reset (`tests/web/handover/handover-port-window.test.ts`). A swap
that cannot bind the kind it wants (another socket took the port in the gap, or still shares it) keeps a
listener of the other kind and tries again for up to 10 s, then logs an error and keeps what it has;
the next swap heads to its own kind from there, and a hello the old server could not open the port for
is refused (the new server exits 76, the old one keeps serving). The old one writes its
launcher leaving mark at once, sends the stop notice to its hosts, closes its listener, closes every
keep-alive connection with no request in flight (a busy one after its last answer), turns away a
request that still arrives on a busy one (503, `x-walnut-handover: 1`, which the web client asks
again once at once), closes the page sockets with 4003 (the client reconnects at once and waits at
the gate), runs the restart's stop, and says `released` only when no step of that stop still runs;
the new one waits for the old process to exit (at most 3 s after `released`; with no `released`,
until it ended), then takes the lock and the owners and opens the gate. Work of the stop it does not
wait for (a module's last write, the port hold's release) runs through `shutdownWork`, which that
check counts like a step (`released` waits up to 1 s for it, and for every write with an op id still
running to record its answer, so a resend of it to the new server answers that instead of running
again; one still running then means no `released`); the instance lock's release is a step
(`tests/web/shutdown-steps-ratchet.test.ts`). A new server that dies before go changes nothing;
one that dies after go but before the old one let go leaves the old one serving (the launcher keeps
it as current) and is refused for a day like any version that dies in its trial, unless it exited
with `HANDOVER_FAILED_EXIT` (76: its takeover failed, before it touched the home); one that dies after
is a put-back as before. Through the real launcher and `walnut web`, with the in-process process
manager: `tests/e2e/restart-handover-launcher-e2e.test.ts` samples every
10 ms that the two never hold a store of the home open at once and that the new one takes the lock
only once the old one ended. An old server that cannot co-bind gets a
new one that binds once it let go; one with no door makes the new one fail at once, and the deploy
stops and starts as before. `WALNUT_DEVPROD_HANDOVER=0` never asks for a handover.

Which listener takes a new connection while both are bound (measured 2026-12-11, Bun 1.4.4): on macOS
the newest one on `127.0.0.1`, so new connections wait at the new server's gate; the OLDEST one on
a wildcard bind (the default, all interfaces), so the old server keeps serving them until it closes
its listener; Linux spreads them over both. A connection still queued on the old listener at its close
is reset by the kernel (Linux without `tcp_migrate_req`, and macOS on a wildcard bind): 1 to 4 in about
20,000 connections at about 7,000 a second. The web client asks a call once more at once when its
connection was reset or refused and the server takes it twice as once: a read, or a write with its op
id, which the server answers with its first answer, only with the experiment on (`web/src/api/client.ts` fetchOnce,
`tests/web/api-client-reset-resend.test.ts`). The e2e above counts them.

How long a page is disconnected across a deploy's restart (measured 2026-12-12 on a Linux dev host,
Chromium, the real launcher and a production `walnut web`, five restarts each,
`scripts/restart-measure/`, run by hand on a Linux dev host, never on the Mac's own Walnut:
`RESTART_MEASURE_HANDOVER=1 PW_VIDEO=1 ./node_modules/.bin/playwright test -c scripts/restart-measure/playwright.config.ts --project=chromium`
after `bun run build && (cd web && bun x vite build)`; `RESTART_MEASURE_HANDOVER=0` for today's restart; by
handover it fails on any failed page request or a restart that kept the page down over 6 s): with the experiment off (stop, then start) the
page's socket was down 8.0 s median, 9.0 s worst, a plain fetch every 100 ms failed for 3.3 to 4.2 s,
and 10 of the page's own requests failed (503s, resets and refusals). By handover: the socket down 2.5 s
median, 3.3 s worst (its one 4003 close and reconnect), no failed fetch in 552 and no failed request.

Left while the experiment is off: in the window (from hello to the new server's swap, a few seconds
a deploy) another user of the Mac may bind the port beside it on the all-interfaces bind: as XNU's
`in_pcbbind` reads, a second user may share a wildcard port that has SO_REUSEPORT (not measured: it
needs a second account; Linux never lets another user share one). The iOS app does not ask a reset
call again, and each swap leaves about a millisecond with no listener (a connection then is refused or
reset). A write with an op id still running 1 s after the old server's stop (`SETTLE_WORK_MS`,
`src/web/handover/server-glue.ts` finishHandover) keeps it from saying `released`, and the old server
then exits, which cuts that write where it is: it may have written part of its change, all of it or
none. On its way out (an exit listener, so on every exit path, `src/core/offline-merge/ledger.ts`
markOpsCutOnExit) the old server records each such op id as `cut`, and the new server serves only
after that exit, so the client's resend of it (`web/src/api/client.ts`), a replica's journaled copy and
a placed plugin's resend are all refused with `409 op_cut_by_restart` (the drain letters it), never run
a second time; the user checks what it changed and sends a new action if something is missing
(`tests/e2e/op-id-cut-by-restart-e2e.test.ts`); `op_result` reads such a call as `cut`. A mark
the ledger file could not take is kept only in memory and lost with the exit: the exit trace says so.
Not covered: a process killed outright runs no exit listener: the launcher's kill after 60 s, and a
plain restart by the deploy, which sends SIGKILL 8 s after its SIGTERM (`STOP_GRACE_SECS` in
`scripts/dev-prod.sh`) while the stop's own bail is 7 s (`SHUTDOWN_BAIL_MS`, `src/commands/web.ts`),
so the mark rests on the bail's exit landing in the second before that kill: a stop whose loop is
held past it is killed with no mark. Nor a leader switch's stop: the mark lands in the
old machine's ledger after the switch's last copy of the home, so the new leader does not hold it and
a resend there runs the write again. `POST /api/pastes` is answered before
the op-id check (`src/web/server.ts`): a resend of it stores the same paste twice, harmless.

## Launch dev:prod from a non-niced shell

**⚠️ Launch dev:prod from a non-niced shell.** A server started from a niced parent (e.g. a
background agent session) inherits the positive nice and gets scheduler-starved under machine
load: HTTP latency spikes that look like app bugs. The server logs an error at startup and
exposes `processNice` in `GET /api/config` when this happens; fix = restart from a normal shell.

## The deploy runs the server at app priority, the agents stay below it

**The deploy runs the server at app priority, the agents stay below it.** dev-prod.sh loads the
server as a launchd job from a plist with `ProcessType` Interactive (base priority 31), because a
bare `launchctl submit` job is launchd's Standard type, which macOS schedules in the utility band
(priority 20) together with every agent build and test on the Mac. The same plist sets
`WALNUT_DAEMON_QOS_CLAMP=1`, and only then does the server start its background children under
`taskpolicy -c utility` (`src/lib/background-qos.ts`): the local daemon and so every agent
session, the embedding model workers, the git backups and the history compaction keep the band
they had, and so do the model adapter's `claude -p` turns for helpers nobody waits on (titles,
summaries, placement: `purpose: 'background'` on the call). Those turns hold at most two of the
adapter's three `claude` slots, and a turn a person waits on goes ahead of every queued one,
except that one queued 10 s or longer may take a freed slot while no other background turn runs
(never with a single slot: `withSlot` in `src/model/providers/adapter-claude-cli.ts`): with one queue for both, a turn
queued behind three utility-band ones takes about twice as long on a loaded machine. Every `claude -p`
Walnut starts outside a session is the local daemon's child (capability `oneshot-v1`,
`src/providers/oneshot-core.ts` + `oneshot-client.ts`): micro-Claude and its
warm pool (AI search, the direct route of `ai.run`), inline subagents, and those adapter turns.
So with the clamp on they all run in the daemon's band, the turns a person waits on included (a
clamped daemon cannot start a child above it); the slot gate above still lets those go first, and
a daemon older than `oneshot-v1` runs them in the server as before. Still in the server's band:
one-shot setup at boot. The server reads
the request once at startup and removes it from `process.env`, so the in-app terminal and every
other child built from that env never carry it. A server started any other way (a terminal, the Mac app, the submit fallback) clamps
nothing, so its children inherit its band. `WALNUT_DEVPROD_PROCESS_TYPE=Standard` restores the
plain submit. The job lives in one launchd domain (gui/<uid> from a GUI login, user/<uid> over
ssh), and every look at it goes through `launchctl print <domain>/<label>`. A removal boots the
label out of both per-user domains and waits (bounded) until launchd lets go; when it will not,
the deploy starts the new server with nohup instead of failing. Check with
`ps -o pri= -p <pid>` (31 server, 20 daemon; the compiled file's daemon is the same file run as
`walnut-<target> __daemon --start`).

## After a wake, background jobs take turns behind the app

On the Mac every timer whose deadline passed in a sleep fires at the wake. A server holds those jobs
in a wake window (`src/core/background-turns.ts`): nothing starts for 20 s, then one at a time, each
after the app's requests paused for a second (10 s at most); three minutes after the latest wake the
rest start 2 s apart. Each window ends with one log line, `after a wake: background jobs took their
turns`, naming every job's wait and run time. `WALNUT_WAKE_TURNS=0` in the server's env turns the
windows off (every due job starts at the wake, as before); each wake then logs `after a wake:
background turns are off, every due job starts at once`. A vitest server keeps them off unless it
passes `wakeTurns: true` (`tests/e2e/wake-turns-server.test.ts`).

The quiet counts from the latest wake. On battery the Mac dark-wakes for a few seconds about every
minute; across a chain of those nothing held starts, until a wake lasts 20 s (in practice the lid
opening). Outside a window (no wake, or `WALNUT_WAKE_TURNS=0`) every job starts as it always did.
What reaches the user later after a long sleep, counted from the wake that lasts:

| What | Later by |
|---|---|
| a dead session's status (health monitor) | at least 20 s |
| the git commit and sync | 20 to 40 s |
| tasks whose `wait_until` passed in the sleep | 25 to 50 s |
| PR and CI news (change watch, PR watch) | the reads spread over about 2 min, plus its turn |
| a host's history views (reconnect pass) | one host at a time, up to about 3 min |
| mail, cron routines, host redials | unchanged (they do not take turns) |

The `wait_until` clock runs only on the Mac (`src/core/boot-policy.ts`, row `wait-until`: the
companion and the host replicas never start it), so a deadline that passes while the Mac sleeps was
always woken at the wake; with the turns it is woken 25 to 50 s after it.

## NEVER wrap bun run dev:prod in a bare launchctl submit

**⚠️ NEVER wrap `bun run dev:prod` in a bare `launchctl submit`.** `launchctl submit` jobs are
KeepAlive: the script exits, launchd re-runs it, forever. dev-prod.sh is a one-shot deploy, so
this becomes a kill-server-every-10s loop (2026-07-25 incident: 7 back-to-back restarts, one of
which killed a healthy mid-compaction CLI session). If you must deploy from a niced shell, use a
one-shot wrapper with a done-marker (`[ -f /tmp/<marker> ] && exit 0; …; touch /tmp/<marker>`)
so re-runs are no-ops. dev-prod.sh also has its own storm breaker now: a <120s cooldown after a
successful deploy (exit 0 no-op) and a refusal to kill a listener younger than 120s
(`WALNUT_DEVPROD_FORCE=1` overrides both for intentional rapid redeploys).

## Isolated sandbox for onboarding, provider testing and demos

`scripts/walnut-sandbox.sh` spins up a fully isolated Walnut on **:3457** (`env -i` + throwaway
HOME + isolated data/daemon dir) to test any credential or record onboarding: **never touches
prod 3456** (the script refuses to act on 3456). Docker-free (Docker may be locked down in some managed environments).

```bash
scripts/walnut-sandbox.sh clean                  # no creds → first-run onboarding banner
scripts/walnut-sandbox.sh token   [region]       # use host AWS_BEARER_TOKEN_BEDROCK
scripts/walnut-sandbox.sh keys    [region]       # use host AWS access keys
scripts/walnut-sandbox.sh profile <name> [region]# use a ~/.aws profile (incl. credential_process)
scripts/walnut-sandbox.sh test  '{...}'          # POST /api/config/test-connection (real round-trip)
scripts/walnut-sandbox.sh chat  "msg"            # one message to the Personal AI → prints its reply
scripts/walnut-sandbox.sh record out.mp4         # record the onboarding chain (needs a bearer token)
scripts/walnut-sandbox.sh status | stop          # health | stop+wipe
```

- **HOME differs by mode (subtle):** `clean`/`token`/`keys` use a **fake HOME** (hides `~/.aws`,
  `~/.claude`); `profile` uses the **real HOME** + the user's own PATH so a `credential_process`
  helper can resolve. Token would otherwise win over a profile, so token isn't injected in profile mode.
- `chat`/`record` use `scripts/walnut-sandbox-chat.mjs` / `onboarding-chain.mjs` (WS RPC + CDP recorder).
- **Rebuild gotcha:** the sandbox runs `dist/cli.js`; `web:build`/`build` DO recompile the server
  via `tsup`, but if you edit server code and forget to rebuild, the sandbox runs STALE server logic.
  A `400 invalid beta flag` on `chat` while `test` passes is the classic symptom of a stale `dist`
  (an old build that still sent the removed `extended-cache-ttl` beta). Rebuild (`bun run build`) and re-run.
- **Verified-good provider behavior (do NOT "fix"):** Walnut does NOT send `extended-cache-ttl`
  to Bedrock: sending it answers `400 invalid beta flag`, and the 1h cache is GA anyway
  (`cache_control.ttl:'1h'` rides through verbatim; see `EXTENDED_CACHE_TTL_BETA` in
  `src/model/providers/defaults.ts`). opus-4-8 uses `thinking:{type:'adaptive'}` + the
  `interleaved-thinking` beta. This combo + a `~/.aws` profile is confirmed working end-to-end.
