# The main Walnut in Settings > Remote Hosts

The [leader switch](./leader-switch.md) seen from the console: Settings > Remote Hosts says which machine is the main
Walnut (the leader: it keeps the tasks and runs the CEO), which host keeps its standby copy and how far behind it is, what
the witnesses say, and checks from a host's row whether the main Walnut could move there. Behind the experiment
`switchable_leader`: with it off, `GET /api/leader-hosts` answers `{ on: false }`, its other routes are 404, and the
page draws nothing of this (`tests/e2e/browser/remote-hosts-leader-off.spec.ts`; the every-button sweep fails on any
button it does not know).

Code: `src/web/routes/leader-hosts.ts` (the routes), `src/core/leader/switch/hosts-view.ts` (the facts),
`readiness.ts` and `readiness-deps.ts` (the check), `switch-checks.ts` (the preflight the check and the switch command
share), `src/core/standby/copy-state.ts` (the copy's progress); the window's words are
`web/src/components/settings/sections/leader/leader-hosts-model.ts`, drawn by `HostRow.tsx` through `useLeaderRow`.

## What the page shows

- **Under the Hosts heading**, one state word and one sentence, then a help line. The states, first match wins: Not set
  up (no standby copy, or a `leader_switch` section that does not parse, with its problem), Restart needed (the section
  is set but this server started without the write permission, which loads only at start), Setting up (a setup saved
  here whose witnesses are not all set up and read back yet, with the first copy's progress), Sending (the first copy is
  on its way, with what was sent), Copy stopped (with the reason), Not ready (the last check of the standby refused),
  Copy behind (more than five minutes, the switch's window), Needs a look (a witness that has not confirmed this
  machine, named by where it is kept), Ready.
- **On a row**, a tag: Your main Walnut on this machine's row, Standby copy on the row of the host that keeps it, whose
  state line adds "standby copy 12 s behind".
- **In a row's menu** (the ··· key), on the standby's row: "Move main Walnut here...", disabled with its reason when
  the section is not set up, the host is not one of `leader_switch.machines` (by its id or `host_key`), or this server
  holds no permission or does not lead. On another row, while a standby copy is kept elsewhere: "Move the standby copy
  here...", disabled ("Walnut keeps one standby copy, on <host>; moving it is not offered here"). Before any setup:
  "Keep a standby copy here..." ([Setup](#setup)), disabled with why on a host that cannot keep one.

The page reads `GET /api/leader-hosts` every 15 s while it is in view, and every second while a check runs.

## After a switch, at the old leader's window

`here.atCaller` says whether the caller sits at this server's machine, and `here.host` names its own host row (the new
leader is a host of the old one's config, such as box-one). Where the caller is not at it (the old leader's window, a phone),
the page names the main Walnut's machine by that row ("Alpha box", else its host name; `elsewhereName`), its own row
too (`useLeaderLocalName`, FleetHostRow), never "This computer". The old leader's row, now the standby's, promises no
copy while it is not connected and holds nothing: no Standby tag, its line adds "no copy goes there until it connects",
and the Hosts line says "Not connected: Your main Walnut runs on Alpha box. No copy goes to Beta box until it
connects.", with the last batch's reason in its help (`waitsForHost`: the runner says out of reach only when a batch
ended so, and the next one has sent nothing until the host answers); once it dials in, the copy as usual ("sending the
first copy"; a batch under way that has not reached the host yet says "Starting the first copy ... nothing has
reached it yet"). The same holds before a switch for a standby host that is down; a batch that failed with the host
answering says Copy stopped. A part that opens (Remote Hosts, Phones & Cloud) names the machine from the window's last
answer at once (`lastLeaderHostsFacts`), never "This Mac" first while its own read is on its way. Phones & Cloud's "Your Walnut runs on"
(`strip-leader.ts`) names the main Walnut by its machine there, a link to its row (its own host row, `here.host`, is
that row, never a second one), and the old leader "copying" while the first copy goes to it (the batches after it say
nothing there; a retry waiting for the link is no copying). An older server (no `atCaller`): `canAct` false says it, as before.

The machine that leads keeps a `hosts.<key>` row naming itself (key: its `host_key`, else its id), because a switch away
needs it: the next main Walnut reaches this machine by it. Which rows are this machine is one rule for every part
(`core/hosts/own-host-row.ts`: `ownHostRow` for the page and the guard, `isOwnHostRow` for a part that dials
hosts). config.yaml keeps that row as it is, and Remote Hosts folds it
at read time (`own-host-fold.ts`, `useOwnHostRow`, from `here.host` of the last GET /api/leader-hosts answer): it is not
drawn as a row, an Overview card or a map node, and its sessions are not counted apart (the sessions of that key moved
to the local row at the switch, `session-hosts.ts`). This Mac's Details have one part, "Reached from other machines":
the row's address (`user@hostname:port`), the reason ("Kept for a switch: the next main Walnut reaches this machine by
it."), and an Edit for hostname, user and port, saved as an SSH host is (Done waits while the hostname is blank or no
host: such a row holds every host save of the page), then the Walnut that row runs (its tunnel, `HostServerPart`). A
request to land on that row (a notice's Open Settings, the strip's link) lands on This Mac's row. It folds only while
This Mac's row is drawn (no fleet answer yet, or a failed one: the row stays). The server refuses removing that row or
turning it off with 409 `own_host_row` (`hostsWriteRefusal`, an agent's merging write too, and the host network's
DELETE /machines/:host, `switch-host-guard.ts`) while `leader_switch.machines` names this machine; editing its address
stays allowed. With the experiment off, an older server (no `here.host`) or no own row, Remote Hosts is as before.
The own row is never dialled or managed (`core/hosts/this-machine-row.ts`, asking the one rule `isOwnHostRow` in
`own-host-row.ts`; with the experiment off no row is this machine, so nothing changes): the link layer answers it with this
machine's own daemon (`link()` gives `__local__`; work addressed to the row, such as a project's default host, a session's
or a trigger's, runs here and is not refused), the warmup skips it (`own`: no startup dial, no resweep, no redial, not on a
person's kick), a person's Connect on it says "this computer" (409 `host_this_computer`) and the Start gate goes ahead as
for a local start, `listStatusHosts` leaves it out (the `host.down` gauge, the diagnostics probes, the fix record and the
fleet never count it unreachable), the pickers (`pickableHosts(hosts, net, config)`) and the daemons lists leave it out,
the tunnel is placed from the hosts without it (`hostsWithoutOwn`: a pick of it, or an always-on pattern naming it, runs the
tunnel here), a clock a host held there before the switch is taken back by this server, and the Walnut servers list reads
it as this computer (`not-eligible`, gate reason `this-computer`, or off when its switch is off) with no connect: the
manager takes this Walnut's follower off this machine's own daemon through `__local__` when it is linked, and the switch
steps (`takeBackSwitchLeftovers`) already take back the one a switch left. The guard that keeps a new walk over
`config.hosts` honest is `tests/core/hosts/link-ratchet.test.ts` (OWN_ROW_AWARE, WALKS_NO_DIAL); the rehearsal checks it
after the switch and after the switch back (`checkOwnRowQuiet`, remote-rehearsal.ts).
A session recorded on the row is read as a session of this machine for its terminal (`session-of.ts`, `resolveSpawnForSession`, the dtach probe: local dtach, the local socket, no ssh; `resolveTerminalRoute` refuses the row as a backstop) and for Open in VS Code (this machine's folder, a `vscode://file/` address).
A session started on the row keeps no host name: the launch plan (`task-launch-plan.ts`), `handleStart` and the SDK start give it none, and a resume, a reinitialize and an attach of a record that names the row run it on this machine's daemon (`startHostOf`), because the daemon pool holds this machine's daemon under `__local__` only and a lookup by the row's name finds nothing. A record the switch itself moved (`session-hosts.ts`) already has no host; a record that still names the row is not rewritten (its host field belongs to its judge), it is only run here. A part that asks the daemon pool by such a record's host name (a dozen places, listed in `link-ratchet.test.ts`) finds no connection for it; the terminal's reap, keys, slots and stop read it as this machine (`dtach-lifecycle.ts`), and the phone's session rows show it as a local session (`session-projection.ts`, `ownRows`: no host name, no label).
A trigger's check follows the switch the way the sessions do (`core/leader/switch/check-hosts.ts`, run by the promotion beside the session hosts, only on a switch between machines): a check that ran on the old leader's own daemon (host unset, empty or `__local__`) is stored on the old machine's host row (the row machine-facts keeps for it, which may be under another name than its host key: `oldMachineRowKey`), where its script still is, a check whose script or folder is in the old data home (`run` names a path in it, or `cwd` is under it) stays `__local__` and follows the leader through the path rewrite, as a session in the data home does, and a check stored on the new leader's own row becomes `__local__`; the switch back is the same rule with the machines swapped. Such a check whose `cwd` is outside the data home and does not exist on the promoting machine (a repo or task folder of the old machine; nothing rewrites it) is not changed or moved: the promotion records it (`cwdMissing` in the step's record) and the switch log names it, because on the new leader it would fail every round with "cwd does not exist". Any other host keeps its checks. The step runs once per switch (a record `local/leader-switch/check-hosts-<switch>.json` is written first, the hosts are changed, then it is marked done, so a promotion resumed after a kill gives what one run gives), and it runs before the path rewrite: the rewrite (`cron-home-places`, `exceptObjects`) leaves the `run` and `cwd` of a check whose host is another machine as they are, because they name that machine's files, and the trial's scan does not call them leftovers. Checked by `tests/core/leader/switch/check-hosts.test.ts` and, in the rehearsal, by `localCheckBeforeSwitch` and `checkRunsOn` (remote-rehearsal.ts). Not moved: a check's clock (`state.clockHost`, machine-local).
Every host a task row names follows the switch the same way: its recorded folder host (`Task.cwd_place.host`), its workspace host (`Task.workspace.host`), where a VP, lead or router runs (`Task.node_place.host`), and the hosts of its starts, queued start, engine switch and the rest, listed in `core/leader/switch/task-host-fields.ts` (ratchet `task-host-fields-ratchet.test.ts` reads the Task type and fails on a host field the list lacks; the writers of each are listed in `task-host-writers-guard.test.ts`) (`core/leader/switch/task-hosts.ts`, run beside the checks, before the path rewrite, only on a switch between machines): a place on the old leader's own machine (host empty, `local` or `__local__`) is stored on the old machine's host row, where the folder still is; a folder or workspace root in the old data home stays `__local__` and follows the leader through the path rewrite (`task-home-places`); a place on the new leader's own row becomes `__local__`; any other host stays. Once per switch, with its record `local/leader-switch/task-hosts-<switch>.json` written first and marked done last. A `__local__` folder or node place carries the stamp of the machine that wrote it: one this machine wrote stays `__local__`, one a third machine wrote is left alone. A `@tag` selector is no machine and stays. Checked by `tests/core/leader/switch/task-hosts.test.ts`.
Known gaps: only the row `here.host` names folds (another row of the same machine, `old-machine-rows.ts`, stays drawn);
a window's first paint draws it once until the first answer; a joined (net) own row folds with no address part.

The server's machine has one name for a window that is not on it: its own row's label, else that row's key (a key
that is a machine id: its hostname's first part), at most 60 characters (`ownMachineLabelOf`, `own-host-row.ts`). The
rule is the row, not the switch: the Mac leading again with its row kept is named to a phone the same way. GET /api/config says it as `serverMachine` (`web/server-machine.ts`) only
with the experiment on, an own row in the config, and a caller not on this machine (`isOnThisMachine` false); GET
/api/leader-hosts `here.label` reads the same function. A follower (a host replica, through its config copy) gives the
leader's name, never one of its own: the leader sends it as the copy-only row `leader_name` (`config-allowlist.ts`,
absent while it has no own row, so the replica's copy drops it after a switch back;
`tests/e2e/replica-leader-name-e2e.test.ts`). The cloud companion keeps no config copy and says none: a phone it
answers by itself while the leader is away reads the words as before. The window notes it with the platform
(`noteServerPlatform`), and every word for the server's machine follows: `localHostLabel()`, `localHostWords()`,
`mainMachineWords()` ("your Mac") and `serverMachineOr(<words>)` ("this computer's clock") say the name, so the
Connection row, "A browser there reaches Alpha box.", "Alpha box has 80 notes now" and a notice about `__local__` name it as
the row does; the subscription (`useServerPlatform`, snapshot `serverWordsKey`) draws again when only the name changes.
Without it every sentence reads as before, byte for byte (`tests/web/server-machine-words.test.ts`,
`settings-machine-words.test.ts`); the folded parts and the notices write none of these words by hand
(`tests/web/server-machine-words-guard.test.ts`). The words the server makes itself are unchanged (`own-machine.ts`
`thisMachine` / `yourMachine`, `answer-platform.ts`, the platform header), and so are sentences that assume the main
Walnut is at home (Phones & Cloud's "on the same Wi-Fi ... reaches Alpha box directly", `ways-model.ts`).

## Who may act

`canAct` is `isOnLeaderMachine(req)` (`src/web/middleware/this-machine.ts`): the person at this machine's window, a
session this machine runs (agent parity: no route refuses a session for being one), or, after a switch, the person at
the old leader's window through its console (the device the handover minted for a machine of `leader_switch.machines`,
marked so in its record, no session, no automation; [the old leader's console](./leader-switch-console.md#who-the-console-is-to-the-new-leader)).
The console reaches the check, the switch's start, resume and cancel, the takeover turned off, its wait and copy limit, the standby stop,
`PUT /api/config`'s `leader_switch` and a host's own Walnut (`/api/host-servers`); the other setup routes stay this
machine's (`tests/web/leader-console-callers-ratchet.test.ts` lists them). A session through the console stays out of these keys
and reads only (it names itself, `x-walnut-caller-sid`): only the person's window is let in, and the main Walnut's
own sessions act as before. A window that
still runs an older web bundle after a switch acts as `canAct` says (its menu items, the console's to use), but names
the main Walnut's machine "This Mac", promises the copy to the old leader before it connects, and its Phones & Cloud
line lacks the leader part.
A paired device, a phone or a browser elsewhere, reads the same facts and
gets no menu item; its help line names the machine to open ("To move it, open Remote Hosts in Walnut on <machine>").
`POST /api/leader-hosts/check` from it is 403 `not_on_this_machine`. A follower sends these routes to the leader
(`replica/route-table.ts`, `needs-leader`); only `GET /api/leader-hosts` is answered by the follower itself while the
leader is away ([On a phone, with the leader away](#on-a-phone-with-the-leader-away)).

## The readiness check

"Move main Walnut here..." opens a panel under the row and starts the check. It is the switch command's preflight
without its records (`switch-checks.ts`), run in this leader server, and changes nothing about who leads: no switch
record, no marker, no handover. The standby may take a batch while it catches up, as it does every few seconds anyway.

| Row | Read from | Ready when |
|---|---|---|
| This machine holds the write permission | `currentLeaderPermit()` | leading and may act |
| Witnesses | `readWitnesses()` | a majority answer and name this machine |
| The standby copy | the begin's trust rule and copy link, then the candidate's own check over it | the copy verifies, has no direct edits, is complete |
| Witnesses the standby reaches without this machine | the candidate's reach check | a majority on its own |
| It can run Walnut | the candidate's server, disk and version | its server answers, room for the new home, no older version |
| Caught up | `standbyCatchUp` | the last part fits the commit window |
| Sessions in the data home | the begin's home sessions plan | its stop can run; lists what moves and what ends |
| A way back to this machine | `probeWitnessReach` from here without the host link | a majority on its own, the relay counted only with `leader_switch.relay_commit` on |

The verdict: refused when any row but the way back refused or could not be checked; one-way when every row passed but
the way back; ready when all passed. A part counts as passed only when the candidate's report says so: a part its check
never reached waits, and a problem in its report that no part names refuses the check on a row of its own, so the
window never says ready where the command would refuse. While this server is not leading, or a switch runs from this
home (its job's lock, or its record mid-way), nothing reaches the standby: those rows wait. The whole check has one
deadline (the candidate's 150 s, the commit window for the catch-up, and a minute): a part still checking then is
refused, and its late answer changes nothing (the part itself may still run to its own end). One-way is the state today on a Mac whose majority needs the companion's relay:
the panel says "Moving is not offered here yet: your main Walnut could not move back to this Mac. This stays so until
the way back was run on real machines." On a ready verdict the window offers "Switch to <host>..." where the start's
gate lets it ([Switch from the window](#switch-from-the-window)), else says why.

Each check leaves the candidate's check report and its job log in the standby's switch folder, as the command's
preflight does (one per check). One check at a time per server, kept in memory until the next: asking again while it runs returns the running one
(409 `check_running` only for another host). Other refusals: 409 `not_set_up`, `not_standby` (the row keeps no
standby copy), `not_a_machine` (the standby is not in `leader_switch.machines`).

## Setup

A standby copy and the leader switch set up from the page, with no config.yaml typed by hand: Set up... on the row
"Standby copy of your Walnut" in a host's Details (This host), or "Keep a standby copy here..." in its row menu. Both
open "Keep a standby copy on <host>" under the row (the Details close). Code: `src/core/leader/switch/setup-plan.ts`
(the rules and the two sections), `setup-run.ts` (check and save), `setup-read.ts` (the check's read of the picked
witnesses), `setup-follow.ts` (the witnesses after the restart, and the undo), `setup-facts.ts` (what this server knows
of each host, and the config writes), `setup-record.ts`, `witness-init.ts` (`witnesses init` in the server's process),
`src/web/routes/leader-hosts-setup.ts`; the window's words `setup-model.ts`, drawn by `SetupPanel.tsx`.

It starts only from nothing: with either section in config.yaml (typed by hand or saved here) the page offers no setup.

1. **Witnesses.** Three places, picked from the hosts of Remote Hosts and the Cloud companion, each machine once by its
   machine id (two places on one machine fail together). This computer is not offered: the witnesses go on always-on
   places (the lead's layout, [Where the witnesses are](./leader-switch.md#where-the-witnesses-are)). A host whose
   machine id is not known yet or whose Walnut is off or not running cannot be picked, with why. The first pick is the
   standby host, the companion and one more host.
2. **Check**, once three are picked, on each change, again when what the page knows of a picked place changes (a host
   dials in), and every 15 s while it refuses; it changes nothing. Its rows:
   - Walnut on the host: `walnut --version` there, run by the program the setup will write (below), the same version as
     this server;
   - Room on the host: the free space on the disk holding its HOME (its last vitals) against twice the size of what a
     standby batch takes from this home (the scan's own list, measured beside the page);
   - Copy link: this server's daemon link to the host is up;
   - Witnesses the host reaches without this computer: its own witness and the companion's door, 2 of 3 needed;
   - Witnesses this computer reaches before it leads: all 3 needed, each holding nothing. A first setup makes a
     witness from nothing only when every other witness of the list was read and holds nothing (`witness-wire.ts
     setupAllowed`; "Setup only from nothing" in [leader-switch.md](./leader-switch.md)), and a witness that keeps a
     key refuses another (`key_differs`), so every witness must answer, and be empty, before this server first leads.
     Then only the companion's door and the hosts that dialed this server's door for hosts (a registered reach)
     answer: a host's witness is otherwise reached over a link that opens only once this server leads, the setup
     writes no direct door for a host, and the companion's relay never counts (`permitWays` drops it while
     `relay_commit` is off). Once all 3 are reached the check reads each those ways (`setup-read.ts`, no key kept: the
     companion's door gets a made-up key, and a door that holds nothing says `no_witness_here` before it checks one):
     only `absent` passes; a witness from an earlier setup (a record, even one never granted, or a key alone) is named,
     and one that does not answer the read is said so. With fewer than 3, or one not empty, Save setup is refused:
     after the restart this server would wait for the permission with outward sends and routines held. **Not in the
     reviewed design** (the lead's decision of 2026-12-02; first written as 2 of 3, corrected to 3 by the setup
     rehearsal, where 2 left every witness unmade; the read of each witness added after the review of land B);
   - A way back to this computer: ready when Remote Hosts has a row that is this computer by its machine id (the
     host_key below); without one it is said ("Not yet") and the save goes ahead. **Not in the reviewed design.**
3. **Save setup** (only the person at this computer: 403 `person_at_this_machine` otherwise, as `PUT /api/config`'s
   `leader_switch` rule) checks again, then writes both sections at once, built from the very facts that check judged.
   The record of the setup (`local/leader-switch/setup.json`) is written first; the sections then go in under the
   config's write lock only if neither is there by then (a `PUT /api/config` meanwhile is never merged into), and the
   record is taken out again when they do not. A record with no sections beside it is not shown and the next save
   replaces it. Refused too while a permission loaded before an undo still runs (`restart_first`). The sections:
   - `standby`: `host`, `dir` = `<host HOME>/.open-walnut-standby`, `walnut` = a launcher of the host's newest
     installed Walnut build (`<install root>/app/<build>/walnut` with `.ready`; a path to one build would go stale on
     the next update);
   - `leader_switch.witnesses`: `w1`..`w3` in slot order, `{ machine, host }` for a host and `{ url }` for the companion
     (`<companion origin>/leader-witness`), no keys;
   - `leader_switch.machines`: this computer (`WALNUT_HOME`, `~/.open-walnut-standby`, this server's port, and as
     `host_key` the host row that is this computer by its machine id when Remote Hosts has one: a switch's new leader
     sends the copy back through it, and without one the readiness check says so) and the host
     (`<host HOME>/.open-walnut-main`, the standby dir above, the same port, `host_key` its alias).
   The section is read back by the switch's own parser before it is written. The first copy starts at once (the
   standby runner picks `standby` up live).
4. **Restart Walnut to load the permission** (it loads only when Walnut starts, server.ts): the key restarts a server
   that can restart itself (a supervised start, `live-update.ts restartSoon`); otherwise the step says to quit Walnut and
   open it again. Refused in a test run.
5. **Set up the witnesses**: once the permission is loaded the server mints the keys and sets the witnesses up as
   `walnut leader witnesses init` does, then again while one is missing: each minute for 10 tries, then every 5
   minutes (a host re-dials this server's door after the restart; one that left it joins after the first lead, over
   the leader's link). Before this server first led it never stops (it waits for the permission with sends and
   routines held meanwhile); once it led, after 30 tries, said with the time ("Walnut stopped trying at ...: Retry", and
   Needs a look on the hosts line). The step says when the next try is; Retry asks now, and follows again after a
   stop. Done once every witness is set up and the page's read shows all of them naming this machine.
6. **First copy, beside it**: its progress against the home's size, a stop with its reason and Retry (a standby batch
   now). A copy whole before the witnesses' setup minted their keys (into config.yaml) does not carry them, and the
   standby could not reach the companion's door with it: the step waits for a batch that landed after that setup
   ("the next batch brings the witnesses' keys"). Standby ready once both are done; its next step is Check readiness (a copy that is ready is not a switch that
   can go). Close only closes the panel.
7. **Undo setup** (`POST /api/leader-hosts/setup/undo`, only the person at this computer), offered until a witness is
   set up: both sections and the record go, the copy stops, and what it sent stays in the host's standby folder. A
   permission the restart loaded runs until the next restart: the undo restarts Walnut where it can, else the hosts
   line says Restart needed and no new setup is offered until then. Refused (`witnesses_set_up`) once a witness holds a
   record of this Walnut, or this Walnut leads on them: an undo would leave that record behind (and the section holds
   the only copy of its key), so every next setup's read would be refused on it. The record's results alone do not
   say so (a reply lost after the witness was made, a server stopped mid-way): once a setup of the witnesses began
   (`initStartedAt`, written before it sends anything) the undo first reads every witness with its key, the ways the
   setup's read takes, and goes ahead only if each holds nothing; one that does not answer refuses it
   (`witnesses_unconfirmed`, "Can't confirm it is safe to undo"). No setup of the witnesses starts while it runs. The
   window offers it with the red label of a destructive key. **Not in the reviewed design** (added after the review of
   land B).

## Stopping the standby copy

The standby copy's host shows its own part in Details > This host (`leader/StandbyCopyEntry.tsx`,
`standby-part-model.ts`): the copy, whether it can take over by itself (Main Walnut's takeover row, its On or Off said
once, in its help), "Stop the standby copy" with Stop..., and "If you stop it" ("No machine can take over and no switch
is possible until a new first copy is whole. The copy here stays until you delete it."). Stop... asks first, then `POST
/api/leader-hosts/setup/stop` with the host it was confirmed for (`{ host }`; `src/core/leader/switch/standby-stop.ts`;
the person at this computer, as the undo) runs, one at a time. A copy kept elsewhere by then (another window moved it)
answers 409 `standby_moved` and nothing is done; an older page sends no host and is not checked. Then:

1. the automatic takeover off in config.yaml (`leader_switch.takeover.enabled: false`) when it was on, and when;
2. a read back of the standby's watch at the witnesses this machine reaches with no link (its newest note,
   `switch-notes.ts readSwitchNotes` under the watch's id): it passes only with `off`, fresh (under
   `WATCH_NOTE_STALE_MS`), not dated ahead, and newer than step 1;
3. only then `standby` removed from config.yaml: the runner stops at once. The witnesses and `leader_switch` stay.

A read back that cannot show it safe answers 409 `standby_unconfirmed` with why and `takeoverTurnedOff`, stops no copy,
and the confirm says it in the row's shared error line, the outcome first ("Not stopped: Alpha box has not confirmed it
won't take over (...). Your main Walnut turned the automatic takeover off for it. The copy still runs."): off here is
not yet off there, and the takeover rows say so too ("Turned off here. Still active until Alpha box reads back that it
will not start a takeover.": the server keeps that read back as the takeover's last, `takeoverOff`, so a reload says
the same). The same Stop the copy tries again; once it went through, the
focus lands on the "Stopped at ..." words (in the Remove confirm, on Cancel, never the red Remove it unlocked). The
Remove confirm unlocks only for a stop of that host's copy; a copy kept elsewhere by then reads "It no longer holds
your standby copy: it is kept elsewhere now." No answer at all (the network) says it is not known whether
the stop went through. The standby's watch is what leaves the note: its daemon runs it (`daemon-standby-watch.ts`, while
`walnut` is on its PATH), or a handed-over home's standby. A standby host that runs none can never be read back, and
its copy cannot be stopped from the page. A copy kept in a folder on this machine has no watch elsewhere and stops at once; a switch
running refuses (`switch_under_way`). The order matters: the watch judges a takeover from the config in its copy, so
copies stopped while that config still had the takeover on would leave a watch that could take over later.

While `standby.host` names a host, it holds the copy (`routes/switch-host-guard.ts`, 409 `standby_host`): a `hosts`
write that drops or turns it off, `PUT /api/host-servers/:host` with `enabled: false` and `DELETE
/api/hosts/net/machines/:host` wait for the stop. While a switch runs, a host it needs also keeps its Walnut and
tunnel as they are: `POST /api/host-servers/:host/retry` (an update or a start again) and `/expose/retry` (a tunnel
restart) answer 409 `switch_needs_host`, and its Details hold those keys with one line ("Updating it and its tunnel wait
too: a restart could cut the link to witness 3."). The menu's shared reason names its keys ("Turn off and Remove wait for
the switch to ... to end: ..."). The menu disables Turn off with why, "Walnut on this host" stays on
with why, and Remove opens its own confirm (`StandbyRemoveConfirm.tsx`): "It holds your standby copy and witness 2.
Remove unlocks once the copy is stopped", the host's own removal note, the witnesses left once it goes, Stop the copy
(the same stop, grey: Remove is the red key), and Remove enabled only once the copy stopped. GET /api/leader-hosts says
the last stop of this process (`standbyStop`, in memory), and the host's Details say when it stopped and that a copy is
kept again by setting `standby` in config.yaml: the page's setup starts only from nothing. While the copy runs, its entry
says how far behind, where, and when it was set up from this page.

## Switch from the window

`POST /api/leader-hosts/switch` (`src/web/routes/leader-hosts-switch.ts`, `src/core/leader/switch/window-switch.ts`)
starts the switch command's own source job, as a forwarded begin does (`startSourceJobFor`), with a switch id of its
own; its env is the server's through `side.ts cleanStartEnv` (no session identity of the server reaches it). The job's
preflight then asks this server's `/api/leader/switch/begin`, which records `startedBy { via: 'window' }` for that id.
The label is kept in memory only: a server restarted between the start and the begin records the switch as `cli`, and
no check reads it. Every route is 404 with the experiment off, 403 `not_on_this_machine` for a caller off this machine
and 403 `person_at_this_machine` for a session (moving who holds the write permission is an approval rule:
`tests/core/agent-parity-ratchet.test.ts`; an agent runs `walnut leader switch` on that machine instead).

The start's gate (`startRefusal`, also `switchOffer` in the page's facts): this Walnut holds the permission
(`not_the_leader`), no switch is open (`switch_under_way`: its job's lock, its record mid-way, or a start of this window
whose job has not taken its lock yet), a readiness check of the same host and machine finished in the last 10 minutes
(`check_first`) whose verdict is ready (`not_ready`). One-way, as on a Mac whose majority needs the relay, never offers
it. A start that collides with a command's start is refused by the job's lock; the window shows that refusal as the
job wrote it and never starts again by itself.

The confirm (`switch-plan-model.ts switchConfirm`, one labelled line each) says the downtime as the rehearsals measured
it between two machines ([Downtime](./leader-switch.md#downtime): 7 to 29 s with a small home, 19 to 42 s with 20 GB),
then [what moves](#what-moves) in four groups, this machine afterwards, that moving back waits for a whole copy back,
and that Request cancellation rolls it back until Walnut stops here.

### What moves

`GET /api/leader-hosts` `switchPlan` (`core/leader/switch/switch-plan.ts`, read by `switch-plan-read.ts`), only for the
person who may act and only for a finished check whose verdict is ready, kept per check for a minute; each read has a
3 s deadline and a failed one leaves the plan out (the confirm then says only what the check found). The confirm uses
the plan only when it is of the same check (`checkId`).

- **Moves**: The CEO and your routines, with the sessions in the data folder the check counted; each plugin that is on,
  runs a backend and runs on the leader now (`plugins/backend-places.ts whereBackendRuns`). "Leads and VPs follow one
  at a time."
- **Stays on its host**: the hosts whose daemons run live sessions, this machine's own live sessions outside the data
  folder ("2 sessions of other tasks on this Mac"), and each plugin a host runs, by that host.
- **To confirm**: a plugin placed on a host that does not run it yet, and, with `plugin_backend_on_host` on, a plugin
  Automatic would place on this machine once the target leads (`placePlugin` with the target as the leader and this
  machine as the one that led before).
- **Needs attention**: the sessions the check found ending, with why, a plugin that is on but not running here (it
  waits on its settings or on a plugin it needs, or it failed: "The IMAP Mail plugin is not running on this Mac: it
  needs the Mail plugin, which is not running here."; one the person turned off, or a built-in waiting for settings
  nobody gave it, is left out), and "An agent that cannot move keeps working on this Mac."

### While it runs: how long Walnut has been down

Once the switch stops Walnut here (step 3 of 5 on), the view says "Walnut has been down N s", counted every second
from when this page first failed to read (the source job writes `stoppedAt` into its record only after its final
mark; a record that has it wins), in the Switching, No update and stopped lines. A switch stopped after its commit says
instead "Walnut on this Mac stopped N ago.": the new leader may run by then. The standby page says the same from the
record's `stoppedAt` ([On the standby page](#on-the-standby-page-after-the-switch-stop)), "stopped N ago" once the
switch is past its commit (its record or the witnesses'), handed over, or the leader cannot be verified.

### After the switch: Switched

On the new leader, `GET /api/leader-hosts` `switched` (`switch-plan-read.ts switchedOf`): the last switch by hand that
made this machine lead (`records.ts` history; a takeover is `takenOver`'s), for a day. The Hosts line says "Switched:
Your main Walnut runs on This Mac since 10:04 AM. Walnut was down 12 s." (the target job's `downtimeMs`), and under
the main Walnut's row a part "Switched to This Mac at 10:04 AM" lists:

- **Moved**: The CEO and your routines with the sessions it moved (each row's `leaderSwitch` stamp), the plugins that run
  here now, and the leads and VPs (`org/agents-follow.ts`: "3 of 4 moved, 1 still moving"; pill Moving or Done).
- **Stayed on its host**: the hosts that run live sessions, and the plugins a host runs.
- **To confirm**: a plugin placed on a host that does not run it yet ("it runs here until home-pc reports it running",
  pill Runs here).
- **Needs attention**: the sessions it ended (their transcripts stay on the old machine), the agents that stayed, a
  plugin that is on but not running on the new leader (with why, as in the confirm), and while no copy back taken since the switch has landed: "Copying back starts when <old machine> reconnects." when it
  is out of reach, else "The first copy back to <old machine> has not landed yet." (pill "N items").
- A plugin placed on this machine's own host row runs here: Moved, nothing to confirm.

Close hides it for that switch, kept per page (`usePageView` `leader.switchedClosed`); "Agent move progress" opens
Phones & Cloud. With the experiment off, none of it is read.

Then the switch's view takes the check's place under the row (`switch-model.ts`, `SwitchPanel.tsx`), and the Hosts line
is the switch's: Switching (starting, step N of 5, rolling back), Waits for you (stopped before or after the commit),
Cancelled, Rolled back (another reason), Not ready (the job refused, as it wrote it), No update (this page's reads fail:
from the switch stop on this server no longer answers, and the view is what it last heard, with the status command).
Its steps in their order (the Nth row is step N of 5), each done, now or still to come. The keys:

- **Request cancellation** (`POST .../switch/cancel`, the command's `--cancel`): only while the server reads the switch as
  one a cancel still rolls back for sure: its handover, before the switch stop (the job reads no cancel in its
  preflight; from the stop on the new leader may commit whatever this side does, so the window refuses
  `not_cancellable` and only the command still asks). A cancel asked as the handover ends can land at the stop: the job
  then goes on as for the command's. After it: Requested, then Cancelled, or Not cancelled when the witnesses name the
  new leader (the permission's `lostTo`). One cancel or resume at a time from this server's windows (`busy`).
- **Recheck and resume** (`POST .../switch/resume`, the command's `--resume`, which checks again and goes on only if it
  is safe): a switch stopped before its commit, only where the last readiness check of its host found the way back
  (`resumeRefusal`, `switchResume` in the facts; a readiness check cannot run while a switch is mid-way). Elsewhere the
  view gives `walnut leader switch --resume` and the machine to run it on.
- **Finish the switch**: a switch stopped after its commit (the same route; it only goes forward).

`--cancel` and `--resume` are one function for the command and the routes (`switch-command.ts restartSwitchJobs`).

### While a switch runs: the hosts it needs keep their links

From its lock or its record mid-way until it ends (`readiness-deps.ts switchUnderWayAt`), a switch needs the host it
moves the main Walnut to and every host that keeps one of its witnesses: by the witness's `host`, its machine, or its
door's address (`src/core/leader/switch/switch-host-needs.ts hostNeedsOf`; a relaying witness is a witness of its own).
The server refuses what could cut one of their links with 409 `switch_needs_host` and the reason
(`src/web/routes/switch-host-guard.ts`): a `hosts` write through `PUT /api/config` that changes or drops such a row
(an edit, Turn off, the editor's Remove; a row sent back as it is, an agent's merged write that leaves it out and any
other host pass), `PUT /api/host-servers/:host` with `enabled: false`, and `DELETE /api/hosts/net/machines/:host`.
With the experiment off nothing of it loads and nothing is refused. `GET /api/leader-hosts` names what the switch needs
(`switchNeeds`), and the row's menu mirrors the refusal (`leader/row-locks.ts`): Edit ("Its address and sign-in wait
too: a change could cut the link to witness 3."), Turn off and Remove ("Waits for the switch to cloud-box to end:
spare-box keeps witness 3, which the switch needs.") are disabled with the reason under them, a Remove confirm already
open closes, and the host's "Walnut on this host" stays on with the same reason. Closing an open edit (Done editing),
Details and Turn on stay.

## On the standby page, after the switch stop

From the switch stop on, the server the window talked to is gone; the old home's standby holds its port
(`handed-over.ts`). With the experiment on, its page leads with the stopped switch's view (`standby-switch.ts`,
`standby-page.ts`), and `GET /api/leader/status` carries it as `recovery`; off, the page, the status and every path are
as before (`tests/core/leader/switch/handed-over.test.ts` compares the page byte for byte), and so they are when the
home's `config.yaml` does not read.

| The standby reads | It shows | Keys |
|---|---|---|
| the job's lock held | Switching: its step now; no action needed, and the status command | none |
| (any of these, once the record has `stoppedAt`) | "Walnut has been down N s", counted every second; past the commit, handed over or the leader unknown: "Walnut on this computer stopped N ago." | as the row says |
| a key's command runs, its job not holding the lock yet | Switching: asked; past 30 s, the status command too | none while it runs (`busy`) |
| the switch's record does not read | the status command | none |
| the marker says handed over (the hand-off ran) | the command to finish it | none: both refused, `handed_over` |
| a roll back that stopped | the command to finish it | none |
| committed (the record, or the witnesses' record above the handover) | Waits for you: accepted, stopped at step N | Finish the switch |
| no majority of the witnesses answers | Can't verify the leader; Cancel isn't available | Recheck and resume, past the gate below |
| stopped before the commit | Waits for you: stopped at step N, not committed | Recheck and resume, past the gate; Request cancellation only at the handover |

The gate of a resume before the commit is the start's: the readiness check the switch started on found the way back.
The server keeps each finished check's verdict outside the home (`check-verdict.ts`,
`$XDG_STATE_HOME/open-walnut/leader-instance/readiness-<hash of the home>.json`, written with `writeDurableJson`); the
standby counts it only when it is this Walnut's (its instance id), of the switch's target, and finished within 10
minutes before the switch started. Closed, the page gives `walnut leader switch --resume` and this computer to run it
on. A cancel only at the handover: a server that crashed there restarts as this standby.

A key starts the command itself, `walnut leader switch --resume` or `--cancel --home <home>`, on a clean start's env with
`OPEN_WALNUT_HOME` that home (the command refuses a `--home` and an `OPEN_WALNUT_HOME` that name two homes), detached in
its own process group, its lines in `leader-switch-jobs/standby-command-<hash>.log` (past 1 MB it starts over, the last
run kept as `.1`). One command at a time: a press while one is read, started or running gets 409 `busy`; once it ends
without going through, the page says how (its last line, or that it could not start) until the record moves on. The
standby itself writes nothing in the home: the command writes what it writes. Keys are drawn, and taken, only for the person at this machine
(`this-machine.ts isPersonAtThisMachine`: a session, a paired device and a page of another site get 403
`person_at_this_machine`); anyone else reads the same view with no key. "Which leads now" is said only of a home
handed over.

## On a phone, with the leader away

A phone's browser on the cloud companion is served by the companion itself. With the leader's experiment on, its read
of the Hosts page goes to the main Walnut while it answers (the companion's console forward, `companion-forward.ts`
`forwardUnkept`, listed in `v1-forward/policy.ts` `CONSOLE_COPY_READS`; the leader runs it as a caller off its machine,
so the phone reads only, and none of the check, switch or setup routes is carried); when it does not answer, the
companion answers the page itself. It holds no `leader_switch` (a replica's config copy drops it) and never judges who
leads: it reads what the standby's automatic takeover watch left at the witness it keeps. With the experiment off it
answers as before (`{ on: false }`).

- **The note** (`watch-note.ts`): after each round the watch (`takeover-watch.ts`) leaves its verdict at every
  witness it reaches by ways a and b, as a switch note under the reserved id `watch` (`witness-wire.ts`
  `WATCH_NOTE_ID`): its state, the machine the witnesses name, whether that machine's permission ran out at a
  majority, how long the watch has counted it gone, how many witnesses answered of how many. Never a key, the config
  or anything of the home: an `off` says so in fixed words, any path in a reason is cut, and a watch the leader's
  config does not name (this machine, this standby folder) neither reads nor leaves a note. On a change, else every 5
  minutes, a change of the answer count alone at most every 30 s; one write at a time, never awaited by the round; a
  write some witness did not take is tried once more at the next round; one no witness took is said once in the log.
  Nothing while the copy's config has the experiment off. With the experiment on and `leader_switch.takeover` off the watch still reads every
  60 s, only for the note: read only (no proposal, grant or renew), nothing counted, its state stays `off`, and the note
  says "the automatic takeover is off". A witness takes the watch's fields only under that id, and under it only a
  watch's state, so no switch job writes as the watch; every switch reads its own id's notes only. An older witness
  refuses a note with the new fields (its parser refuses unknown keys): the watch's write then counts 0 there, said
  once, and nothing else changes.
- **The answer** (`routes/leader-hosts.ts`, `watch-view.ts`): on a host replica the route-table row of
  `GET /api/leader-hosts` is an away read (its dispatcher sends it to the leader while it answers). With the experiment on as the leader set it (its config copy, `replica-takeover.ts leaderExperimentOn`)
  the follower answers `{ on: true, canAct: false, away }`: the newest watch note at its witness root, of its Walnut
  only (a host replica's `WALNUT_WALNUT_ID`; the companion, whose own id is not the leader's, reads the one Walnut whose
  witnesses it keeps, and with several's reads none and cannot verify), read within 2 s, and whether it is stale (past 13 minutes: two
  unchanged turns of the watch, one 60 s round, and two minutes for the two clocks; a note dated more than two minutes
  ahead of this server's clock is stale too, and never the newest beside one on a right clock). A host that keeps no
  copy (`WALNUT_COPIES=none`) answers it the same way (`copyless-reads.ts`); a host's own calls keep the row's
  `needs_leader` (`localAway`). Off, a host replica answers the
  row's own 503 `needs_leader` (`fleet_needs_mac`), byte for byte the dispatcher's (`dispatch.ts sendNeedsLeader`).
  Its other routes stay `needs-leader`.
- **The line** (`away-model.ts`): "No leader" only from a fresh check of a majority whose leader's permission ran
  out, said as the standby's check with its time ("As of 10:02 AM, cloud-box found that home-mac's permission to lead
  ran out; automatic takeover is off."). "Not reached" when the witnesses still name a live leader ("As of 10:02 AM,
  cloud-box's check still named home-mac as your main Walnut. This page cannot reach it right now.": the leader is away from this server, or this server did not carry the read: its forward knows
  the Mac only through its backup leader, so not with `cloud_bridge.backup_leader: false` on the Mac or a companion
  started without the `backup-leader` capability), "Takeover started" once the takeover started (a still dot and a past
  tense: it is a dated report, and the companion never learns how it ended; a given-up watch's own reason stays on
  the standby, which the help line names), else "Can't verify the leader" with the time of the last check. A machine id (32 hex, what a setup from this
  page writes) names no one: the line says "the standby" and "your main Walnut". Ages are said as a sentence says them
  (`time-words.ts timeAgo`, long). The one key is Check again ("Checking..." while it reads; "No newer check yet" when
  the same check comes back, "No check yet" when there was none before or after, "Could not read again" when the read
  failed; each only until a newer check comes). A read error is said in plain words, never raw. Read only: no row key, no Overview key (Refresh, Connect, Set up), no Add host; an empty list says the main
  Walnut keeps it. A panel open as the away answer comes (a host's Details, a Remove confirm, the check, the setup)
  closes, and More settings reads only too (no secret Add, Edit or Delete, the relay pick shown, not changed; Main
  Walnut says its settings cannot be read, since the away answer does not carry them). A join link the main Walnut
  made and the removal of a copy it asked for are not drawn. A page opened before its first read of these facts still draws the keys until that read (about a
  second). Tests: `tests/e2e/browser/remote-hosts-leader-away.spec.ts` (each word, by clicks).
- **Taken over** (`hosts-view.ts takenOverOf`): on the new leader's own page, after an automatic takeover made it lead
  and while that is the last change of leader (a week at most), a second line under the page's own (which still says
  what is true now: a copy behind, a restart needed): "This Mac took over from cloud-box at 10:04 AM. Changes after
  10:02 AM may be missing." with View recovery details (Settings > Walnut Health); a moment not today names its day.

## Main Walnut (More settings)

With the experiment on, More settings starts with a "Main Walnut" group (`leader/MainWalnutGroup.tsx`, words in
`main-walnut-model.ts`) and its summary names it ("Main Walnut, relay and secrets."). Off, More settings is as before.

- **Witnesses**: the page's witness read (`hosts-view.ts witnessFacts`): "3 of 3 answer: on cloud-box, spare-box and
  the Cloud companion." when each confirms this machine, else "2 of 3 confirm this Mac, as it reads them at 9:41 PM; 2
  are needed." Before any setup: "None yet"; a setup saved and not yet set up: "Not set up yet", pointing to the setup
  under the host; no permission running here: "Not read". "Show witness details" (kept per page, `usePageView`) lists
  each one by where it is kept, Confirms or Not confirming with since when; the companion's points to Phones & Cloud.
  A witness whose door is the paired companion's is marked `companion` in the facts (`setup-facts.ts
  companionDoorHost`), so a setup from Settings names it as the companion.
- **The standby takes over by itself**: drawn off and disabled, "Not available: cloud-box would take over for good,
  because the main Walnut could not move back to this Mac yet." A takeover set in config.yaml by hand reads "On", with
  its two numbers, and the window at the main Walnut (the person there, `canAct` and `here.leads`) turns it off with
  its switch; any other window reads "On in config.yaml", changed there. Turning it on stays config.yaml's.
- **Turning it off** (`useTakeoverOff.ts`, `POST /api/leader-hosts/setup/takeover-off`, `standby-stop.ts
  turnTakeoverOff`): the person's (403 `person_at_this_machine` for a session, as the `leader_switch` rule of `PUT
  /api/config`), with the host the page shows the copy on (409 `standby_moved` when it moved). The same order as the
  stop's first two steps: `leader_switch.takeover.enabled` false in config.yaml, then the standby is asked (its
  watch's newest note, an `off` newer than that moment); the copies run on. The switch stays where it was until the
  answer comes ("Asking", aria-busy, it keeps the focus), as the approved design draws a save. While the answer
  cannot show it (409 `takeover_unconfirmed` with `readBack` and why) the row reads "Still active" (amber):
  "Turned off here. cloud-box hasn't confirmed yet, so it may still take over.", with an "On cloud-box" line under
  it ("Not confirmed"; "Last asked at 9:41 PM: cloud-box has not checked since it was turned off; it checks when the
  next copy arrives.") and Check again, which only asks (`check: true`: never a write; a takeover turned on again
  meanwhile answers 409 `takeover_on` and stays on). A takeover already under way at the standby reads apart:
  "Takeover started" (red), "turning it off does not stop one already under way". Once it confirms: "Off" (green),
  "Off. cloud-box confirmed at 9:40 PM that it won't take over automatically. Only config.yaml turns it on again."
  The word is always a NoticeStatus: muted for what the config says ("On", "In config.yaml", "Not available"), no
  green before the standby confirmed. A standby copy in a folder here, or none, has no other machine to take over:
  confirmed at once. Not confirmed is the row's state, not an error; a press with no answer says so in the row's
  error line (the design's "Couldn't confirm the save: Walnut did not answer. ..."; for Check again "Couldn't
  confirm with cloud-box: Walnut did not answer. ..."), the switch keeps the focus. On, the help says what the window
  may do: "On: cloud-box takes over 10 min after your main Walnut is gone. You can turn it off here, but not back on."
  After a press the focus lands on Check again, or on the row's word once confirmed (never the help text). What a
  press answered stands in for the facts while the page cannot read them again (`withTurnOff`), a refused stop's
  too, and a press with no answer keeps the one before it; facts the server read after the answer (both by its clock)
  win, and of two overlapping reads the older never draws over the newer. A read of the config the server began
  before the turn-off ended (`lastTakeoverOff` `readAt`) clears nothing, so a page's read that overlapped the press
  never drops the unconfirmed state or its record. A press's answer hands the focus on only when the key pressed went
  disabled or away; a person who moved on meanwhile keeps it, and a 5xx with no code of Walnut's reads as not known. Check again never reaches the config writer: a takeover on again by hand, before or while it reads its record,
  answers `takeover_on`. A main Walnut from before `takeoverOff` says the turn-off only in a refused stop
  (`standbyStop.takeoverTurnedOff`): read the same, not confirmed (`lastTurnOff`). The moment it went off and the last answer, a stop's too, are kept beside the home
  (`local/leader-switch/takeover-off.json`, this machine's own, written after each step, the moment before the config
  write), so a restart still says "Still active" and an older `off` note still does not confirm it; GET
  `takeoverOff` gives it for the copy kept now. Once the config reads the takeover on again (by hand), both are
  dropped. Known gap: the standby moved to another host meanwhile, the page follows the new one and says nothing more
  of the old host's watch, whose copy stays until deleted. This server's own takeover safeguards (registered slots,
  no batch while its permission ran out, `boot.ts`) stay until its next start: they cannot start a takeover, so the
  row does not wait on them, and draws no "Restart needed" the design had.
- **When it would act** and **What ends the permission**: the three conditions together, and quitting Walnut or
  shutting the machine down among the ways the permission ends.
- **The wait and the copy limit** (`takeover-limits.ts`, `useTakeoverLimits.ts`, `POST
  /api/leader-hosts/setup/takeover-limits`), while the takeover is on: "Wait before takeover" (5, 10 or 30 min) and
  "Copy behind by at most" (1, 5 or 15 min), each a segmented choice, for whoever may turn it off (the person at
  the main Walnut, or at the old leader's window through its console; 403 `person_at_this_machine` for a session).
  The write is `leader_switch.takeover.after_s` and `max_behind_s` only; the route refuses a value not among the
  choices (400 `bad_value`), the takeover off (409 `takeover_off`: turning it on stays config.yaml's) and a switch
  under way (409 `switch_under_way`). The standby's watch reads both from its copy's config each round, so the help
  says where they are in use: "Saved and in use on cloud-box: 10 min.", or "Saved: 30 min. cloud-box still uses 10 min
  until its next verified copy." (the record beside the home, `local/leader-switch/takeover-limits.json`, keeps what
  the copy had before the first save it had not taken and each save since: a batch between two saves names the
  earlier one; a hand edit after the copy's batch, no batch yet, or the copy's state not read yet: not known), or when
  it is not known, "Saved: N." (nothing claimed of the copy; "... takes it from its next verified copy." while a save
  of the page is still to be taken). A save with no answer says "Couldn't confirm the save:
  Walnut did not answer. Reading the setting back...", reads the page again: saved, the error goes and the help says
  so until the next read; not saved, what Walnut has saved now, with Retry, dropped if the value changes elsewhere.

The server brake (`core/leader/switch/takeover-window.ts`): `PUT /api/config` refuses (409 `takeover_one_way`) a
write that turns the takeover on, by `leader_switch.takeover.enabled` or by turning the experiment on over it, while
`takeoverWindowRefusal()` holds: `no-standby`, `unchecked` (no readiness check of the standby's row finished in the
last hour) or `one-way` (that check's way back is not ready). It is the same rule as the window's switch, read from
the same check: on a Mac whose majority needs the relay it is one-way today; between two machines that each reach a
majority on their own the brake lets it go. A write that keeps it as it was or turns it off saves; with the experiment
off nothing changes. Turning the experiment on over a takeover config.yaml already holds is refused with words that say
so ("Turn it off there first"). A test run's flags are its own copy (`experimental-prefs.ts`) and are never refused.
The command line and config.yaml are unchanged. The facts carry the reason (`section.takeoverRefusal`), and the row
says it ("Not available until Check readiness on cloud-box finds a way back to this Mac."). This rule is the
coordinator's, not yet the user's. Turning it on from the window comes later; with the way back there the row says
so. The two numbers change from the window only while it is on (above).

## Tests

- `tests/core/leader/switch/readiness.test.ts`, `hosts-view.test.ts`, `tests/core/standby/copy-state.test.ts`: the
  rows, the verdict, the witness cache, the copy's progress.
- `tests/web/routes/leader-hosts.test.ts`: off, roles, who may act, each refusal, one at a time.
- `tests/web/leader-hosts-model.test.ts`: every word the page says; `tests/web/main-walnut-model.test.ts`: Main
  Walnut's (the wait and limit too); `tests/web/switch-model.test.ts`: a switch's (the downtime too);
  `tests/web/switch-plan-model.test.ts`: the confirm's groups and the Switched part.
- `tests/core/leader/switch/switch-plan.test.ts` and `switch-plan-read.test.ts`: each plugin's group before and after,
  the sessions that stay, the switch's own sessions and agents, the result shown a day and never for a takeover.
  `takeover-limits.test.ts` and `tests/web/routes/leader-hosts-standby-stop.test.ts`: the wait and limit's refusals,
  the write, what the standby still uses. `tests/e2e/browser/remote-hosts-leader-switch.spec.ts` (the confirm's groups),
  `remote-hosts-leader-after-switch.spec.ts` (Switched, closed) and `remote-hosts-leader-takeover-off.spec.ts` (the
  wait and limit, a lost answer read back) by clicks.
- `tests/core/leader/switch/window-switch.test.ts`, `tests/web/routes/leader-hosts-switch.test.ts`: the start's gate,
  the facts of the job's record (and of a start with none yet, or a refusal before it), the cancel refused once it only
  goes forward, the resume's gate, the env cleaned, the label. `tests/core/leader/switch/takeover-window.test.ts` and `tests/web/routes/config.test.ts`: the takeover's
  brake.
- `tests/core/leader/switch/setup-plan.test.ts`, `setup-run.test.ts`, `setup-follow.test.ts`,
  `tests/web/routes/leader-hosts-setup.test.ts`, `tests/web/leader-setup-model.test.ts`: the setup's rules, sections,
  refusals, the order of its writes, who may save or undo, the witnesses after the restart, and its words.
  `setup-read.test.ts`: the read of the picked witnesses over a real companion door and hosts' witness routes (empty,
  a witness from an earlier setup, a key alone, a door that keeps its own key, a host not dialed in).
- The rehearsal (`scripts/leader-switch/hosts-view-rehearsal.ts`, real servers and daemons): `--remote` runs
  `hosts-view` first (a dev world: ready) and in `mac-shaped` the refused check before the switch (B reaches a majority
  only through the relay) and the one-way check once B leads with `relay_commit` off. With
  `LEADER_HOSTS_BROWSER=<dir>` each is walked in a browser (`hosts-view-browser.ts`; `LEADER_HOSTS_BROWSER_ENGINES=chromium,webkit`) at the Mac app's window size and
  as a phone, recorded.
- The setup from nothing (`scripts/leader-switch/setup-rehearsal.ts`, `--remote --only setup-from-nothing`): a world
  with no `standby` and no `leader_switch` (the door world, `WorldOptions.fromNothing`: B a door host too), the manager
  running both hosts' followers. The red control first, twice (no host dialed in: 1 of 3; H alone: 2 of 3; each time the
  first-lead row and the save refuse, the config untouched), then B dials in, the check, the save, the restart
  (machine-server.ts `WALNUT_REHEARSAL_RESTART`), the three witnesses, and the first copy received by the install the
  launcher finds (a stand-in under each host's `host-root/app/`). Undo setup runs once between the save and the
  restart, and the setup is saved again. The world lines each machine's id up for its server and its daemon
  (`rehearsal-machine-id.ts`) and gives A its own host row, so the save writes that row as A's `host_key` (the way
  back). With `LEADER_HOSTS_BROWSER=<dir>` it is done by clicks (`setup-browser.ts`), from B's Details, recorded; the
  first engine named walks the setup, each one the phone's read after it.
- The switch from the window (`scripts/leader-switch/window-switch-rehearsal.ts`, `--remote`, after `hosts-view`): the
  door (a session and a phone refused), a start through the routes with its job's env checked against the clean start,
  a switch command started beside it refused, Request cancellation rolling it back; then a start that goes through (the
  roles turn round). With `LEADER_HOSTS_BROWSER=<dir>` the cancel once more and the switch that goes through are made
  by clicks (`window-switch-browser.ts`, the first engine), recorded, and the new leader's own page read after.
- With the leader away: `tests/core/leader/switch/watch-note.test.ts` (each state's note, when it is left, one at a
  time, a write none took, the wire's bounds, every reader of notes), `switch-notes.test.ts` (each state's note read
  back through ways a and b, a job's step under `watch` refused), `takeover.test.ts` (the takeover off: reads only,
  every witness file but the notes byte for byte, the state `off`; the experiment off: no read, no note),
  `watch-view.test.ts` (newest, stale, unread, one Walnut only), `tests/web/routes/leader-hosts.test.ts` (a host
  replica: off 503 with its headers, on the note), `leader-hosts-companion.test.ts` (the companion: carried while the
  Mac answers, the note when not, `{ on: false }` off), `v1-forward-not-kept.test.ts` (the Mac's door runs only the
  page's read), `tests/replica/dispatch.test.ts` (sendNeedsLeader byte for byte),
  `tests/web/leader-away-model.test.ts` (every word). The rehearsal's kill takeover (`remote-takeover.ts`, `--remote
  --only takeover-kill`) reads the page as a phone through the companion every second: A's own page while it answers,
  then, once A is killed, the companion's own answer with what B's watch said; B's own page then says Taken over. With `LEADER_HOSTS_BROWSER=<dir>` a
  phone walks it by taps (`phone-away-browser.ts`), recorded.
- While a switch runs: `tests/core/leader/switch/switch-host-needs.test.ts` (which rows, the words),
  `tests/web/routes/switch-host-guard.test.ts` (each refusal, nothing written, what passes, ended or off: none),
  `tests/web/leader-row-locks.test.ts`, `tests/e2e/browser/remote-hosts-leader-hold.spec.ts` (the menu and the
  Details by clicks), and the rehearsal's `switch-hold` (`scripts/leader-switch/switch-hold-rehearsal.ts`, `--remote
  --only switch-hold`): a switch stopped after its handover, the target's row edit refused on the real leader, the
  cancel, then the same edit through.
- The standby copy's stop: `tests/core/leader/switch/standby-stop.test.ts` (each reading of the watch, the order, one at
  a time, a stop confirmed for another place), `tests/web/routes/leader-hosts-standby-stop.test.ts` (the door, 409
  with the copy kept, the takeover off first, `standby_moved`, the section removed), `tests/web/routes/switch-host-guard.test.ts` (the standby host held),
  `tests/web/leader-standby-part-model.test.ts`, `tests/e2e/browser/remote-hosts-leader-standby-stop.spec.ts` (Details,
  Stop..., a refused stop and the same key again, the guarded Remove, by clicks), and the rehearsal's `standby-stop`
  (`scripts/leader-switch/standby-stop-rehearsal.ts`, `--remote --only standby-stop`, last of all): the row held, a
  stop for another host refused, no stop with no watch on the other machine, then the stop through its real watch's
  notes (`walnut leader watch` started there as a service runs it), the section gone.
- The standby's view (`tests/core/leader/switch/standby-switch.test.ts`: each stop's words and keys, the verdict's
  rules, the gates, the command's env and the home byte for byte around a key) and `scripts/leader-switch/
  standby-recovery-rehearsal.ts` (`--remote --only standby-recovery`): a switch stopped before its commit (kill points
  `after-promote,in-wait-target`) resumed from the standby page, the standby stopped while its command runs, the target
  resumed on its machine, the switch through; then one stopped after its commit (`after-commit-seen`) finished there.
  With `LEADER_HOSTS_BROWSER=<dir>` each key is a click (`standby-recovery-browser.ts`), recorded.

## Not built yet

- Turning the automatic takeover on from the window (refused while the way back is one-way).
- The standby's own page after a takeover.
