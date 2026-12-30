# The manual leader switch

Moves the leader of a Walnut (the machine that writes its data, runs its timers and triggers
and sends anything outward) to another machine by hand, with nothing lost, nothing sent twice,
and a way back. Code: `src/core/leader/switch/`, CLI `walnut leader`. Behind the experiment
`switchable_leader` **and** a `leader_switch` section in config.yaml; with either missing nothing
of it runs, no boot path changes and the outward doors are not checked.

It joins two earlier pieces: the [standby copy](./standby-copy.md) (the whole data folder,
copied in batches of one moment) and the [write permission](./leader-write-permission.md)
(numbered records kept by a fixed majority of witnesses).

**The flow runs both machines on one computer** (each "machine" is a home, a standby folder and
a machine-id file, `LocalSide`); the witnesses may be directories there or the Walnut service of
another machine ([Witnesses on other machines](#witnesses-on-other-machines)). The remaining local
pieces (`LocalSide`, the standby transport) are replaced by remote ones in later steps; the flow
and its rules stay.

## Setting it up

```yaml
experimental:
  switchable_leader: true
standby:
  dir: /srv/b/standby          # the batches of the current leader land here (the other machine's standby_dir)
leader_switch:
  witnesses:
    - { id: w1, dir: /srv/witness/w1 }         # a directory on this computer
    - { id: w2, dir: /srv/witness/w2 }
    - { id: w3, machine: <id>, host: dev-box } # kept by another machine (How a witness is reached)
  # relay_commit: true                       # a switch whose commit needs a relay may go (The witness relay; off: refused)
  machines:
    - { id: machine-a, home: /srv/a/home, standby_dir: /srv/a/standby, port: 3456 }
    - { id: machine-b, home: /srv/b/home, standby_dir: /srv/b/standby, port: 3460, account_home: /home/b }  # optional: paths under it move (Paths)
  back_window_hours: 168
```

`walnut leader witnesses init` sets up each witness once (a directory here, or the record on the
witness machine: [Witnesses on other machines](#witnesses-on-other-machines)). A machine's id is its one
stable id (`src/core/machine-id.ts`, `~/.local/state/open-walnut/machine-id`, the id the daemons
send too); it is the holder id of the permission, and the `id` of its `machines` entry.
`WALNUT_MACHINE_ID_FILE` names another file, read as it is and never made (the one-machine
rehearsal's two "machines" only).
Beside it, `leader-instance/` holds the permit core's instance lock: one leader server per
machine id asks for the permission (a second one is refused at boot).

Only the person at the machine changes the `leader_switch` section through the API
(`PUT /api/config` answers 403 to anyone else): its machines name the command that starts a
server, and its witnesses decide who may write.

## Role at boot

**Who writes a record.** The witnesses take a renew, a handover or a cancel only from the
process (incarnation) that wrote the record they hold (`docs/reference/leader-write-permission.md`).
So every record of a switch is written by a server, never by the switch command: the old
leader's server writes the handover and the cancel (`POST /api/leader/handover`, `/cancel`,
answered only to a request from this machine), the new leader's server writes the commit
when the switch starts it told the handover's number (`WALNUT_LEADER_SWITCH_COMMIT`). The
switch command only reads the witnesses.

A server that would boot as the leader (`src/web/server.ts`, right after the single-instance
lock; `boot.ts`, `runtime.ts`):

| What it finds | What it does |
|---|---|
| `local/leader-switch/handed-over.json` in its home | **runs as a standby** ([Standby](#standby)), with or without witnesses, **and with the experiment or the section gone**: it opens nothing in the home and answers "this machine handed the leader to X (switch S)" (or "is handing the leader to X: --resume or --cancel") |
| `local/leader-switch/promoted.json` not yet `led` (a standby copy the switch is still making into this home) | refuses, unless it is the switch's own trial or commit start |
| another leader server of this machine holds the instance lock | refuses |
| a majority of witnesses names another machine (its record, a handover between two others, or another machine's release) | **runs as a standby** naming that machine |
| a handover to this machine it was not told to commit | refuses ("`walnut leader switch --resume` finishes it") |
| its own record of this process, or none at all (the very first leader) | leads; renews every 15 s |
| a record an earlier process of this machine wrote (a restart, or the old leader's handover after a switch rolled back once its server had stopped) | **boots with every outward door closed** until that record runs out at the witnesses (up to a minute), then grants itself and leads: within 113.3 s of its boot (its first read of the witnesses) with the default clocks (`retakeAfterRestartMs`, [Restarts](#restarts)) |
| no majority answers | **boots with every outward door closed** and keeps asking every 5 s |

Why not lead in the first rows and lead in the last: a handed-over home is known not to be the
data home any more (booting it as the server would take writes into a dead copy). It does not
exit either: a launcher would restart it in a loop. It stays up as a standby that leads nothing.
A home without the marker was never handed over (the marker is written before any handover
record), so its data is the newest there is; refusing would take Walnut down whenever two
witnesses are unreachable. While its doors are closed it sends nothing, fires no routine and
claims no trigger. An ephemeral server never asks the witnesses (its config is the user's),
unless `WALNUT_EPHEMERAL_LEADER_SWITCH=1`.

`resolveServerRole()` is unchanged, and so are the leader and replica columns of
`boot-policy.ts`: the permission is checked beside them, not inside. The switch's trial start is
the table's third column ([The trial column](#the-trial-column)).

`GET /api/leader/status` (mounted only while the permit runs): version, machine, trial or not,
and the permission (state, may act, time left, record). A standby answers it too, with
`standby: true` and who leads ([Standby](#standby)).

## The switch

`walnut leader switch --to <machine>` (run with the leader's home). A stop, not a live freeze:
there is no read-only mode on the leader, and building one over every route, timer and
SQLite write was judged too risky.

### Two jobs

A switch is two jobs, one on each machine, and the witnesses between them. Neither job reaches
into the other machine: they meet only at the witnesses (the permit record decides), in the
switch notes (progress, never a decision: [Switch notes](#switch-notes)), and over the old leader's
copy link (the one the standby batches already travel, `peer.ts` `SwitchPeer`: kind `local`, a
folder on this computer, or kind `daemon`, the old leader's server's link to the new machine's
daemon: [The copy link to another machine](#the-copy-link-to-another-machine)).

- The **command** (`switch-command.ts`) does no step itself. It starts this machine's job as a
  detached process (a closed terminal or a killed command stops nothing), prints its lines and
  follows it until it ends. Exit 0 switched, 1 refused, 3 rolled back, 4 a job died part way (run
  `--resume`). The source job's output goes beside this machine's id
  (`leader-switch-jobs/source-<hash>.log`), outside every home, so a refused switch writes nothing in either home.
- The **source job** (`source-job.ts`, on the old leader's machine; state in the old home's
  `local/leader-switch/switch-state.json`).
- The **target job** (`target-job.ts`, on the new leader's machine; state and output in its
  `standby_dir/switch/`). The old leader's server starts it over the copy link right after the
  handover stood, with the **ticket** (`switch/<id>.json`: the switch, the handover number, both homes, the
  old program's version, the commit deadline). The final mark (`switch/<id>.final.json`) comes
  the same way.

Each job writes its step before it runs it and takes `--resume`. `--cancel` asks each open job on
this machine to roll back (a committed switch goes forward instead), then resumes it. A cancel rolls the
source job back only before the old leader's switch stop. The stop counts from the job's request for it, so the
server's last look before its final batch is part of it (the job reads a cancel only between steps). Once that stop is under way, its end decides: a stop
it gave up rolls back by its reason; a stop that ended with its final mark makes the cancel too late, because
the new leader may be committing on that mark, and on another machine its job never sees this cancel (the old
leader's copy link, the only way there, ended with the stop). The source job then says so and follows the
switch to the end the witnesses' record decides, as wait-target does: forward once the commit stands, a
rollback only when the new leader gave up or its window and the take-back time ended with no commit. On one
computer the new leader's job reads the cancel too and may give up before its commit: the switch then rolls back
by that ("machine-b gave up: cancelled by hand"). A switch that went forward keeps `cancelTooLate` (when the cancel
was asked) in its record, and the command prints "Not cancelled: the cancel asked at T came too late ..." under
"Switched". A cancel of a job that ended before its handover POST (no handover recorded, the old leader still
leads on its own record) finishes as a rollback: the server's take-back answers ok, with nothing to take back. One source job runs per home
(`local/leader-switch/switch.lock`, which names its switch id, target and, once its begin answered, who started
it) and one target job per switch.

Source job:

1. **preflight**: the old leader runs with the permission (only its process can hand it over), the copy link answers
   (for kind `daemon`: the new machine's daemon says hello with every capability the link uses), the standby copy has
   a complete batch that landed under 5 minutes ago (checked in the candidate's own check, on its machine; when none did, its
   refusal says whether a batch is still on its way: [The preflight from the candidate's side](#the-preflight-from-the-candidates-side)) and verifies without
   drift (the copy link's `verify`, run where the copy is), the copy's config has the
   experiment and the section, a majority of witnesses answers and names the old leader. A witness that answers the
   old leader but holds none of its records (it missed them while out of reach, and a witness that restarted keeps the
   record it had a whole hold from its restart, refusing the leader until then) is waited for first, up to that hold
   and one renewal and 5 s (82 s by default; `source-job.ts` `waitForWitnessesBehind`, the leader's `behind` in
   `GET /api/leader/witnesses`): a handover now would stand on the other witnesses alone, and one of them lost during the
   switch would leave the new leader no majority for its commit and nobody leading until a person's `--resume`. Past the
   bound the switch goes on and its line says so; an old leader that stops leading meanwhile ends the wait and the
   preflight refuses. How the wait ended goes into the switch state (`witnessesBehind`). A home that carries a marker is
   refused before any wait. The server's read of the witnesses takes its turn with the permission's own renewals, so a
   read every 2 s never clears the answers a renewal counts on. Then the
   old leader's server is asked to begin (`POST /api/leader/switch/begin`, the trust rule below; it records who
   started the switch on which machine in its console and in Walnut Health), and the
   **candidate's own check** runs as a target job with `--check` over the copy link: the new
   leader's machine reaches a majority of the witnesses with no leader link and they name the old
   leader ([The preflight from the candidate's side](#the-preflight-from-the-candidates-side)), its disk has room,
   its program is not older than the old one's, no server runs on the new home. The copy link's verify waits out
   an apply of the leader's own periodic batch there (the target refuses a verify while one runs), within the
   check's deadline. Last, closest to the handover, **the standby caught up**
   ([The standby caught up first](#the-standby-caught-up-first)). Any failure refuses with
   the reasons; nothing changed (a refused switch writes no switch state, no marker, nothing in either home).
2. **handover**: the marker `handed-over.json` (state `switching`) goes into the old home
   first, then the old leader's server writes its `handover` record to a majority of the
   witnesses and acts no more (`POST /api/leader/handover`). Before that record
   it makes what must ride the final batch (`before-handover.ts`: today this machine's console
   device, [The old leader's console](./leader-switch-console.md)); one that fails refuses the
   handover. Then the host steps (`handover-host-steps.ts`, the interface the route calls
   host-follow.ts's steps through: `prepareOldMachineAsHost`, `pushNewLeaderDoors`,
   `configureOldMachineHostService`, and `announceSwitchStop` last before the record; after it
   `retellNetMembers` and `dropOwnDaemonDuties`; `undoHandoverHostSteps` when the handover does not happen
   or is taken back). They read this machine's `host_key` (the name the new leader gives it in its `hosts`) and the new
   leader's `leader_switch.machines[].doors` (wss:// or https://); without the `host_key`, or with the steps not
   set (a trial start: a leader's permit sets them, `host-follow-steps.ts`), none runs. A new leader that names
   no doors (a Mac behind a NAT, which dials out) still gets this machine as a host: `prepareOldMachineAsHost`
   and `pushNewLeaderDoors` are about a door and are left out, and `configureOldMachineHostService`, the
   announcement, the retell and the drop run as with doors (the service keeps this machine's witness door and the
   leader relay, which is how that new leader reaches `w-a` over its link to this machine's daemon once it has led;
   its settings carry no `dialLeaderDoor`, so it dials no door, and with no credential file its dialer has
   nothing to dial). The host service listens on
   a loopback port picked as the host-server manager picks one (random candidates in 41000 to 49999, the first
   free one, in the range `src/core/host-server/service-ports.ts` gives both; the same switch asked again keeps
   the port its record names, a record of another switch is not reused). The handover is noted as soon as its
   record stands (`noteHandedOver`: the stop wait starts, and any take-back from here undoes the host steps and
   marks the switch taken back). After the record, `retellNetMembers` is asked again every 2 s until every net
   host took the lists and the new leader is let in (its network id: the `endpoint` of its host key in `hosts`),
   for half the commit window at most a minute. That bound is hard: each call is raced against the time left,
   and none starts with less than 5 s left. Not done by then, the server takes its handover back (the host
   steps undone once the cancel stands; a cancel that does not reach a majority is tried again every 5 s) and
   refuses with 409, naming the hosts; nothing stops, and the same switch id is refused after. The stop wait
   (`stop_wait_s`) counts from the end of the retell's wait, so a short one never runs out inside it. A take-back
   that lands while the retell runs (a cancel by hand) wins: `dropOwnDaemonDuties` runs only while the handover is
   still the route's own, and the undo waits for the retell and the drop in flight (45 s at most) before it gives
   the daemon its duties back. The whole route answers within 140 s, under the source job's 150 s: the steps before
   the record start it only with 45 s left, the retell's wait fits in what is left, and a target side that does not
   start in the rest is taken back. Once the record stands
   and the hosts follow, the server writes the ticket and starts the target job; when it cannot, it
   cancels the handover and leads on. The source job waits (30 s at most) until the
   target job says it sees the handover at a majority it reaches by its own ways.
3. **stop-source**: the switch stop ([below](#the-switch-stop)), asked through
   `POST /api/leader/switch/final-stop`. The downtime starts here. The job keeps the server it asked
   (`stopServer`: its pid and its start, `processStartMark`: the boot id and start time from /proc on Linux, the
   boot time and `ps -o lstart` elsewhere): the server lets its instance lock go before its final batch, so a job
   resumed during that batch finds it by those and waits for its result; a roll back neither cancels nor starts
   the old home while it still runs its stop. A pid that is another process now (after a reboot) is not it, and
   the record goes once the server is seen ended; with no start known, the pid counts only until the commit
   deadline and two minutes. The server answers a resumed job's call "in its switch stop already" before any other
   check (its permission is gone by then). Once the final mark is out, every way on keeps the same record of the
   stop (`afterFinalMark`): its final batch, its `stoppedAt`, and the old home run as the standby. This step, and the
   wait-target and hand-off steps, which a resume or a cancel may reach without this step's end (a cancel that
   finds the mark, a commit that stood before the cancel), each run it; a standby that runs is kept as it is.
4. **wait-target**: until the witnesses show the new leader's record above the handover (the
   commit). A `gave-up` note, a handover that no longer stands, or the commit deadline plus the
   take-back time roll back.
5. **hand-off**: the marker becomes `handed-over`, with the record number and the new leader's
   `leaderDoors` (`leader_switch.machines[].doors`); then the [service role](#service-role) turns replica.

Target job:

1. **wait-mark**: the handover stands at a majority this machine reaches (within 10 s, else it gives
   up; an answer over its host link to the old leader counts for a witness that also has a direct door,
   which the commit takes once the old leader stopped, and not for one reached only over that link), then it waits for the final mark. Every 2 s it reads the witnesses: a record of the old
   leader above the handover (its cancel) means it took the lead back, and the job rolls back.
   It never promotes without the mark, and starts no commit after the deadline.
2. **promote**: the switch claim goes beside this machine's id ([A launcher during a switch](#a-launcher-during-a-switch)),
   any server on the new home is stopped, and the copy becomes the new home (`promote.ts`; `promoted.json` goes into the copy
   first). With no folder at that path it is one rename, so the home is marked from the instant it
   exists. A folder already there (the first switch's target holding this machine's daemon state,
   a switch back's handed-over home) is swapped around this machine's daemon runtime places
   (home manifest `isMachineRuntimePath`: the journal root, leader book, streams and samples an
   installed daemon keeps in `<home>/tmp`): everything else goes to `<home>.before-<switch>`, the
   copy's entries come in, and the daemon's places never move, so it keeps writing them at the path
   it reads while the swap runs (moving them away and back would lose what it wrote by path in
   between). The old `local/` goes last and the copy's first, so the home holds a marker but for
   two renames. Demoting a failed trial swaps back the same way. Its read-only modes become read-write, and
   the old machine's paths are rewritten by the rule table ([Paths](#paths)), among them the
   applied-ops ledger's `home` column (without it every op id the old leader applied would
   apply again on the new one: the rehearsal shows it) and `standby.dir` (the new leader's
   batches go to the old machine's standby folder, for the switch back). Sends the old leader had begun and not settled
   (mail rows `sending` or `unknown`) are listed as "outcome unknown".
3. **trial**: an offline self-check (every file of the batch at its size, every database
   through integrity_check with the old home's row count, no path of the old machine left
   that no rule keeps: [Paths](#paths)), then the new leader starts with `WALNUT_LEADER_TRIAL=1`: it never asks for the
   permission, so every outward door stays closed, and every gate reads the boot policy's
   trial column ([below](#the-trial-column)): HTTP, the databases and their migrations, and
   nothing else (no plugin, standby copy, session, timer, routine, git job or outward work);
   its version must read the data, the
   old home's newest task and a note must read back through its API (the same read-back as the
   restore drill's boot check, `src/core/trial-start/read-back.ts`: the note is the first one under
   the vault root, `artifacts/` once the notes moved into the one tree, `notes/` before). Then it stops. A
   resumed trial skips the size and row comparison (its server may have touched the home), and a dated copy
   of `config.yaml` missing from `config.yaml.history/` (the trial server's config write moves a repeated
   version to the front and deletes its older copy: `config-history.ts`); every other file must be there.
4. **commit**: the new leader starts for real, told the handover's number: its own `renew` on
   top of the handover reaches a majority (a `grant` once the handover ran out at the
   witnesses, for a long trial). From here the old machine's `mayAct()` is false for good and
   the new one's is true; `promoted.json` becomes `led`, and the new home's `local/leader-switch/history.json` names
   the switch (for `--back`).
5. **role**: the [service role](#service-role) turns leader, on the promoted home.
6. **start-target**: the new leader opens its doors. The downtime ends when it says it may act
   (measured from the mark's `stoppedAt`). The switch claim is removed.

Any failure before the commit (a trial that fails included) rolls back, each job on its own. The
target job stops the new leader's server first, so what the witnesses hold next is final; when
they show its commit the switch goes forward instead. Otherwise it demotes the tried home
(`<home>.trial-failed-<switch>`, the folder it displaced comes back), builds the standby copy again
from its chunks, removes its claim and writes a `gave-up` note. The source job, when the old
leader's server still runs, has it cancel its handover and lead at once (a handover and a cancel
never both stand).

Once the commit's server ran (`commitStartedAt`), the new home may hold what that server wrote and sent: it is
moved aside only on a read that shows the commit never stood (`flow.ts` `commitOutcome`). The target job stops the
server first, then reads the witnesses and the server's own log of its permission (`may-act.jsonl` in the new home,
its boot or lease lines since the commit's server started):

| The witnesses show | Its server held the permission | The target job |
|---|---|---|
| its commit (a record of the new leader above the handover) | either | goes forward |
| no record at a majority (none answers, or they disagree) | yes, record N | goes forward on record N (`commitSeen`): the commit stood, its renews were cut part way |
| no record at a majority | no | stops with the new home in place (`held`, a `held` note, exit 1): not known whether it committed; `--resume` goes forward over it |
| the handover, or another record, at a majority | yes | stops with the new home in place: a person decides |
| the handover, or another record, at a majority | no | rolls back: its commit never stood (a record that stood at a majority is above anything a majority shows later) |

Before the commit's server ran, any failure rolls back as before. While a job is held, a machine that keeps a
witness of the list keeps its door up: the switch's trial server (every outward door closed, it never leads) runs
on the held home, and `--resume` stops it first. `--resume` on a held job decides again from what the witnesses hold
then. Held on a read that says nothing (no record at a majority, its server never held the permission), a switch
(not a takeover) past its final mark goes forward: it starts its commit again with no window (runtime commitKind
`forward`), which renews on the handover, or grants over a split where every record is the handover, this machine's
own, or below the handover, each witness taking the grant only once what it holds ran out. That loses nothing (the
new home holds all the old leader wrote before its final mark) and makes no second leader: the old leader's server
stopped at its final mark, its `--cancel` never leads over a read that says nothing, and any record of it above the
handover (its cancel, or its grant after a rollback) keeps the forward start from granting
(`split-records-model.test.ts` walks it: never two leases, never a takeover, nobody stuck; a forward over the old
leader's later records takes over, its red control). The restore step never moves the home aside once the log shows
the permission held. The
remote rehearsal of 2026-11-29 (mac-shaped) is the case it covers: the new leader's first renew stood on two of three
witnesses and its doors opened for a minute, then one way went down and its permission ran out; the job read no
majority and moved the home aside, while the witnesses (the handover on one, its records on two) kept the old
leader from leading again. `tests/core/leader/switch/commit-unseen.test.ts` walks every history of the commit's
records over three witnesses with the witnesses' rules: neither this rule nor the old leader's cancel ever gives up
a commit that stood. Once it stopped no process can cancel (the record was its process's): the
marker is removed and the old leader starts again, **with its doors closed until its handover
runs out at the witnesses (up to a minute)**, then grants itself, within 113.3 s of its boot (its first
read of the witnesses) with the default clocks ([Restarts](#restarts)). Nothing was lost: the old home was never changed.

Defaults: `commit_window_s: 300` (from the handover to the last moment the new leader may start
its commit; the final batch and its mark must end inside it, a mark dated after it is refused, no
commit start begins after it, and the commit start itself stops renewing on the handover at that
moment (`WALNUT_LEADER_SWITCH_COMMIT_UNTIL`); one already running gets 30 s more to reach its majority;
the deadline is the old leader's clock read on the new leader's, so the two machines' clocks must agree
to within seconds (NTP): a skew moves the window's edges by as much, never who leads, which the
witnesses decide), `stop_wait_s: 120` (the old leader's server cancels
its own handover when no switch stop came this long after it, so a source job that died after the
handover leaves no machine without a leader for long; a stop asked later is refused).

**Who may begin a switch.** The old leader's server takes a begin for `to` only when `to` is a
machine of `leader_switch.machines` and holds this leader's standby target (its `standby_dir` is
where the batches go). A begin forwarded by another machine is taken only from the machine it
goes to: the host link it came over must be `to`'s, by the machine id that link's daemon said in its
hello, or by the leader's own name for the host (its `hosts` key) when `leader_switch.machines` gives
that name as `to`'s `host_key` (the same two names the standby host check accepts; a daemon's hello id
is its account's machine id, which is not the permit's id where `WALNUT_MACHINE_ID_FILE` names
another, as in the rehearsal) (`final-stop.ts` `beginRefusal`, through `switch-link.ts`, which also
checks the copy link answers). Both names are read off the DaemonConnection the stream arrived on; nothing
the request says about where it comes from counts. One forwarded begin at a time: a second one while the
first is between its checks and its job is refused. The relay door keeps the begin on disk before it starts
the job (`local/leader-switch/forwarded-begin-<id>.json`), so the job's own begin on loopback reads who began it
even when the leader's server restarted in between; what that loopback request says is never taken for it. The
file goes when the source job ends with its switch over (or never begun), and at the next boot of a home that may
lead for one whose job died first (a handed-over home is left as it was). Either way the
leader's console (its log) and Walnut Health record who began it on which machine
(`Started by the switch command on machine-a`, or `Started by machine-b, forwarded by its replica`),
and the source state keeps it (`startedBy`, shown by `--status`).

### Running the command on either machine

On the machine that leads, `walnut leader switch --to <machine>` starts the source job (above). On the
machine that will lead, the same command with `--to` naming that machine itself (or `--standby-dir <its
standby_dir>`; on a machine's own home that may lead, with no handed-over marker, `--to` itself is the
leader's command, which says it leads already) does three things, none of them a step of the switch (`candidate-command.ts`):

1. the **candidate check**, there, in the command's own process (the target job's `--check`: its copy, its
   disk, the witnesses it reaches with no leader link). A refusal changes nothing anywhere;
2. the **begin**, over that machine's own host link to the leader ([The leader relay](#the-leader-relay)):
   `POST /leader-switch/begin {to, switchId}`. The leader applies the trust rule above, records the begin,
   and starts the source job on its own machine, detached, with that switch id (`startSourceJobFor`, the
   command's own way to start it there). The source job then runs exactly as when it is started on the
   leader: its preflight asks the loopback begin again, which answers the recorded `startedBy`;
3. it **follows**: the source job's lines over the same link (`GET /leader-switch/job`, printed as
   `[on machine-a] ...`) while the leader runs, then its own target job (state and output under its standby
   folder) until it ends. Exit codes as on the leader: 0 switched, 1 refused, 3 rolled back, 4 a job died.
   The command ends with its target job: the source job's last step (the hand-off: the old home's marker,
   its service's replica role) runs on the old leader's machine after its server stopped, where this
   machine no longer sees it. So the command's last line says so:

   ```
   Switched: machine-b leads.
   machine-a still has its final hand-off step (its old home marked handed over, its service set to follow this
   machine): check it on machine-a with `walnut leader switch --status`
   ```

Where the machine has no link to the leader (no host service of this Walnut runs there, so no relay socket),
it says so and names the machine to run it on, and asks nothing of anyone:

```
leader: this machine has no link to the leader machine-a (no Walnut service of this Walnut runs on this machine
as a host of the leader (no relay socket .../leader-relay/<16 hex>.sock)): run `walnut leader switch --to machine-b`
on machine-a, the machine that leads
```

`--resume`, `--cancel` and `--status` stay per machine, as before.

### The leader relay

A machine that is a host of the leader runs this Walnut's host service (`walnut web --replica`), whose
follower link to its own daemon can open a stream to the leader. With the experiment on in its config
copy, the service listens on a unix socket, `<daemon dir>/leader-relay/<sha256(walnut id), 16 hex>.sock`
(0600 in a 0700 dir: only this account connects, as with the host call entry), and splices each connection
into one stream `link.openStream('primary', 'leader-relay')` (`src/replica/leader-relay-entry.ts`). The
leader's DaemonConnection hands a stream of that purpose to its **relay door** (`leader-relay-door.ts`), never
to its tunnel port, with who it came from as that connection knows it (its key of the host, the machine id of the
host daemon's hello): so nothing a host's public listener forwards (purpose `web`) reaches the door, and the caller
is known by its link. The door answers, one request per stream:

| Path | What |
|---|---|
| `POST /leader-switch/begin` | the forwarded begin (above) |
| `GET /leader-switch/job?switchId=&from=` | the output of the source job that begin started, whole lines from a byte offset, whether it runs, its step; only to the host link the begin came over (another gets the 404 of an unknown switch) |
| `GET /leader-switch/whoami` | the machine id of the leader (only while it holds a permit that is no trial): the one machine whose witness the `host-link` way asks there. A process keeps the answer of a socket for 30 s, and after none does not ask again for 10 s (the target job probes every 2 s) |
| `POST /leader-witness/challenge`, `/request` | this machine's witness door (`witness-door.ts`, the one the capability `witness-door` opens), proven with the witness's own key |

With the permit not running, the DaemonConnection destroys such a stream before any switch code loads. Every
process of the candidate's machine (the command, its check, the target job's probe) reaches the door by opening
that socket: none builds a link (`leader-relay.ts`, the opener injected everywhere as `StreamOpener`, so the
transport does not care how the stream is made). No new key, no new ssh, no public door, no daemon change.
Every request over it is bounded by `requestOver` itself (`src/core/host-server/request-over.ts`): idle time with
nothing moving, its stream destroyed. http.request's own `timeout` option never fires on a stream handed over
already connected, so a leader that takes the stream half way through its stop and never answers would hold the
caller (a target job's wait for the mark, the command's polls) for good. A second bound covers the whole call,
10 times the idle one (`TOTAL_FACTOR`), so a peer that drips a byte just inside the idle bound cannot hold it
either, while a long transfer that keeps moving still has room (10 minutes for a 60 s put).
A service that cannot serve it (a daemon dir too deep for a unix socket's 103 bytes, say) logs why once per
reason and writes it beside the socket (`<socket>.why`); the command there reports that reason instead of
"no relay socket".

**The leader relay ends at the stop.** It is the leader's server's own link: at its switch stop the server closes
every host link, so the way is gone before the new leader's commit. A witness reached only over it counts for
the check's reading, never for the commit: the check refuses when a majority needs it (`commitReach` in
`witness-reach.ts`), naming the witnesses and why:

```
the new leader reaches a majority of the witnesses only through its host link to the leader (w-a), which closes at
the old leader's stop, before the commit: without it 1 of 3 answer (2 needed). This machine needs a witness of its
own, or direct doors to a majority: ...
```

This is what a switch back to the Mac meets in the lead's layout (the Mac keeps no witness, the dev machines'
doors are not reachable from it): the leader's machine's witness over the relay plus the companion is a majority
while the leader runs, and the companion alone after its stop. The preflight therefore refuses it. A door the
leader's server serves to its hosts in another way (a host-dialed door included) ends with that server at the same
stop, so it does not close this either. The segment that does is the [witness relay](#the-witness-relay): the other dev
machine's witness through the companion's door, over streams that machine parked there itself; it stands after the stop
and counts at the commit. With it configured the preflight refuses such a switch still, in this phase, for its own reason
(`relay_commit` off).

### The copy link to another machine

With `standby.host` set, the standby copy lives on that host (a machine in `leader_switch.machines`
named by its id or `host_key`, `standby.dir` its `standby_dir`) and the copy link is kind `daemon`
(`peer.ts` `DaemonPeer`): the old leader's server holds it, its own host link to the new machine's
daemon, the same link the periodic batches travel. Only existing capability-gated daemon commands
cross it:

| What | Command |
|---|---|
| batches (periodic and final) | `fs.writePart` of the batch, `walnut standby receive` there (`exec.script`), as `RemoteStandbyTarget` |
| the ticket, the final mark, a cleared check report | `fs.write` with `atomic` (fsync, then rename: `fs-write-atomic-v1`) into `standby_dir/switch/` |
| the check report, the target state | `fs.read` |
| the target job (and its `--check`) | `exec.run` with `detach` and `endGroup`, job id `hx-leader-switch-<id>`, the machine's `env` from `leader_switch.machines` as an `env K=V` prefix. A second start answers `job_exists`: the daemon's list of its runs (`exec.list`, never the job's output) says whether it runs, and one still running or ended at `done` or `rolled-back` counts as started; one ended anywhere else (killed, the machine restarted) runs again under `hx-leader-switch-<id>-r<hex>` and resumes from its state file |
| verify | `walnut standby receive verify` there (`exec.script`), as `RemoteStandbyTarget.verify` |

The preflight asks the daemon's hello first and names each capability it lacks
(`DAEMON_PEER_CAPABILITIES`: fs-write-part-v1, host-script-v1, host-exec-v1, host-exec-group-v1,
host-exec-detach-v1, fs-write-atomic-v1). A call that loses the link is tried again on a new one
for up to 2 minutes; a refusal from the daemon is never retried. The begin rule (`beginRefusal`)
also checks that the machine starting the switch has a `host_key` that `config.yaml`'s `hosts`
names (the new leader dials it back as a host). The ticket names the new machine by its `host_key`, or else by
the name this leader's `standby.host` gives it, for the session hosts step ([Paths](#paths), where a session runs).

The routes that read the copy link answer within a deadline: `GET /api/leader/switch/target` within 10 s
(502 naming the link when it does not answer) and `POST /api/leader/switch/check` within 150 s in all (its
link, clearing the last report, the verify, the job, its report). A last report that cannot be cleared stops
the check (an old report would otherwise be read as this one's), and the peer is closed however it ends.

The trial's checks run in the target job, on the new machine, against its own copy: before the
promotion rewrites any path the job reads the copy's row counts, newest task and a read-back note
(`readCopyFacts`, kept in the target state so a resumed job compares the same facts), and the
offline and online checks compare the promoted home with those. Neither job reads the other
machine's files by path. The promoted home's `standby` points back at the old machine
(`standby.host` its `host_key`), so its batches go the other way over the new leader's link.

### The standby caught up first

The final batch runs with the old leader stopped, inside the commit window (`commit_window_s`, 300 s), and carries
what changed since the standby's last batch. A standby that is behind would make it run past the window: the
switch rolls back after minutes without a leader (a 20 GB rehearsal on 2026-11-24: the batch before the
handover had sent 1.35 GB in 45 s, the copy link was then 20 Mbit/s, so about 540 s for as much; the
preflight passed, the final batch was cut at the deadline, and nobody led for 6 min 9 s).

So the preflight's last step (`POST /api/leader/switch/catch-up`, `catch-up.ts`) has the leader, still serving,
take its own standby batches back to back (the standby runner's: one under way is joined) until one takes at
most **the budget B** the switch's timeline leaves a batch. That batch's time is about what the final batch will
take: the runner keeps batching meanwhile, so the final batch carries the writes of about one batch and its
interval. A batch that found nothing changed counts by its time too: the final batch ends on such a pass.

The commit window W runs from the handover to the new leader's commit, and the final batch's deadline is that
commit deadline, so every step after the handover is in it:

| Term | Time | Where |
|---|---|---|
| the new leader's job says it sees the handover | up to 30 s | `source-job.ts` |
| the last look before the stop (below) | at most B | `catch-up.ts` `lastLook` |
| the stop's teardown before its final batch | 10 s (bounded by its shutdown steps, 7 s; measured 0.1 to 1.3 s at a load of 70) | `server.ts` `stopServer` |
| this server's writers settle | up to 30 s (at most W / 10) | `server.ts` `SWITCH_STOP_SETTLE_MS` |
| the final batch: a pass with what came, one for a late writer's last write, the unchanged pass | 3 B | `final-stop.ts` |
| the new leader's promote, trial and commit | 30 s (about 15 s at 20 GB between machines) | `target-job.ts` |

So B = (W - 100 s) / 4: **50 s of 300 s**. A window of 100 s or less leaves no batch any time, and every switch
is refused here. Refused, with the batches' times and sizes, when:

- no batch takes at most the budget within one commit window of catching up (a batch still running then is not
  waited for: it goes on in the background, the leader keeps serving);
- two batches in a row are over the budget and the later one grew by a tenth or more (the writes outpace the
  link), or both found nothing changed (the walk of the home alone is over it);
- three rounds in a row are void (each the runner's batch with its own retries; a second apart);
- the leader takes no standby batches, or a history rewrite or gc of the data repo runs (minutes; the stop
  would end it part way).

**The last look.** The leader may still write between the catch-up and its stop (a large recording, an import,
while the new leader's job gets ready). So the switch stop (`POST /api/leader/switch/final-stop`) takes the same
rule again, within one budget, before it answers: a standby that fell behind refuses the stop with nothing
stopped and the doors never closed, and the source job takes the handover back (the old leader leads again at
once). Without it, a final batch past the window would roll back only at the commit deadline.

A refusal here stops nothing: no handover record, the doors stay open; run the switch again once the copy is
current (the periodic batches keep sending).

### The switch stop

The old leader's server ends itself for the switch: an API call, never a signal (a signal is the
ordinary planned stop). In order (`server.ts` `stopServer`, `final-stop.ts`):

1. It takes the stop (`beginSwitchStop`: the handover of this switch stands and no stop or
   take-back began before; the two are decided synchronously, so they never both run) and answers 202;
   the stop starts whether or not the caller reads the answer. `walnut web` gives it its usual bail plus
   the commit window: the teardown's steps stay inside the usual bail, the window is the final batch's,
   and the one step after the batch (the permit's release) is budgeted against the widened bail
   (`extendShutdownBail`, `shutdown-steps.ts`). A take-back (a cancel by hand, the stop wait) is refused while the stop runs; one
   that could not reach the witnesses lets the switch wait for its stop again, and the stop wait tries
   again every 5 s.
   Before it takes the stop the server holds the copy link (`peer.hold`, within 10 s, never past the commit
   deadline): the stop's teardown of every host link leaves it open, and nothing dials a new one in a stop.
   Not held, the server does not stop at all (the stop is abandoned and the switch waits for its stop again).
   Every stop given up after the 202 (no link held, a session in the data home that does not stop, a stop
   this process cannot start) writes its reason to `local/leader-switch/final-stop.json` (`abandoned`,
   `final-stop.ts` `abandonSwitchStop`): the server leads on, so the source job waiting for it to end reads
   that at once and rolls back with the reason, instead of waiting out the commit window for a process that
   never ends (2026-11-30: 361 s, "did not end its switch stop", the reason only in the server's log). A
   resumed job asks again; the new stop clears the old reason (`tests/core/leader/switch/source-abandoned-stop.test.ts`).
   Held, a command over it fails at once when the link is down and is cut at the commit deadline (none starts
   after it), so no wait of the stop outlives the deadline.
2. Its doors close and its stores close, as in a planned stop. A switch stop writes no
   release record: the handover is the last record of this process. At the stop's start (before its
   first await) this server's own writers of the home that outlive an ordinary `stop()` are stopped
   (`server.ts` `stopWritersForSwitch`): no git of this server starts under the home any more
   (`git-children.ts`); a git child that holds no lock (the auto-commit's large-file lane, `hash-object
   -w`) ends at once, one that may (an add, a commit, a gc) gets 30 s (a tenth of the window at most)
   and is ended after it; the auto-commit makes no last commit (the next leader commits what is left at
   its start); a forked history rewrite is waited for the same budget, never ended part way (its own git
   children are outside this server's quiet; none starts once the handover stands, its door refuses); the
   standby's periodic batches stop (its side here writes only `tmp/`; an apply of its last batch on the
   other machine is waited out by the final batch).
   Right before the final batch the server waits for them; one still at it past the budget is named in
   the refusal. Every other stop of `stopServer` leaves at most one short store write in flight (a tick
   already past its check), which the final batch's next pass carries:
   `tests/core/leader/switch/switch-stop-writers-ratchet.test.ts` classifies each stop of `stopServer`
   that is not awaited and pins every git child and fork outside `git-sync.ts`, and fails on a new one.
   The leader's clocks and event writers that no stop of `stopServer` reaches (started with their handle
   thrown away, `void import(...).then(m => m.startX())`, or run on a host link's events) stop as one at
   the same moment: `stopWritersForSwitch` first calls `stopLeaderClocks()` (`src/lib/leader-clocks.ts`),
   and each of them asks `homeWritesStopped()` at the top of its tick or handler. Among them: the
   delivery retry (the session queue, every 60 s), the session requests sweep (every 60 s), the PR watch
   (tasks, every 30 s while CI runs), usage collect, the held and coalesced notices, the user asks, the
   offline journal's handover and every unsolicited event of a host link, on its main socket and its bulk
   socket (replies to this server's own commands and the copy link's streams still come in), the session
   title sweep, and a plugin's writes (its tasks, config, router items and data files, from its own timers
   too). A host keeps what it sent (its journal, its retries) for the next leader. The same ratchet finds every `setInterval` and
   `runPeriodic` under `src/`, every `setTimeout` that arms its own function again, and every module
   `web/server.ts` starts with a `start*` function, wherever they are (`tests/core/leader/switch/clock-table.ts`):
   each is gated, stopped before the final batch, or writes no leader data, and a new one fails until it is
   classified. Event handlers, and timers armed again through another function, cannot be told from a
   one-shot by their text: those are a short hand list (`EVENT_GATES`).
   `tests/core/leader/switch/final-batch-live-writers.test.ts` runs the real delivery retry (a row whose
   delivery keeps failing) and the real PR watch (a running CI) beside real final batches: with the gate
   off the home changes at every batch and the window ends in a refusal; with it the second batch finds
   nothing changed.
3. **The final batch**: first the sessions' records (below, "Sessions in the data home"), then standby batches of the stopped home until one finds nothing changed (a
   void batch is tried again after 250 ms, the pause doubling with each void one in a row up to 2 s; one the
   target refuses while it applies this server's last periodic batch, after 1 s), ending 30 s before the commit deadline (the new leader's promote, trial
   and commit, `catch-up.ts` `PROMOTE_TRIAL_MS`), then a verify pass. A writer that lands
   after one batch is in the next: the mark names only a batch that found nothing changed. Out of time,
   its reason says which: the final batch did not finish within the window (what it had to carry was too
   much for the link), or the home still changed at the deadline, by this server's own writer named
   (past its budget) or else by a writer the stop did not end (a write already past its gate, or
   another process on this machine).
   A copy link that can carry nothing more in the stop (`peer.lost()`) ends it at once, before the next batch
   (within the 2 s pause at most), with that reason: the held connection reads down (no dial brings it back
   in a stop), a link that does not say whether it is up lost a command, or the link was closed. A cut of the
   connection's upload channel is no such loss: it dials itself again and the next batch goes. Before this,
   2026-12-02 under load 120 to 195 on 48 cores, 766 to 916 batches each failed at once until the window ended.
4. **The final mark** goes over the copy link into the target's `standby_dir/switch/` (the
   batch number, `stoppedAt`); the result also goes beside the old home's switch state
   (`local/leader-switch/final-stop.json`, machine data, never batched), for the source job.
5. It closes its host links and exits.

A signal during the final batch aborts it: no mark is written, `walnut web` exits within 30 s (under
the launcher's 60 s before KILL), and the switch rolls back. A crash in it leaves no result: the
source job says the old leader died before its final batch, and rolls back. An ordinary planned
stop is unchanged: it writes its release first and sends no batch. The one-machine flow uses the
same path (the CLI's own final batch after the stop is gone).

### Sessions in the data home

Main, Ask Walnut, the routines, trigger deliveries that fall back to the home, console subagent runs and every fork of
these run their CLI with the data home as its folder. Such a CLI writes into the home, so it cannot stay on the old
machine once the leader moves: the old home must not change after the final mark. The class is chosen by folder
(`home-sessions.ts`): every row of the leader's own daemon whose folder is the home or under it, by folder (`/a/b`
holds `/a/b/c`, never `/a/b-c`). A VP or lead runs in its own task folder and is not in it.

- **Stop, first step of the switch stop** (before the server goes down, the marker already says `switching`): each row
  gets its plan (`leaderSwitch`: move, or end with why, and the engine folder its records are in); a running turn is
  stamped as a restart loss (cause `leader_switch`). Every row of the class that is not archived is stopped through
  this machine's own runtime, whatever its record says, `stop {reason: 'leader_switch', stopRequestId, home}`: the
  runtime turns its cron supervision off (no fence: the marker refuses starts) and answers once the process group is
  gone (an ACP worker by its own strict stop), or at once when it runs nothing. Nothing is force killed: a CLI that does
  not end within its budget (at most 30 s) fails the stop, named, and so does one the runtime holds with no record of
  who started it. A scan of this account's processes whose folder is in the home (server side: `/proc`, or `lsof` and
  `ps` on macOS) fails the stop on any process whose pid is a row's or whose command line names a session of the
  class, and names anything else; a scan that cannot read the processes fails it too. On macOS `ps` says which processes
  there are, so one whose folder `lsof` was refused is never taken as gone: a session's fails the stop, others are counted. This is the one exception to
  "a switch stop keeps CLIs like a deploy stop".
- **Held, starts refused**: from the marker on, a message for a session in the home is held, not started; the daemon
  twins' `start` and `acpStart` refuse a folder in a marked home (`HOME_HANDED_OVER`, naming the machine the lead went
  to); routine placement does not pick the old leader's handed-over home on that machine (`moved-home.ts
  handedOverHomeOnHost`). Restart recovery and the message queue leave a session the switch holds
  (`sessions/switch-hold.ts`).
- **Records** (the engine's own: transcripts, subagent transcripts, large tool results, the folder's memory, the task
  list; a session the history archive compressed travels as it is, `<sid>.jsonl.gz` and its manifest, and opens in
  the new folder) travel with the standby copy into `<standby dir>/carry` ([Standby copy](./standby-copy.md), a carry), never
  into the new machine's engine dir before the commit. The final batch sends them until unchanged before the home's
  (they stand still once their sessions stopped; the home's batch is the last thing before the mark, so a late write of
  this server lands in a batch or makes another one), and the final mark names that batch; the new leader refuses to promote without it. The catch-up before the
  handover and the last look count the carry that rides each batch, so a carry that has not caught up (the first one
  sends every record: 2.2 GB in 10,448 files took 105 s on one machine's disk, a link is slower) refuses the switch
  before anything stops, saying the records' size, how the carry stands and about how long sending them takes. That
  size is counted asynchronously, by what a batch takes, and up to 50,000 files (past that it says "at least"). A
  folder under the home that is a link out of it is not the home's: its session ends instead of moving, and its
  records are never carried. At the density of a real home (653 rows, 2.2 GB of records with 12 subagent transcripts
  and 3 tool results a session: `scripts/leader-switch/measure-home-scale.ts` on synthetic data) the stop of the
  sessions took 1.6 s, the final carry 2.9 s, and counting the size 0.24 s.
- **Promotion** moves each row (archived ones too) to the same place in the new home on the new leader's own daemon
  (the place the old leader's stamp names), or ends it on the old machine with why (another engine, a machine runtime
  folder, a folder name longer than Claude Code names a folder by, a folder that leads out of the home).
- **After the commit** the new leader places each session's records, from the folder the old leader named, under the
  new folder name. It never overwrites: a transcript that is a byte prefix of the carried one (left by an earlier
  switch) is set aside as `.before-<switch>`, another transcript ends that session; an older memory note, sidecar or
  task file there is set aside the same way and the carried one, the newer, takes its place. A session whose
  transcript the old machine kept but that is not in place afterwards ends with why, and the carry stays. Then the
  held messages go out, a supervised idle session starts idle (its CLI rebuilds its session crons) and the interrupted
  turns resume. The session's next message carries one notice: its folder moved from the old machine's X to the new
  one's Y. The placement waits for the commit and is tried until done; while it is not, the sessions stay held and
  the switch's notes say why (`sessions-held`).
- **Rollback:** the marker goes first, then the old leader turns supervision on again where it was on, releases the
  held messages and resumes the turns in place (at its boot, or in the running server after its take-back). A
  re-enable that fails keeps its session held and is tried again until it stands, named in the switch's notes.
- **Preflight** says how many move and which end, with why, in the switch's step log.

Not carried: `file-history/<sid>/` (checkpoints keyed by the old machine's absolute paths: rewinding an edit made before
the switch does not work after it), `session-env/`, debug logs. A process that is no session (a `host_exec` command, a
trigger check script, a terminal) is not stopped; what it writes in the old home after the final batch stays there.

### Org nodes follow the leader

A VP or lead runs in its own task folder, outside the data home, so the switch itself leaves it where it ran: on the
old leader's own daemon, which is a host of the new leader now (the row's host key is the old machine's,
`session-hosts.ts`). Once the switch committed, the new leader moves each such node onto its own daemon, one at a time
(`src/core/org/agents-follow.ts`, started by the boot right after its engine switches resumed, only with this
experiment on). The server runs from `promoted` on and the commit may land after that boot: the job waits for it
(`committedHere`, as the moved sessions' records do), and a rollback or a stop ends it with nothing moved:

- **Which:** every lead (a VP is one) whose conversation is on the old machine's host key. The promotion records that
  key (`promoted.json` `oldMachineHost`: the target's reverse standby host). Main and the other sessions in the data home
  moved with the switch ([Sessions in the data home](#sessions-in-the-data-home)); a router's area conversation runs on
  the leader's own daemon already and is not moved; any other task stays where it runs.
- **How:** the task move (`task_move`, `engine-switch.ts`) to this machine's own daemon, with Claude Code's own records
  (`carryRecords`, `src/core/transfer/engine-records.ts`): the folder's memory placed under the new folder (a file
  already there is set aside as `<name>.before-<move>`, never written over; `MEMORY.md` keeps the lines only the target
  had) and checked by sha256; the old session's raw transcript, its subagents' transcripts and tool results, and its
  task list in the move's folder; the open task items, the plans and pictures the conversation names and its own
  crons (CronCreate) named in the new session's context; the folder's `.claude/scheduled_tasks.json` on the new host
  and set aside on the old one once the new session holds the task (only when the new folder has none of its own, or
  the same: a different one there keeps the old host's where it is, said in the context). The archive's copies (the
  sidecar, pictures) stop after 90 s, as the task's messages wait meanwhile; the rest stays on the old host, named.
  Not carried pieces are named, never silent; this server's stop ends the carry and pauses the move for the next boot. The
  move's transcript that cannot be written stops the move. The new session starts with no message: the node's next
  message reads the carried context (a new session id, the conversation as text: tier 1 of the design).
- **The second tier:** with the `move_resumes_transcript` experiment on, the new session continues the old
  conversation itself. It and `move_carries_engine_data` kept their own switches until a real Claude Code session had
  moved on a deployed build over a copy of the person's data (Walnut VP, 2026-11-29); that run passed, and "Every
  experiment on" now turns both on. Carrying the records is on by default since 2026-12-30. The archived transcript is also placed under the new folder's engine name
  (`projects/<F(new)>/<old id>.jsonl` on the target: never over a file there unless it holds the same bytes, which only
  an earlier try of the move leaves) and checked by sha256, and the new session starts as
  `--resume <old id> --fork-session --session-id <new id>` (`startSessionForTask` `forkedFromSessionId`). Its context
  says only where it runs now and what came along, never the turns again (`renderResumedMoveContext`). Only on a
  Claude Code version checked to do it (`MOVE_RESUME_VERSIONS`: 2.1.322, 2.1.355 and 2.1.356, read from the target host's engine probe),
  through the CLI start path (not the SDK session server, which would start a fresh session; a host that judges its own
  starts forks once its build takes what this server read of the old session, `StartBundle` `sourceScope`), and never
  for a scoped conversation; any other case, or a copy that could not be placed, moves as the first tier and the log
  says why. A move asked with `same_conversation: true` (`task_move`) takes this tier without the experiment, and where
  it cannot it is refused (409 `conversation_not_continued`), before the old session stops when that is known by then. Checked on the real CLI with fake data: an idle fork of a placed copy, started
  the way the runner starts it, answers from the old conversation under the new id; with no copy in place the CLI ends
  at once ("No conversation found"), which is why the copy is checked before the start. The CLI writes a fork's own
  transcript only with its first line, so a moved node whose CLI ends before its first message (an idle timeout, a
  restart, another switch) has none: its next start forks again from the placed copy (`untouched-fork.ts`, for every
  fork that never wrote: a lane, a side thread, a rewind with its cut), never an empty conversation under its id. A
  start with no message (Restart, a mode change) does the same for a fork that never ran a turn, so the CLI never ends
  on "No conversation found". The
  session server path refuses a move's fork (the move fails, the old session is the task's again, the next try goes as
  text). A history read of the moved session reads the old session it replaced (`supersededBy`) where the fork was
  made first (the placed copy in its folder), and on the old host only when nothing is there (`fork-prefix.ts`).
- **Order:** one new move at a time, never beside one that runs; an idle node before one in a turn, whose move waits
  for the turn's end (the engine switch's own wait), never cuts it, and holds no other node up meanwhile (so once that
  turn ends, its move may run beside a later node's). A trial server never runs it. The old machine's link is waited for first: never a move
  from a "lost" host, which would leave the work behind. A node that could not move (refused, or after three tries of
  a failure that may pass, by its refusal's code) stays on the old machine, working as before, with why. A node whose
  conversation cannot be read is never taken for one with none: it stays queued and is looked at again a minute later,
  and stays (with why) only after three rounds; a server that stops meanwhile writes nothing, so its next boot looks
  again.
- **Never two of it:** a start whose answer was lost is stopped through its owner before the old session comes back
  (`engine-switch-records.ts stopInDoubtStart`); until its owner confirms, the move stays in flight: no message goes to
  either session (they wait on the old one, held for the move) and the task starts nothing. A boot that finds such a
  start of a cut move holds the move in flight the same way (`holdInDoubtMove`): its rows stay with it, never put on
  the old session by the sweep. The boot also stops a cut start the run had already let go of (its id only among the
  task's `legacy_session_ids`), for every switch, not only these: one it cannot stop now fails a plain switch instead of
  running it again beside it.
- **Stops on the old machine:** the new leader stops a node's old CLI through the old machine's daemon, which takes
  it only from the same Walnut (the home move the switch declares there). The switch's trial start therefore
  delivers no queued message (the session runner's startup recovery is off in a trial): a trial that sent one to the
  old machine's daemon did it from a home not declared there yet, that daemon kept the new home as a Walnut of its
  own (`own_record_same`), and refused every later stop of its sessions as another Walnut's (`other_walnut`).
- **Record and status:** `local/leader-switch/agents-follow.json` (machine data, never copied): each node's state,
  so a restart goes on where it was; `walnut leader switch --status` prints it (`agents`: state, outcome, code), and
  `GET /api/leader/agents-follow` answers it with the switch it belongs to (`promoted.json`) and this machine's name.
  The route answers while the permit runs or the experiment is on (read only, two file reads), else 404. Besides its
  `why` words each node carries fields a reader takes as they are: what it waits for (`wait`: the old machine's link,
  its turn, a retry, a read again), how a node that stayed ended (`outcome`: not moved, no move needed, not known) with
  the move's `errorCode` and `oldStopped` (the move had stopped its old session before it failed: back on it, versus
  refused before, still answering there), where its session runs (`host`), and for a moved one whether it continues
  the old session or got it as text (`session`) and Claude Code's records: came (`records`: the memory count, and
  `stayed`, each piece left on the old machine by kind and name), none came (`recordsNotCarried: 'host_lost'`), or no
  such field (an older record: not known, never "none came").
- **Settings card:** Settings > Phones & Cloud shows it as one row under "Your Walnut runs on", "Agent move progress"
  (`web/src/components/settings/sections/cloud/AgentsFollowCard.tsx`, its words in `agents-follow-model.ts`): the
  switch, the progress or when it was done, the records short, and one status in the worst tone; Details opens every
  node in the Settings detail dialog, with Open agent for each that ended without moving. It reads every 5 s until the
  record is done; a read that fails keeps the last one marked "not live", and five minutes of them are logged once as
  an error (Walnut Health, no popup: `POST /api/leader/agents-follow/unread`). No card with the experiment off, on a
  server without the route, without a switch that made this machine the leader, or with no VP or lead to move.
- **Back:** a switch back moves them back the same way; the memory the folder had there is set aside, never lost.

Rehearsed with real servers and daemons and the mock CLI (`scripts/leader-switch/org-follow-rehearsal.ts`, with
`org-follow-records.ts`, `org-follow-console.ts` and `org-follow-faults.ts`):

- `--remote --only org-nodes`: a VP and a lead (mid-turn) on A, a plain task beside them, Main, the switch, the VP
  moved at once, the lead after its turn, the message queued for it during that turn answered once (the old CLI had it
  already and answered it as the turn ended, before the move) and in the new session's context, the plain task still
  on A, and the switch back. Measured there too:
  - the VP's Brief, three Threads, its Board with two projects and its open requests (two asked of it, one it waits on)
    read the same on B, by id;
  - the move's text transcript holds the last turn and as many user and assistant messages as the original, and the
    raw transcript in the move's archive has the original's sha256;
  - the folder's cron fires on B only after the move and on A only after the switch back, and no occurrence fires on
    both. This is the mock CLI's emulation of Claude Code's durable crons: each `MOCK_CRON_TICK_MS` tick is one
    occurrence, fired by a CLI running in that folder and logged per machine;
  - A's console takes a message to the VP, a reply in one of its Threads and a message to Main, and each lands on B
    and is answered once there. B's follower on A serves that console. The check turns the follower on, since B runs
    from source here and has no build to send, then turns it off again.
- `--remote --only org-nodes-faults --in-process-daemon off`:
  - A VP in an isolated workspace moves too (since 2026-12-18): its workspace rides whole, its task marks the
    workspace left on A, and it answers on B. A plain VP moves beside it.
  - For a third VP, the answer to the new session's start is lost: B's own daemon is paused with SIGSTOP the moment
    the start writes its row. The move stays in flight, and the task's switch error says the start is in doubt. The
    old session is not started again, and a message sent meanwhile waits. After SIGCONT, the start in doubt is stopped
    through its owner and the held message is answered once. The follow's second try then moves the VP.
    A second-tier start is a fork (`--resume <old> --fork-session --session-id <new>`); the daemon holds and stops
    it by its own id like any start ([One CLI per session id](./session-daemon.md#one-cli-per-session-id-on-a-host-whichever-daemon-asks)),
    proven on two real daemons (`tests/providers/daemon-cli-owner-twins-e2e.test.ts`); this scenario runs the
    first tier.
  - This part needs the daemon in a process of its own: with the daemon inside the server's process there is nothing
    to pause, so under the default the scenario skips it and says so.

That the new session reads the placed memory and the carried conversation was checked once by hand on the real
Claude Code (2.1.322), with fake data.

Between switches, the org nodes' records are kept with the standby (`session-carry.ts orgCarrySource`): a third place
rides each standby batch, after the carry, into `<standby dir>/carry-org` (`carryOrgTargetDir`), with the engine folder
of each lead's session on the leader's own daemon (the session's own transcript and subagents, never another session
of that folder, and the folder's memory) and its task list, by the carry's place rules (`onlySessions`). Its own
target, manifest and batch numbers: the switch stop's final carry and its mark never name it (those sessions keep
running across the switch, so their transcripts may never stop changing), the promotion's `carryRefusal` reads
`carry/` only, `placeCarriedRecords` never touches it, and the preflight only logs its state. A node that left the
machine leaves the copy with the next batch; a selection with no node runs no batch, so a read that answers empty
never wipes the copy. A move of a node from a host that does not answer (`task_move`'s lost-host path) takes the
node's records from this copy; the second tier forks the copy's transcript only when it holds every turn Walnut's own
copy of the conversation has (its newest entry is not older), and the context says how old it is; else the
conversation goes as text. Not built on it: the follow job starting such a move by itself (that needs the automatic
takeover); today the follow moves a node only from its own machine while it answers.

### Switch notes

Each job writes a note at its steps (`handed-over`, `waiting-mark`, `stopped`, `committed`,
`handed-off`, `gave-up` with why, `done`) to every witness it reaches by ways a and b, with that
witness's own key, as its own call (`/host-api/witness/note`, `witness-wire.ts` `NoteCall`). A note lives
in its own file beside the record (`switch-notes.json`, the newest per switch and machine, 32 at
most) and never touches the permit record, so the permit's model check is unchanged. A note
request is proved like a permit request (a single-use nonce, the witness's key): a replay or a
wrong key writes nothing.

The standby's takeover watch leaves its verdict the same way, under the reserved id `watch` (one note per standby
machine, never read as a switch's), for a phone that reaches the companion while the leader is away
([leader-switch-hosts.md](./leader-switch-hosts.md#on-a-phone-with-the-leader-away)).

`walnut leader switch --status` works on either machine: this machine's jobs (step, running,
last line), the witnesses' record as this machine reads it (its server's links, else its own ways),
and each machine's newest note of the switch.

### Service role

The host's one Walnut service starts as the leader or as a replica, on a home, as its mode file
says (`<install root>/service-mode.json`, [session daemon](./session-daemon.md)). The switch says what it
should be at two places: on the new leader after the commit (leader, the promoted home), and on the
old leader after the hand-off (replica, the new leader's data dir: the Walnut it follows, through its
one follower spec). Records first, mode second: the job writes the role it wants (with the Walnut id)
into its state, asks the mode file's one writer (`setServiceRole` in `src/binary/service-mode.ts`, on
`serviceInstallRoot()`), then marks it set. After the commit nothing rolls back: a refusal
(`not_service_owner`, `no_follower_spec`) is recorded with why for a person, `mode_busy` is tried again
a few times. A machine whose job runs outside a service has no install root: recorded as not set.

A kill between the record and the mode is healed by the leader switch's service start hook
(`service-start-hook.ts`, in `SERVICE_START_HOOKS`, under the hooks' shared 5 s): it reads this
machine's last switch record (through `leader-switch-pointer.json` beside the machine id), and while
that job is still at its role step (the target's `role`, the source's `hand-off`) with a role not yet
marked set and a mode that differs, asks for it again. A job past its role step, or a role it marked
set, is left alone (a mode a person changed since is theirs). The hook gives no start a right to
commit: the commit start is the switch's own. The mode is never the truth of who leads: the
witnesses' record stays that.

Whether the target can lead as a service is asked, never guessed: in the preflight, for a target
reached as a host, the leader's link must show `leader` in the host's hello `serviceRoles` and in its
launcher's `goodRoles` (a host whose hello names no launcher runs no service there: nothing to check, the
same rule as on this machine; a hello with no `serviceRoles` at all is an older Walnut and refused); and right before the commit the target job asks the version its own launcher
goes back to (`__daemon --service-roles`) when a service runs that machine. Either no refuses.

### A launcher during a switch

A launcher (the Mac app, a service manager) restarts what it sees stop. After the promotion a
server it starts on the new home must not lead, and the switch must not fight it. So a server
started on a home that holds a switch claim (written before the promotion, removed when the
target job is done or rolled back), or whose `promoted.json` is not yet `led`, **waits**
(`promotion-wait.ts`): no port, no lock, no file in or beside the home; it looks every second and
ends once the switch settled and no server of the switch holds the home. The launcher's next start
then boots by the usual rules. The switch's own starts carry `WALNUT_LEADER_SWITCH_START` and do not
wait. A handed-over standby on that home ends itself when a claim appears or its marker changes.

**About the brief's step names.** The brief named step 2 "handover-started" and step 5
"commit: the handover record reaches a majority". In the permit core a handover record that
reached a majority can still be cancelled by its writer; what ends the old machine's lead for
good is the new holder's record on top of it. So the "handover-started" record is the
`handover` record, and the commit is the new holder's `renew` (or `grant`) on top of it.


### The trial column

`BOOT_POLICY` (`src/core/boot-policy.ts`) has a third column beside `leader` and `replica`:
`trial`, what a trial start runs: the switch's, and the restore drill's boot check
(docs/reference/backups.md, "Restore drill"), one mode for both (`bootMode() === 'trial'`, with
`trialPurpose()` naming which). The permission's boot step decides the switch's trial
(`WALNUT_LEADER_TRIAL=1`, read once in `src/web/server.ts` and passed to `boot.ts`); the drill's
is entered only through its ticket (`src/core/trial-start/ticket.ts`), holds no permit, and has
its outward doors closed for the life of the process (`closeOutwardDoorsForTrial`). server.ts
then sets the boot mode (`setBootMode('trial', 'leader-switch' | 'restore-drill')`) before the first gate reads the table,
and from there `bootPolicy(job)` is on only where the row's `trial` is (a trial is a leader
start, so a row on in a trial is on in the leader column too). The trial needs HTTP, the
databases and their migrations to read the home back; everything else is off, routes that act
outward included (it listens on a real port: `backup-routes` is off, a POST there uploads with no door). This replaced
the trial's scattered checks (a second `WALNUT_LEADER_TRIAL` read before the plugin load, one
in the standby runner, and `isEphemeral = true` for the rest of the boot). Eight gates that
had no row got one (`org-duties`, `org-autostart`, `start-queue`, `browser-sign-in-sweep`:
`role() === 'leader'` before; `standby-copy`, `focus-spaces`: `!isFollower()` before;
`disk-watermark`: `!isEphemeral` alone before, and `topics-runtime`: no gate at all, so both
are on in the replica column too), each with the leader and replica values its gate had;
`tests/core/boot-policy.test.ts` pins both columns, row by row, to their values before the
trial column, and this table to the code.

A row off is not enough on its own: code a trial still runs (the session runner's startup
recovery, a route) can reach for a host. So a trial start also speaks to no host, enforced where
links are made: the host dial gate (`src/providers/daemon-dial-gate.ts`) closes as soon as the boot
knows it is a trial (a restore drill's at the first line of `startServer`, a switch's at its one read
of `WALNUT_LEADER_TRIAL`; `setBootMode('trial', ...)` closes it too), for the life of the process
(its own stop included: only the next `startServer` clears it, `resetDaemonDialsForBoot`). A switch
trial that gets no trial permit (not the leader role, an ephemeral home) does not boot at all,
rather than as a normal server. Every dial refuses with
`trial_dials_no_host`, tagged `no-link` (the command never reached the host): the daemon pool
(connect, connectDirect, the reconnect loop), this machine's own daemon (its dial, start and
probes; an in-process runtime is neither started, so no daemon dir's lock is taken, nor reached
when one already runs in the process: `in-process-daemon.ts`), the ssh one-shots, the terminal's host scripts, the stream lane, the companion's session
stream and token probe, the session server client; in the daemon pool each primitive under those
(the socket, the tunnel, a port forward, the bulk socket, the piped copies) checks it too. The
session runner delivers nothing in a trial: its queue rows stay pending and the session records
are not touched, for the server that leads. A stop or any other session op fails closed; no host is
called lost on it. The trial says its dials are closed (`daemonDialsClosed` in
`GET /api/leader/status` and in the restore drill's `TrialServerInfo`), and the switch's online
check and the restore drill refuse a trial that does not say so.
Inbound too: a trial starts no session channels, so no host dials into its `/host-door`.
Why not declare the home move from the trial instead: a host that took it would follow a home
that may still roll back, and one that heard the trial before any move keeps the new home as a
Walnut of its own (2026-11-29: the leading server's move was then refused `own_record_same`, its
stops of the sessions there `not_owned`). The trial's own checks need no daemon: the target
job's online check reads the trial server over its local HTTP only (`self-check.ts`
`onlineCheck`). `tests/core/leader/switch/trial-dials-no-host.test.ts` pins the refusals against a
real mock daemon (no client, no command) and lists every dial primitive of `src/` with what keeps
a trial from it, so a new one fails until it is listed: in a gated file each dial must sit in a
function that checks the gate, and every child_process call whose program its file does not spell
is listed with where the program comes from.

| Job | Trial | Why |
|---|---|---|
| `foreign-db-guard` | on | the guard that no other process holds the databases the trial opens |
| `cloud-exec` | off | off in the leader column already (a companion or replica job) |
| `local-daemon` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (no session daemon) |
| `cloud-box-probe` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `local-claude-probe` | off | probes the Claude CLI on this machine: the trial starts no session |
| `trust-proxy` | off | off in the leader column already (a companion or replica job) |
| `companion-ingest-routes` | off | off in the leader column already (a companion or replica job) |
| `backup-routes` | off | a POST uploads a backup with no outward door: the trial listens on a real port |
| `plugin-apps` | on | a static route only; no plugin loads |
| `host-network-door` | off | off in the leader column already (a companion or replica job) |
| `host-network` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `plugin-jobs` | off | plugin code may send outward: no plugin loads in a trial |
| `v1-forward` | off | off in the leader column already (a companion or replica job) |
| `backup-leader` | off | off in the leader column already (a companion or replica job) |
| `leader-heartbeat` | off | tells the companion the Mac leads: the trial does not lead |
| `replica-pushes` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `self-api-credential` | off | off in the leader column already (a companion or replica job) |
| `setup-token-banner` | off | off in the leader column already (a companion or replica job) |
| `terminal-sweep` | off | reaches hosts over ssh: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `letter-push` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `work-card` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `approvals` | off | its clock expires and pushes approvals: nobody asks the trial for one |
| `audio` | off | capture and transcription: nothing to record in a trial |
| `git-pull` | off | writes the data repo: no git pull, commit, compaction or maintenance before the commit |
| `git-auto-commit` | off | writes the data repo: no git pull, commit, compaction or maintenance before the commit |
| `git-maintenance` | off | writes the data repo: no git pull, commit, compaction or maintenance before the commit |
| `git-compaction` | off | writes the data repo: no git pull, commit, compaction or maintenance before the commit |
| `session-auto-recover` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `session-reconcile` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (it would mark the old leader's sessions dead) |
| `completed-task-session-migration` | on | a data migration, as the databases' own; idempotent, the commit start finds it done |
| `one-session-per-task` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (it detaches sessions and makes daemon triggers) |
| `credential-mask-regeneration` | off | masked text and its kept originals are the old leader's until the commit: the trial redoes none |
| `stream-file-cleanup` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `session-integrity-check` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `notes-watcher` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `notes-semantic` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `search-wiring` | off | search indexing: the trial reads one note by its path |
| `thread-ai` | off | model calls on session results: none in a trial |
| `revoke-queue` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `send-path-canary` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `primary-store-jobs` | off | projections, backups, keep-awake, usage waits: a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `companion-queues` | off | off in the leader column already (a companion or replica job) |
| `companion-stream-door` | off | a listener for other machines: the trial takes no connection from them |
| `companion-stream-forward` | off | off in the leader column already (a companion or replica job) |
| `hub-port-door` | off | a listener for other machines: the trial takes no connection from them |
| `hook-task-domains` | off | hook actions on task and routine events: a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `session-request-sweep` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `lane-orphan-passes` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `lane-ask-sync` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `pin-retirement` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `usage-collect` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `budget-letters` | off | letters to the user: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `session-health-monitor` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none |
| `project-summary` | off | model calls: a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `host-learning` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `routine-wake` | off | routines and triggers: no routine fires in a trial |
| `workspace-watch` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `host-wiring` | off | ssh, host daemons and their alerts: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `expose-runtime` | off | the public tunnel: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `update-check` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `plugins` | off | plugin code may send outward: no plugin loads in a trial |
| `companion-plugin-cards` | off | off in the leader column already (a companion or replica job) |
| `plugin-sync-polling` | off | plugin code may send outward: no plugin loads in a trial |
| `cron` | off | routines and triggers: no routine fires in a trial |
| `triage-bootstrap` | off | writes routines into cron-jobs.json: the commit start does |
| `board-store-watch` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `board-kanban-watch` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `board-reminders` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `wait-until` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it (with promised follow-ups, rechecks, asks, status checks) |
| `health-monitor` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `user-status` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `host-exec-grants` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `fleet-secrets` | off | sends secrets to hosts: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `private-task-gate` | off | resumes the checks of pushes to outside services: no push leaves a trial |
| `title-reconciler` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `link-tags` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `pr-watch` | off | reads GitHub: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `change-watch` | off | reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `notes-indexer` | off | a timer or watcher that acts on the data: the trial only reads back; the commit start runs it |
| `stt-auto-setup` | off | downloads a voice model: reaches outside the home: the trial sends, pushes, dials and probes nothing |
| `org-duties` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (the org nodes' duties) |
| `org-autostart` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (Main and the VPs) |
| `start-queue` | off | sessions are the old leader's until the commit: the trial starts, wakes, recovers and reconciles none (queued starts) |
| `standby-copy` | off | this home has not led yet: it is copied nowhere until the commit |
| `disk-watermark` | off | a timer that notifies and stops writes at 90%: the commit start watches the disk |
| `browser-sign-in-sweep` | off | signs out browsers a year old, writing the devices: the commit start does |
| `focus-spaces` | off | writes the focus file and its quiet hold: the commit start does |
| `topics-runtime` | off | posts members' replies and mails people: the trial sends nothing |
| `connect-door` | off | Walnut Connect's door for the user's phones: a trial lets no phone in |
| `led-ask-ring` | off | rings the phone for a led ask: a trial keeps none and pushes nothing |
| `task-pods` | off | opens, wakes and deletes real pods in the cluster: a trial acts on nothing outside |

What is not a row stays as it was: starts that only follow `role() === 'leader'` sit inside
rows a trial turns off (the session and org clocks under `user-status`, the router wakes under
`cron`), except the boot's data migrations (router areas, VP titles, artifacts) and the browser
sign-in routes (routes only: their yearly sweep is a row), which a trial runs.

## Standby

A home that handed the leader over (the marker), or whose boot finds the witnesses naming
another machine, does not exit: it runs as a standby on the server's port, so a launcher keeps
it and no restart loop starts.

**It opens nothing in the home.** The handed-over home is what a switch falls back to and stays
byte for byte as it was: opening its databases would write their WAL and shm files and run
migrations, and the server's lock file would land in it. So the standby is not the server with
its jobs turned off (a boot policy column of all `off`, read by gates the standby never
reaches, would mean nothing); server.ts checks the marker before the instance lock, the
databases and the first log line, and starts `src/core/leader/switch/handed-over.ts` instead:

- `GET /api/leader/status`: `standby: true`, `leader` (the machine the witnesses name now, read
  live and read-only, else the one the marker names), `switchId`, the marker, the record,
  `message` ("this machine handed the leader to machine-b (switch S)"), and
  `permit: { state: 'standby', mayAct: false }`;
- `GET /` (and `/index.html`): **200**, a short page that says the same and names the leader;
  `GET /api/health` and `GET /api/config`: **200** `{ standby: true, leader, switchId, message }`.
  These are what the Mac app checks before it attaches (`desktop/main.swift` checkExistingServer
  and pollForServer want a 200 on `/`, then `/api/config` for the login session): with a 409 it
  would try the next port and start a second server, or count the start as failed and restart.
  A health probe therefore counts a standby as up: whether it leads is `standby` in
  `GET /api/leader/status`;
- every other request: **409** `{ code: 'handed_over', error: <message>, leader, switchId }`,
  reads included (it has no data open to read).

It listens on loopback (127.0.0.1) unless the server's own bind setting names an address
(`bind-address.ts`: `--bind`, `WALNUT_BIND_ADDRESS`). Status requests at the same moment share
one read of the witnesses. A second start of the same home while its standby runs (its pid file
names it and its port confirms), a launcher's beside the one the switch started, takes no port and
opens nothing: it waits, saying "a standby of this home already runs", and ends once that standby
is gone, so its launcher starts it again by the usual rules (`waitForOtherStandby`). Ending at once
had a launcher that restarts what it sees stop start it again every few seconds. `serveHandedOver`
itself still refuses a second standby with that error.

It writes one file, outside the home: its pid and port beside the instance lock
(`leader-instance/standby-<hash of the home>.json`, `machine-id.ts standbyServerFile`), removed
when it stops or exits. A SIGKILL leaves it, so the switch's side signals the pid it names only
once that pid's port answers that it is this standby (`confirmStandby`). Logs go to the run dir,
as every server's. `walnut web` on a marked home skips what it does before the server (the
switch to restored data, the update on restart), both of which write in the home. It reaches no outward door and fires nothing, so the door
log in the home gets no line; the rehearsal hashes the whole home (every path and its bytes)
before and after a standby run, with the witnesses online and with all of them unreachable.
With the experiment on, a switch that stopped after the stop is resumed or cancelled from its page by the person at
this machine: it then spawns the switch command itself, as the command line does (`walnut leader switch --resume` or
`--cancel`, detached, its lines in `leader-switch-jobs/`), and writes nothing of its own
([On the standby page](./leader-switch-hosts.md#on-the-standby-page-after-the-switch-stop)).

**This machine's sessions.** One process per machine holds the session runtime whatever role it
boots in, and the runtime does not change hands when the role changes (`src/web/standby-service.ts`).
When the server before the standby ran the daemon in its own process (experiment `in_process_daemon`,
on by default), the switch stop stopped that runtime with the server, as any planned stop does: the
production daemon dir keeps its CLIs running for the next process (as a deploy restart does), and an
isolated dir (a test, a sandbox) ends them. The standby then holds the runtime again on the same dir,
by the in-process start's own rules (`LocalDaemon.holdInProcess`: the posture guard, a daemon program
still serving the dir hands it over first, the fold prewarm) and never a daemon program in its place:
it adopts the CLIs from the registry and opens the door the new leader dials, so this machine is a
host of the new leader and its sessions are watched again. This holds for every machine shape: a
host's one Walnut service whose boot turned standby (`serviceRuntime()`, set only by the `--service`
entry, `src/binary/service-entry.ts`), and a plain `walnut web` (the Mac's launchd `web --port 3456`,
a dev box's server; `serviceRuntime()` is null there). A server whose daemon is a program of its own
holds nothing: that program outlived the stop. `GET /api/leader/status` on the standby says what it
holds (`sessionRuntime`: `{ held: 'service' | 'in-process', dir }`, or `{ held: false, why }`, read
live: a runtime that ended itself since, as a daemon update's handover ends it, is held no more and the
standby does not start it again). The leader's own status says `daemonInProcess` (a runtime running now)
and `daemonShape` (`standby-service.ts daemonShapeNow`): `service` for a host's one Walnut service,
`in-process` for a plain server whose boot decided to run the daemon in its own process (not declined to
a program), `program` otherwise. The switch reads the shape, not the running runtime: a runtime that
ended itself a moment ago starts again at the next dial and is still that server's.

Since the runtime comes back only with the standby, the source job starts the old home as the
standby after the stop whenever the old leader is a plain server that ran the daemon in its own
process (its preflight read `daemonShape: in-process`), not only when the old machine keeps a witness.
For a service (`daemonShape: service`) the job starts nothing, witness or not: its launcher starts the
service again, which boots as the standby and holds the runtime itself, and a second process beside it
would race it for the home and the daemon dir. A launcher that restarts a plain `web` (the Mac's
launchd) may still start it beside the one the job started: that second start waits for the first
standby to end. A target job that rolls back on a machine whose home handed the leader over before (a
switch back that did not complete) stopped that home's standby for its trial; once the handed-over
home is back in place it starts it again (`target-job.ts standbyAfterRollback`), so the witness door
and the session runtime it held come back, except on a service's machine (the job's env names a
service install root), whose launcher starts it. The same rule holds for the source job's own rollback
(`start-source`, `source-job.ts oldLeaderRestartedBy`): for a service the job spawns no leader, since
the service's standby ends once the marker is removed and its launcher starts it again as the leader;
the job waits for its doors (the take-back time plus 90 s).

Every server a switch job starts (a trial, a leader, a standby) gets a clean env
(`side.ts cleanStartEnv`): the account basics (`HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `PATH`,
`LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`), the machine's daemon placement (`WALNUT_DAEMON_*`,
`WALNUT_IN_PROCESS_DAEMON`, `XDG_*`), the permission's clock (`WALNUT_LEADER_PERMIT_*`, which the job and
its servers must count alike) and the machine's `env` from `leader_switch.machines`, never the
job's own session identity (an agent session's `WALNUT_SESSION_ID` and `WALNUT_TASK_DIR`,
`CLAUDECODE`): a standby's runtime may run for days, and every CLI it starts inherits its env. So
whatever else a machine's server needs goes in its `machines[].env`: `WALNUT_CAPABILITIES` (say
`witness-door`), `WALNUT_BIND_ADDRESS`, `NODE_EXTRA_CA_CERTS`, `HTTPS_PROXY` / `NO_PROXY`, and any
provider credentials the server reads from its env rather than from files under `HOME`. The remote
rehearsal runs its main switch with an agent's session identity in the command's env and checks that
the standby the job started booted without it and with the machine's env. In a vitest run the test
setup marks its env (`WALNUT_TEST_ENV_PASSES_ON`): its isolation (the fake `HOME`, the exec guard, the
knobs that keep servers off the real world) passes on whole, only the session identity taken out.

A standby started while its switch's marker still says `switching` (the job died after the commit,
or is slower than the new leader's console replica) reads the marker again at each look and keeps
serving its own switch at `switching` and at `handed-over`, whether it holds the port or yielded it
to the console replica: it ends only for another switch or a removed marker, so it keeps the runtime
while the job is resumed.

With `switchable_leader` off nothing of this runs: a switch needs the flag, the target job and the
standby exist only during or after one, and `/api/leader/status` answers 404. The changes a machine
with the flag off still has: `LocalDaemon.ensureRunningOrInProcess` moved its in-process start into a
private method shared with `holdInProcess` (the same steps in the same order), and a target job's
rollback on a handed-over home starts its standby (only reachable after a switch with the flag on). Between the stop and the
standby's hold, and on a switch back between the old machine's standby stop (the trial needs its
port) and its leader's boot, no process watches that machine's CLIs: they keep running and the next
holder adopts them. `tests/core/leader/switch/switch-stop-sessions.test.ts` runs these processes one
after another on one daemon dir (the leader, its switch stop, the standby, the leader again) with a
fake CLI: the same CLI process answers in each, and the standby leaves the data home byte for byte.

Found through the witnesses instead (no marker: a home that never handed over, say machine B's
own home started while A leads), the boot reached the instance lock and the permission's first
line already; the lock is let go and the standby starts. That home was not the fallback copy.

**Back to leading.** `walnut leader switch --back`, run from the new leader, ends with the old
machine leading again: the switch's side (`side.ts`) counts a standby as no running server
(preflight does not refuse it), stops it before the promotion moves its home aside (the
handed-over home is kept as `<home>.before-<switch>`), and every `startServer` on a home stops
its standby first, since it holds the port. The fresh copy then starts as the trial and the
leader on that path. A start the switch makes that comes up as a standby (another machine
leads) fails at once with the standby's message instead of waiting for a server that never
comes. Under a launcher that restarts what it sees stop, a stopped standby can be started
again between that stop and the switch's start (the port is then taken, or a standby runs on
the promoted path); stopping it through the launcher is the next phase's.

**The old leader's console.** Once the new leader runs a replica on the old machine (that
machine as one of its hosts), the replica serves the old machine's console at the address its
leader served, and the standby shares that port with it (it gives the port up and stays, and takes
it back if the console ends): the Mac app, a browser and `walnut web` on that machine keep
working, as a device of the new leader. The handover makes what it needs
(a console device and a file outside the home). See [The old leader's console](./leader-switch-console.md).

### `--back`

`walnut leader switch --back` from the new leader's home, within `back_window_hours`
(default 168) of the switch: a normal switch to the machine named in `history.json`. The
changes made since come back by the standby batches the other way (the new leader's
`standby.dir` was pointed at the old machine's standby folder at the promotion), so the
switch back needs that copy to be recent too. The handed-over old home is moved aside
(`<home>.before-<switch>`, kept, still marked) and the fresh copy takes its path.

**What a switch back cannot undo**: anything already sent outward (mail, pushes, a plugin's
posts), and the time the new leader's routines already ran.

### The old leader's last batch on the new machine

The promotion moves the copy out of the new machine's standby folder (its `standby_dir`), but
the chunks and the manifest of the final batch stay there: as large as the home, and nothing
sends to that folder any more. Through the switch-back window they are kept: the old leader's
last state, for a person to look at should the new home turn out wrong, and a switch back
finds the old leader sending into a folder that holds most chunks already. Past it, the new
leader's standby runner removes them after a complete batch of its own
(`src/core/leader/switch/standby-cleanup.ts`, from `afterSwitchCleanup` in
`src/core/standby/runner.ts`; started detached, one at a time, so the batch loop never waits on
a removal of 20 GB), when all of these hold:

- the home leads because of that switch (its last `history.json` entry, `promoted.json` `led` by
  the same switch), no switch from it is under way, and it carries no handed-over marker;
- `back_window_hours` passed since the commit;
- the home's own standby took a complete batch after the commit, so the data has a second copy
  before this one goes;
- the folder's last batch was committed before the switch committed: a later one means a
  standby sends there again (the old machine leads again), and it is left alone;
- the folder neither holds nor sits in the home or the home's own standby target, links
  resolved (the own target only when it is a folder here: with `standby.host` it is on that
  host, and the folder's own state and lock, which every sender to it commits through, keep
  it safe).

`StandbyTarget.discard` empties it under the target's lock: `standby.json` first, then the
manifests, chunks, copy and stats are renamed into `.discard-<time>/` and that is removed. A
failure or a kill partway leaves the old folder or a `.discard-*` folder: the next look
(`finishDiscard`, which acts only when such a folder is there) moves what is left of the batch
into it and removes it. The folder stays, empty: a valid target for a later sender, which sends
a whole batch. `drift/` stays. A top-level entry (`chunks/`, `copy/`, ...) that is a link, or
resolves outside the folder, is left as it is; a link deeper inside (in `copy/`, say) is removed
as a link and never followed, so nothing outside the folder is touched.

### Hosts follow the new leader

A host keys each Walnut by the data dir path its server speaks from (`walnut-scope-core.ts`). A
new leader on another path, or another machine, would be a new Walnut there: a second trigger set,
a second job set, its own detached records, while the old ones stay under the old path. So the new
leader **declares a move** from the old holder's path, as a moved data dir does
(`src/core/home-move.ts`, [session daemon](./session-daemon.md#a-walnut-has-one-key-on-a-host-whatever-its-data-dir)).
Each host makes the new path an alias of the Walnut's first home there and refuses the old path
for good (`walnut_home_busy`). From then on its trigger epoch, seq and memory, plugin jobs,
detached records, copies, host server and bridge are the new leader's, with one copy of each.
The hosts and the daemon twins are unchanged.

- **Where the old path comes from**: the old leader's own server. `GET /api/leader/status` answers
  `homeOnHosts` (its data dir exactly as it sends it to hosts, plus the former homes its
  `local/home.json` keeps). The preflight stores it in the switch state and refuses a leader that
  does not say it. Before the commit start the switch writes it into the new home's
  `promoted.json` (`fromHomeOnHosts`, `fromFormerHomes`, with `to` and `handover`). The
  `machines` entry is not used: it is a person's spelling, resolved, and a host keys the exact
  string. The handover record is not used either: the new holder's renew replaces it at the witnesses.
- **When** (`src/core/leader/switch/moved-home.ts`): the permit guards the process (not a trial),
  the home has no handed-over marker, `promoted.json` names this machine, and the switch
  committed. That means `led`, or, in the commit start, its own record above the handover standing
  on a majority. Until then every host connect holds its commands, so no host hears the Walnut
  from the new path first: that would give the new path a record of its own, and the move could
  never be taken there. One wait lasts at most twice the longest a good commit takes
  (`2 x (validMs + witnessMarginMs)`, 124 s by default). Past that, the connection attempt fails
  with `HomeMoveHeld`: no frame is sent, its backoff retries with a fresh wait, and a Walnut Health
  item ("Hosts wait for the leader switch to be confirmed") stays until a later attempt declares. It
  is never answered as "nothing to declare". A permit that stops before its commit stands settles
  the wait with nothing. An ephemeral server never declares. Declared with `in_process_daemon` off
  too, on every connect.
- **Not built: a candidate's own link to remote witnesses.** The commit start reaches a witness
  through its daemon link as a follower stream. A host routes that only for a socket that described
  its Walnut, and only to a follower of that same path. Before the move is declared, the new path
  is neither (case (s2) of the twins test). With every witness remote and reached only over daemon
  links, the commit cannot stand. The switch then rolls back at its commit deadline, which is safe:
  the old leader leads again. It needs a link that does not go through the Walnut's follower (the
  host-dialed door of phase 5a, or a port stream to the host's service). The home's
  record keeps the switch id (`switchId`), so restarts and later moves on that machine go on by the
  usual rules.
- **Switch back**: the same rule the other way. The fresh copy at the old machine's path declares
  the other machine's path, and the host flips where the Walnut is now. There is no `contested`,
  because the declaration names where the host has it now.
- A copy on another machine with no switch record, a record not committed, or one naming another
  machine declares nothing, as before. With the experiment off `judgeHome` is the rule it always
  was (pinned by a verbatim copy in `tests/core/home-move.test.ts`).
- The handed-over standby must never connect to a host as this Walnut (it would claim the lead
  and drain the host's journal into the old home). `tests/core/leader/switch/standby-no-host-link.test.ts`
  guards it.

Tests: `tests/core/home-move.test.ts`, `tests/core/leader/switch/moved-home.test.ts`,
`tests/core/leader/primary-leader-home-moves.test.ts`, and case (s) of
`tests/providers/daemon-home-alias-twins-e2e.test.ts` on the daemon. That case covers one set,
job set and copy, all the new leader's, nothing keyed by the new path, a fire in delivery at the
aliasing moment taken once by the new leader with the old socket refused, and the switch back.

#### Each machine's description follows it

A Walnut keeps its own machine's description under `__local__` and every other machine's under its host key: the
profile (`hosts/<alias>.json`: the probe, the kind, the person's note, the learned summary) and the capabilities the
person declared (`local_capabilities`, `hosts.<key>.capabilities`). The standby copies `hosts/` and config.yaml whole,
so the new leader's `__local__` would read as the old machine (a Linux box with the Mac's macOS, iOS and home: `@ios`
would pick the leader itself). Between machines the promotion moves them (`src/core/leader/switch/machine-facts.ts`,
right after the session hosts): the old leader's `__local__` profile becomes `hosts/<old host key>.json` and its
`local_capabilities` join that row's `capabilities`; the new machine's profile under its own host key becomes
`__local__`, its row's capabilities `local_capabilities`; and the old machine gets a `transport: net` row when the
config has none for it (matched by its host-network id under any name first, then by its key) and the old leader sent
its own host-network id in the ticket (`sourceNetEndpoint`), so the new leader dials it as it dials every machine on
the network. With no row and no id (no host network: the old machine is reached through a door), its declared
capabilities stay in its profile (`declaredCapabilities`, which its card reads) and become `local_capabilities` again
when it leads again. Run once per switch (what the step reads is kept in
`local/leader-switch/machine-facts-<switch>.json` first, a resume derives the same result); a copied profile that does
not parse stops the switch there (copy damage: its size is not checked); the trial's self-check takes the profiles it
rewrote as there, not by size (`machineFactsFiles`, from the record). A switch back runs it the other way under its own id.
Known gap: the new leader keeps the host row the old leader had for it (it was its host before), so the fleet can list
this machine twice; that is how a switch left it before this step too.

Every reader of a profile is also guarded by itself (`src/core/hosts/host-profile.ts` `foreignProbe`): a probe is
stamped with the id of the machine it was taken on, and a `__local__` probe stamped with another machine's id (or,
from before the stamp, of another OS) is kept aside as `formerMachine` with its note and summary, never read as this
machine's, so a data dir a restore or a hand copy carried to another machine is told apart too. This machine's own probe
is always stamped with its own id (not the daemon's, which reads another under another HOME), and a new id on the same
system under the same host name is this machine with a fresh home (a container's leader restarted): its note stays.

#### A start that needs what only a machine that is away has

An agent's start that asks for what a machine has (`host: "@ios"`) while every machine that has it is out of reach (the
Mac asleep while the leader runs on a cloud box) waits for one to come back, with the experiment
`wait_for_capable_host` on (`src/core/sessions/capable-host-wait.ts`): it goes into the start queue with the selector
as its host (`wait_for_host`), task_get reads it `queued` (waiting for "a machine with ios to come back (mac is
out of reach)"), the queue's pass picks again among the machines connected then and starts it on the first that has it, and
after 12 hours, or with the experiment turned off, it fails to its asker like any queued start. task_create waits the same
way (its own pick asks `wait=1`). The start's own checks run first (a completed task, a launch choice that is wrong), so
only a start nothing else refuses waits; a start that fails for no answer right after its machine came back (its link
not up yet) stays waited for three more passes. A person's own start and
a start for something no machine Walnut knows has are refused at once, as before. An older Walnut replays the entry once
and refuses it while those machines are still away.

#### Work that needs a Mac's tools

On a leader that is no Mac, work that needs a Mac's tools (Xcode, simulators, the Keychain, the user's
screen) goes to a Mac host that can take it, waits for one (an automatic start, as above, with
`mac_why` on the entry so its status says why), or does not start. What needs one is read from what is
recorded about the work (`src/core/hosts/mac-tools-place.ts` `macToolsNeed`), never from the words of
its title or brief: a `mac-only` or `host:mac` tag, an iOS or Xcode folder, or `macos` in a routine's
`placement.capabilities`. Whoever writes a brief that needs a Mac says so with the start's host (an
alias, `"@macos"` or `"@ios"`) or a tag. A `host:local` tag keeps the work on the machine Walnut runs on: on a Mac leader
that is a Mac (as always); on any other leader it stays there all the same, with that sentence.

A resume Walnut makes by itself (a restart's recovery, a folder that moved, a leader switch
settling its sessions) of such a session on the leader's own machine is never made there
(`src/core/sessions/mac-resume-hold.ts`): it is held as the task's start-queue entry
(`held_session`), read "Waiting for a machine with macos because ..." and `queued` in task_get. A
Mac that can take it takes the task (a move, as task_move makes one), at once or on the queue's
pass once one is back; after 12 hours the wait ends, said in the session. While it is held only a
person's message (or their Restart, or Start now on its line) goes on here, saying what it lacks;
every other send waits in its queue and goes with the move. On a Mac leader none of this runs.

#### The old machine as a host, and the steps around the stop

After a switch between machines the old machine goes on as a host of the new leader. Where the new
leader can dial the old machine's daemon, it is an ordinary host (the declared move above). Where
it cannot (the old machine is a Mac behind NAT and the host network was not told), the old machine
is a door host: its own Walnut service dials the new leader's door with a machine credential. The
old leader's server prepares both while it still leads. Each step is a named hook in
`src/core/leader/switch/host-follow.ts` that the switch flow calls; none runs by itself.

| When | Hook | What it does |
|---|---|---|
| before the handover record | `prepareOldMachineAsHost({walnutId, machineId, hostKey, doors, standing?})` | behind the outward door `host-credential`: mints this machine's door credential (`mintHostCredential`). The record goes into `auth.json` (leader data, so the final batch carries it to the new leader) and the host side into this machine's state dir (`writeHostCredentialFile`). Bad doors or another machine id: nothing is minted. A refused host side takes the record back |
| before the handover record | `pushNewLeaderDoors(doors)` | every host hears the new leader's doors (`pushHostDoors`) under this leader's standing |
| before the handover record | `configureOldMachineHostService({home, walnutId, hostKey, port, ...})` | `server.configure` on this machine's own daemon: the ordinary host replica spec (`src/core/host-server/replica-run.ts`, the program and environment the host-server manager sends any host, with the settings of a host that carries no tunnel), kept under the new leader's data dir (`leaderHome`: the switch's target home, the same string its service role on this machine names, and the home the follower names in its hello), in the dirs the manager would pick on this machine (`oldMachineHostDirs`, `install.ts walnutDirsOf`: under `WALNUT_HOST_SERVER_ROOT` or `~/.open-walnut-host`, the shared dirs from before the split only while this Walnut marked them). Its settings carry the switch's own words for a service that gets no config copy: `leaderRelay`, and `dialLeaderDoor` when the new leader opens its door (`newLeaderOpensItsDoor`, below). A daemon without `host-server-other-home-v1` keeps a follower only under its socket's own home: it gets the spec under this home, as before. Its record is `local/leader-switch/host-service.json` (machine data), naming the home the spec is kept under (`specHome`), the one every take-back sends |
| last, right before the handover record | `announceSwitchStop(commitWindowMs)` | the restart heartbeat goes now with `restartingMs` = the commit window, capped at 5 minutes, and the regular heartbeats stop, so the companion's backup lead waits. It must go before the record: from then on this machine may not act, and the outward door `companion-upload` refuses every heartbeat (a notice sent at the stop never left, measured). `withdrawSwitchStop()` when the handover does not happen after all: the notice is withdrawn, and the heartbeats start again only if this call stopped them. A hint, not a safety argument: the hosts' fences decide |
| after the handover record, before the stop | `retellNetMembers({endpoints?})` → `{told, missed, newLeaderLetIn}` | the host network's member lists again, in a sync of its own, every host's answer waited for (`net-mac.ts retellNet`): the record now names the new holder, handed from this machine, so every host and this machine's own walnut-net let the new leader in (below). `missed` lists each net host that did not take the list (not connected, refused, too old) and `newLeaderLetIn` is false when the new holder's network id is not known here (no hello from it over the network; the flow can name it in `endpoints`). A net host that misses this push lets in only this leader, and once this leader stops nobody tells it again, so the flow waits or refuses before the stop. The flow must check both: `newLeaderLetIn` says nothing about whether the hosts took the lists, so it goes on to the stop only when `missed` is empty and `newLeaderLetIn` is not false |
| after the handover record, before the stop | `dropOwnDaemonDuties({home})` | this machine's daemon drops this Walnut's trigger set (`triggers.configure` with the empty set) and its bridge (`bridge.configure {enabled: false}`); the server pushes its own bridge no more until it exits (`src/core/leader/own-bridge-hold.ts`). |
| a handover that did not happen, while this server leads on (refused, or cancelled before the stop) | `undoHandoverHostSteps({home, walnutId, machineId})` | every step above taken back, as the first lead after a restart does: the host service and its record, this machine's credential (the record and the host side), the bridge hold with the trigger set and bridge pushed again (`restoreOwnDaemonDuties`), the restart notice withdrawn (`withdrawSwitchStop`) |
| the first time this home's server leads (at boot, or later from waiting for the witnesses) | `takeBackSwitchLeftovers({home, machine})` (`boot.ts`, the runtime's `onFirstLead`) | what a switch left on this machine goes, so a crash after any step above, or a restart after a cut that lost the witnesses too (it boots waiting and leads later), converges at the next lead: this machine's console from a handover (any home, as before); and in a home that took part in a switch (its `local/leader-switch/` folder) the host service a handover left on this machine's daemon (a rollback) or one an earlier leader left there for this Walnut in a home a switch promoted (a switch back), and this machine's own door credential, its record in `auth.json` and its host side. `server.configure {spec: null}` is sent whatever the status says (a spec adopted and not started yet reads `off`) |

A rollback's restart pushes the trigger set and the bridge again: every boot's link to its own
daemon pushes both.

**The door host dials in on the switch's word, through the row the switch gives it.** The old machine's
host service gets no config copy (the new leader may not reach its daemon to send one), so the switch
says what it needs in the service's settings, which its daemon hands it in every view of its follower
link and keeps on disk with the spec (a daemon restart says them again):

- `dialLeaderDoor: true`, written only when the new leader will open its door
  (`host-follow.ts newLeaderOpensItsDoor`: the new leader names a door, and the host-runs-sessions
  switch is on for any host on the config the switch carries, which is what `leader-boot.ts syncDoor`
  opens `/host-door` on). With no config copy, `hostRunsSessionsAnyNow()` reads this word
  (`src/core/session-channel/switch.ts`; a copy, once there, decides), and it alone decides there
  (`serviceWordDecides`): a word withdrawn leaves the session side off at the next start, whatever the
  fact log says it ran before. Only a settings object decides; a view with no settings at all keeps the
  last word. So the service starts its session side (`host-switch-follow.ts followHostSwitch`, the
  moment the word comes, no restart), its routes answer and its dialer dials the new leader's door with
  the credential `prepareOldMachineAsHost` left on this machine; the word heard later pokes the dialer
  at once. No environment variable takes part. It needs the host's one Walnut service (its daemon
  runtime in its own process, `host-boot.ts hostCanRunSessions`): a plain host server, a child of a
  daemon program, cannot run the session side, so it does not dial and says why once in its log.
- The new leader lets a host in only through a row of its config: its door, its credential issuer
  and its removal of hosts gone from the config read one set (`leader-issue.ts configuredHostKeys`).
  The switch's machine-facts step gives the old machine its row when the config has none for it
  (`switch/machine-facts.ts`): a `transport: net` row by its network id, else a `transport: door` row
  (`src/core/hosts/link.ts DOOR_TRANSPORT`, hostname `<key>.walnut-door.invalid`). The person sees it
  on Remote Hosts; turning it off, or removing it, revokes the old machine's credential, and the
  switch never writes that row again (the step runs once per switch, and its record names the row it
  added). A row of the person's own wins (turned off too). A door row an earlier switch wrote becomes a
  net row once a switch knows the network id. When the switch found the machine's row under another
  name by its network id, the switch's key for it (the one its credential is bound to,
  `src/core/leader/former-leader.ts`) is let in with that row, and only while that row is. The
  switch's record alone lets nothing in.
- A door row is reached only through the door (`src/core/hosts/host-transports.ts`, its name "Dials
  in"): nothing of this Walnut dials it. `linkTarget` gives a door target, and `link()`, the dial, the
  SSH destination, the terminal route, Connect now and a copy's link refuse it before any dial with one
  sentence, "<name> is reached only through its door: it dials in to this Walnut, and Walnut has no
  link of its own to it" (`DoorOnlyHostError`, 409 `host_door_only`, a `no-link` failure), each saying
  what that means for it ("so a terminal cannot open there", "so VS Code cannot open its folders").
  It has no SSH route (`hostHasSshRoute`), the warmup skips it, and a row that lost its transport but
  kept the `.walnut-door.invalid` hostname reads the same. The features the door carries reach it
  while it is dialed in (below). Its status names the door and says "Connected through its door"
  while its door socket is linked, else one short line (`doorStateLine`): "Not dialed in: it dials in
  while Walnut runs on <name>" while this Walnut's door is open, "Not dialed in: this Walnut's door is
  closed" while it is not (the frame's `door: { linked, open }`). On Remote Hosts its row's tag reads
  "Dials in", its line that one line, it offers no Connect (nor does the overview's list) and never
  reads "Needs a look" (nothing on the row makes it dial in); its Details say the door sentence and
  what makes it dial in. Its placeholder hostname is not shown, and an edit of the row keeps
  `transport: door` (`tests/e2e/browser/door-host-row.spec.ts`). Every file that dials or asks for an SSH route says where a door
  row stops (`tests/core/hosts/link-ratchet.test.ts` DOOR_STOP), and
  `tests/core/hosts/door-row-never-dialed.test.ts` proves each stop.
- Its sessions are judged once (`tests/core/leader/switch/old-machine-sessions-once.test.ts`): the
  rows the switch re-keyed to the old machine stay leader-judged (`session-hosts.ts` moves only those),
  and the old machine's service judges only rows marked `judge: 'host'` for its key
  (`session-row-owner.ts rowOwnedHere`), so its boot attach takes none of them while the new leader
  runs them over a daemon link; over the door the new leader can only hand a resume, which the service
  refuses while the session's CLI runs in its runtime or the runtime does not answer, and one taken at
  rest is the service's from then on and no longer the leader's. A row of the old leader with no host
  and a stale `judge: 'host'` in its payload reads as the old machine's own once re-keyed: still one side.
- Reached both ways (a cloud old machine: its daemon link up and its service dialed in), every call goes
  one way (`tests/core/leader/switch/old-machine-one-way.test.ts`): a one-command feature takes the daemon
  link while it is up and the door's daemon route hears nothing; the door's daemon calls carry no
  session command; a session's calls ride the host's one channel link (the host-dialed one while it is
  up, never replaced by a dial of the leader's), and go over the daemon link only once it is gone.
- Tests: `tests/core/leader/switch/old-machine-door.test.ts` (the guard: the real credential, spec,
  row, door and dialer, no environment variable; it dials on the word only and again after the door
  restarts; another machine that merely asks is refused; the row turned off or removed takes it out),
  `tests/core/leader/switch/old-machine-door-row.test.ts` (`host_exec` through the door on that row,
  no daemon link dialled), `tests/core/session-channel/switch-host-copy.test.ts` (the word, a copy
  deciding, the following, a word withdrawn), `tests/core/leader/switch/machine-facts.test.ts` (the
  rows), and the daemon twin case of `host-follow.test.ts` (the word in the view, again after the
  daemon restarts). Not checked on real machines; the rehearsal check that would show it is a switch
  whose new leader cannot dial the old machine's daemon, the old machine's service dialing in, and the
  new leader's permit reaching the old machine's witness over that socket (way c).
- The old machine's one Walnut service starts from what the switch writes alone. Its follower spec is
  kept under the new leader's data dir, the home its service role names (`source-job.ts`), so the
  launcher's next start serves it (`service-entry.ts decideServiceEntry`). The old leader's socket may
  set that up on its own daemon (`host-server-other-home-v1`, `daemon-standalone.ts otherHomeRefusal`):
  another home is taken only when the spec's Walnut is the one the socket speaks for and that home has
  no leader record of another Walnut here and is no data dir of another Walnut's server, and no record is
  made for it, so the new leader's declared move later is taken as for any moved home. On a machine
  whose one service leads that Walnut (the old leader running as its own service), the spec is kept
  and not started (`host-server-core.ts`, status `held: 'leads'`): no follower of the Walnut it leads
  runs here while it leads, and the launcher's next start, as that home's follower, runs it from the
  kept file; a rollback or a leave removes it by its name. That next start comes with the hand-off:
  the stop restarted the service as the handed-over standby (its mode still the leader's), and that
  standby ends, the planned way, once its mode names another role or home (`service-mode.ts
  leadModeMoved`, read every second), so the launcher starts it at once as the new leader's follower,
  which runs its session side and dials the door (`tests/providers/one-service-handoff-e2e.test.ts`:
  the session's CLI lives through both restarts and the serving service takes it back; not a byte of
  the old home changes). Meanwhile the new leader's host-server manager reads the kept follower as
  waiting (phase starting), never as a failure. A follower set up under a home that another Walnut
  registers later (`leader.configure`) is removed then, with a warning in the daemon's log, and the
  Walnut that set it up hears why at its next look (`otherHomeRefusal`). The removal reads the id only:
  a Walnut whose volatile instance id changed loses its own follower there the same way, and when that
  follower was the service itself, the service restarts once as the session daemon until its leader
  sets the follower up again; the warning says both. Until then the
  follower of that home reads its Walnut's record under that Walnut's canonical home here
  (`follower-entry-core.ts recordHomeOf`). A Walnut that leaves the daemon (a service set move or leave,
  `daemon-leave.ts` follower duty, `everyHome`) takes its followers under every home with it, this one
  included, and the move proves each off. The daemon's supervisor takes one
  home by its alias and its real path (`host-server-core.ts homeOf`), keeps each server under the home
  it was set up with and in the file it was first saved to, so the new leader's own configure after its
  move finds that same server (one spec file, one process). The leader side writes the home strings as
  they are (the switch's target home; a manager's `WALNUT_HOME`), never resolved again: the switch
  starts the new leader on that very string (`side.ts`), and resolving `~` through a link (`/home` to
  `/local/home`) on a running leader would rename every host's follower. A daemon older than the
  capability keeps the spec under the old home, as before; the service role then answers
  `no_follower_spec` with words saying the daemon is too old (`service-mode.ts noFollowerSpecWhy`).
  Tests: `tests/core/leader/switch/old-machine-serve.test.ts` (the guard: the real spec and the real
  role on a real daemon, `serve`, the word in the follower's hello, the dialer let in),
  `tests/core/leader/switch/old-machine-other-home.test.ts` (kept there, the new leader's move and
  configure finding the same server, the refusals, the take-back after a daemon restart, an older
  daemon) and `tests/providers/host-server-one-home.test.ts` (one home, one server: the link, the race
  of the new leader's configure before the service serves, the removal).
- **Every later switch finds that daemon ready too.** On a switch back the new leader's data dir is a
  home this Walnut left on the old machine's daemon (the first switch's declared move made the old
  machine's home its alias), and on a third switch it is an alias of where the Walnut is now there;
  each take-back names that home again, and the follower's own hello names it. The moved-home refusal
  judges the home a command's socket speaks as (`daemon-standalone.ts speakerHomeOf`): `server.configure`
  and `server.status` speak as the home their socket's `leader.configure` named, not the follower home they
  name, so a socket that speaks from where the Walnut is now sets up and takes back the follower of any
  home of it, and one whose Walnut moved away is refused (`walnut_home_busy`), as its every other command
  is. `follower.hello` names the leader its server follows, never a home it speaks as (the token of the
  server the daemon started is its proof), so the old machine's follower is in before the new leader's
  declared move reaches that daemon, or when it never does. Another home a follower command names is kept
  as named, never made the Walnut's first home there, so the spec's home stays the one the service role
  names. Before this (2026-11-30) the mac-shaped rehearsal's switch back rolled back on "this Walnut moved
  to another data dir", the rollback's take-back was refused the same way (the record stayed behind), and
  in a passing switch back the follower's hello was refused until the new leader's move back came. A daemon
  says it takes this as `host-server-switch-back-v1`. One with `host-server-other-home-v1` but not that is
  asked before the switch starts (`host-follow-ready.ts`, from the old leader's begin through
  `handover-host-steps.ts beforeHandoverRefusal`): when this home was made by a switch (its promotion record)
  or the daemon reads the new leader's data dir as a home this Walnut left, the begin answers 409 with
  `code: 'host_daemon_update'` and words to update this machine's daemon first, so the preflight refuses
  and nothing changes; a first switch goes on. The follower's journal is kept by the follower's home: from
  the switch back on that is the Walnut's first home there, so one journal. Tests:
  `tests/core/leader/switch/old-machine-switch-back.test.ts` (two daemon twins, four switches there and
  back with the follower's journal home, a rollback of a switch back, a stale socket, an older daemon refused
  at the preflight) and `tests/core/leader/switch/handover-route.test.ts` (the begin's refusal).
- **The new leader keeps that service on.** Its host-server manager manages the new leader's home on the old
  machine through the row its config holds for that machine (this config as the switch copies it). One machine may
  have several rows (an SSH row and the host network's, a found twin): the rows that name it are the one
  `machine-facts.ts` keeps for it (its network id's row, else the one under its host key) and every row whose daemon's
  hello gave its machine id (`old-machine-rows.ts`), and the manager acts through the one its daemon goes by
  (`daemonKeeperAlias`). A row whose Walnut it reads as off (the person's Run Walnut switch, the host turned off, a
  found host not connected yet) would have it stop the switch's host service seconds after the commit
  (`manager.ts offNow`), its relay socket with it: no switch could start from that machine again, and its sessions
  would never reach the new leader. The rows are the person's, so the switch does not change them: the preflight
  refuses first when the keeper or a row that could become it (`daemon-twins.ts usable`: enabled, a host-network row
  only while the network is on) is off; a duplicate row the person turned off as a host never carries the machine,
  so it refuses nothing (`old-machine-rows.ts candidates`, `old-machine-service.ts`, beside `host-follow-ready.ts` in
  `beforeHandoverRefusal`), and the handover looks again (`oldMachineServiceRefusal`, a row turned off between the
  two); the answer is a 409 with `code: 'old_machine_service_off'` and one sentence naming the machine, what would
  break and the control to turn on in the words of Settings > Remote Hosts ("turn on Run Walnut on <label>"; the
  config path goes to the log only), and nothing changes. No row (the switch writes one, on by default), rows on, or
  an older config whose row has no `server` field: no refusal. Before this (2026-11-30) a rehearsal world held A's row
  turned off, and every A to B switch lost A's host service 11 s after its commit. Tests:
  `tests/core/leader/switch/old-machine-service.test.ts`, `tests/core/leader/switch/old-machine-rows.test.ts` and
  `tests/core/leader/switch/handover-route.test.ts`.
- **The new leader takes that service over as it runs, for a while.** The manager would send its own spec at its
  first connect (its build, its port), and the daemon restarts a spec that runs differently (`host-server-core.ts`
  runKey): the relay socket gone a moment, the sessions' link to the new leader's door cut. So the old leader's
  configure says the program it set up (`host-follow.ts configureOldMachineHostService`, its `service`, built as the
  manager builds its own: the gateway of this machine's own `walnut` calls when its daemon hands them over, the label
  of the row the manager acts through), the ticket carries it (`oldMachineService`, with that row's key), the promotion
  writes it as the new leader's record of that row (`host-server/switch-held.ts keepSwitchService`,
  `host-servers.json`, `fromSwitch`), and the manager sends that program as it is with the switch's own words
  (`leaderRelay`, `dialLeaderDoor`) in its settings (`manager.ts switchHeld`; a record under another alias of the same
  daemon moves to the row that acts): the daemon keeps the process and takes only the settings. It is the OLD
  leader's program, so it is held only while it runs there (it reports, or its daemon keeps it off while that machine
  still leads) and only until this server's first quiet window (`switch-held.ts switchHold`, `update-hold.ts`, with
  its cap). A look that cannot tell (the status read timed out, the report is older than 20 s, it is still setting up)
  is no verdict: only two such looks at least 30 s apart are (`switchRuns`, `SWITCH_MISS_MS`; the poll comes every
  30 s). A report names its build as `<version>-<commit>`, so a build id with a dirty checkout's `-d<6 hex>` after
  that is the same build (`reportNamesBuild`). Then, or as soon as its daemon says it stopped, restarts or fell back,
  or on Retry, the manager's own program goes out, as any update does, so the host heals by itself. **So on a host
  that runs the service as its daemon's child, the switch itself restarts nothing, and the service restarts once
  about 30 minutes later**: the quiet window is a fixed time from the new leader's start (30 minutes by default), not
  a wait for the host to go idle, and at its end the manager's own build replaces the old leader's. A host with a
  plugin backend placed there is not held: the backend's capability changes the program's env, so its daemon would
  restart it either way, and the manager sends its own at once. An older ticket with no `oldMachineService`: as
  before (the manager's own program, one restart at the switch). On a machine whose one Walnut service it is (it runs
  the sessions and dials the new leader's door) the record is what the manager keeps there (`serviceHolds`), with no
  window: that service is not restarted, at the switch or 30 minutes later. Before this hold had an end (2026-12-01
  review) a dead switch program waited for Retry. Tests: `tests/core/host-server-switch-held.test.ts`; rehearsal:
  `--remote` scenario `old-machine-service`.
- **That service keeps the machine's witness door.** Once the console stands, the service holds the port the old
  leader and then its standby served, and with it the witness door that port served (a witness whose `url` is that
  machine's Walnut port). So when the old leader's server opens the door (`witness-door` in `WALNUT_CAPABILITIES`), the
  switch's spec names it in the service's env, with `WALNUT_MACHINE_ID_FILE` when set, so it serves the same witness
  root (`replica-run.ts withMachineWitnessDoor`), the record keeps it (`witnessDoor`), and every program the manager
  sends there after the hold keeps it too. Before this (2026-11-30) the rehearsal's w-a held the commit's record while
  the other witnesses went on. Tests: `tests/core/leader/switch/old-machine-service.test.ts`,
  `tests/core/host-server-switch-held.test.ts`.

**The permit number hosts are told** (`leaderPermitNumberForHosts()`,
`src/core/session-channel/leader-permit.ts`): the running permit's record number; with the permit
off after it was on, or still waiting for its record, the highest number this Walnut ever told a
host, kept in `cache/leader-permit-number.json` (leader data: the standby copy carries it). A host
that saw `(n, e)` never sees `(0, e')` from the same Walnut. A write that failed is tried again
only after 30 s, and a temp file a crash left beside it is swept at the next write. A forged higher
number in that file (it needs write access to the home) only raises the floor the hosts hold: they
refuse this Walnut's lower numbers until the permit passes it, a liveness cost, never a second
leader let in.

**The host network's member lists follow the permit** (`src/core/net/net-mac.ts`, `netLeadOf`). With
no permit running the lists are by role, byte for byte as before: the Mac dials every host and lets
none in, each host lets in the Mac. Under a running permit with a record, the machine of this server
dials every other member (`mac` members too: the old Mac is one, and after the commit it is a host
the new leader dials; another Mac outside the switch is dialled too and lets nobody in, which
walnut-net does not mind and its status shows), and the machines let in the record's holder and,
during a handover, the machine it is handed from, never themselves. So during the handover every
host and the old leader's own walnut-net let the new leader in, and after its record stands the
hosts let in the new leader only. A machine that the record names neither way gives no list
(`not_permit_holder`) and pushes to no host, a host that connects later included. A leader on a
machine with a host row never pushes to that row, and a leader already on the companion's list
never takes the Mac's place on it (`tests/core/net/net-permit-sync.test.ts`). Not checked on real
machines.

**Its witness over the door** (way c over call frames): a host's service allows
`/host-api/witness/` on the socket it dialed into its leader's door (`src/replica/leader-door.ts`;
with `switchable_leader` off there it answers `403 not_callable`, as a prefix nobody allowed did
before, so the leader goes on to its next way), and
the leader's permit boot registers the dialed sockets as a reach (`reachDialedHosts`,
`witness-transport.ts`), tried before the daemon link. The caller is the leader that proved the
machine's credential: the record is the credential's Walnut, never the one the body names
(`tests/core/leader/switch/witness-dialed-door.test.ts`).

**The companion and the phone follow** (`tests/helpers/leader-switch-companion-follow.ts`, one test file per case,
real servers and daemons, the companion test cluster). One test second stands for ten product
seconds: takeover window 6 s for 60 s, commit window (the restart notice) 30 s for 300 s, B late
36 s for 6 minutes, and the permit's lease 6 s for 60 s (`WALNUT_LEADER_PERMIT_VALID_MS`,
`settings.ts permitParamsFor`: renew, margins and back-off scale with it). The knob is honoured only
when every configured witness is a witness dir this machine opens itself; with a machine, host or
url witness (served by another process that keeps 60 s and refuses such a record) Walnut logs a
warning and keeps the defaults. Two processes with different leases can still open the same witness
dir, so a witness holds a record for the longer of the two leases (`rules.ts holdsForHolder`): a
scaled process is refused while a default record is valid, and the permit model check runs one
machine on scaled clocks against the same records (`model-check.test.ts`, mixed clocks). Before 2026-11-23 the lease was not scaled, so B's late commit was a renew on a handover
still inside its 60 s lease, a path the product does not take at those times.

In product time B 6 minutes late is past the handover's lease and past the commit window
(`commit_window_s`, above), so B's job starts no commit and A's job takes back. The test runs both, each in its own world:

1. **A commit lands late anyway** (not the product's path at these times: a job killed and resumed,
   or a clock off). B's record stands, the backup steps back, B holds the dev box. Here B's commit is
   a **renew** on the handover, not a grant: a witness dir is served by whichever process asks, and a
   new process counts a record as accepted at its own first read (`permit/witness.ts`), so B's first
   read finds the handover inside the lease as it counts it and renews at once, however late it
   comes. Only a witness kept by a long-running service (another machine's) counts from the real
   acceptance; there a commit past the lease is refused as a renew and stands only as a grant.
2. **B gives up, A takes back** (the product's path). B never starts. The test plays A's source job
   rolling back (the marker removed, A's server started again): A boots waiting for its earlier
   handover to run out, then grants; the backup steps back when A takes the dev box back. A commit
   start of B that came now anyway is refused by what the witnesses hold.

Measured on 2026-11-23 (run 10), milliseconds after A's stop:

| | 1. late commit | 2. B gives up, A takes back |
|---|---|---|
| The backup claims the dev box (the restart notice ran out, not the takeover window) | 29 570, epoch 2 | 29 565, epoch 2 |
| Records at the witnesses | handover 34, B's renew 35 (40.6 s after the handover) | handover 34, A's grant 38 (45.7 s after the handover, 9.4 s after A's boot) |
| The backup steps back | 45 707, 2 ms after B took the dev box | 47 025, 8 ms after A took the dev box |
| The dev box taken back after the new holder may act | 5.2 s | 13 ms |
| The phone's first answer from the leader after the take-back | 524 ms | 2.3 s |
| One `__local__` bridge for 120 s (samples, registrations, replaced) | B's: 120, 1, 0 | A's: 120, 1, 0 |

In both: never two primaries (the dev box's book primary 1, backup 2, primary 3, one home record);
the backup claims with the host's epoch + 1 and no permit number; while it led the companion made no
outward connection, fetch or send, and wrote no leader data (the companion only rebuildable files, the
dev box only machine data). In case 1 A's old home brought back is refused (`walnut_home_busy`,
`movedTo` B's home). Without the drop of A's bridge the two daemons replace each other about once a
second. The session channel's permit pair is not reached in that cluster (its host runs no service);
the pair rule is `tests/e2e/host-judge-leader-move-e2e.test.ts`'s.

**A host follows only a leader that may act.** Under the permit, a server whose doors are closed
(a restart waiting for its earlier handover to run out) describes the Walnut to a host the
companion's backup leads but sends no `leader.claim`; the claim goes the moment the doors open
(`primary-leader.ts configureHostLeader`, `tests/core/leader/primary-leader-claim-permit.test.ts`).
Before this, case 2's A took the dev box back 2.8 s before its grant stood (up to a whole lease in
product time).

#### What does not work on a host reached only through a door

A door host has no daemon link from the leader: the leader reaches only its Walnut service, by call
frames on the socket the host dialed (`src/core/session-channel/door-calls.ts`, prefixes
`/host-api/sessions/`, `/host-api/witness/` and `/host-api/daemon/`). Everything that is a daemon
command needs the daemon link (`link(host)`, `src/core/hosts/link.ts`), except the few the door
carries with the experiment `door_daemon_calls` on (below). Those few take a host that has a `hosts`
row (the dial gate `link()` asks, `door-daemon-link.ts`): the old machine after a switch has one, the
`transport: door` row the switch writes (above).

| Feature | Through the door | Why |
|---|---|---|
| Session start, send, interrupt, allowlisted calls, drops (host-judged) | works | `/host-api/sessions/*` on the call frames, with the experiment `host_runs_sessions` on (its default) and the host's `session-judge-v1` |
| Session facts and rows | works | the session channel runs on the same socket |
| The host's witness of the write permission | works | `/host-api/witness/*` on the call frames (above) |
| Start prechecks (make the folder, check the cwd, the task dir, cancel an unconfirmed start) | no | `ensure-cwd.ts`, `cwd-check.ts`, `task-dir-place.ts`, `task-start.ts` send daemon commands before the start call |
| Session start or resume of a session that is not host-judged | no | `remote-session-manager.ts` and `bridgeResume` are daemon commands |
| `host_exec` and its read, stop, list, pinned | works, with the experiment `door_daemon_calls` on | `/host-api/daemon/exec.run`, `exec.read`, `exec.kill`, `exec.list` on the call frames (`door-daemon.ts`); `keep` reads its pointer file as on a daemon link (the capabilities answer names the host daemon's task directory root, and `fs.readRange` goes through only for that one file) |
| `host_copy` | no | `host-copy.ts` relays chunks with `fs.readRange` and `fs.writePart` on both ends |
| `host_http` | works, with the experiment `door_daemon_calls` on | `/host-api/daemon/http.request` on the call frames |
| `host_mcp_*` | works, with the experiment `door_daemon_calls` on | `/host-api/daemon/mcp.list`, `mcp.tools`, `mcp.call`, `mcp.result` on the call frames |
| `host_daemon_update` | no | `host-daemon-update.ts`; the credential route is never callable through the door either |
| Triggers placed on the host (arm, test, fire claim, ack) | no | `triggers.configure` from `DaemonConnection`; the daemon keeps the last set it armed and fires into live sessions from its offline copy, and cannot tell the leader |
| Plugin jobs placed on the host | no | `plugin-jobs/manager.ts`: `jobs.configure`, `jobs.status`, uploads |
| A standby copy to the host | no | `standby/runner.ts`, `remote-transport.ts`: `fs.writePart`, `exec.run`, `fs.readRange` |
| File browser, diffs, images and media from the host | no | `daemon-file-reader.ts`, `routes/files.ts`, `routes/media-v1.ts`: `fs.*` daemon commands |
| Terminal, web preview, port forward, embedded editor | no | the PTY stream and `port-stream-v1` ride the daemon link |
| `walnut` tool calls from sessions on the host (task_create, task_send, ...) | no | the daemon's `gateway-request` goes to the leader's `DaemonConnection`; without one the host answers from its offline copy and journals writes |
| Draining that offline journal | no | `offline.drain`, `offline.ack`, `offline.blob` are leader-initiated daemon commands: writes wait in `tmp/offline-host` |
| Read copy pushes (`host.slice`), hooks, turns, bridge and workspace pushes, `leader.configure` | no | daemon pushes; the offline copy goes stale, and governance hooks come from `hooks.configure` |
| Copies of notes, memory and skills for the host | no | `host-replica-sync.ts` pushes to daemons |
| Usage scans and budgets | no | `usage/collection.ts`, `usage/session-budget.ts`: `usage.*` |
| The host facts probe and the host profile it writes | works, with the experiment `door_daemon_calls` on | `probeHostFacts` (`daemon-transfer-client.ts`) sends `host.facts` as `/host-api/daemon/host.facts` |
| Load, vitals, the Fleet page's own probe | no | `host.load`, `host.vitals`, and `fleet.ts` reads a connected daemon link |
| The user's browser through the extension | works | the extension talks to the leader over HTTP (`browser-control/hub.ts`); the host's browser facts do not (they come from `host.facts`) |
| The leader's own claim on the host's leader book | unknown | `leader.configure` and `leader.claim` are daemon commands; the door's welcome carries the pair, and whether the book follows it is not designed |

Two quiet effects: a door host's "heard the primary" clock is fed only by a trusted daemon socket, so
it grows and weakens the host's own check against a companion claim; and writes by sessions on that
host stay in its offline journal until a daemon link returns. Adding a feature means a
`/host-api/<name>/` route on the host's service that calls its local daemon, registered with
`allowDoorCallPrefix` (never the credential or doors routes); a feature that is one daemon command
can join the allowlist below instead.

**Daemon commands through the door** (`src/core/session-channel/door-daemon.ts`, the host's half and
the one allowlist `DOOR_DAEMON_COMMANDS`; `src/core/hosts/door-daemon-link.ts`, the leader's half).
With the experiment `door_daemon_calls` on (default off), a host that has a linked door socket and
no daemon link up at that moment gets a
`DoorDaemonLink` from `host-exec.ts dial` and from the facts probe. Every host that runs sessions
dials its leader's door, so this is any such host while its daemon link is down (a leader that just
restarted, a link that is reconnecting), not only a host with no other way in. Its `send` carries one
allowlisted command as `POST /host-api/daemon/<command>` `{params, timeoutMs, standing, enabled}` over the
socket the host dialed (looked up again at each send), and the host's service sends it to its own
daemon (the own-sessions link) and answers the daemon's reply as it came. The capabilities a caller
checks, and the task directory root keep reads its pointer under, are the host daemon's
(`/host-api/daemon/capabilities`, asked again after 30 s or after the door stopped serving). The
terminal and plugin scripts take `dialDaemon` (the daemon link only).

Which switch decides: the leader's. A host replica program reads its config copy, which is a copy
of the leader's own config; a host service that keeps no config copy follows the leader's word
`enabled: true` in each call, which the leader sends only with the experiment on there (asked again
at every send), and refuses `not_callable` without it. The plain host server keeps none of the
copies (`server-role.ts isHostReplicaProgram`), and the old machine's service after a switch has no
config copy either (`host-follow.ts oldMachineHostServiceSpec`), so both follow the leader. A host
that keeps a config copy that says off still refuses (403 `not_callable`, whatever the call says).
Every other check below stays on that host.

The door is an added way, so wherever it cannot carry a call the answer is today's: the command goes
on `link(host)` as before (for a host reached only through its door, today's 503 `host_offline`
"Walnut cannot reach ... right now"). At the dial: the capabilities call failed, timed out or was not
served: the caller gets `link(host)`. At the send: a request the door does not carry, the experiment
off here now, no linked socket, a frame that could not be sent, 403 `not_callable` or 503
`no_daemon_link` sends that same command on `link(host)`, once, in the time the call has left: its
dial leaves 4 s for the send, and the send waits only what is left, so an answer never comes after
the caller gave up; with less left, nothing is sent (`HostRequestNotSent`, for host_exec 503
`host_offline` with `nothingSent`). The door's own call keeps within the caller's time too: the host
daemon's deadline is the call's time less a margin for the way back (5 s, at most a quarter). Once the
host may have run it (504, 502, no answer, the socket closed while it waited) the error stands, as a
lost daemon link's does, so nothing runs twice. A standing never falls back: with the experiment on,
a machine that is not the holder gets a refusal through the door (host_exec 503 `not_permitted`,
`nothingSent`; the daemon hears nothing), where it would have no door before. Who is answered, and
what is checked:

- **The leader's own gate first, unchanged**: the person's grant per task and host, the host's hard
  stop, the caps, the sound and dialog guards run before the dial and again right before the send,
  as on a daemon link (`host-exec.ts`, `host-http.ts`, `host-mcp.ts`); the door adds no way past them.
- **Only the socket the host dialed**: the call frame comes from the leader that proved this machine's
  door credential in the handshake (`door-wire.ts`); the credential and doors routes are never callable.
- **The write permission's standing**: every call carries the caller's standing (its own machine, the
  holder its current record names, its pair). The leader sends nothing while its outward doors are
  closed or while it is not that holder, and answers that refusal (no other way is tried). The host
  refuses (403 `not_permit_holder`, which the leader answers the same way) a standing below the highest permit it has seen or below the one
  its socket's welcome proved, and a caller that itself reports it is not the holder (during a
  handover the machine handing over reports the new holder). The machine and the holder both come
  from the call's body: the host keeps no record of its own to compare them with, and the machine is
  not bound to the handshake, so the host cannot tell apart two holders of the door key at the same
  permit.
- **Never in a handed-over data home**: a command whose working folder (`cwd` of `exec.run` and
  `mcp.*`, the `path` of keep's pointer read; an absent cwd is the daemon's home) is inside a home with
  `local/leader-switch/handed-over.json` (either state) is refused 409 `HOME_HANDED_OVER`
  (`lib/leader-home-gate.ts handedOverHomeAt`). The check reads only the folder parameter: a command
  line that itself writes there is not seen, as with the daemon's start guard, and a `host_http`
  request to `127.0.0.1:<the old Walnut's port>` on that machine reaches whatever Walnut serves there
  now, under the person's `host_http` grant.
- **A deadline on every call**: the daemon's reply by the call's `timeoutMs` (at most 15 minutes) and
  2 s more, else 504 `daemon_timeout`; no daemon link on the host, 503 `no_daemon_link`. A request the
  door carries in one shape only (keep's pointer read) is checked for it before any look at the disk.

With the experiment off on the leader nothing goes through the door; off on the host (its copy says
off, or it has no copy and the call carries no word) the door answers 403 `not_callable`, as a prefix
nobody allowed did before. Either way every tool answers as it did (`link(host)`). Tests:
`tests/core/session-channel/door-daemon.test.ts`, `tests/core/hosts/door-daemon-link.test.ts`.

### What a person sees

| Failure | What happens | What the person sees |
|---|---|---|
| preflight fails | nothing changes | `leader: <reasons>`, exit 1 |
| the old leader is not running | refused at preflight: only its process can hand over | `leader: <reasons>`, exit 1 |
| the handover does not reach a majority | the old leader's server cancels what part stood and leads on | `Rolled back: ...`, exit 3, old leader running |
| a void final batch six times, a home that still changes, a copy that fails its self-check, a trial start that fails, a version too old | rolled back, old leader started again; it acts once its handover ran out (up to a minute) | `Rolled back: <the step and why>`, exit 3 |
| the command killed anywhere | the next `--resume` finishes or rolls back | the step it resumes at, then the outcome |
| the cancel cannot reach a majority, or no majority answers whether the new leader committed | both sides stay stopped; the new leader's job keeps its new home in place (never moved aside once its commit's server ran) | "rerun with --cancel (no witness majority, no leader)", exit 1; on the new leader "stopped with its new home in place ... `--resume` decides again"; the old leader's rerun once a majority answers leads again there (`commit-unseen.test.ts`) |
| the witnesses answer but disagree (the new leader's commit stood, then its renews reached only some) | the new leader's job goes forward on its server's own record of the commit; the old leader's `--cancel` stays stopped and never leads over it | on the old leader "the witnesses answer (3 of 3) but no record stands at a majority ...", exit 1 |
| a second switch command on the same home | refused; it never follows the other switch as its own | "another `walnut leader switch` runs on this home (pid N): switch S to X, started by ...; this one started no switch: follow that one with `walnut leader switch --status`", exit 1 |
| `--cancel` after the old leader's final mark | not a rollback: the switch goes on to the end the witnesses decide | "Switched: X leads ..." then "Not cancelled: the cancel asked at T came too late ...", exit 0; or `Rolled back: <the real reason>`, exit 3 |
| the new leader does not start after the commit | it cannot roll back; the old home stays handed over | "committed, but the new leader did not start ... rerun with --resume", exit 1 |
| someone starts the old home by hand | it runs as a standby, experiment on or off, witnesses reachable or not: leads nothing, opens nothing in the home | `/api/leader/status` says who leads; every other request 409 `handed_over` |
| someone starts the half-promoted new home by hand | it refuses to boot | "the standby copy that switch X is making into the new leader's home" |

A leader on Linux names its own machine (host `__local__`, `local`, or no host) "this computer",
where a Mac says "this Mac": one helper, `src/core/own-machine.ts`, for the server's answers, for
an op shaped in its caller's process (every /api answer of a server that is no Mac carries
`x-walnut-platform`, `src/ops/answer-platform.ts`) and for the console (`platform` in GET
/api/config, `web/src/utils/host-display-label.ts`). `tests/core/own-machine-words-ratchet.test.ts`
lists every "this Mac" still written in the source and why it stays.

The console's Settings > Remote Hosts names the main Walnut and its standby copy and checks a move from the standby's
row, changing nothing: [The main Walnut in Remote Hosts](./leader-switch-hosts.md).

## Between two machines, end to end

A leads, B will lead; H is any other host. Everything below is the sections above in the order a switch meets
them, with the machine and the process that does each step. Rehearsed on one computer with real servers and daemons
(`--remote`) and between clouddev and the other dev box (rehearsal (b), [Downtime](#downtime)); never yet between the
Mac and a cloud machine ([Not built yet](#not-built-yet)).

| # | On | Process | What happens | What crosses between A and B |
|---|---|---|---|---|
| 0 | A | A's server | its standby runner sends a batch every `standby.interval_seconds` to B's `standby_dir` | the copy link (A's host link to B's daemon): chunks, then `walnut standby receive apply` there |
| 1 | A or B | the command | on A it starts the source job; on B it runs the candidate check, then asks A over B's host link to begin ([Running the command on either machine](#running-the-command-on-either-machine)) | B to A: the forwarded begin, then the source job's lines back |
| 2 | A, then B, then A | source job; B's target job `--check`; A's server | preflight: A runs with the permit and a majority names it; B's own check (its copy recent or a batch on its way, its disk, its version, a majority of witnesses it reaches with no leader link); the copy verifies; the standby caught up | the check started and read over the copy link |
| 3 | A | A's server | handover: the marker, the host steps for A, the `handover` record at a majority; the ticket, then B's target job | the ticket and the job's start over the copy link |
| 4 | A | A's server | the switch stop: last look, doors closed, writers settled, the final batch until a pass finds nothing changed, the final mark, every host link closed, exit | the final batch and the mark: the last bytes from A |
| 5 | B | target job | waits for the mark, promotes the copy, the trial start, the commit by B's own ways to the witnesses, the real start; the downtime ends | nothing: only the witnesses |
| 6 | A | source job | reads the commit at the witnesses, marks the old home handed over, sets A's service role to replica | nothing |
| 7 | B | B's server | dials its hosts, H and A among them, declaring the move; A's sessions are B's on host A; A's console is served by A's host replica of B | B's links to A's and H's daemons |
| 8 | B | B's server | its standby now goes to A's `standby_dir` (`standby.host` is A): the first batch is the whole home | B's copy link to A |
| 9 | B | the command, `--back` | the same flow the other way, once that copy caught up | as above, roles swapped |

Each failure, and what a person sees (the command's exit: 0 switched, 1 refused, 3 rolled back, 4 a job died):

| Failure | What happens | What the person sees |
|---|---|---|
| the standby is behind (a large write, a slow link) | refused in the preflight, nothing handed over, A never stops | `leader: the standby on <B> is not caught up, so the final batch would not fit in the commit window: ...`, exit 1 |
| B's copy has no recent batch, but one is sending | refused, nothing changes | `... so the copy is not caught up yet, but its standby runs: a batch has been under way here for N s (...): wait for it to land, then try again` ([above](#the-preflight-from-the-candidates-side)) |
| B's copy has no recent batch and none comes | refused, nothing changes | `... and no batch is under way here ...: is the standby running on the leader?` (or a batch that stopped moving) |
| B cannot reach a majority on its own, or only through its host link to A | refused | the reach sentence of [The preflight from the candidate's side](#the-preflight-from-the-candidates-side) |
| two witnesses down | refused | `leader: only 1 of 3 witnesses answered`, exit 1 |
| one witness down, before or during | the switch completes on the other two | `Switched: ...` |
| the command run on B with no host link to A | refused, nothing asked of anyone | `this machine has no link to the leader <A> ...: run ... on <A>` |
| a net host does not take the new member lists | A takes its handover back after its retell wait; nothing stopped | `Rolled back: ...` naming the host, exit 3 |
| the copy link cut after the handover | the final batch cannot reach B: the stop fails, A leads again; B has no mark and changes nothing | `Rolled back: ...`, exit 3; B's target job rolls back |
| the copy link cut after the stop | B has its mark and goes on alone; A reads the commit when it can | on A `waiting for <B> (its last note: ...)`, then `Switched: <B> leads` |
| B's job dies between the commit's majority and its records, and B is cut off | B stops acting within its lease; nobody acts while no side has a majority; `--resume` on B finishes once the links return | `--status` on each machine |
| a job killed at any step | the next `--resume` on that machine finishes the switch | the step it resumes at, then `Switched: ...` |
| the trial on B fails | both roll back: B demotes the tried home (kept as `<home>.trial-failed-<id>`), A leads again within 113.3 s of its boot | `Rolled back: ...`, exit 3 |
| B loses every other witness after the commit | its `mayAct` goes false within the lease, its doors close, nothing goes out; it acts again once one answers | `/api/leader/status` names the permit state |
| A's old home started by hand afterwards | a standby naming B; writes answered 409 `handed_over`; its home unchanged | `/api/leader/status` names B |

The switch back is the same table the other way, with one more wait first: the copy the other way starts as a new
copy, so the whole home has to reach A before `--back` passes its catch-up ([Downtime](#downtime): measured
12 to 20 minutes unslowed (20.5 GB of leader data git does not take: 12 to 13 minutes; a home whose filler git tracks, 28 to 33 GB with its git objects: 16 to 20 minutes), hours on a slow link).

## Restarts

The witnesses take a renew only from the process that wrote the record, so a new process of
the leader holds only once its predecessor's record is gone. **A planned stop** (a deploy, a
restart, `stopServer`) closes the doors at once, lets the sends already on their way end (up
to a second), then writes a `release` record (permit core) and waits at most 3 s for a
majority: the next process of the same machine sees its own release and grants itself at once,
without the back-off. **A crash**, or a release no majority took, leaves the record: the next
process boots with its doors closed until it runs out at the witnesses (`validMs +
witnessMarginMs`, 62 s) and grants itself then. Another machine never takes a release over
(that is a switch, by hand); the rehearsal's `--restarts` measures both cases.

**How long the take-back lasts.** Once every record that a majority of the witnesses it reaches holds
for another process has run out there, and every answer leaves the permission to this machine, a waiting
server holds within `retakeWithinMs` (`runtime.ts`), counted from a round as it really runs: the proposal
wait of the round under way (3 s: one witness refuses and another never answers), the pause (5 s), four reads
(1.5 s each for a witness that never answers: the first, a renew's, the one after the back-off, the grant's),
a renew's wait when it decides one (3 s), the back-off (30 s at most) and an allowance for the grant's answers
(3 s): 50 s with the default clocks. After a restart those records run out within one witness hold of its
boot (its first read), counted on witness clocks that may run 2% slow (a witness this machine keeps counts
its record from this server's first read, a reloaded witness; one elsewhere took it before):
`retakeAfterRestartMs`, 63.3 + 50 = 113.3 s from the boot. The switch's own wait for the old leader to lead
again (`takeBackMs`, 122 s) starts once the restarted server answers, which is after that first read, so
it covers the retake with 8.7 s to spare.

That bound needs the grant rule of the permit: a witness takes a grant on a live record of the asker's own
process as it takes its renew ([Leader write permission](./leader-write-permission.md#when-a-machine-may-act)).
Before it, the failed trial of the remote rehearsal left machine-b with no leader for 17 minutes: the failed
machine's witness was out of reach (its door closes with its server), and the two others ran out of the
handover 55 s apart (machine-b's own witness counted it again from the restart). The first to run out took
the restarted server's grant alone and refused every later one ('held', its own live grant); the other took
a later one alone once its handover ran out; and so on by turns, each a hold apart, since a round (5 to 42 s)
is shorter than a hold (62 s). It ended only when a grant came after both ran out, or the third witness
came back. `tests/core/leader/switch/retake-after-handover.test.ts` builds that sequence on the real runtime
(red before: the two witnesses on grants 6 and 7 of the restarted process), and the remote rehearsal's
`trial-fails` asserts the bound. Nothing due in
between is lost or repeated: routine slots stay due and run once, trigger fires are replayed,
an approved mail is sent once by the reconcile.

**Witnesses left on different records.** A cut that outlasts every lease can leave the three witnesses
on three different records: a renew that reached some of them, a switch's handover or its commit that
reached only some, a cancel that landed on one. No record has a majority, so no renew or cancel can
stand, and nothing ends that by waiting. When a majority answered and every answer leaves the
permission to this machine, the runtime asks for a grant, which each witness takes only once the
record it holds ran out there, or at once where that record is this very process's own (`splitOwnRecords`,
`src/core/leader/switch/runtime.ts`). An answer
leaves it to this machine when it is:

- a record this machine leads on (a renew or grant it holds, its cancel of its own handover, its witness list
  change: a members record is its writer's permission record as a grant is), or its release;
- a handover from this machine (had the switch committed, the new machine's renews would show, below);
- a handover to this machine with a record of its own above it (it committed that switch);
- a record of another machine that never stood: more witnesses than a minority hold a lower number, or a
  record of this machine above it (taken on this machine's own records, so never on that one).

Anything else (another machine's record that may have stood: a committed switch, its renews) waits,
as before: a switch's to settle, never a takeover. The same read runs where a cancel cannot stand any
more: a take-back (`cancel`) and a handover that did not stand (`lost`, its cancel owed) ask for that
grant instead of sending the cancel again, since a cancel that lands on one witness only hides what it
held. That grant, once a majority holds it, ends the freeze the handover put on the server's permit client,
as a cancel does (before, the server said it led again and never acted; `retake-after-handover.test.ts`).

`tests/core/leader/switch/split-records-model.test.ts` walks every history of two machines and
three witnesses up to 6 steps (about 117,000 states; `SPLIT_MODEL_DEPTH` sets it): any record to any set
of witnesses under the witnesses' own rules (`judge`), the leader's renews, one handover and one release
(its next process a new incarnation), the handover's cancel, the target's commit, the runtime's own
decisions on a read of all three witnesses or of any two, and time passing. A second walk, a step
shallower (about 309,000 states; `SPLIT_MODEL_DEPTH_LIST`), adds a witness list change (w3 out, a w4 that
waits to join comes in: the joint step, then the final one) with each machine judging by the
configuration it follows (`client.ts learnFromRead`). Both check that two machines never hold a live lease
at once; that no lease is a takeover (every lease goes to the machine of the last one, or to the target of
a handover that stood after it); and that from every state where nobody leads and no record has a majority,
the runtime's decisions on full links make the last lease's holder lead again, or the target of a handover
a majority took after it (the switch finishing: two histories can leave the witnesses alike, one where that
commit stood and one where it did not). A list change left half done is not repaired by the runtime: the
model runs it again (`permit-ops.ts changeWitnesses`, an operator's step) before the holder leads again. Its
red controls: the rule before the cancel case finds states where nobody can lead again, the rule without
the list change case finds them in the second walk, and a grant whenever no record has a majority takes
over. A third walk takes the old leader's restarted server after a failed trial: the failed machine's
witness out of reach, the two others on the handover or the renew before it, taken at any ages in 5 s
steps (588 starts), and every schedule of its rounds, each taking time as the runtime's own waits allow (its
pause part up to 10 s, its grant part up to 40 s). In each it leads within `retakeWithinMs` of the last of
those records running out (50 s at the latest). Its red controls: with
the grant rule as it was (refused on any live record), 528 of the 588 starts have a schedule where nobody
leads for ever, the two witnesses on two grants of the restarted process by turns; a grant rule that
ignores the incarnation lets a second process of the machine act beside the first. The remote
rehearsal meets the cases too: `two-down` and `cut-after-commit` (after the switch back, w-k still
held the handover to A), and `trial-fails` (after the rollback, w-a still held A's handover to B,
the others two grants of A; with the grant rule as it was, the two grants could go on by turns
for many minutes, above).

## Outward doors

The few functions every outward send and every timer or trigger fire passes call
`if (leaderPermitActive()) assertOutwardDoor(kind, opId)` (`doors.ts`); `OUTWARD_DOORS` in
`doors.ts` lists each with its file, function and what a refusal does, and
`tests/core/leader/switch/outward-doors-ratchet.test.ts` fails when a new call site of an
outward primitive appears without the check, or when the check comes after the call it
guards. Kinds: mail send, unsubscribe, mail writes (read flags, moves, invite answers),
pushes, routine fires, trigger fires and arming, plugin jobs and plugin writes, calendar
writes, session wakes (wait-until, promised follow-ups, lead wakes), task sync, git pushes
(the data repo's compaction is asked before its worker forks), companion uploads and MCP tool
calls the server does not mark read-only. `DOOR_REACH` places each kind: 'account' (it reaches
an account of the person's outside this Walnut) or 'walnut'. A server on a copy of his data
closes every 'account' door at boot whatever the permit says (`closeAccountDoors`); such a door
asks `accountDoorsGuarded()` in place of `leaderPermitActive()`
(`tests/core/leader/switch/account-doors-isolation.test.ts`).

Only a Walnut with the experiment on **and** witnesses set up registers a checker; otherwise
`leaderPermitActive()` is false, every door returns at once and no permit code is loaded
(`doors.ts` imports nothing; the rehearsal's "no witnesses" scenario records every module of
`src/core/leader/` a real server loads with `switchable_leader: true` and `every_experiment: true` and finds only `doors.ts`).

**A refusal never loses the work and never repeats it**: a routine slot stays due and its
catch-up runs it once; a trigger fire is not claimed or acked, so the daemon replays it; an
approved mail stays `approved` and the reconcile sends it once the doors open; pushes are held
on disk and one push says what waited; a lead wake waits for the doors to open in memory. The
leader's copies to its followers (tasks, the copy kinds, search, the device list, notes and
memory) run a round each time the doors open (`doors.ts` `onOutwardDoorsOpened`, told to every
copy through `replication/replica-targets.ts`): a round the door refused is otherwise not sent
again before its sweep, 5 to 10 minutes later (`tests/core/replication/doors-open-resend-ratchet.test.ts`). A
remote delete, a list rename, the old copy of a cross-source move ("[Moved]", completed) and an
answered unsubscribe letter are held on disk instead, in `cache/leader-deferred-work.json`
(`src/core/deferred-door-work.ts`, leader data: it moves with the home, so what the old leader
held during a handover is done by the new one). One entry per key (a second rename of the same
list replaces the first); the permit runtime arms it at boot, and at each opening of the doors
every entry is claimed: stamped in the file with this process (host, pid, a token of this
incarnation), run, and only then removed. Delivery is **at least once**: a stop or a crash
between the claim and the removal leaves the stamped entry, and the next replay takes back a
stamp of a process that is gone (another host's, a dead pid's, an earlier incarnation's, or one
over an hour old) and runs it again. A second run is harmless: the rename or the moved mark is
set again, a delete is answered 404, and the unsubscribe ledger's claim refuses a second
attempt. A refusal during the replay holds it again; an entry whose plugin is not loaded gives
its claim back and is tried again every 5 minutes and at each opening. A remote delete that
fails (an error, not a refusal) is held again for a later try, 5 tries in all; a source with
`confirmRemoteDeleted` is also retried by the sync tick from its tombstone. The file is read
under its lock and any read error but a missing file stops the change, so an I/O error never
writes the held work away; a file that does not parse is moved aside to `.corrupt-<time>`
(logged) and the work goes on from empty. With no permit guarding the process, or on a boot
that is not normal (a switch's trial), nothing reads or writes that file.
Routes answer 503 with a plain message.

**Acts that can cut a link wait for the commit.** A new leader holds the permission before its
commit is confirmed, and a witness its commit needs may be reached over a host's own link (the
[witness relay](#the-witness-relay) rides the host's bridge; way c rides walnut-net). So a door whose
act can cut a host's or a witness's link (`OutwardDoor.cutsLinks`) asks `assertLinkCutDoor`,
`linkCutDoorRefusal` or `linkCutDoorHeld` (`doors.ts`): the permission, then the switch's commit.
"Confirmed" is `moved-home.ts` `switchCommitStanding`: this home has a switch whose `to` is this
machine and that is not `led` yet, and this process's own record above the handover stands on a
majority. It reads only `promoted.json` and the permit, not the verdict a host connect waits on
(`judgeSwitchedHere`), so an [automatic takeover](#automatic-takeover) (whose `promoted.json` names
no hosts) waits the same way. Once it stood in a process it stays confirmed there; a home no switch
made has nothing to wait for, and with the experiment off no gate is registered (`boot.ts` registers
it before the permit's first round). The doors:

| Door | Before the commit | Once it stands |
|---|---|---|
| `mintMachineToken` (a host's companion credential: a create, and on "already exists" a delete and a re-create) | mints nothing; the host is recorded (`machineTokensHeldForCommit`) | each held host is minted and pushed its bridge, retried after 2, 5, 10 and 20 s if that fails (`HELD_MINT_RETRY_MS`), then on the normal 5-minute re-push |
| `deleteMachineTokens` (a banned host's tokens, a rotation) | deletes nothing; a ban's names answer failed, a rotation answers 503 `switch_commit_pending` | the next ban read (every minute) deletes them; the person rotates again |
| `bridgeCredentialHeld` (`web/routes/devices.ts`: the console's re-pair and removal of a `bridge-*` name; a phone never waits) | 503 `switch_commit_pending`, "Walnut is finishing the switch to this machine; try again in a minute.", marked handled (no incident card), checked before either the local or the cloud record goes | the person tries again |
| `finishRemovals`, `removeMachine` (`core/net/net-mac.ts`: a machine off walnut-net's member list), `unregisterSetEndpoint` (`net-service-sets.ts`) | a pending removal stays pending; a new one answers 503 `switch_commit_pending` | the next walnut-net sync deletes it |
| `issueOnce` (a host's door credential; a conservative hold, since a rotation leaves the old key good for 10 minutes) | mints and sends nothing | sent again if the host is still on its link |

2026-11-29, a lead rehearsal: the new leader's cache had no token for host H, its mint got
"already exists", deleted and re-created the device, the companion revoked H's credential (4001),
H's bridge and the witness relayed over it went down, and the commit could never be confirmed (the
push to H was dropped 124 s later, `HomeMoveHeld`). The cache lacked H because of the race on the
old leader fixed by a4ff87a94b: two mints at once, and one write of the cache dropped the token the
other had just written, before the standby copy took it. The re-mint after the commit still cuts
H's bridge (the companion has no rotation that keeps the old token): the `mac-shaped` rehearsal
removes H from the cache before the switch and measures it: over 6 runs (2026-11-29) H's bridge was
cut 0 to 4.3 s (the close, code 4001, to the next connect), B chose every renewal across it
(longest gap 16.6 s for a 15 s round) and acted throughout.
`tests/core/leader/switch/link-cut-doors-ratchet.test.ts` lists every place in `src/` that names the
companion's devices (`/api/devices`) or walnut-net's members (`/net/members`), by file and function,
gated or with why it cuts no link, and fails on a new one.

**Op ids.** A mail send also registers its op id (`mail:<idempotency key>`) with the witnesses
before it goes out (`beginOutwardSend`: the permit core's `registerOps` and `beginSend`) and
reports how it ended (`sent`, `not-sent` when it surely never left, else `unknown`). An op an
earlier holder registered and never reported is never sent again: the mail row settles
`unknown` ("check the Sent folder"), and `walnut leader status` lists it
(`local/leader-switch/unresolved-ops.json`). Outcomes the witnesses report go into the data
(`cache/leader-op-outcomes.json`, 30 days), which outlives their entries. Doors with no stable
key of one logical send (unsubscribe clicks, calendar creates, pushes, plugin writes, task
sync) check the permission only: a once-ever id would refuse a legitimate retry for good.

A plugin placed on another machine (experiment `plugin_backend_on_host`) has its sends counted by the same rules
through `send/begin`, `send/report` and `send/status` (`backend-leader-sends.ts`). A leader with no switch counts them in the
solo send ledger (`local-sends.ts`, `cache/solo-send-ledger.json`, leader data): the op is written `sending` durably before the
send is made, `sent` is final, and one id is begun once. After a restart an op still `sending` is `unknown`: never sent
again, and a Walnut Health item names the plugin and the machine and says where to check (a mail plugin tells of its own
unknown send itself, so that one is not told twice). Nothing is written for a Walnut that places no plugin elsewhere, and the
leader's own doors are unchanged; only the leader mounts the ledger (a replica or the companion never does). Because the
leader's own doors are not counted there, every plugin's handover on a solo leader is strict (stop, confirm, start; the
replica's lease stops a leased built-in too, and a built-in plugin is named on a machine, and handed to it, only while that machine's replica reports
`pluginBackendsLeasesBuiltins`: a pick of an older build is refused with "update Walnut there first" and the row greys it; a
machine with no report, an older build reached by config.yaml, `PUT /api/config` or Automatic, or one downgraded after the
placement is never named it (the runner asks again at every look), and the leader keeps the plugin, a copy there stopped and
confirmed first), so the two
copies never run at once.

The file keeps a last good copy (`.bak`), written right after the file with the same content, so at any moment one of the two is
whole and current. A file that does not read is copied aside (`.corrupt-<time>`, the file itself stays) and read back from that
copy, else from every op id its raw text still names (each `unknown`); with nothing left to read, the ledger is blocked: every
counted begin is refused and a Walnut Health item says so, until the person presses its button "I checked, start again" (the
person's own request; an agent must pass his own words in `user_words`, checked in Walnut's record like an answer to a task's
ask: user-spoke.ts verifyUsersWords). The reset reads the file once more: when it reads now, everything it holds stays and only the
block goes; the ops are cleared only when it is still damaged to the end. A read that fails for another reason (EMFILE, EIO,
EACCES) is not damage: it blocks only that ask, is never kept, and the next ask reads the file again. A stopping server first
refuses every begin, lets the ledger end its writes, and only then lets go of it.

When the leader switch is set up, the permit runtime's start looks for the ledger (the file or its `.bak`; a leader with the
switch that never placed a plugin has none and writes and waits for nothing) and reads it without writing. It takes every op into
the witnesses' record through the book's own path (register, begin, report): an op reads back as sent, not-sent or unknown on any
machine that leads later; one the witnesses hold as registered with no outcome (an earlier start died before it reported) is
settled with the outcome the ledger knows (`settleUnknownOp`). Once every op is in the record and the witnesses took what was
reported, the ledger and its copy are renamed to `.adopted-<time>` (so no later start registers them again; a start before
that takes the same ops in again, harmlessly). A ledger that cannot be read back at that moment refuses only the counted begins
of plugins placed on other machines (not the leader's own mail, plugins or routines) until the reset. Limit: while the ledger is
damaged (with no copy and no op id left in it to read), a switch leader's own doors pass, so one case can send twice: a
`mail:<key>` that another machine sent while the ledger was solo is known only in the damaged file; if Mail then runs on the
leader again and the leader's own copy of that mail row is still `approved`, its own door begins it and sends it once more. It
needs all three (damage with nothing to read back, Mail moved back to the leader, a stale row); the reset does not close it. When the switch is turned
off again, the solo ledger starts afresh and takes in the permit's outcomes (`cache/leader-op-outcomes.json`) and its unresolved
ops (`local/leader-switch/unresolved-ops.json`) on its first open. Limit: turn the switch off from a running leader. A leader
that crashed with a send begun and unreported leaves that op only in the witnesses' records (not in the data, not in the
unresolved list), so a solo ledger opened after the switch is turned off does not know it.

The button on the blocked item is a `call` button: a POST of Walnut's own API that only Walnut writes into its own record. The
console never posts a path it read from a record: the click goes to `POST /api/notifications/<id>/actions/<n>`, and the server
runs button `n` of the record it holds, only when the record was written on this machine (a card relayed by the cloud companion
loses its `call` buttons when it is taken in, and a record with an `origin` is refused), only for a path on one list
(`src/lib/notification-call-paths.ts`, today the reset), with the record's own arguments (the request adds only an agent's
`user_words`). The frozen `/api/v1` feed, and the copy of the feed a companion or a host replica shows, leave `call` buttons out (the button is run on the leader).

Each door call is written to `local/leader-switch/may-act.jsonl` (rotated at 4 MB) with the
permission's changes, which is how the rehearsal proves that the two machines never act at the
same time (`scripts/leader-switch/one-leader.ts`). It reads them two ways. By record, with no clock: each line
is read under the record its process last named (a lease or lost line; the door lines after it inherit it),
and the old leader acts only under records below every record the new leader acts under in that switch. By
time: the new leader's times are taken onto the old leader's clock with the offset the rehearsal measured
(`clocks.ts`: five exchanges with the other machine's agent, the shortest kept, at the start and again at each
comparison; each side reads its wall clock at a millisecond edge and this computer times the exchange with
`performance.now()`, so a link of well under 1 ms still reads to tenths of a millisecond), and every comparison
is widened by the bound in the direction that fails: both exchanges' halves plus how far the offset moved since
the start, rounded up to 0.1 ms and never under 1 ms for a machine across a link. A machine reached through an
agent is always a second clock, whatever its measured offset. The check line prints "two clocks", the offset and
the bound with one decimal; on one computer it says "one clock" and the bound is 0.

## Downtime

Measured by the rehearsal (from the old leader's stop to the new one ready with its doors
open) on clouddev, under a 5-minute load of about 90 on 48 cores. The final batch only reads
what changed since the last periodic batch and the promotion is one rename, so the home's size
counts mostly through its number of files; the two server starts are the rest. A standby that
is behind is refused at preflight (see "The standby caught up first"): its final batch would
not fit in the commit window.

| Home | Downtime |
|---|---|
| small (a few hundred files) | 8.2 to 8.8 s |
| 20 GB of leader data (80 files of 256 MB, 20,000 small files, the databases) | 28.2 s: final batch and its second look 4.1 s, promotion 11.8 s (most of it making every file writable, made parallel since), trial 8.4 s, real start 3.8 s |

Between machines (the remote rehearsal, `--remote`: real daemons, the copy link of kind `daemon` through a loopback
proxy). Each figure names the `in_process_daemon` value it ran under (`true`: each server runs its machine's
daemon in its own process, the default since 2026-11-25; `false`: the daemon program of its own). The runs of
2026-11-26 come first (clouddev, a load of about 40 on 48 cores, commit 783e6a9019, one run each):

| Home | Copy link | `in_process_daemon` | Downtime | Every host connected to the new leader after |
|---|---|---|---|---|
| small | unslowed | true | 13.2 s (main), 8.0 s (main, back), 10.3 s (measure) | 4.9 s, 1.1 s |
| small | 20 Mbit/s | true | 12.3 s | 2.7 s |
| small | unslowed | false | 11.7 s (main), 10.5 s (main, back), 12.8 s (measure) | 3.4 s, 1.1 s |
| small | 20 Mbit/s | false | 12.9 s | 2.2 s |

The step-6 runs later the same day (commits 0d0a109fb4 and efe59a6105, a load of 20 to 40, each switch after its standby
caught up): `true` 12.8 s (main), 8.0 s (back), 16.5 s unslowed and 13.0 s at 20 Mbit/s, the standby caught up 8.2 s and
20.3 s before the two; `false` 14.0 s, 13.6 s, 22.0 s and 12.8 s, caught up 14.3 s and 37.4 s before.

The same at a load of about 50 (commit 49e4c30ec3, 2026-11-25, `false`): 18.1 s, 19.8 s back, 20.9 s unslowed and
14.7 s at 20 Mbit/s; every host connected after 7.1 s, 1.9 s and 3.2 s.

Earlier runs, all under `in_process_daemon: false` (the default then), on clouddev under a load of 60 to 100 on
48 cores, 2026-11-24:

| Home | Copy link | Downtime | Every host connected to the new leader after |
|---|---|---|---|
| small (a few hundred files) | unslowed | 11.8 to 17.2 s | 1.3 to 3.9 s |
| small (a few hundred files) | 20 Mbit/s | 18.4 s | 1.8 s |
| 1 GB of filler | unslowed | 22.1 s | 4.7 s |
| 1 GB of filler | 20 Mbit/s (`slow {bytesPerSec: 2_500_000}`) | 22.9 s | 5.0 s |

20 GB of filler between machines (`--remote --gb 20`, 80 files of 256 MB and 20,000 small files, on clouddev
under a load of 50 to 75 on 48 cores with three other rehearsals running, 2026-11-25, commit 440b1ddf53,
`in_process_daemon: false`). Each switch ran its catch-up first (the time in brackets); the first standby batch
over the copy link took 1,057 s (tracked) and 1,023 s (ignored):

| Filler | Copy link | Downtime | Every host connected to the new leader after |
|---|---|---|---|
| tracked by git (`artifacts/`) | unslowed | 29.9 s (catch-up 15.6 s, 257 MB) | 6.9 s |
| tracked by git (`artifacts/`) | 20 Mbit/s | 31.0 s (catch-up 2.9 s) | 6.0 s |
| ignored by git (`voice-archive/`) | unslowed | 29.1 s (catch-up 2.5 s) | 7.9 s |
| ignored by git (`voice-archive/`) | 20 Mbit/s | 34.8 s (catch-up 2.6 s) | 7.0 s |

At a load of about 30 (one rehearsal, 2026-11-24, `false`) the tracked group took 21.1 s unslowed and 26.2 s at
20 Mbit/s. Later 20 GB runs, all `in_process_daemon: false`:

| Run | Filler | Downtime unslowed | Downtime at 20 Mbit/s | First batch | The whole home back (the first batch the other way) |
|---|---|---|---|---|---|
| f5b6728559, load 50, 2026-11-25 | ignored | 25.6 s | 26.1 s | 862.7 s | 801.7 s, 20.5 GB |
| f5b6728559, load 60, 2026-11-25 | tracked | 41.8 s | 22.0 s | 1,057.8 s | 1,197.6 s, 28.4 GB |
| f3c042ae8a, load 40 to 55, 2026-11-25 | ignored | 20.3 s | 32.1 s | 675.4 s | 718.2 s, 20.5 GB |
| f3c042ae8a, load 40 to 55, 2026-11-25 | tracked | 24.5 s (catch-up 108.6 s: 7.7 GB, 1.8 GB, 0.8 GB) | 24.1 s | 927.8 s | 982.6 s, 33.3 GB |
| ddeacdea67 (the lead's run), 2026-11-25 | tracked | 35.2 s (catch-up 35.9 s) | not measured: the standby was not caught up (below) | 1,101.0 s | 1,091.2 s, 29.7 GB |

Every host was connected to the new leader 6.0 to 8.4 s after the switch was done in these runs.

**Between two real machines (rehearsal (b)).** A on clouddev (a container, a load of 30 to 90 on 48 cores), B on the
other dev box (a load under 1 on 16 cores), the copy link and every witness way over ssh tunnels between them (a
round trip of about 48 ms for an ssh command, under 1 ms for the agent), under the default `in_process_daemon: true`.
Small home (`--remote` and `--only measure`):

| Run | Commit, date | Downtime A -> B | Downtime back B -> A | Measure unslowed / at 20 Mbit/s | Every host connected after |
|---|---|---|---|---|---|
| 2 | 8ee22c3e28 and 49bf07d0e1, 2026-11-29 | 10.7 s, 10.9 s | 8.5 s, 7.1 s | 14.5 s / 13.9 s, 14.1 s / 11.8 s, 9.2 s / 11.9 s | 1.1 to 5.4 s |
| 3 | 713a3bcf33, 2026-11-30 | 11.3 s | 15.6 s | 12.9 s / 19.2 s | 1.8 to 5.7 s |
| 4 | 0652b6ffa88, 2026-12-01 | 11.0 s | 16.0 s | 28.9 s / 22.3 s | 0.4 to 4.7 s |

20 GB of filler (`--only measure --gb 20`, tracked by git), the first leg unslowed from A to B, the second at 20 Mbit/s
from B back to A:

| Run | Downtime unslowed | Downtime at 20 Mbit/s | First batch | The whole home back (most of it unslowed) | Every host connected after |
|---|---|---|---|---|---|
| 2, 49bf07d0e1 | 19.0 s | 23.5 s | 883.3 s | 946.2 s | 6.4 s, 6.6 s |
| 4, 0652b6ffa88 | 18.6 s | 42.0 s | 901.1 s | 1,130.9 s | 6.0 s, 6.5 s |
| 4 again, 0652b6ffa88 | 28.9 s | 28.3 s | 931.4 s | 1,103.2 s | 6.6 s, 5.8 s |

The same switch varies by about 10 s from run to run. The last run kept every record and split its downtime into steps
(from the old leader's stop to the new one serving):

| Step | A -> B, unslowed | B -> A, 20 Mbit/s |
|---|---|---|
| Old leader: doors closed, final batch, final mark | 16.3 s (on clouddev) | 6.7 s (on the other box) |
| The new leader sees the mark | 0.6 s | 0.8 s |
| Promotion (on a switch back it first stops the old home's standby server) | 3.7 s | 7.6 s (on clouddev) |
| Offline check (the path scan) | 2.5 s | 3.3 s |
| Trial server: start, online check, stop | 3.1 s | 3.3 s |
| Commit at the witnesses, then the real server serving | 2.8 s | 6.6 s |
| **Downtime** | **28.9 s** | **28.3 s** |

The slow link set nothing at the stop: the catch-up just before it sent 0.1 to 0.2 MB. The loaded machine is the
slow half in both directions (clouddev's final batch 16.3 s against 6.7 s; its promotion, trial and commit 21.6 s
against 12.6 s). The old leader also stops acting 2.8 to 3.4 s before the stop begins, during the stop's last
catch-up look; that time is not in the downtime. The 42.0 s run kept no records, so which step took its extra time
is not known.

**A switch back after a switch waits for a whole copy.** After a switch, the switch back has to wait until the new
leader has copied the whole home back to the old machine (the copy the other way is a new one): 12 to 20 minutes unslowed (20.5 GB of leader data git does not take: 12 to 13 minutes; a home whose filler git tracks, 28 to 33 GB with its git objects: 16 to 20 minutes), and hours on a slow link. The runs above measured 718 to 802 s (20.5 GB) and 983 to 1,198 s (28.4 to 33.3 GB)
for that first batch back; at 20 Mbit/s (2.5 MB/s) 20 GB is about 8,200 s, 2.3 hours, by arithmetic (not measured). Until
that batch landed and a later one fits the catch-up's budget, the switch back is refused as not caught up
([The standby caught up first](#the-standby-caught-up-first)). In the lead's run the 20 Mbit/s switch back was
tried while the copy back was still sending: its catch-up ran 300 s and refused, and the try a minute later was
refused by the candidate's check as "is the standby running?" while a batch was still under way. Both are what
the rehearsal now waits out first, and the check now says the second case for what it is
([The preflight from the candidate's side](#the-preflight-from-the-candidates-side)). Seeding the copy back from
the old machine's handed-over home, so that the first batch back sends only what changed, is not built.

The `.gitignore` is leader data, copied with `.git` (until 2026-11-25 it was left out as rebuildable, and the
promoted home booted a repo with no ignore list: its auto-commit took in `tmp/`, where the standby spools its
chunks, and `/voice-archive/`, so its `.git` changed all the time, its batches back never stood, and the switch
back was refused). A boot, and every `add -A`, writes back a missing one, the committed copy first. The
rehearsal checks after each switch that the new leader's `.gitignore` is as committed and that git tracks
nothing under `tmp/` or `voice-archive/`. A first batch of 20 GB over the copy link stands now. In the earlier
runs where it never stood (11 void tries in 55 minutes) every rehearsal home had no ignore list at all (the
rehearsal makes its repo with a bare `git init`, and a boot wrote none into an existing repo), so the leader's
auto-commit hashed `tmp/` and the filler every 30 s: the likely cause, not proven.

## Paths

A home promoted on another machine, another OS or under another account still holds the paths its
stores wrote on the old one: the old home (`/home/old/.open-walnut/...`) and the old account home
(`/home/old/...`, from `account_home` of each `machines` entry, else its `env.HOME`). The promotion
rewrites them by a rule table, and the trial's self-check scans for what is left.

**The scan** (`src/core/leader/switch/home-paths.ts`) reads every file of the home: config and other
YAML by key, JSON by key path, JSON lines by line and key path, SQLite by `table.column` and row (JSON in
a column by its key path too), other text by line. A file over 16 MB is listed as not read, binaries are
skipped, a database's `-wal` is read through the database. A path is a root followed by a separator or the
end of the path: `/home/a` is not in `/home/ab/x`. Unicode, JSON escapes (`\u00e9`, `\/`, `\\`) and
Windows-style roots (`C:\Users\a`, either separator after them) are handled. Measured on a synthetic home
of 22,004 files and 255 MB (20k notes, 2k thread files, a 200k-line log, a sessions database of 50k rows, a
tasks database of 20k rows; `WALNUT_HOME_PATHS_BENCH=1` on `tests/core/leader/switch/home-paths.test.ts`,
a dev box at load 90 on 48 cores): the whole home in 4.4 s (72,641 hits); the trial's scan, which skips
what a `keep` rule decides whole, 1.7 s (it still reads the tasks database's JSON). In the rehearsal the
trial's scan took 53 ms of the 8.4 s downtime.

**The rules** (`src/core/leader/switch/home-path-rules.ts`), the first that covers a place decides it:

| Where | Rule |
|---|---|
| `config.yaml`, `config/` | rewritten, both roots: a setting the leader follows on its own machine (a model, a key file, a source checkout) is the same place under the new home or account home. Kept: `leader_switch` (names both machines), the host-keyed places (`standby.walnut`, `usage.proxy_log_dirs`, `external_session_import.excluded_cwds`). `standby.dir` is set to the old machine's standby folder |
| `cache/applied-ops.sqlite` | the `home` column of this home's rows moves to the new home (rows already there win); another home's rows are kept |
| `tasks/tasks.sqlite` | a path in the home inside a task's or a project's JSON (`cwd` of Main and Ask, a routine launch) moves to the new home; a path in the account home (a repo, a task folder) is kept: the work and its files stay on the machine that ran it |
| `cron-jobs.json`, `triggers/`, `hooks/`, `actions/`, `commands/`, `skills/`, `CLAUDE.md`, plugins' files | a path in the home moves (a trigger's check script, a plugin's data); a path in the account home is kept |
| sessions, subagent runs, folder lists, `hosts/`, `workspaces/`, `tmp/file-history/` | kept: where a session or a subagent ran, on the machine that ran it (its transcript and folder are there; a sweep that removes left folders must find them where they were made) |
| notes, memory, histories, inboxes, threads, boards, logs, usage | kept: text a person or an agent wrote, or a log; nothing follows it |
| a copy beside a store (`config.yaml.bak`) | as the store |
| machine or rebuildable data (manifest) | never in a batch, so it does not travel |
| a top-level file no store of Walnut names | the user's own file in the vault: kept |

**Where a session runs** (`src/core/leader/switch/session-hosts.ts`), between machines only (the copy came over a daemon
link, so the ticket names the old machine's host key): a session row with no host (NULL, `''`, `__local__`) ran on the old
leader's own daemon. Its folder is kept, and so is its host: the old machine, now a host of the new leader, by the
`host_key` its `leader_switch.machines` entry gives it. A row on the new machine's `host_key` names no host now: that daemon is
the new leader's own. A row its host's own service judges (`judge: 'host'` on a named host, as `judgedByHost` in
`session-row-owner.ts` reads it) keeps its key, as the session channel's tables do; a row with no host is the leader's
whatever its payload says, and moves. A row whose host means the leader's role, not a machine, never moves: a router
area's own conversation (an area profile, as `router/history-write.ts` `hasAreaProfile` reads it) keeps its area's host
(`__local__`), so `isRouterAreaSession` still takes it and the router wakes on the new leader, whose own daemon goes on
with that conversation (a resume whose transcript is not there starts it under the same id). The swap runs once per switch (the switch id is marked in `sessions.sqlite` in the same transaction, so a promotion
resumed after a kill does not swap back). The trial's offline check does not compare that store's size with the
copy's (`offlineCheck` `changed`); its rows must be the copy's table by table, plus the mark row in its own table
(a row lost in one table and one added in another never cancel out), and its integrity check still runs. The rehearsal's `main` starts a session on A's own daemon,
switches, and checks that B lists it on host `machine-a` with its turn once, and that a message through B runs on A (the turn is in
the CLI transcript under A's home, none under B's). Without a `host_key` for the old machine nothing moves, and such a session would run on the
new leader's own daemon, where its transcript is not.

Anything else (a store no rule decides) fails the trial with the file, the key or row and the path, and the switch rolls back.
The ratchet `tests/core/leader/switch/home-path-ratchet.test.ts` fills a synthetic home with the real writers (task and
session stores, the config writer, the ledger, the folder lists), takes a real batch, promotes it to another home under
another account home, and fails on a hit no rule decides, on one the promotion should have rewritten, on a rule nothing meets
any more, and on a leader-data store of the manifest that is in no rule and not in `NO_PATH_STORES`.

## Rehearsal

`bun scripts/leader-switch-rehearsal.ts <work dir> [--gb N [--filler tracked|ignored]] [--kills] [--stops] [--trials] [--flag-off] [--restarts] [--paths] [--console] [--all] [--keep]`
runs on any Linux dev box (in a Walnut dev container: `walnut-dev run bun ...`). It builds two
machines and three witnesses in `<work dir>`, starts A on a synthetic home with tasks, notes,
a plugin's files and a routine, keeps a standby copy at B, drives writes through A's API, runs
the real `walnut leader switch`, and prints one line per check: every acknowledged write on
B by content, op ids replayed on B apply none twice, the routine's slots each fired once, the
two machines' permission logs never overlap, A started by hand (online, and with every witness
unreachable) runs as a standby that names B, answers a write `handed_over`, writes no door line
and leaves its home's hash unchanged, B's writes come back with `--back` and A leads again
(its standby stopped by the switch), B started by hand then is a standby naming A. `--kills` kills a job at each
step (the target job while it waits for the mark, the source job after the handover and during the final batch, the target
job during and after the promotion, during the trial, between the commit's majority and its records and after the commit,
the source job after it saw the commit) and resumes it; `--stops` runs the switch stop's cases
(`scripts/leader-switch/stop-rehearsal.ts`): a plugin's writer after the first final batch reaches B and the mark names the
later batch, the old home's standby names B's door, `--status` on both machines, a SIGTERM during the final batch (no mark,
the server ends within 60 s, rollback), the old leader's server killed in it (rollback), a source job dead after the handover
(the old leader cancels its own handover after `stop_wait_s` and leads on, the target job rolls back on its own), and a
launcher that restarts A's home during the switch back (its start waits, never leads, and leads once the switch's server
stops); `--trials`
breaks the copy (a corrupt database, a missing note, an old program, an old-home path in a store
no rule decides) and expects a rollback; `--paths` moves a home to another HOME prefix and checks
what the [path rules](#paths) did (the main run does too, and scans both homes after each switch);
`--flag-off` checks that nothing of it runs with the experiment off; `--console` runs the old
leader's console ([its rehearsal](./leader-switch-console.md#rehearsal)). Its tests are
`tests/e2e/leader-switch-real-*.test.ts` (a few scenarios per file, `tests/helpers/leader-switch-real.ts`). The standby copies and promoted homes are read-only, so at
the end the run makes `<work dir>` writable again and removes it when every check passed (`--keep`
keeps it); a failed run keeps it, writable, as evidence.

`--remote [--only <scenario>,...]` runs the same between machines (`scripts/leader-switch/remote-rehearsal.ts`): A, B and
a third host H, each with the built standalone daemon (refused when `dist/daemon-binaries` was built from other source
than this checkout's: `bash scripts/build-daemon.sh`), every link a loopback proxy that can cut or slow it, the companion as
the third witness. Beyond the checks above it asks: A acts only before it stopped and B only after the commit
(`checkOneLeader`); once B leads, A opens no new connection to B's daemon or to H's; the routine fires on A before the switch
and on B after it, each slot once in total; at each kill point the job died there (the source job's exit 4, or the target job
found dead and resumed) and the resumed switch finishes with both jobs `done`, no roll back. `standby-behind` writes
about 1.2 GB of new leader data just before a switch over a 20 Mbit/s copy link: the preflight's catch-up refuses
it, and the old leader never stopped (its permission sampled every second, its mayAct and door lines, its server
process, the witnesses' record). `measure` switches with the copy link unslowed, then back at 20 Mbit/s, prints each
catch-up's batches, and checks the old leader's log: no git line writes the data repo once its switch stop began.
`forwarded` needs the machine that does not lead to be a lasting host of the leader. The full run's `main` leaves B so;
under `--only` it switches first, twice when B is no host yet (to B and back), so B ends as the host as main leaves it;
once when B's row turns its server off and the leader's does not (`scripts/leader-switch/forwarded-prep.ts`). The
one-box world holds A's row as a carried config holds the old machine (no server switch: on by default; until
2026-11-30 it turned A's server off, and the new leader took the switch's host service on A down seconds after the
commit). `old-machine-service` (last of the shared world's) turns the leader's own row off in its config and checks
the preflight refuses with the sentence and changes nothing; then, with the row on by default, switches and checks,
from the commit to 30 s after it and until the old machine's console stands, that the host service it left there is
one process (its pid file, sampled every half second), its relay socket there, the new leader reads it running, and
the old machine's address answers as the new leader's console. That service is a daemon program's child there, so it
runs no session side and dials no door (`host-boot.ts hostCanRunSessions`); the door link of a machine whose one
service it is, is `tests/core/host-server-switch-held.test.ts`. The runner's `status` reads an answer that names
another machine as that machine's console, never as a second leader.

`mac-shaped` (step 5's accept test, [The witness relay](#the-witness-relay)) runs in a world of its own after the others
(`--only mac-shaped`: that world alone; with B on another machine too, see [the Mac shape on another machine](#the-mac-shape-on-another-machine)). B is the Mac: it keeps no witness, and nothing dials it but A's
server's copy link, which ends at A's stop; w-a has no door anyone else reaches; H is the other dev box, whose one service is a
real host replica of A on H's daemon (started from A's own link with the spec the switch sends the old machine,
`scripts/leader-switch/host-services.ts`, since the rehearsal's transport runs no install) and keeps `w-h`, `relay: w-k`.
w-h's door url answers only `witnesses init` (a stand-in host replica on H) and then refuses every connection: nobody reaches a
dev box's door from the Mac (here A cannot either, one url for both; A reaches w-h over way c). In order: the companion's relay
answers for w-h with w-h's own door (on a fresh world this waits for H's bridge: A's first push of it came before A held the
permission and was refused, the next is DaemonConnection's 5-minute re-push, about 280 s); with `relay_commit` off the
preflight refuses (this phase's refusal, its words naming the relay B's check took), nothing changes; the red control, `relay` taken out of w-h's entry: B reaches 1 of 3
and the preflight refuses; both on: the switch completes, B's commit (its own may-act line) stood after A's server process had ended (its pid, not its lock, which goes in its final batch), its check reached
`w-k` direct and `w-h` relay, w-h and w-k hold B's record, the check said the companion is one path for both votes, and the copy
link took no connection after A's stop. That switch starts with no token for H in A's token cache (taken out before the
last batch, so the copy carries it to B, as the 2026-11-29 race did): B mints H's token only after its commit stood (read
from B's own lines in its own order, `scripts/leader-switch/own-commit.ts`: its may-act line of a record above the
handover, the gate's release, the mint; never the target job's step times, which see the commit later), H's
bridge does not close between the switch's start and that mint, it is back after it, and B acts throughout; the cut and
B's renewals across it are timed. Then back to A.

**Every switch starts from a standby that caught up.** Wherever a rehearsal starts a switch (each scenario of `--remote`,
each one-computer case), it first waits until a batch of the leader's standby runner that began after the writes the
switch must carry took at most the catch-up's budget (50 s of the default window) and landed at the copy
(`untilCaughtUp` in `scripts/leader-switch/rehearsal.ts`, read from the leader's log line `standby: batch committed`
and the copy's status): the test the switch's own catch-up runs. The wait is bounded by the home's size
(`catchUpBoundMs`: 180 s for a small home; with `--gb N`, 30 minutes or 3 minutes per GB, the larger: the first
batch the other way after a switch is the whole home). When the bound runs out the check reads `<scenario>: the
standby caught up before its switch (no switch was tried)`, FAIL, with the leader's batches since and what is under
way at the copy: a standby that did not catch up, never a failed switch. A switch whose preflight still refuses as
not caught up a standby the rehearsal saw caught up is the switch's failure: `<scenario>: the switch's preflight takes
the standby the rehearsal saw caught up`, FAIL, naming the batch it saw. `measure` waits unslowed first, then again
with the copy link at 20 Mbit/s, so it measures the final batch over that link and not the backlog; a refusal there
waits for the standby again and tries once more, and a second refusal after it was seen caught up fails the switch
(`switchOnCaughtUp`). `standby-behind` waits the same
way before it writes its 1.2 GB (its earlier 180 s wait for one batch failed on a 20 GB tracked home, whose second
batch carries the git objects of the whole filler).
`--slow-copy-back` (with `--remote --only measure`) slows the link the copy goes back by to 20 Mbit/s before the
first switch of `measure`, so the whole home the new leader copies back, the first batch after a switch, runs at
20 Mbit/s too (without it that batch is waited for unslowed and only the final catch-up is slowed). The first batch
is waited for apart from the switch's own budget (`untilFirstBatchLanded`), and the wait rests on no estimate of size
or rate: it goes on while the copy grows (the chunks landed at the old leader's standby folder and the apply after
them, read every minute) and fails only after 10 minutes with no progress ("stalled", naming the bytes so far and the
last progress time) or past a cap of 3 times what the home's real size, measured at the start, needs at the measured
wire factor (`slowCopyBackCapMs`, never under 30 minutes). The TIME line, on a pass and on a failure alike, gives the
duration, the payload bytes (so far, on a failure), payload MB/s, the wire bytes the slowed link carried (up and back,
from the proxy's `carried()` counters), the wire MB/s and the overhead factor, wire bytes per payload byte. The
payload sent is base64 (4/3, `remote-transport.ts` fs.writePart, 1 MiB parts, one request at a time); measured on one
box 1.33, between two machines 1.52 (the rest is one round trip and the receiver's write per part). The 20 GB home is
33.7 GB of payload (1.65 times the filler) and takes about 5 hours to come back at 20 Mbit/s on one box, about 7
hours between machines. A run of `--gb 20 --slow-copy-back` takes about 5.5 hours on one box.
The main scenario and `measure` end with TIME lines `witness renew round trip ...`: per machine and witness, the last,
median, 95th percentile and maximum of the time from the permit client's renew to that witness's first answer, over
the last 64 renews, and the way the answer came by (here, direct = the door, link, relay). They come from the leader
status (`GET /api/leader/status`, `permit.renewRtt`, in memory in the permit client: nothing is logged per renew, no
decision of the client reads it, and the field is absent until a renew was answered and when the permit does not run).
`--gb N` puts the large filler under `artifacts/` (`--filler tracked`, the default: the leader's own git writes
about as much again into `.git`, the pressure case) or under `voice-archive/` (`--filler ignored`: leader data git
never takes, as a real home's recordings).
It runs the default configuration (each server runs its machine's daemon in its own process, and keeps
its sessions at a stop as the production dir does: `WALNUT_DAEMON_PERSISTENT`), and the main scenario
checks that the session on A's own daemon keeps its CLI process across the switch stop, A's standby and
the switch back. `--in-process-daemon off` pins `in_process_daemon: false` (the daemon program of its own,
the shape before the experiment's default). The header and every `TIME` line name the setting
(`under in_process_daemon=...`). A link to a machine's daemon dials the port in that machine's
`daemon.port` at each connect, as a leader's tunnel does: in process the port moves with each holder.

**Rehearsal (b): B on another computer.** `--remote --real <host> --real-socket <socket> --real-root <folder there>`
runs the same scenarios (one code path: the world is an interface, `RemoteWorld` in
`scripts/leader-switch/remote-world.ts`, with machine B on this computer in (a) and on `<host>` in (b),
`scripts/leader-switch/real-world.ts`) with only synthetic homes. A, H and the companion stay in the dev container;
B's processes run on the other machine through an agent (`scripts/leader-switch/machine-agent.ts`) the driver starts
there over one ssh channel, and every read of B's files (`readTargetState`, `readMayAct`, `readMarker`,
`snapshotHome`, the server log, `sessions.json`, the CLI transcripts, `/proc/<pid>/environ`, the leader relay socket,
git) runs there, through the same operations (`scripts/leader-switch/machine-ops.ts`) rehearsal (a) runs in its own
process: a path names its machine (`machine-io.ts` `ioAt`). Every link between the two machines is an ssh tunnel at
the same port on both ends, on 127.0.0.1 here and there, and a unix socket between the host's ssh master and the run
container (`transport.ts`), and every cut or slowdown is the same proxy on the clouddev end. The ssh
connection is ONE master a person opens on the clouddev host with the account's own key and known_hosts
(`scripts/leader-switch/real/ssh-master.sh open`, `StrictHostKeyChecking=yes`: a host whose key is not there stops it,
and nothing ever adds one); the driver's clients only use its control socket (`ProxyCommand=/bin/false`: a client that
finds no master fails instead of connecting). On the other machine it first reads its load, memory and disk
(`real/preflight.sh`): no run when the load is not below its core count, under 3 GiB of memory is available, or the
disk has less than 3 times the data (3 GiB for the small-data scenarios); `--gb N` asks for 3 x (3 + 2N) GiB, and
without it the run goes on with no filler and says so (`NOTE`). It makes a fresh owner-only root
(`real/make-root.sh`), stages the commit's tree, its build and packages and this Bun there, and runs only a clean
tree whose commit is on trunk (the header prints it). A production process of that machine that changes during the
run (`real/snapshot.sh`, every minute) ends the run at once, cleanup first. The cleanup (`real/cleanup.sh`, at every
end and on SIGINT or SIGTERM) ends the run's processes there by pid only: a process of this account whose cwd or
program is under the root and that started after the root was made; any other pid is printed and left alone; then
it removes the root and compares the machine's processes with the snapshot from before. (b) has no way c link of its
own (rehearsal (a)'s service link to w-b): A reaches w-b by its door, as a real deployment does, and once B has led also
over its daemon link to B's host replica (the `link` way). Every cut of a witness severs all of them: its door, its service
link, the witness route of the daemon links to its machine (the daemon link stays up, so the standby copy goes on), and the
companion's relay with w-k's door; a cut of every link also takes the daemon link to the other box. Each cut is checked:
from the leader's own status (`permit.renewRtt`, answered renews per witness) no witness cut may answer any permit client
of a machine that does not keep it, and one that does fails the check naming the way ("the cut left way link to w-b
open"), as a fault of the rehearsal's cut, not a product result. One exception, the
setup: a host replica's witness has no setup route on its door (above), so `witnesses init` sets w-b up over a
setup-only link to its machine (the leader door of a host's service over w-b's root, run by the agent there, the
stand-in of the leader's daemon link a real deployment sets it up over), which the world closes right after
(`endSetupLink`): every permit round after that reaches w-b through its door. A rehearsal machine's server
(`machine-server.ts`) also keeps its exit trace in its own daemon dir: a server appends it to
`/tmp/open-walnut-exit.log` whenever the account's production daemon dir is `/tmp/open-walnut`, even with its own
`WALNUT_DAEMON_DIR` (`exitTraceFile`), which on the other machine is its real service's exit log. `--real-fake
<folder>` runs the whole driver against a folder of this computer instead (the fake transport: a local shell, the
same loopback), and `--real-confined` then lists every file (not folder) written outside B's root and A's own places
during the run, and apart from them the ones on places other sessions write too (the repo's git dir, the task's
evidence folder).

#### The Mac shape on another machine

`--remote --real <host> ... --only mac-shaped` (alone: it is a world of its own, and a real run makes one world) runs the
`mac-shaped` scenario above with B on `<host>`, as a real Mac is: B keeps no witness and no host replica, names no door for
hosts (`leader_switch.machines[machine-b].doors` is left out: the handover leaves no door credential and tells no door, but
it still leaves the host service on A, and B reaches `w-a` through it once it leads), and **nothing is tunnelled to its server**: the driver reaches B's API through the agent's `http`
operation (a request on B's own loopback), not through a tunnel. A, H (the other dev box, with its own daemon, service and
bridge, keeping `w-h`) and the companion (`w-k`, the relay) stay in the dev container. B's tunnels are exactly: one `-L`, its
daemon's (the copy link, the Mac's walnut-net route in production, dialed by A's server until A's stop), and five `-R`, the
ports a Mac dials out to: the companion's TLS front (the https door `w-k` and the bridge) and plain door (its git), the links
to A's and H's daemons (used once B leads), and A's door for hosts (the switch back names it). No `-R` for `w-a`'s, `w-h`'s
or `w-b`'s door or front. It is proven from both ends (`scripts/leader-switch/isolation.ts`):

- the tunnels the run asked for equal that plan (`judgeTunnels`: an extra `-L` or `-R`, a missing `-R`, or a forbidden port
  in either direction fails the check);
- three probes on B's machine (after the setup, with B leading, at the end), through the agent's `probeIsolation`: a connect
  through each non-loopback address of the machine to each port B's processes listen on, and a connect on 127.0.0.1 to each
  door port that must be silent there; none may open (the fake transport shares one loopback, so it makes the first kind
  only and says so);
- a connect from this computer to B's server port is refused (real transport only);
- every port the run's processes listen on is on 127.0.0.1 (as in (b)).

A third red control runs on the real tunnel: with the relay on and `relay_commit` on, B's `-R` for the companion's TLS front
is cancelled (`Transport.unreverse`) and the switch's preflight refuses with "machine-b reaches 0 of 3 witnesses without a
leader link"; the tunnel is put back (the fake transport has none, so the companion's door proxy stands in and the check names
which it was). Not run on a real machine yet; what it does not prove is in [Not built yet](#not-built-yet).

**A plugin backend on the other machine, in (a) and (b)** (`--only plugin-backend-remote`,
`scripts/leader-switch/plugin-backend-remote.ts`, the experiment `plugin_backend_on_host`): the installed relay stand-in is
placed on the machine that does not lead, which never led, so it signs in on its own (the one-box console rehearsal,
`--plugin-backend`, covers a machine that led before). The scenario stops the leader and starts it again with the test knobs
that let its host-server manager run a follower there (`WALNUT_HOST_SERVER_APP_DIR`, `WALNUT_HOST_SERVER_APP_COMMAND` for the
program that runs it on another computer, `WALNUT_HOST_SERVER_ROOT`), and once more at the end with everything as it was. The relay
writes a heartbeat into its data dir on the machine that runs it (settings `beat`), and every check reads each machine's
heartbeat on that machine (`ioAt`): never two runners at a sample, and no two runs overlapping on one clock (the run's
measured clock offset). Checks: flag off moves nothing; placed there and held here; the tracker refused there (its sign-in
is in its settings); one send counted once and the leader's ledger says sent; moved back with the row's words; every link
between the machines dropped silently at the lease's real length (60 s, slack 45 s: when the replica stops, when the leader
starts, the gap, a held send, where the plugin runs after the link is back); a one-direction drop of the session link
(`dropOneWay` of the silent-link proxy; `REHEARSAL_PLUGIN_ONE_WAY=<link>:<up|down>` names another); and the replica's service
ended while the leader is silent. Tunnels for the stand-in service are opened like the others (`RemoteWorld.reverse`).

What it measured on today's trunk (one box and the fake transport, about 20 minutes each): the replica stops the plugin 60 to
63 s after a full cut and the leader starts it 170 s after, a gap of 107 to 110 s and never two runners; a send tried there
meanwhile is held; after the link is back the plugin stays on the leader. Two checks fail and are product findings, not
weaker checks: moving a plugin back to the leader shows no stage sentence in the row (the stage words exist only for a plugin
placed on another machine, `runs-on-view.ts`), and the replica's service restarted while the leader is silent runs the plugin
again for about 60 s beside the leader (its lease counts from its own start, `replica/plugin-backends.ts`). The one-direction
drop of the answers did not overlap in this world.

How its checks avoid passing on nothing: a heartbeat read that fails (an ssh blip) is counted and fails the window it fell in,
and a window needs enough good reads on both machines; the cuts are mended and the leader restored on every path (a throw
too), and the whole scenario ends by itself after 60 minutes; the lease constants are checked to be the real 60 s and 45 s;
the restart check requires the signal to have been sent, the old process gone and another one named by the leader's view.
One known gap of the (b) fake transport: `daemon-routes.ts` answers the follower's port probe on the driver's own computer,
not on the other machine, so a probe that would fail there only fails in the real run.

**The relay socket's path limit.** The leader relay's socket is `<daemon dir>/leader-relay/<16 hex>.sock`, 35 bytes
after the daemon dir, and a host service takes no socket path over 103 bytes (a unix socket's `sun_path` on macOS, the
one limit on every platform: `src/replica/leader-relay-entry.ts`), so a daemon dir longer than 68 bytes cannot carry
it. The service then serves no relay, logs why once and writes it beside the socket (`<socket>.why`: "the socket path
is N bytes, more than a unix socket takes (103): the daemon dir is too deep"), and the command on that machine reports
that instead of "no relay socket". When it is hit, give that machine's daemon a shorter dir (`WALNUT_DAEMON_DIR`; in a
rehearsal, a shorter work dir or root): rehearsal (b)'s daemon dir is `<root>/machine/daemon`, with
a root of 29 bytes (`/local/home/<user>/b2b-real` for an 8-letter user) a socket path of 79 bytes. The ssh control socket of rehearsal (b) has its own limit:
`real/ssh-master.sh` takes one of at most 90 bytes (ssh adds 17 while it makes it, and Linux takes 107).

#### The Mac itself: the Mac dials out

A real Mac is behind a NAT, so this computer cannot dial it: `--real-dial mac` runs the same `mac-shaped` scenario with B on
the Mac, and the Mac opens every connection. `--real-dial-fake <dir>` runs the identical code with B on this computer (a
local agent that dials a loopback port), which is what the tests and the fake run in `tests/scripts/mac-dial.test.ts` use.
Everything of it is in `scripts/leader-switch/mac-*.ts` and `scripts/leader-switch/real/mac/`; the person's steps and the
exact commands are in the task's `design/mac-step-commands.md`, and `make-mac-stage.ts` writes the same list as `sheet.md`.

- **One ssh connection, opened by the Mac** (`mac-dial.ts`). Its master starts with one tunnel, `-L 127.0.0.1:<control>` to a
  unix socket this computer listens on. The agent on the Mac (`machine-agent.ts --dial 127.0.0.1:<control> --token-file`)
  connects to it, says `HELLO <token>`, and from then on that socket is the agent's stdin and stdout. A wrong token or a
  second dial is dropped. Every other tunnel, the five B dials (`-L`) and the ones A dials (`-R`), is added later by the
  agent's `tunnel` operation, which runs `ssh -O forward|cancel` on the master's control socket only, for one of two forms
  and a port in the plan's range (`validateTunnelSpec`); the proxies and fronts take ephemeral ports, so the five are not
  known before the world is built.
- **Every port of a Mac run is the plan's** (`mac-dial.ts`). The plan's range is `planRange` of the two computers' ephemeral
  ranges (this computer's, and the Mac's from the gate's `ephemeral` part), from 30000 (`PLAN_FLOOR`, above the control port and
  the daemon's instance-lock port) to the top of either: 30000-65535 for a Linux box and a Mac, so what an OS picks is inside it;
  `rangeUncovered` refuses the run before anything starts when either is not, or when an OS picks from the plan's fixed part.
  The fixed part (`fixedRange`, in the plan as `fixed`: 30000-32767 there) is below both ephemeral ranges, where no OS hands a
  port to an outbound connection or a listen(0); A's and B's server ports and the self test's decoy come from it (A's and B's
  from `pickServerPorts`, skipping what the gate saw listening and the decoy), never from an ephemeral range (a port picked
  there can be taken before its server binds it again) and never from the 4800 base of the other modes. They are checked
  (`DialTransport.macListens`) with B's daemon port (after its stop is kept: `keepDaemon`) before any tunnel opens; every probe
  then checks that every port a process of the run listens on is the plan's (the control port, the master's own `-L`,
  excepted). The agent's own rule is the whole range (OS-picked ports in a tunnel are fine). The fake Mac enforces the same:
  `--real-dial-fake` runs each tunnel through the agent's own `tunnelCommand`, so a port outside the range fails there with
  the agent's words (`tests/e2e/leader-switch-mac-fake-ports.test.ts`). The first real run (082512) died at port 4822.
- **Not the Mac's production.** The processes of the run are started under `sandbox-exec` with a profile that denies the
  account's data folders (`~/.open-walnut`, the production's `~/.local/state/open-walnut`, `~/.local/share/open-walnut` and `~/.config/walnut`, `~/.claude`, `~/.ssh`, Keychains, LaunchAgents, and the caches of the Mac's own pipeline `~/.cache/walnut-cloud` and `~/.cache/open-walnut`), the programs that make sound or
  ask for a Keychain or an administrator, every non-loopback address, any unix socket outside the run's root, and ports 3456, 3457 and 3491 (connect and bind). `prepare.sh`
  proves it on decoys (a decoy folder, port and program) before anything starts, each denial next to a control that the same thing
  works outside the sandbox; if the self test fails the run does not start.
- **Every Mac judgement is made on the Mac; only whitelisted fields leave it.** The Mac's process list carries the person's other
  sessions (their prompts, task ids, work paths), and no copy of that may sit on clouddev. `gate.sh` writes its output to a file on
  the Mac (`OUT`, required) and `real/mac/gate-facts.ts` judges it there, printing one JSON object (`mac-gate-facts.ts`: the verdict,
  each check by its stable name with pass or fail and at most pids and numbers, the numbers the stage and the driver need, the
  gate's sha256); `make-mac-stage.ts --gate` and the driver's `--real-gate` take only that and refuse a raw gate. The GO gate is
  staged in the root (`run/gate.txt`) as the agent's "before": its watch (`mac-watch.ts`) judges every sample there and answers
  pid, start, version, listening and changed per production process with the verdict, and pid and kind per new dialog program.
  A dialed-in agent answers every other operation only inside the run (`agent-dial-policy.ts`: reads inside the root, pids of the
  run, `listenersUnder` without commands; the root's `run/` folder, which holds the gate and the watch's full lines, is neither read
  nor moved by any spelling of its path; git and walnut name no file outside the root). An error is one code of `mac-codes.ts`
  (`MAC_ERROR_CODES`), never its text: the text goes to `run/agent-errors.txt`. A gate without its end marker (`@@ end`) was cut and
  is refused; `gate-facts.ts --run` refuses a gate whose root is not that run's. The driver aborts when it cannot read the production
  watch twice or the dialog watch three times in a row (`watch-poll.ts`). No step of the operator's sheet (`real/mac/stage.ts`
  `macCommands`) prints a file or a program's output: each goes to a file on the Mac, and fixed words come back (`step-report.ts`,
  `mac-step-report.ts`); `tests/scripts/mac-sheet-output.test.ts` reads each command for that. C0 to C2 save their outputs in `/private/tmp/wrb-<run>.since.ev` on the Mac, and
  `judge-evidence.ts` runs there, printing only each check's status and stable id (the whole report is `judge.txt` there).
  `tests/scripts/mac-judge-on-mac.test.ts` plants user-shaped text and fails when any of it, or a key outside a whitelist, is sent back.
- **Gate** (`gate.sh`, `mac-judge.ts judgeMacGate`): refuse (not an Apple silicon Mac, a hold file, 22:00 to 08:00 local, under
  9 GiB of disk, no Command Line Tools, an unknown ssh host key) or wait (load, memory pressure, another test or build
  running, a Playwright lease under 3 hours old, a simulator lock). A wait is never a refusal and never takes another run's
  place: the driver itself does not wait, it ends with exit 5 and the operator reads the gate again after the wait.
- **One run, VOID and ABORT.** A Mac run is made once. A change of the Mac's production processes that has the shape of a
  deploy (a file named by `--real-production-update`: the server, daemon and walnut-net replaced, with the deploy's own
  helpers) is VOID: the run proves nothing and is never a pass. Any other change is ABORT. Both do the same: clean up, stop
  and report, with no automatic rerun and no run counter (the old `--real-void-ledger` flag is refused). The two differ only
  in what is reported. A session CLI of the person's own work is logged, never a change; so, in the Mac judge only (the
  `mac` option of `classifyProcs`: in every other mode a git or an MCP server appearing is still an ABORT), is what the Mac's
  own land and deploy tool (`walnut-cloud`, by its script path) runs for a verb that never touches the production (land, push,
  push-landed, deep, gate, live, serve, link-relay, follow) and its children, a git program, an agent session's MCP server
  (`walnut-core ... mcp-server`) and each gate's own host_exec job (`gateJobPids`: its shell and wrapper, never the server that
  carried it). The tool's deploy verbs (`deploy`, `deploy-landed`) and everything below them are the class `deploy`: seen in any
  snapshot, the gate's included, the run is never the same (VOID with a deploy shape, the tool's processes part of it; ABORT
  without one), so a deploy still building when the run ends is not missed. Any other verb is not logged. A process of the
  production's own shape (the server's binary, Walnut.app, walnut-net, the launcher, a daemon of a version folder) is never one
  of those, whoever started it.
- **What C2 reads is the run's own.** `run-pids.sh` (C0, before the cleanup) lists the pids the run recorded and everything
  below each one that is still the process recorded (its start second, as `cleanup-recorded.sh` checks: a reused pid's new
  children are not the run's). The agent records every process below the run's records as it runs, every 2 s (its own ps and
  lsof checks left out), with its names as ps shows them, and the second it saw each one gone; so a pid is listed live with
  its start second, or ended with its start second, its names and that end. `sandbox-denials.sh <marker> <pids> <root> <decoy
  port>` counts a denial as the run's (`run denials`) only while the pid was the run's process: from its start second, and for
  an ended one by one of its names and up to its end plus 5 s; a denial of a listed pid by another process (the Mac reuses
  pids) is counted apart, a NOTE. It also counts the denials of a process of a name the run runs (bun, node, git, sh, ssh, perl
  ...) that no pid list holds on a production folder or port of the profile or a program run (`unattributed run-shaped denials
  ...`, a NOTE for a person, not a finding: the person's own sandboxed sessions are denied those all day), and the self test's
  own denials of S5's decoys (`self test denials seen`); the judge passes only with no run denial and the self test's above 0
  (none seen means the log reading is blind, and a 0 means nothing). A blind spot the design accepts: a child of the run that
  starts and ends between two of the agent's 2 s passes is never recorded, so its denials land in the unattributed NOTE, not in
  `run denials`. Only a Mac shows the log's real names and target forms. `written-since.sh` counts the land's checkout `~/.cache/walnut-cloud/land/push-repo`
  (`k <folder> <files>`) instead of listing it, lists the tool's other files, and says when a walk or the count hit its bound;
  the judge knows the tool's folders and `~/.cache/open-walnut/tsc-done/<commit>` (this repo's `scripts/lib/tsc-done.sh`) as
  known sources, takes the checkout's count only beside a land's own log (`land/pick.log` or `land/landed.tsv`) in the same
  list, and fails a list the host cut. The Spotlight workers `com.apple.mdworker.shared.<uuid>` that come and go are ignored in
  the launchd comparison, nothing else.
- **Only three things need the person**: say go, tap Allow once on the host_exec grant, and sign in himself if his login has
  expired. Any other prompt or dialog (`judgeHostExecAnswer`: `may_prompt`, `makes_sound`, `foreground_input`, a screen in
  use, a 403 other than `exec_grant_required`, and any new SecurityAgent, osascript, say, afplay, security or "Install Command
  Line Developer Tools" process, read every 10 s) stops the run, cleans up and reports. `allow_prompts` is never passed and
  nothing is retried.
- **The Mac's addresses stay out of the repository.** `nat.txt` (the connects made to the Mac's own addresses) and the
  evidence folder are written in the task's directory, never in a git work tree (`evidenceInRepo` refuses one);
  `.gitignore` names `nat.txt` and `mac-rehearsal/`, and a test over `git ls-files` fails if either, a file named like an
  address, or an evidence file with a non-loopback address is tracked.
- **Cleanup** is by recorded pid with the start key checked before and after (`real/mac/cleanup.ts`; no `pkill`, no
  `killall`, no `timeout`), then the root is removed, and the operator judges `preflight.txt`, `post.txt`, `cleanup.txt`,
  `written-since.txt` and the rest on the Mac with `judge-evidence.ts`, which prints PASS, FAIL, VOID or NOTE per check id.

What only a real Mac shows, and the first read-only dry run (S1) is for: the exact `ps -o lstart=` and `lsof -F` text of that
macOS, that `sandbox-exec` applies the profile as written, the Keychain and Local Network prompts that do not come, `ssh -O
forward` over a real master, and what the machine's own load and test queue look like.

## Witnesses on other machines

A witness entry is `{ id, dir }` (a directory on this computer) or a witness kept by a machine,
`{ id, machine?, host?, url?, key? }` ([How a witness is reached](#how-a-witness-is-reached)). `host` is a `hosts` alias of config.yaml, or, when it is none, the machine id a
connected host reported in its hello. The list stays FIXED and a majority of it decides.

**One list, one meaning on every machine.** The config travels with the home, so on the other machine a `dir` is a different
directory with a different record: one witness id would be two witnesses. A list therefore has either only `dir` entries (one
computer) or only entries kept by a machine; a `dir` beside one is refused when the settings are read. A witness on the machine
that reads the config is named by that machine (`machine`), never by a `dir`, so it means the same record from either side. Two
entries that name one place are refused too (`machine`, `host` (ignoring case) or `url`; an alias and a machine id naming one machine
are found when the witnesses are set up: the first setup on a machine claims it, and a second witness id there is refused with 409,
`walnut leader witnesses init` also resolves each `host` and reports two that name one machine, and the claim is taken under a lock so
two setups at once make one).

**The route.** A host's Walnut service (`walnut web --replica`, the host's one service) answers
`POST /host-api/witness/request` (one permit request, one reply) and `POST /host-api/witness/setup` on
its leader door, the door only the host daemon's relayed streams reach
(`src/replica/leader-door.ts`, `src/core/leader/switch/witness-route.ts`, the wire in
`witness-wire.ts`). The record is on that machine's disk, `<state dir>/open-walnut/leader-witness/<walnut id>/<witness id>/permit-record.json`
(next to `machine-id`, outside every data home, `machine` class in the home manifest), kept by the
same code as a local witness: one file, one lock, a durable write before each answer.

**Who may ask.** The route answers only a caller that belongs to this Walnut, and the check is ONE
function, `authorizeWitnessCaller` (`witness-route.ts`). Today a caller can reach the door only through the host
daemon's relayed stream from the leader of the Walnut the service follows, and the Walnut id in the body must be
the one the service follows (403 otherwise; 503 when the service does not know its own). When the host-dialed door exists, a caller is authorized by the socket that passed its handshake (both sides prove the
credential's verify key by challenge-response): the door passes the credential's own Walnut and machine ids instead, no per-request token
is made, and that function is the only place that changes.

**When it answers.** A machine serves a witness only when the experiment `switchable_leader` is on (a host's
config is a copy of the leader's) AND an operator set the witness up (`walnut leader witnesses init`): a
witness that lost its record never starts over by itself, so a request alone never makes one. Otherwise
the answer is **404 `not_found`**, byte for byte the answer of a path the service never had (with the experiment off, when the
config cannot be read, and for a witness directory that holds a key but no record): nothing tells a caller from today's service,
and with the experiment off the door loads none of the permit code unless this machine keeps a record file of this
Walnut (it checks the flag, then for a file under the witness root; such a witness then answers as the next section says). 404 rather than 503
because 503 would say "a witness is here", and a caller gets nothing more from it (any answer but 200 is no answer to the permit
client). One answer says more: **404 `no_witness_here`**, given only by a service that runs the experiment, follows this Walnut,
and looked in that witness's directory and found neither a record nor a key. It is the one answer a setup's evidence counts as
`absent` (below). One witness id per Walnut per machine: a second `setup` with another id is refused with 409.
A body is stored only when it is exactly a permit record (every field checked, unknown fields refused, 400 otherwise).

**A witness while the experiment is off.** A witness a host service keeps (way c on the leader door and its call frames,
the companion relay's parked streams) goes by that host's copy of the config. With the experiment off there it still
answers when it holds a record of this Walnut, and only what lets the machine that record is about leave it
(`permit/rules.ts holderOnlyAnswer`, `PermitWitness.handleHolderOnly`): a witness that held a machine's permission
and went silent would lock that machine out, and only a person turning the experiment back on in the right order
could let it out. The record is the state of the permit itself, so it does not go silent with a setting.

| What it is asked | Experiment off, no record (or never taken) | Experiment off, a record held |
|---|---|---|
| read | the answer it always had (404 `not_found`, call frame 403 `not_callable`, relay 503 `no_relay`) | answered |
| grant, renew, release, cancel by a machine the record is about (its holder; for a release, the machine that gave it back; for a handover, its writer too) | the same | judged as with the experiment on (`judge`) |
| any proposal of another machine; a handover or list change of the holder | the same | refused, reason `holder-only` (its reply shows what it holds, as a read) |
| setup | the same | the answer it always had |
| switch note | the same | not kept: no witness (its door's 404 `not_a_witness`) |

That is the stand-down (below, "Turning it off"): a renew with no stamp while the leader leads, a grant once its old
record ran out at a leader restarted with the experiment off, then its release. A renew is answered too, not only the
release: the stand-down of a running leader is a renew (its witnesses' copies of the config may turn off before it
arrives), a restarted one needs a grant of its own machine before it may release, and the holder's renew or grant
never gives the permission to anyone else; a handover's writer may cancel it, or ask again once it ran out, as with
the experiment on (`runtime.ts wantFor`). The handover's receiver is a machine of that record too: once the handover
ran out, its grant is taken there even when it never committed (a committed receiver catching up a lagging witness
sends the same grant on the same handover record, and the witness cannot tell the two apart; product code sends it
only after the commit, and two leaders stay out by the judge and the majority, as with the experiment on). Beyond
the record's machines no grant is taken, so a standby never takes over through such a witness: each reply names the machines it takes proposals from (`onlyFor`), and the takeover rule counts its
ran-out record as free only for them (`takeover-rule.ts oldPermissionRanOut`), so no takeover starts that could not
stand. `grantable` in its replies stays what the judge says (the holder counts a witness behind by it). Not covered: a
witness that holds another candidate's stale grant (a split) refuses the real holder's repair grant until the
experiment is on again; its other witnesses still carry it. The
rule only answers less than `judge` would, so no history gives two leaders (the model check runs it,
`tests/core/leader/permit/model-check.test.ts`). A witness's direct door (way b) goes by the capability `witness-door`,
not by the experiment, and a witness this machine keeps for its own process (way a) by that process's config: neither
changes.

**Setup only from nothing.** A setup makes a witness record from nothing, so it is refused while any other witness of the list
may still hold records: a witness that lost its disk must not come back as a fresh one beside witnesses that still hold the
lease (it would say yes to a second machine, and that machine plus a witness with only an old record would be a majority while the
first still leads). Every setup therefore carries what the caller saw at each OTHER witness of the list: `absent` (reached, and it
answered `no_witness_here`, by any way: its directory holds nothing), `unreached` (no answer in time, or any other answer: a plain
404, a 403, a 502; it may hold a record),
`blank` (no record, generation 0) or `record`; the witness refuses (409) one that is missing or incomplete, shows a record
(`witnesses_hold_records`) or a witness not reached (`witnesses_unreached`), so a slow link never passes for an empty witness, and
`walnut leader witnesses init` does not send one it knows will be refused. The setup from nothing is for the first time a list is
made, so `init` runs against the leader server while it still waits for its first lead: that server opens no link then, and sets
each witness up the way it reaches it with none (one its own machine keeps in its state dir, a host over a registered reach, the
companion on its lane). `init` runs only against the leader's own running server (it refuses on a standby, a trial start or a
machine whose server runs no permission): only the leader mints a key, so a key never comes from a copy.

**A witness that joins later.** Once records exist, a witness that is missing (never set up, or its disk lost) is added through
the permit core's own way of adding a member, and only while this server leads: `init` again, on the leader. The leader first
sets it up as a JOINING witness from the generation the witnesses report, never below the one it runs on (`prepareJoiningWitness`,
`generationToJoin`: it takes nothing until a change names it), then takes it out of the running list (a list change it writes as
the holder, both steps) and adds it back by a second list change; `init` prints `joined`. Setting it up first means a setup that
fails (no lane, `key_differs`, no generation) leaves the running list as it was, with its spare. The setup goes the way the witness is reached: its own machine directly, a host over
the leader's link (now open), the companion on its lane; it carries the key from the leader's config, and a witness that holds
another key answers `key_differs`, which `init` reports by name (a key is never replaced). A witness that answered with a record
of another list, or did not answer, is left alone and reported. The model check runs it (a third witness joins after the first
lead, under restarts and a lossy network: `tests/core/leader/permit/model-check.test.ts`).

**The first lead needs two witnesses set up from nothing.** A first leader must reach a majority by ways a and b before it leads,
and see every other witness `absent`: a witness reached only by a `host` answers nothing before the first lead (no link yet), so it
must also have a direct door (or wait for the host-dialed door) to be seen absent, and it joins after the first lead. With the
layout below a dev machine is the first leader: it keeps one witness, sets the companion's up on its lane and sees the other dev
machine's door answer `no_witness_here`; that third one joins once it leads. The Mac as the first leader keeps no witness and
reaches the dev machines' witnesses only over links, so it waits for 5a's host-dialed door.

**The transport.** `src/core/leader/switch/witness-transport.ts` is the `PermitTransport` for both kinds of
witness. A remote request is one HTTP request on a stream the host daemon relays (the leader server's link: `link(host)`,
`openStream('follower', 'replica')`, `requestOver`). That pooled link is a full daemon connection (it describes this Walnut to the host:
slice, leader.configure, the offline drain), so a server opens it only once it HAS LED (the runtime's `daemonLink` gate is false until the
first lead and in a trial start, and stays open after, for the renew, a handover, a cancel and the release at a stop). A start that is
still waiting for the permission, one the witnesses refuse, a standby, `walnut leader status` and the switch command's preflight
open none: they reach a witness kept by a machine by ways a and b, or through a registered reach
([How a witness is reached](#how-a-witness-is-reached)). Before it leads, a server therefore reaches only the witnesses it
has a way a, b or registered reach to (a witness with only a `host` waits for the host-dialed door), and a start refused after reading closes any link this module opened before it
goes on as a standby (`closeWitnessLinks`, called by `boot.ts`; the gate means there is none). `walnut leader witnesses init` sets a
witness this machine keeps up itself, and the others through the running leader server (`POST /api/leader/witnesses/init`): over a link
only once that server leads, else over a registered reach, and a companion's door on the companion's lane; it reads the witnesses first
and sends the evidence above. Each read carries a round number that the answer echoes: a reply is handed on only when it is newer than the last one handed on for that witness, so one that overtook a
newer reply (late or reordered over a slow link) never takes the reading back. (A witness whose round trip is longer than the gap between looks is still heard, with answers as old as its round trip.) The reply is handed to the client on a later tick; each request
has a **15 s timeout** (the renew period) and a reply after it is dropped as a lost one; a reply counts only when it names the
witness asked and the request sent; at most 4 reads and 16 proposals are open to one witness at once; nothing is retried here
(the client retransmits, and a duplicate is a no-op at a witness). The permit core is safe under a lost,
repeated, late, reordered or redelivered reply: the model check
(`tests/core/leader/permit/`) runs every machine through this transport, over a link that delays, drops,
duplicates and reorders, with timeouts, and with old replies redelivered after newer ones.

**A slow witness.** The leader's lease is `validMs - holderMarginMs` = 58 s from when it SENT a renew, and it renews every
15 s. A reply counts only while its record is the client's open proposal, and the next renew replaces that proposal 15 s after
it was sent, so a majority's round trip must stay **under the 15 s renew period**: each request times out at 15 s, and a witness slower than
that is as good as lost. With two of three witnesses out of reach the leader then has no majority (the same as the witness being down).
Under it, just before each answer the leader has `43 s - roundTrip` left, above the 15 s an outward send needs
(`minSendRemainingMs`) for every round trip under 15 s. Measured in the simulated world through the real transport, a leader that reaches
two of three witnesses and the slower one has this round trip:

| round trip of the slower majority witness | lease left just before the next answer | may act | outward sends allowed |
|---|---|---|---|
| 10 ms | 43.0 s | always | always |
| 10 s | 33.0 s | always | always |
| 14.9 s | 28.3 s | always | always |
| 20 s, 30 s, 40 s | none | never (no renew is ever chosen) | never |

Over real loopback doors (a leader door behind a TCP socket per witness, records fsynced on disk, three witnesses, no daemon or ssh hop) the
renew round trip measured **median 78 ms, p95 403 ms, max 421 ms** over 40 renews (the poll that reads the outcome adds up to 20 ms; fsync dominates).
A real host link adds the daemon relay and the network on top: a few hundred ms to a few seconds is far inside the 15 s.

(The same holds with no timeout at all: the open proposal is replaced first. The lease math alone would allow a round trip up to
28 s for outward sends and 43 s for acting, but the core never uses a reply that late. Counting a late ack of an earlier renew would
widen this and is safe, since the witness took exactly that record, but it is a change of the permit core, not made here.)

**Readers.** The switch command (preflight, the handover, the commit wait, a cancel) and `walnut leader status` open no host link: with a
remote witness in the list they read the witnesses through a running leader server of this Walnut, `GET /api/leader/witnesses` (this machine
only; the old leader's server before the handover, the new leader's commit start after it; a trial start answers 409). With none running
the switch command reads them by the new leader's machine's own ways a and b, then the old one's
([The preflight from the candidate's side](#the-preflight-from-the-candidates-side)); with no majority that way either it says so
("the witnesses ... are on other machines: no running leader server here reads them, and no majority of them is reached without a
leader link") and guesses nothing. Local witnesses are read in the command's own process as before. A standby reads them by ways a
and b, or a registered reach.

**A candidate has no link.** A machine that is not the leader yet (the new leader's trial and commit start) has no link to any host: the daemon opens a stream to a host's
service only for a server that has spoken for a leader home, a host's service follows the OLD leader's data path, and the trial
column turns `local-daemon` and `host-network` off. So a candidate reaches its witnesses by the ways that need no leader
link, below: a witness its own machine keeps, a witness's direct door, and a witness's door through the companion's relay
([The witness relay](#the-witness-relay)). A relay through the old leader is not an option: the two machines have no route to
each other, and in an automatic takeover the old leader is gone.

### How a witness is reached

A witness kept by a machine (`{ id, machine?, host?, url?, key? }`, at least one of the first three) is reached by one of three
ways behind the one transport (`witness-transport.ts` `waysOf`), a candidate's probe by a fourth (`host-link`), and any caller by a
fifth when the config names a relay (`relay`), tried in the order here, host-link, direct, link, relay, the next one after a way that
did not answer, the one that answered kept, except for a witness this machine keeps: way a is tried first in every ask,
and an ask it does not answer goes on at once to that witness's other way in turn (the one that last answered, or the
next after one that did not: here, direct, here, link, here, relay while none answers), so a way a that says no costs a
read nothing and a door that stops answering never cuts a process from its own machine's witness (kept on
the door that answered first while way a still said no witness here before the setup, a leader missed its own renewals and
handover there while its door was cut: the remote rehearsal's witness-down, 2026-11-30). One ask takes one way (a witness kept here: way a, and one other when way a says no): a read that waits longer than a renew's (init's setup read, 10 s;
a candidate's probe, 5 s; the switch preflight's read through the old leader's server, 4.5 s, `GET /api/leader/witnesses?waitMs=`) asks again every 1.5 s the witnesses that have neither answered nor been found absent, each time on
their next way (`permit-ops.ts` `readStanding`), so a witness whose turn sits on a way that cannot answer yet (a link that opens
only once this server leads, a relay with nothing parked, a door that just went down while the link is up) is still heard within that read:

| way | config | how | who uses it |
|---|---|---|---|
| a, here | `machine` is this process's machine id | the record is opened in this machine's witness root, under its lock (`local-witnesses.ts` `serveLocalWitness`) | any process on that machine: its own service, a candidate's server, the switch's probe |
| b, direct | `url` and `key` | the witness's direct door, proven with the witness's own key (`witness-direct.ts`, `witness-door.ts`) | any process of this Walnut that holds the config: the leader, a candidate, a standby |
| c, link | `host` | the leader's link to that machine's service (`witness-route.ts` on its leader door), or a host-dialed door's call frames once 5a lands | the leader server only |
| host-link | `machine` (another machine) and `key` | the door of the machine that leads, over this machine's own host link to it ([The leader relay](#the-leader-relay)), the same caller and proofs as way b; asked only for the witness whose `machine` is the leader's (its relay door's `whoami`): a witness another machine keeps is never asked at the leader's door, even if a record of it were left in that door's root. Tried before the direct door (that door is often out of this machine's reach, and a call to it holds the turn until its timeout) | a candidate's probe only (`probeWitnessReach` with a relay socket on its machine), never a permit runtime; it ends with the leader's server |
| relay | `relay` (the id of another witness with a `url`, the companion) and `key` | the witness's door through that witness's door, `<url>/relay/to/<host>/challenge` and `.../request` (`/to/<host>` when the entry has a `host`), over a stream the witness's machine parked there ([The witness relay](#the-witness-relay)); the call and proofs of way b with THIS witness's key | a candidate's probe; a permit runtime only with `relay_commit: true` (the Mac does not lead through it in this phase); it stands whatever any leader's server does, so a candidate's commit counts it |

**Way a: a shared record with a lock, not a call to the service over loopback.** Every way to one witness ends at one file:
the machine's service serves it (way c, way b) from `<state dir>/open-walnut/leader-witness/<walnut id>/<witness id>/permit-record.json`,
and a process on that machine opens the same file itself. One process owns the record at a time: the cross-process lock on the
file, held for one request; a process that finds the file changed since it last looked reloads it and counts the record as
accepted at the reload (a hold measured from then lasts at least as long as the real one, so a grant elsewhere only ever comes
late, never early: the model check runs this, `local-witnesses.ts`). Chosen over asking the machine's service on loopback
because the candidate then depends on nothing but its own disk: no service up, no port, no key, no version of the service
program; the file's permissions (0700 dir, the account's own) are the credential. The cost is that two programs of one machine
read one record format, which `permit/store.ts` already versions.

**Way b: the direct door.** A witness's own door on a service others can reach, independent of any leader link:

```
POST <url>/challenge  {v:1, walnutId, witness, digest, cnonce} digest = sha256 of the call's JSON text; cnonce: the caller's own
                      -> {ok, nonce, ttlMs}                    a nonce for THIS call only, once, 10 s
POST <url>/request    {v:1, walnutId, witness, nonce, cnonce,  proof = HMAC-SHA256 under the witness's key of the caller text
                       proof, call}                            call = the call's JSON text, as a string
                      -> {ok, reply, proof}                    proof = HMAC-SHA256 under the same key of the witness text
```

The door keeps no state for a challenge: the nonce is its expiry on the door's clock and the door's own HMAC (a secret of that
door process) over the Walnut, the witness, the call's digest, the caller's nonce and the expiry (`witness-door.ts`).
A request names its Walnut and witness beside the call, so the door checks everything on the raw call text first (its digest, the
nonce, the expiry, the caller's proof) and parses the call only after that held; a call that names another witness than its request
is refused. A request body is at most about 2.6 MB (a call of 2 MB: a list change carrying a full ledger of 10,000 real op entries
is about 1.6 MB) and a challenge's 4 KB: a longer body is refused (413 `too_large`) as it arrives, by its length when it says one,
and none of it is parsed.

The caller text is the lines `walnut-witness-door-v1`, `caller`, the Walnut id, the witness id, the nonce, the caller's nonce and the
call's digest; the witness text is the same with `witness` in place of `caller` and the reply's digest added (`witness-wire.ts`
`doorCallerProofText`, `doorWitnessProofText`). The caller's nonce is fresh per call, so a door that replays a recorded exchange (an
old nonce, its reply and proof) never passes for the answer to a new call.

A replayed request finds its nonce used, a nonce issued for another call (or another Walnut, or none at all) is no nonce of this
door (`unknown_nonce`), a late one an expired nonce, a wrong key no proof that holds, a wrong Walnut no witness to give a nonce
for: each is refused (403, 404) before the record is read,
so no refusal changes the witness's number. The caller counts a reply only when the witness proved the same key over it: a door
that does not hold the key cannot pass for the witness. Every refusal is a fixed code, never a key or a record. A door gives no
nonce for a witness it keeps no key of: `no_witness_here` when the directory holds nothing, `not_a_witness` otherwise (a record
without its key), which a setup counts as not reached. A nonce is remembered as used only once a proof over it held, so a caller
without the key fills no state at all (a flood of challenges takes nothing from an honest caller); the used ones are kept until they
expire, at most 4096 (past it a key holder's request is refused, 429 `too_many_requests`, and no entry is dropped). One caller may
ask for 256 challenges and send 256 requests a 10 s window (429 `too_many_challenges`, `too_many_requests`, not logged): a brake
on the HMAC and hashing work one place can cause, counted by its address, an IPv6 one by its /64. The used nonces are swept by
their expiry, not by the order they were used in, so an expired one never counts toward the 4096. (On the companion `trust proxy: loopback` makes the address the client's behind
its front.) Only `https://` (plain `http://` only to a loopback address); the proofs are in `src/utils/hmac-proof.ts`, the one
module of this crypto (5a's door proofs are to use it too).

Every server opens it as the capability `witness-door` (`src/core/capabilities/witness-door.ts`, off by default:
`WALNUT_CAPABILITIES` names it; its manifest says `anyServer`): the companion, a host replica, a leader server and the handed-over
standby that replaces it after a switch, so a machine's door stays up whatever role the machine plays. The same module on each
(`machineWitnessDoor`, `serveDoorHttp`: the express route `createWitnessDoorRouter`, and the standby's own listener in
`handed-over.ts`, which still opens nothing in the home: the record is in the state dir), `POST /leader-witness/challenge|request`
over that machine's witness root. On a host replica the front's route table serves the path itself (a `local` row, never forwarded
to the leader). When the old leader's machine keeps a witness of the list, the switch starts its home again right after the stop, as
its launcher would: it boots as the standby and keeps that witness's door up for the new leader's commit (`flow.ts`
`keepWitnessDoor`, `SwitchSide.startStandby`, its output beside its pid file, outside the home). The setup differs, and neither
adds a kind of credential:

- on the companion, `POST /bridge/witness-setup`, which takes only the paired Mac's own machine token (the gate of every write the
  Mac makes to the box), mounted only with that lane (capability `bridge-door`);
- on a host replica, a leader or a standby, no setup route on the door: the setup comes only over the leader's own link to that machine's service (way c's
  `POST /host-api/witness/setup` on its leader door, `authorizeWitnessCaller`: the host daemon's relayed stream from the leader of
  the Walnut the service follows).

Either sets the witness up once and never replaces a key. Off, nothing is mounted and each path answers what a path the server never
had answers.

**Way c** is step 1's, unchanged: `POST /host-api/witness/request` on a host's leader door, the caller authorized by the link it
came on (`authorizeWitnessCaller`). Its setup now carries the witness's key, kept beside the record.

### The witness relay

A machine that can dial only the companion (the Mac behind NAT as the new leader, at its commit, with the old leader's
server stopped) reaches a dev machine's witness through the companion's door (`src/core/leader/switch/witness-relay.ts`):

```
caller   POST <companion door>/relay/challenge, /relay/request   (way b's body, the far witness's key)
           -> companion: one stream that machine parked here
           -> that machine's host service -> its own witness door -> the same answer back
```

- **Nobody dials the witness's machine.** Its host service (the host replica, `replica/front.ts`) keeps 2 streams parked at the
  companion for each witness it keeps with a key, over that machine's OWN cloud bridge (the daemon's existing follower-to-companion
  stream, purpose `witness-relay`; no daemon change, no new daemon command). Each starts with one hello line (`{v, walnutId,
  witness}`), carries ONE HTTP request the companion writes and the witness's door answers (`serveDoorHttp`, the one every door
  uses), and closes; the service parks the next one. A stream counts as served only when the door got a request on it (or it
  ran out its park unused); one closed early with no call (the companion refused it, or a companion before the relay, whose
  own port answers the hello and closes) backs the parker off, 1 s doubling to 30 s, never a loop: one refill timer per witness, so a stream that cannot open at all (a bridge that refuses them for minutes) costs both slots once per round, where a timer per closed slot doubled the timers each round until the service's event loop did nothing else and its own witness door hung (the remote rehearsal's witness-down, 2026-11-30). The companion takes such a
  stream only from a bridge (the host's machine token) and only with the capability `witness-door`; it keeps at most 8 per
  witness and 64 over all witnesses from each host (the bridge's host alias, the link's identity: the hello's witness id is only
  a claim), each for 50 s (4096 in all bound the memory of many hosts). A call names the hosts alias its config gives the
  witness's machine (`<url>/relay/to/<host>/challenge`); once that host has parked for the witness, only its streams are taken,
  the newest first; a call waits up to 3 s for one. So a host of this Walnut that parks under another machine's witness id, or
  under many made-up ones, gets no vote from it (its door holds no such key) and crowds out no other host's streams; the
  companion logs `witness relay: more than one host parks for one witness` with both hosts. The far door brakes each relayed
  caller on its own (the companion names the caller in the post), so one address cannot spend the relay's whole share
  there. With the old leader's server stopped, the path is the witness machine's service, its daemon and bridge, and
  the companion: none of them the old leader's. With the old leader's machine gone entirely (an automatic takeover later), the
  same.
- **The relay can make no vote count.** The call is way b's: the caller proves the far witness's key over a nonce of the far door,
  bound to this call's digest and the caller's own nonce, and counts a reply only when that witness proved the same key over it.
  The companion keeps no such key. A reply it changes, an old one it replays, one it makes up or proves with its own key (w-k's), a
  call it sends to another witness, a call it drops: each is no answer (`bad_witness_proof` or nothing), never a vote
  (`tests/core/leader/switch/witness-relay.test.ts`, "a hostile relay"). A relayed witness counts as reached only by its own proof,
  never because the companion answered. With nothing parked the relay answers **503 `no_relay`** (not reached), never
  `no_witness_here`; and a `no_witness_here` that comes back over the relay is not reached either, never absent (no key proves
  an absence, `permit-ops.ts`), so a setup's evidence never counts a witness absent from what the relay says.
- **Config**: a witness entry names its relay, `relay: w-k` (another witness of the list with a `url`; never itself, one hop only).
  The way is tried last (after direct and link). A candidate's probe always takes it (its report says what needs it); a permit
  runtime (the grant at boot, the renews, the commit) takes it only with `leader_switch.relay_commit: true`
  (`witness-transport.ts` `permitWays`): off, no runtime counts a relayed witness, so a machine that reaches a majority only
  through a relay never leads, whatever started its runtime.
- **One path for two votes.** A Mac whose majority is the companion and a witness relayed by the companion depends on the companion
  alone: with it down the Mac reaches only what it dials itself (none in the lead's layout). The candidate's check says so in a line
  that refuses nothing (`check note: the commit majority goes through w-k's door alone (w-k itself, and w-b through w-k): with w-k
  down this machine reaches only the witnesses it dials itself, 0 of 3 (2 needed)`), printed by the source job as `the new leader's
  check: ...`. A cloud machine with its own witness does not depend on it (way a and the companion).
- **Refused in this phase.** A switch whose commit majority needs a relay (the Mac with no witness of its own) is refused by the
  preflight unless `leader_switch.relay_commit: true` (default off):

  ```
  the new leader's commit majority needs a relay (w-h through w-k): without it 1 of 3 answer (2 needed). A switch to a machine that
  reaches a majority only through a relay is refused in this phase (leader_switch.relay_commit is off): ...
  ```

  The rehearsal sets it to prove the path ([Rehearsal](#rehearsal), the `mac-shaped` scenario); a real Walnut keeps it off until
  the lead lifts it ([Not built yet](#not-built-yet)).

### Witness keys

Each witness kept by a machine has its own key: 32 random bytes, minted by `walnut leader witnesses init` on the leader the first
time it sees the witness without one (`witness-keys.ts`), never a host credential and never borrowed by one. It is kept

- in the leader data: `leader_switch.witnesses[].key` in config.yaml, which only the standby copy carries (a candidate that holds a
  full copy holds every key, which is what lets it reach the door with no leader link);
- on the witness's machine: `witness-key` (0600) beside its record, written by its setup: way c's setup body over the leader's link,
  the companion's `/bridge/witness-setup`, or the leader server itself for a witness of the machine it runs on.

Nowhere else: every client view of the config shows it as bullets only (`maskLeaderSwitchKeys` in `config-redact.ts`, for the Mac's
view, a bug report and the companion's), a view sent back puts the stored key back, a host's config copy never carries
`leader_switch` at all (`config-allowlist.ts`), and no log line, error message or answer holds it. A ratchet holds that
(`tests/core/leader/switch/witness-key-ratchet.test.ts`: every log entry caught at the file transport, every answer and refusal,
the config views and the copy, and a closed list of the files that read a key, none of which hands one to a log, an error or the
console). `init` prints which witnesses it keyed, never a key. A running leader takes the new keys from `init` at once
(`setWitnessPlaces`: the same fixed list with new ways).

### The preflight from the candidate's side

Before the handover the **new leader's machine itself** proves it reaches a majority of the witnesses by ways a and b only
(`witness-reach.ts` `probeWitnessReach`, asked through the side: `SwitchSide.reachWitnesses`): with its own machine identity, and the
config and Walnut id of its own standby copy, it reads every witness and needs a majority of the FIXED list to answer, each holding
a record of the old leader as its holder (one that was out of reach a moment ago may hold an older renew of it: that counts). Otherwise
the switch refuses, says which witness is missing and why, and changes nothing (no switch record, no marker, no new home):

```
leader: the new leader cannot reach a majority of the witnesses on its own: machine-b reaches 1 of 3 witnesses without a leader
link (w-b (on this machine)); missing w-c: no way to it without a leader link (it is kept by machine-c; reached only over the
leader's link to host-c); w-k: its door https://box/leader-witness did not answer (2 needed)
```

The old leader's side still reads through its own links (its server, `GET /api/leader/witnesses`). Right after the handover the
candidate looks again: the handover must stand at a majority IT reaches (a witness takes the new leader's commit only on its handover),
within 10 s, or the switch rolls back while the old leader still runs and takes its handover back. Between the old leader's stop and
the new one's commit start no server runs: the target job then reads the witnesses by the new leader's ways a and b
(`makeWitnessReader`'s own read). The commit then depends only on what the candidate itself reaches, never on hosts recognising the
new leader first. A step after the commit that cannot read the witnesses stops and says to rerun with `--cancel` or `--resume`; it
never goes round again by itself. The probe runs in the candidate's own target job (`--check` for the preflight), a process with
that machine's identity (its machine-id file and witness root from its env), so it is the same on one computer or two.

**Its copy is recent, or a batch is on its way.** The check also wants the copy's last batch to have landed (`committedAt`, when the
target made it current, by this machine's clock) within 300 s. When it landed longer ago, the check looks at the copy's own disk for
a batch under way (`src/core/standby/under-way.ts`, read-only). Progress there is a chunk staged or renamed into `chunks/` after
that landing, and an apply job that runs now (its status says running, its process lives, its heartbeat is under 45 s old:
`apply-status.ts` `runningApply`). Anything else new in `.incoming/` (the export every remote batch's init writes first, an upload)
only says a batch began: every batch writes one, a batch that sends nothing or voids too. The check says which of four it is:

```
the standby copy's last batch landed 617 s ago (more than 300 s), so the copy is not caught up yet, but its standby runs: a batch
has been under way here for 560 s (since ...; 1630 chunk(s), 1630.0 MB received, the last 2 s ago). A batch over a slow link, or
the one after a batch of the whole home, takes this long: wait for it to land, then try again

the standby copy's last batch landed 617 s ago (more than 300 s), and batches still begin here (the last 3 s ago) but bring
nothing: no chunk arrived since ... (0 chunk(s), 0.0 MB received). The leader's batches may all be void: see its Walnut Health and
its log ("standby: batch void")

the standby copy's last batch landed 617 s ago (more than 300 s), and the batch that began here at ... has not moved for 140 s
(...): is the standby running on the leader, and does its link to this machine carry?

the standby copy's last batch landed 617 s ago (more than 300 s), and no batch is under way here (nothing received since it
landed): is the standby running on the leader?
```

A batch whose progress is under 120 s old (`UNDER_WAY_MOVED_S`) runs; one that only began lately does not, so a runner whose
batches all void and bring no chunk is not told to wait. Two cases are told to wait and may never land: an apply that is stuck
while its process lives and its heartbeat goes on (the message says how long it has run; the daemon ends a background run
at 2 hours, `APPLY_MAX_MS`, and after that it is no longer progress), and batches that bring new chunks but void each time
(writes faster than the copy, an apply that fails each time). A copy state with no landing time (older than `committedAt`) is
not looked at: the batch's own moment is the leader's clock and earlier than its own chunks, and the check says so. Each is a
refusal that changes nothing; only the first says to wait. Before 2026-11-26 all four read "is the standby running?", the first
included (the lead's 20 GB run: a batch at 20 Mbit/s still sending after 300 s).

### Where the witnesses are

Three always-on places: **the services of the two always-on dev machines, and the cloud companion** (its `witness-door`). The rule:
**every machine that may become leader is a witness itself or has direct paths to two.** What follows from it:

- **A dev machine as the candidate** reaches itself (way a) and the companion (way b): two of three, with no leader link.
- **A switch back to the Mac** (not a witness) asks all three over its links, as the leader does today; as a candidate it has no link
  (above), so by the rule it needs direct doors to two of them: the companion's and a dev machine service's (`witness-door` on that
  service). Its host link to the leader reaches the leader's machine's witness ([The leader relay](#the-leader-relay)), but only
  until the leader's stop, before the commit: it counts for the preflight's reading only, never for the commit, so it does not
  satisfy the rule, and the preflight refuses a switch back that needs it. The end-to-end test runs this layout: a dev machine leads, the other dev machine's witness joins after the first lead,
  and a candidate with no witness and no link switches in with that other dev machine down
  (`tests/e2e/leader-switch-no-link-e2e.test.ts`). 5a's host-dialed door does not change this (hosts dial the leader, and the Mac is
  not the leader before its commit). What does: the other dev machine's witness through the companion's relay
  (`relay: w-k`, [The witness relay](#the-witness-relay)), which the Mac reaches by dialing only the companion, with the old
  leader's server stopped or its whole machine gone. Then the Mac has the companion and that witness, 2 of 3, both through the
  companion (one path for two votes), and the switch is refused in this phase unless `relay_commit: true`.
- **A new leader on a dev machine with the companion out of reach and no host dialed in** holds itself (way a) and nothing else:
  one of three. Its permit runs out (58 s after its last renew that a majority took), its doors close and it stops all outward work:
  safe, but not available, until the companion answers or a host's link carries the third witness.

### Measured

The renew round trip over three direct https doors on loopback (TLS, a challenge and the keyed call each, records fsynced):
**median 103 ms, p95 176 ms, max 193 ms** over 40 renews (`tests/core/leader/switch/witness-door.test.ts`; the poll that reads the
outcome adds up to 20 ms). Way c on loopback measured median 102 ms the same day. Both are far inside the 15 s renew period (A slow
witness, above).

## Automatic takeover

Off unless the leader's config says so (`leader_switch.takeover.enabled: true`; with the experiment
`switchable_leader` on, as everything here). The machine that holds the leader's standby copy takes the lead
with that copy when the leader is gone: killed, cut off, asleep. Code: `src/core/leader/switch/takeover.ts`
(the judgement and the ticket), `takeover-watch.ts` (the watch), `takeover-job.ts` (the target job's own
steps), `progress.ts` (the proof of how far behind), `takeover-tail.ts` and `takeover-settle.ts` (the old
leader's tail when it comes back).

```yaml
leader_switch:
  takeover:
    enabled: true       # anything else, or no section: off
    after_s: 600        # gone this long in a row before the standby acts (10 to 1800)
    max_behind_s: 300   # the most the copy may provably lag; past it a person decides (at most 900)
```

The ceilings keep every routine slot inside the hour the witnesses keep a settled op (`opRetainMs`): the new
leader reaches a slot of the copy at most `max_behind_s` + `after_s` + a lease + its re-check (a witness hold) + its
job (the commit window) after the old leader ran it, on clocks that drift 2%: about 54 minutes at the ceilings. A
larger value counts as the ceiling.

**What "gone" covers.** Every way the leader stops answering for `after_s`: a crash, a cut, a machine asleep that
long (a laptop lid closed for more than about 11 minutes with the defaults), and a planned stop too (quitting
Walnut hands the permission back, and that record counts as run out at once). So with the takeover on, a leader
that stays off past `after_s` comes back as the standby of its home; switch back by hand
(`walnut leader switch --back`). Raise `after_s` to keep a lunch break or a night from moving the lead.

**A leader that stalls is not gone, but it stops sending.** The renew runs on the server's main thread on
purpose: a server that cannot run its own loop must not keep the permission. So a stall longer than about half
a lease (28 to 43 s with the defaults: `validMs` 60 s, `renewEveryMs` 15 s, `minSendRemainingMs` 15 s) closes
the outward doors until the next renew stands; held work and the copies to the followers go when they open
again. Measured 2026-12-04 in the two-machine rehearsal on one box at load 213: one synchronous SQLite commit
waited 110 s on the disk, the lease ran out, and the leader was without the permission for about 91 s, then
took it again by itself. The standby does not act on that with the default `after_s` (600 s); an `after_s`
shorter than the longest stall of the leader's machine moves the lead on a stall. On a busy machine keep
`after_s` well above what its event-loop stall log shows (`event-loop blocked (probe late)`).

**Who decides.** The witnesses. A takeover is a grant over the gone machine's record (`runtime.ts wantFor`,
commit kind `takeover`), and a witness takes a grant only once the record it holds ran out on its own clock;
a majority of the fixed list must take it. So the two machines never act at once whatever either believes.
What the standby adds is when it asks (`judgeTakeover`):

- a majority holds one record of another machine (never a handover: a switch is settling), and that record
  ran out at a majority (`permit/takeover-rule.ts oldPermissionRanOut`);
- it stayed so for `after_s` in a row, counted on this machine's monotonic clock (a read that says otherwise,
  or a record of another number, starts the count again);
- the copy is provably no further behind than `max_behind_s` (`mayAskForTakeover`). The proof: with the
  takeover on, every renew of the leader carries a progress stamp `{ seq, writtenAt }` (seq continues from
  the highest any witness took, so it is one sequence for the Walnut), and the leader writes the stamp it sent
  into `cache/leader-progress.json` (leader data: it rides the batches). The copy's stamp against the highest
  at the witnesses, plus one lease for what the leader wrote after its last stamp, bounds what the copy lacks.
  Two stamps are subtracted only when the same machine made both. The record that ran out must carry its
  holder's own stamp: a witness keeps the highest stamp it ever took, so a stamp of an earlier run of the
  leader (one later started with the takeover off) would otherwise "prove" a copy days old one lease behind.
  No proof, or too far behind: the watch waits and says so, and a person may take over anyway
  (`walnut leader takeover --accept-behind`), except from a leader whose record carries no stamp of its own:
  it ran without the takeover's machinery and would not learn it was taken over. For one gone for good,
  `--accept-behind --gone-for-good` takes over anyway; Walnut must then never start on its home again.

**Turning it off.** Turning the experiment `switchable_leader` off on a leader that ran with the takeover takes
effect only once the witnesses recorded it, never through the standby (`src/core/leader/switch/stand-down.ts`): a
leader sends no batch with the experiment off, so its standby's copy still says the takeover is on, and its watch
would take over once the leader's record ran out while the leader runs on with no permit. So the leader stands down
first, whether its standby can reach it or not:

- which home: one with its own note `local/leader-switch/takeover-ran.json` (written before the first stamp goes out,
  machine-local, so a cleared `cache/` never hides it) or its own progress stamp in `cache/leader-progress.json`
  (both only with the takeover on). At a boot with the experiment off (`server.ts` reaches the boot step for such a
  home; `boot.ts`), and while the server runs, at the config change that turns it off (Settings; a hand edit of
  `config.yaml` takes effect at the next start);
- the record: from then on no record of the leader carries a stamp (`runtime.ts standDown`, `client.ts
  stopStamping`, for good: a renew already under way puts none back), and the stand-down stood once a majority took one: the next renew while it leads, or a grant once
  it reaches a majority again. A record without its holder's own stamp after stamps of that holder is a stand-down
  to `judgeTakeover` (`stoodDown`): never taken over, and not counted as gone (the watch says so while it watches);
  a person still may with `--accept-behind --gone-for-good`, as from any leader without a stamp;
- the doors: as the permit has them until then (open while it leads, closed while it cannot reach a majority; past
  two minutes Walnut Health says so and why), then the permission goes back (the planned stop's release, unstamped
  too), the note and the stamp file go, and the server runs with no permit as with the experiment off; the next boot
  with it off asks the witnesses nothing. The experiment back on before it stood: the server keeps the permit (its
  records still unstamped) until its next start or until the experiment goes off again, which then ends the
  stand-down at once. `walnut leader status` (`GET /api/leader/status`) shows `standDown` (`standing-down`, then
  `stood-down`); a home that cannot stand down at all (`blocked`, below) wires no permit, so it shows in Walnut Health
  and the log only;
- the standby: once it stood, one last standby batch goes (`standby/runner.ts` `lastBatch`, also where no batches
  run, as at a boot with the experiment off: the boot's runner, which starts after the permit, is waited for 30 s at
  most), and the runner's batches themselves end with one when the experiment goes off while they run. Its copy then
  says the experiment is off and holds the home as it runs from then on (no note, no stamp), and the standby's
  receiver looks at its watch pointer after each apply as well as at each init (`receive.ts`), so the pointer goes with
  that batch and the standby's daemon ends its watch (also one a daemon runtime that died left running: the pid file
  names it by its start time, `daemon-standby-watch.ts`). Best effort: a standby out of reach keeps its watch, which reads
  the stand-down and never takes over, until a batch with the experiment off arrives;
- another machine took over first: the leader learns it from the witnesses as with the takeover on (its home is
  marked, it runs as the standby).

With the experiment on and only `leader_switch.takeover` off, nothing changes at the doors: the permit still governs
them, and the next process's records carry no stamp, which the standby reads the same way (so a leader that ran so
and then crashed is never taken over automatically: its watch keeps watching; a person may with
`--accept-behind --gone-for-good`). A config whose `leader_switch` section is gone or unusable cannot reach the
witnesses: that home keeps its doors closed (`blocked`, said in Walnut Health with the way out: the section back, or
the note and the stamp file removed by a person once the standby can no longer take over). Turn the experiment off
first, let it stand down, then remove the section. Not covered either: a machine whose id file was made again reads
its old note and stamp as another machine's, so it does not stand down for the old id. Witnesses kept by host services (way c, the companion relay)
with the experiment off in their copy of the config still answer the machine their record is about ("A witness while
the experiment is off", above), so a boot that must stand down reaches them where they are the majority (the
Mac-shaped layout) too. The rehearsal
runs four ways (`scripts/leader-switch/stand-down-rehearsal.ts`, `--remote --only stand-down`): the standby
reaching the leader, cut from it but reaching the witnesses, the leader cut from the witnesses when the
experiment goes off, and (`host-off`, rehearsal (a) only) the service that keeps w-b with the experiment off in its
config copy too, the leader reaching w-b only over that service's leader door (w-b's direct door and w-k out of
reach until it stood down), so its stand-down stands only through that witness's experiment-off answer; each checks that the two machines never both may act, the leader's time with no permit
counted as acting.

**Where the watch runs.** In the standby of a handed-over home (`serveHandedOverHome`, by itself), and on a
machine that holds the copy and no home of this Walnut as `walnut leader watch [--standby-dir <dir>]` (it ends
once its takeover made the machine the leader). There the machine's own daemon starts it by itself
(`src/providers/daemon-standby-watch.ts`; on today's machines inside the one Walnut service, so it comes back after
a reboot): each `walnut standby receive init` keeps a pointer beside the machine id (`standby-watch.json`) while
the leader's config in the copy has the `switchable_leader` experiment on (with it off in the copy nothing of the
watch is written, and a pointer to that folder is removed, so the daemon ends its watch; without a pointer the
daemon's clock only reads that one small file every 15 s; a leader sends no batch while its experiment is off, so a
machine whose leader never turned it on has none, and one whose leader turned it off loses its pointer with the
leader's last batch with it off (looked at after each apply, not only at the next init); its watch meanwhile reads the leader's stand-down ("Turning it off", above) and never takes over), and while that folder holds a copy and no takeover of it is `done` (one older than the copy's current batch no longer
counts: the lead was switched back and a leader sends here again; while the server that takeover started still
runs on its home it counts whatever the copy says, since a newer copy then is a late batch of the old leader), the daemon runs the `walnut` on its PATH (the one
`walnut standby receive` runs as) as `walnut leader watch --standby-dir <dir>`, with its pid, start time and log
beside the pointer (a target inside the folder, the carry, leaves the pointer on the folder). A watch whose copy does
not name this machine yet (no `leader_switch` section, this machine not in it, another standby folder) waits and looks
again once a minute instead of ending. The daemon starts it again after 5 s doubling to 5 min, adopts one already
running, never starts a second, and ends it with its own stop, so an update starts it again on the new program. Not in a leading service,
a service set, a trial or a test's daemon, nor while a handed-over home's standby runs there (it keeps its own);
`walnut daemon uninstall` stops one left running. It reads the witnesses read only, as the switch's probe does:
a read waits up to 5 s for the witnesses it has a way to and asks again, each on its next way, those that did not answer,
so a witness whose first way is out of reach (in the Mac shape the dev box's door, which nobody reaches) answers on
its relay, whether that door refuses or holds the connection (a read asked again while one is still open on a way goes
by the next, `witness-transport.ts`); one client serves every round, and rounds begin `every` apart, the read's own
time counted in it, so the way that answered is asked first next time (`takeover.ts`
`keptTakeoverReader`; the takeover job's check and `walnut leader takeover` read the same way). It
writes only its standby folder: the ticket and the job's files. One takeover at a time per standby folder and
per home (one begins at a time, whichever process asks: the daemon's watch, one a person runs, `walnut leader
takeover`, through an exclusive claim, `switch/takeover-begin.claim`, held until its job started; one whose process ended on
this machine, or older than 30 minutes, is taken aside by a rename that one process wins): a takeover under way is looked for first, before the copy's config (after its promotion the copy is the
home), and one whose job ended part way (a reboot, a kill) is started again on its state, once a minute and three
times at most (counted in its state); past that a person finishes it (`walnut leader switch --resume`). One held (its job
stopped with its home in place, its commit not known: `TargetState.held`) is never started again: the watch reads
`given-up` with the hold's reason at once, and a person's `--resume` decides. A server started on the
home while it is being promoted waits (`promotion-wait.ts`) and starts such a job again too, since no watch runs
there. A takeover that rolled back on the copy or the trial is not tried again on that record (`given-up`, a person
decides); one that rolled back on what may pass (`rollbackKind: not-now`: its re-check, a witness out of reach) is,
up to three times, so a failing takeover never loops. With the takeover off in the leader's
config the watch looks once a minute.
Its state is in the standby's `/api/leader/status` (`takeover`).

**The job.** The switch's own target job (`target-job.ts`) on a takeover ticket: in place of the wait for the
old leader's final mark it checks everything again now (the same record, run out, the copy close enough,
`checkTakeoverAgain`) and verifies the copy, then the promotion, the trial, the commit (the grant), the
service role and the real start, as a switch. Its commit window is long (20 minutes, or `commit_window_s` when
longer) and starts again at each start of the job before the commit: no old leader waits to take the lead back,
and the witnesses decide the grant. What bounds a takeover is the hour the witnesses keep a routine slot the old
leader ran: before the promotion and again right before the commit, the job adds how far behind the copy was
proven, a lease, how long the record had been gone when the ticket was written, and the time since then on this
machine's clock (retries, resumes, a slow trial); past the hour less 5 minutes and the drift it rolls back for
good and a person decides (`takeover-job.ts takeoverTooLate`). The takeover's record goes into the new home,
`cache/leader-takeover/<id>/takeover.json` and `base.json.gz` (the batch's file list, by hash and stat). Once
it leads, the new leader sends the person one letter (`walnut-letters/leader-takeover.ts`, marked by the
takeover id, so a restart sends no second one), whose push reaches the phone as every letter's does: which machine
took over from which, and the moment the copy stops at (by the old leader's clock). Walnut Health lists the old
leader's tail once it is back.

**Sessions follow a takeover too.** The sessions in the data home (Main, Ask Walnut and the rest,
[Sessions in the data home](#sessions-in-the-data-home)) come with the carry of their records as its last periodic
batch left it: the old leader is gone, so no final carry runs and no mark names one. Behind the same fence as the
copy (`switch-fence.json` goes into every target of the standby dir, the carry's and the org records' (`carry-org`) too, and a target inside the folder
honours the folder's fence, so one made after it is held as well) the job reads the carry's batch under its lock, and the old home's engine folder from it (the folder every other one in it starts with: the old
machine's spelling of the home's real path, `takeover-carry.ts`); the promotion then moves those sessions here as a
switch does, and the new leader places their records once it leads. What the carry lacks is lost to them: the turns
after its batch (a transcript may also hold a turn more than the copy: the two batches are taken a moment apart), and
a session the carry never held (one begun after its last batch) is ended with why (a session of the data home cannot
stay on the old machine: its CLI would write into a home that never leads again). The carry stays fenced past the
commit, for ten minutes after the takeover led (`takeover-settle.ts`), so no late batch of the old leader changes what
the new leader places; past that hold (a placement retried after the new leader crashed) it places only from the batch
the promotion took, which the moved rows name (`leaderSwitch.moved.carry.batch`): a carry at another batch was written
after the takeover, so those sessions end with why and the carry stays (`session-carry.ts placeCarriedRecords`). No carry here, none complete, one more than five minutes older than the copy (its batches
stopped), or one that does not show the home's folder: those sessions stay on the old machine's host key, and the new
leader's log says why. They do not run there again either (the old home is handed over, and its guards refuse a
session start): their transcripts stay on the old machine, in its engine folder of the home, for a person to read.
The carry's fence is dropped in the standby folder the takeover ran on, which its record names (`standbyDir`), so a
folder a person typed (`--standby-dir`) is not left fenced. The org nodes (a
VP, a lead) follow as after a switch ([Org nodes follow the leader](#org-nodes-follow-the-leader)), with one change: a
switch's old machine is waited for (a Mac asleep comes back), a takeover's may never come back, so once it is known
gone (`host-lost.ts hostGone`: its link down two minutes, this machine online, the connect refused for a reason that is
not a sign-in) each node moves from Walnut's own copy of its conversation (`task_move` from a lost host), without
Claude Code's own records, and its line says so; the old CLI is stopped when that machine connects again. A lost host
may only be cut off, its node still in a turn there: a node whose copy ends on the user's message with no answer moves
with no message (it runs no turn by itself), and its new session's context says that turn's outcome is not known, so it
checks before doing any of it again (`engine-switch.ts` `LOST_TURN_NOTE`, any move from a lost host). The takeover
names the old machine only when this machine's config names it as a host (`reverseStandbyHost`): with none, the org
nodes stay where they ran.

**The old leader.** It never leads again. A running one whose witnesses name another machine (a cut that
heals, a sleep that ends) marks its home (`handed-over.json` with `takeover: true`: every guard of a
handed-over home holds, git and daemon starts included), stops the CLIs of the sessions in its data home through
its own session runtime as a switch stop does (reason `leader_switch`, their cron supervision off; 30 s at most, a
CLI that does not end is named in its log and never killed: `boot.ts stopTakenOverSessions`, `home-sessions.ts
stopHomeSessionsTakenOver`), since those sessions go on on the new leader from the carry, and ends with exit 75 for
its launcher; one that boots to find another machine took over marks it the same way. A killed server's pid can
answer a while after SIGKILL: a zombie its parent has not reaped yet (taken as gone once no other thread of it is
left), or a process the kernel is still ending because a thread is inside a call that must finish, an fsync under
heavy disk load (Linux: SIGKILL pending or every thread exiting in `/proc`; its main thread reads D there, or Z when a
pool thread holds the call). The start waits that out, up to 10 min, before it takes the instance lock, since the
last call can still write (`instance-lock.ts waitOutDyingLockHolder`); nothing listens meanwhile and it logs every
30 s; past 10 min it refuses, naming the holder, and a launcher may start it again. Before, it refused at once (a
takeover rehearsal at load 80, 2026-11-29), or took the lock under a pool thread still in the call. Either then runs as that marker's standby,
which stays one when the witnesses cannot be reached later. A CLI that outlived its server (killed, crashed, or the
stop above did not reach it) is ended by the machine's daemon itself: the in-process one the standby keeps adopts it at
its start, a daemon program of its own kept it, and either ends every session (a CLI or an ACP worker) whose working
folder is in a home marked handed over, as the switch stop does, never a force kill, after its startup adoption and
then every minute (`daemon-handed-over-sweep.ts`; never for a home a switch is still moving, nor on a torn marker). With the takeover on a server sends a standby batch
only while it may act (`boot.ts batchRefusal`), whether or not it led yet: a leader back from a sleep, or one
started again after a crash and still asking, never writes into a copy being promoted. The receiving side holds
too, for an old leader that asks nothing: the takeover job writes `<standby dir>/switch-fence.json` before the
promotion and holds the target's lock for it, and `StandbyTarget.commit` refuses every batch while the fence
stands (`standby/fence.ts`); it goes once the job led or rolled back.

**No send twice.** A mail send's op id is registered at a majority before it leaves (as always); with the
takeover on, a routine's scheduled slot is too (`<job>:<slot>`, `cron/timer.ts executeJob`). The new leader
sees an op the old one registered as sent, or as outcome unknown, and never runs it again: a slot the old
leader ran after the copy is set aside, never run twice. Such a slot's one door is its begin (`timer.ts
slotRegisters`): the line that it passed (`send` in `may-act.jsonl`) is written once a majority took the op id,
and no door check writes a passing line before it, so a leader killed while the op id was on its way leaves no
line that the slot ran, and its successor, which the witnesses let run it, runs it once.

A trigger's fire registers the same way (`<trigger>:<epoch>:<seq>`, `cron/trigger-apply.ts applyTriggerFired`),
each fire of a batch on its own: the daemon replays a fire whose ack never reached it (the old leader killed after
it delivered), and the new leader's copy has no record of it, so the op id is what keeps it from a second delivery.
A fire whose op another machine sent is set aside: recorded as that machine's run and acked, never delivered. A
fire whose op another machine began and left no result for (outcome unknown: it may or may not have gone out) is
delivered again under its next op id, by the same message id (`fireMessageId`: the trigger, the epoch and the fires'
seqs, the same on every try of the same fires), and Walnut Health says so in one line naming the trigger, each op id
and the machine that began it ("a fire the previous machine began, with no result, was delivered again here"). With
the takeover on every trigger fire goes into a session's queue by its id once (`onceById`): the queue writes a 'taken'
record of the id in the same write as the row, and a later send of that id, after the row ran, stores nothing and
starts no turn. That record lives in the queue file (`session-message-queue.json`, leader data, so a standby copy
carries it and a restart keeps it): a delivery the old leader made before the copy the new one started from is
deduped there. Its size has a cap of its own: at most 1000 trigger fire ids (`relay-fates.ts MAX_TRIGGER_FATES`, the
oldest dropped first, about 55 bytes each, so about 55 KB), each kept 24 hours (`FATE_HORIZON_MS`), apart from the
phone messages' 2000. The 1000 are shared by every trigger, so a Walnut whose triggers fire more than about 40 times an
hour keeps each id for less than the 24 hours (20 fires a minute: about 50 minutes), still far longer than a takeover
takes. A fire that went out by launching a session (no queue row) is recorded the same way once the launch is
accepted (`noteTakenOnce`), so a replay into the launched session queues nothing; and a trigger fire's row a person
removed, or Walnut set aside unrun, is not queued again by a replay. Fires in doubt go alone in their try (a fire
beside them waits for the next try, under its next op id, so it may reach the session after a later fire in doubt),
so the old leader's grouping is met again. Both machines must run a Walnut with this rule: an old leader from before
it wrote no record for its fires, and a fire in doubt from it may be delivered twice. What this does not catch: a delivery the old leader made
after the copy the new one started from (that queue file never reached it; a session the host itself judges still
takes the id once there, on the host's own data), a copy cut between a launch's session record and its record of the
id (the new leader finds the session and not the id), and a replay grouped otherwise than the old leader's try (a new
message id, so the fire is delivered once more; with the takeover off a replay grouped otherwise is delivered again
the same way). Every executor keeps the id once, and a fire in doubt is delivered again with each, never set aside:

| Executor | How a fire is kept once by its message id |
|---|---|
| `session`, into a session | the session queue's record of the id (above) |
| `session`, a task with no session | the launch takes the first free one of the fire's own session ids (`routine-run-ids.ts triggerRunSessionIds`, 4 ids derived from the message id alone, the same on every machine), whose record is written before the spawn and rides the copy. Each id is read in turn: a session under it that started means it ran (nothing launched); one waiting in the task's start queue is followed; one recorded and not started yet is tried again (a retryable error, never a second launch) until its start deadline (2 minutes), then its host is asked as a start's own retry asks it (`run-start.ts judgeOnceSession`): alive is a run, cancelled gives the id up, no answer keeps it waiting; one that never ran gives its id up once its host confirms nothing runs it (no answer: not launched again, a final error, since a second start could run it twice), and the next is read. Past the 4th the fire is not launched again (a final error). An engine that issues its own ids (ACP) takes none: the queue's record of the id, written once the launch is accepted |
| `main-agent` | into the Main task's queue by the id, in both wake modes (with the takeover off, a next-cycle fire is queued for the agent as before); no second notification for a fire in doubt |
| `claude-code`, `walnut-agent` | the run goes by the fire's message id (`run-start.ts RoutineRunInput.onceKey`) and launches under the first free one of the fire's own session ids: a run under an id that started here is that run (nothing launches again); one still starting, or waiting in the task's start queue, is followed here (its start record is written when the copy cut before it, on the host and folder its session record names, and its watch decides it, with the usual one retry on the same task); one that failed gives its id up for the next once its host confirms nothing runs it (no answer, or all 4 ids used: a final error, not launched again); and the id's record, written once the run went out |
| `watcher`, `router`, any other | the id's record (`trigger-events.ts fireDelivery`): checked before the run, written once it went out |

The id's record is written after the work went out, so a run cut between the two (the machine killed in that moment)
can go once more. A `watcher` run is a model turn whose outcomes (tasks, notes, messages) keep no id of their own: a
run the old leader had not finished when the copy was taken may repeat what it did, and the Health line says so. A
fire found run already raises a line that says it had run (nothing sent twice), and one whose run is still starting
says it is followed. What `walnut leader status` lists follows what happened: an op delivered again here
(`cache/leader-op-redelivered.json`, leader data, at most 1000) is under `redeliveredOps`, with the op it went on
under and whether it was delivered again, found run already, followed, set aside (its target took nothing, as
Main with the org off) or refused (a final error such as a run its host did not confirm stopped: it will not come
back, and Health says so); a trigger fire's op not delivered again yet (a routine of this home's, by its op id) is
under `triggerFiresToGoAgain` (it goes again by its message id when its daemon replays it or its kept copy is
tried); only the other ops are under `unresolvedOps` (never sent again, check by hand). A
try that failed before its work was out is reported not sent, and the next try takes the fire's next op id (`#2`,
`#3`, ...; a kept fire's copy names its next one, `opTry`), so a failing delivery is still retried, here or on the new
leader. A try whose work may be out (its 2 minute deadline passed, its message still being stored) reports nothing:
this server's retry goes on under the same op id and message id, and another machine sets it aside (listed as
outcome unknown). An op an earlier process of the same machine began and never reported (a restart in the middle
of a try) is passed for the next id, when no other machine led this data since (`cache/leader-op-runs.json`, which a
copy carries): the fire went out, if at all, from this very data, whose session queue took the try's message id
once (the same fires give the same id; a replay grouped otherwise may deliver one again, as with the takeover
off). After a takeover and a switch back that op is another machine's data's: it is a fire in doubt, as above. One try begins at most 50 fires (the rest wait, unacked or kept), and a
proposal carries at most 200 op ids (`permit/ops.ts changes`; the rest ride the next renews), so a backlog never
makes a record the witnesses refuse. With the takeover on, the claim, the delivery's backstop, the
owed fires' sweep and a Run of a check ask the doors' query, which writes no line, so the begin is the fire's one
door. With the takeover off nothing registers and the doors check as before.

**When the old leader comes back: its tail.** What its home wrote after the batch the takeover started from:

1. On the old machine its standby captures it once the takeover's record reached its copy (the new leader's
   batches go back to the old machine's standby folder): its home's leader files against `base.json.gz`
   (added, changed, deleted), read only. Each added or changed file is saved apart in its standby folder
   (`switch/<id>.tail/files/`, up to 512 MB; past it listed, the home still holds them), and the list goes to
   `switch/<id>.tail.json` with the sends its data proves (outcomes it recorded, mail rows that say sent) and
   the sends it began and never saw end, of those its door lines show begun from an hour before the copy on (a
   send begun before the copy may have ended after it).
2. The new leader reads that file over its copy link (`peer.ts readFile`) and settles by op id each op the
   witnesses hold as outcome unknown that the tail proves sent or surely not sent (`settleUnknownOp`: it rides
   the next renew). Every other op stays unknown and is never sent again.
3. It records the summary in its home (`cache/leader-takeover/<id>/tail.json`) and Walnut Health lists what a
   person must look at: the files the old home wrote after the copy, where they are saved, and the sends left
   unknown. Nothing of the old home is merged into the new leader's data, which is newer, and nothing of it
   is deleted.

**Rehearsed** on one computer (`bun scripts/leader-switch-rehearsal.ts <dir> --takeover [kill,cut,sleep,off]`,
`scripts/leader-switch/takeover-rehearsal.ts`): real servers, three local witnesses, the permit's clocks
scaled to a 6 s record and `after_s` 10. Each fault once: SIGKILL of the leader's server; a cut of its
witnesses for it alone (the rehearsal's cut file, which only a rehearsal server honours: every way of the
server's own calls to a witness goes silent, while a witness door the server keeps still answers others)
while it runs on; SIGSTOP for as long as the takeover takes, then SIGCONT. A fault signals only a process
the rehearsal started and recorded, never by name. Each checks that the standby takes the lead by itself,
that the old leader's last lease ended before the new one's first, that no routine slot or send passed a
door on both machines (a slot or a mail send counts from its `send` door line, written once its op id
reached a majority; a check line that neither a send nor a refusal followed counts too), that the old
leader comes back as the marker's standby, and that its tail is saved and read. `off` is the control: with
the takeover off nobody takes over and nothing is written.

Across machines (`--remote --only takeover`, `scripts/leader-switch/remote-takeover.ts`): one world per
fault in the world of [Rehearsal](#rehearsal) (machines A, B and H with real daemons, the copy over A's
link to B's daemon, `walnut leader watch` on B) with door witnesses (w-a in A's server, w-b in B's host
service, w-k on the companion), so on the product's 60 s lease: door witnesses refuse scaled clocks. The
same checks, and who answered while A was gone: killed or stopped, w-a answered nobody (it still held A's
record) and B led on w-b and w-k; cut off, w-a still answered B and all three held B. The cut covers A's
own calls only: A's daemon links stay up and B still reaches A's door, so it is not a network cut of A's
machine. Measured on 2026-11-29, one run each:

| Fault | To B leading | To the tail read on B | A's last lease end to B's first lease |
|---|---|---|---|
| kill, one computer (6 s record) | 38.1 s | 99.0 s | 33.5 s |
| cut, one computer | 38.2 s | 98.9 s | 33.3 s |
| sleep, one computer | 37.6 s | 98.5 s | 33.2 s |
| kill, across machines (60 s lease) | 225.1 s | 346.0 s | 167.9 s |
| cut, across machines | 79.4 s | 199.5 s | 20.5 s |
| sleep, across machines | 227.1 s | 360.8 s | 179.2 s |

A killed or stopped leader takes nearly four minutes across machines, a cut one about 80 s. With A's own
witness gone, every majority needs B's own witness, and each new process on B that opens it (the job's
check before the promotion, the server that commits) counts A's record it loads as live for one hold
first: one run's job log shows 64 s before the promotion and 74 s to the commit. The tail read also waits for
A to be started again (by hand here) and for the leader's next round of the follow-up (every 60 s).

The rehearsal found three faults, each fixed with a test: the watch on a machine that never led read the
witnesses as a Walnut id of its own folder, which no witness knew (now as the copy's: `takeover.ts
copyWalnutId`); a takeover's grant that some witnesses took while another still held the gone record stood
at no majority until the commit window ran out (now asked again once the record ran out there: `runtime.ts
takeoverSplit`); the new leader's follow-up ended for good when its first round came before the job wrote
the lead into the takeover's record, so no Health line, no letter and no tail read (now a takeover not led
yet is followed on).
Tests: `tests/core/leader/switch/takeover.test.ts`, `takeover-tail.test.ts`,
`tests/core/cron/scheduled-run-entry-guard.test.ts` (the routine slots), `tests/scripts/rehearsal-b-driver.test.ts`
(the fault signal), `tests/scripts/takeover-rehearsal-doors.test.ts` (how the door lines are read).

## Not built yet

- **A handover while the new leader's door is closed leaves the old machine a host nothing reaches.** Its host service is
  told to dial at the handover only (`newLeaderOpensItsDoor`), and redialing once the door opens is not built: a service
  told to dial a closed door would start a session side that knocks on it every minute, sending the credential each
  time (F2). It does not connect later by itself, not when the door opens and not when its service restarts
  (`tests/core/leader/switch/old-machine-door.test.ts`); a row the new leader can dial (SSH or the host network, in place
  of the door row) does, since its config copy then comes over that link. The preflight says so before anything is
  handed over (`old-machine-reach.ts`: the begin answer's `oldMachine`, the source job's lines, and `--status` on the old
  leader's machine).

- **Plugin backends on the machine that led before** (experiment `plugin_backend_on_host`,
  [plugin development](./plugin-development.md#storage-and-secrets)): on that machine a write made outside any plugin's
  scope is refused only toward the built-in plugins' account hosts and the hosts a placed plugin wrote to inside its scope
  since that server started (`isPlacedAccountHost`, `outward-send.ts`); until a tracker's host is learned that way, an
  unscoped write to it goes uncounted (no such path is known today).
- **Plugin backends: a write forwarded again gets a refusal, not its first answer.** A copy of an agent's tool call the
  leader forwards again under the same call id (its retry after a 504) makes no second send, but its permit refuses it as
  already sent, so that copy answers with an error instead of the event the first one made (`actionSendId`,
  `withActionId`).
- **Org nodes** ([Org nodes follow the leader](#org-nodes-follow-the-leader)): the second tier only on Claude Code
  2.1.322; the follow job never starts a node from the standby's copy of its records by itself (no automatic
  takeover; a `task_move` from a lost host does).
- **Org nodes: no retry from the card.** A node that did not move stays on the old machine; the card's Open agent opens
  its task, and a move again is a `task_move` of its own.

- **Sessions in the data home: no check of the new machine's Claude Code version.** A session moves to the new
  leader's Claude Code whatever its version ([Sessions in the data home](#sessions-in-the-data-home)).
- **A switch back right after a switch waits for the whole copy back.** The new leader's copy to the old machine starts
  as a new one, so `--back` is refused as not caught up until the whole home has reached the old machine: 20 GB on an
  unslowed link took 12 to 13 minutes for 20.5 GB git does not take, 16 to 20 minutes for a home whose filler git tracks
  (28 to 33 GB with its git objects): 718 to 1,198 s measured ([Downtime](#downtime)); a slow link takes hours.
  Seeding that copy from the old machine's handed-over home is not built.
- **A new leader with no token for a host cuts that host's bridge once, after its commit.** Its mint finds the
  device there, deletes and re-creates it, and the companion revokes the credential the host still dials with, until
  the new token is pushed (0 to 4.3 s measured, no renewal missed; [Outward doors](#outward-doors)). Reading
  the host's current token back from its daemon, so nothing is deleted, needs a new daemon command and is not built.
- **The leader relay needs a unix socket path of at most 103 bytes** (`<daemon dir>/leader-relay/<16 hex>.sock`). A
  daemon dir deeper than that leaves the relay off: the host service writes why beside the socket (`<socket>.why`) and
  the command on that machine reports it. Use a shorter daemon dir (`WALNUT_DAEMON_DIR`; in the rehearsal a short work
  dir such as `/tmp/x`, since one under a task folder gives a 187-byte path).
- **The copy link to another machine** is [built](#the-copy-link-to-another-machine) and rehearsed on one computer with
  real daemons ([Rehearsal](#rehearsal), `--remote`) and run between the two dev boxes (rehearsal (b),
  `--remote --real <host>`: four runs from 2026-11-29 to 2026-12-01, the times in [Downtime](#downtime)). Its ssh
  tunnels listen on no TCP address but 127.0.0.1: `forward(P)` is the ssh master's `-L <dir>/f-P.sock:127.0.0.1:P` (a
  unix socket) with a relay from the run container's 127.0.0.1:P to that socket, and `reverse(P)` is a relay the
  container listens on at `<dir>/r-P.sock` with the master's `-R 127.0.0.1:P:<dir>/r-P.sock`; `<dir>` is the folder
  of the master's control socket (mode 0700, checked, path of at most 103 bytes per socket), so nothing of a run is
  reachable from the docker bridge or the network. Not built yet: a run of rehearsal (b) with the unix-socket
  tunnels against the other machine (they were proved against a stand-in master only; OpenSSH 7.4 on the host
  accepts both specs). The old leader's
  own sessions follow by their host key ([Paths](#paths), where a session runs); a subagent run's or a detached record's host
  is not moved.
- **The command on the machine that will lead** is [built](#running-the-command-on-either-machine) and rehearsed with real
  daemons and a real host service on one computer (`--remote`, scenario `forwarded`), and in the full `--remote` of
  rehearsal (b) between the two dev boxes.
- **The old leader can be without the permission for a long time after a failed trial** (found by review round 3 of
  step 4, a known availability gap, not fixed here): its boot waits for its own handover to run out at the witnesses,
  which needs the majority it reaches to agree; with the failed machine's witness door down (its server not started)
  and the other two disagreeing, the remote rehearsal saw about 17 minutes until that machine's server came back.
- **A switch back to the Mac stays refused in this phase.** The commit-time path is built: the other dev machine's witness
  through the companion's relay ([The witness relay](#the-witness-relay)), which stands with the old leader's server
  stopped (or its machine gone) and is rehearsed (`--remote`, scenario `mac-shaped`: B, with no witness and nothing dialing
  it, commits by 2 of 3 after A's server pid is gone; the red control without the relay reaches 1 of 3 and is refused).
  The preflight still refuses any switch whose commit majority needs a relay unless `leader_switch.relay_commit: true`, and
  without it no permit runtime takes the relay at all (`permitWays`: no grant, renew or commit through it); the lead's config
  has neither `relay` nor `relay_commit`. What is left before the lead lifts it:
  - not run on real machines: the relay over a real companion and a real dev box's bridge, and the Mac's https to the
    companion's door at its commit. The rehearsal of a Mac-shaped candidate on another machine
    ([The Mac shape on another machine](#the-mac-shape-on-another-machine)) is built; it puts the candidate on a real
    machine that only dials out, with the companion and the other dev box in the dev container behind a loopback TLS front, so
    it still proves neither a public https door, nor macOS, nor a third machine for the companion;
  - a new leader's first `bridge.configure` push to a host comes before it holds the permission and is refused (no
    machine token); the push goes again when the outward doors open (`daemon-connection.ts` `bridgePushFailed`, since
    2026-11-26), so that host parks its relay stream seconds after the first lead, not at the 5-minute re-push (about
    280 s before that; 0.6 s after the boot in the `mac-shaped` world of 2026-12-04);
  - the companion is one path for both votes of such a commit (its own and the relayed one): with it down the Mac reaches
    none, and the check says so in a note (no refusal);
  - the old leader's machine's witness is not relayed: its handed-over standby keeps its door up but is no follower, and that
    machine's own bridge is dropped at its stop, so with the other dev machine or the companion down the Mac has 1 of 3
    (refused, as before);
  - the Mac's walnut-net route to a dev machine's daemon is not a witness path: during the handover the hosts and the old
    leader's walnut-net do let the new holder in (`netLeadOf` lets in the record's holder and the machine it is handed from,
    not `leader_switch.machines`), but a daemon opens a port stream only for a leader's socket, never for a candidate's or a
    probe's, so this would need a daemon rule change; not taken;
  - after a switch from the Mac to a dev machine there is no rehearsed copy way back: the dev machine sends its copy to the
    Mac only as kind `daemon` once the network membership follows the permit holder (not verified on real machines), or as
    kind `door` (not built). No real-data switch away from the Mac until one of them is rehearsed.
  Tests: `tests/core/leader/switch/witness-relay.test.ts` (the path, the red control, a hostile relay, the check's refusal and
  note), `tests/core/leader/switch/leader-relay.test.ts` ("the leader stopped", "the check refuses").
- **An old leader behind NAT (a Mac) does not dial the new leader's host door after the switch.** The host service the
  switch sets up there (`oldMachineHostServiceSpec`, `host-follow.ts`) runs no session end, so it never dials the door,
  and the door credential is issued only to a host the manager sees running. The new leader reaches the old machine only
  through its daemon link or walnut-net. The dial is being built (task 1ce43862, D3).
- **The service role, as tested**: the two call sites and the start hook run against the real mode writer on a scratch install
  root (`tests/core/leader/switch/service-role.test.ts`). Not tested: a compiled leader run of a switched service, the boot
  time at real size, and the Mac half.
- **Waiting on 5a** (the host-dialed door): its call frames as way c are [done](#the-old-machine-as-a-host-and-the-steps-around-the-stop);
  moving its proofs onto `src/utils/hmac-proof.ts` is not. A witness reached only by a `host` with no door socket still cannot
  be set up or read by a server that has not led: it joins after the first lead (above), and the Mac as a first leader (no witness
  of its own, the others only over links) waits for the door. Tests: a real host daemon runtime relays the leader's `follower`/`replica` stream to a real leader door
  with the route on it (`tests/core/leader/switch/witness-twin.test.ts`), and a spy on the link module shows no link before the
  first lead, none for a refused or trial start, and the link of each host after it (`witness-link-gate.test.ts`).
- **Hosts following the new leader** is built ([Hosts follow the new leader](#hosts-follow-the-new-leader)) and its hooks
  are set for every leader (`host-follow-steps.ts`); the remote rehearsal runs them with real daemons. Not run with a real
  walnut-net network: the rehearsal's net host that misses the lists is a seam of its machine server. The new leader gets
  no host row for the old Mac from the member list (a `mac` member becomes no host row, `net-rows.ts`): the promotion
  adds that row ([Each machine's description follows it](#each-machines-description-follows-it)) when the old leader
  sent its host-network id; not run with a real walnut-net network either.
- **The automatic takeover, as built** ([Automatic takeover](#automatic-takeover)): rehearsed on one computer
  only, not between two machines, and a sleep only as SIGSTOP (a real suspend stops the monotonic clock too);
  on a machine that never led, the daemon starts `walnut leader watch` by itself ([Where the watch
  runs](#automatic-takeover)), tested with an injected clock and processes only
  (`tests/providers/daemon-standby-watch.test.ts`), not yet on a real standby box; it needs the full `walnut`
  CLI on the daemon's PATH, so a leader whose `standby.walnut` names a program off that PATH gets batches and no
  watch. The data home's sessions
  follow with the last periodic carry, so their turns after it are lost, and the org nodes come without Claude Code's
  own records (only Walnut's copy of the conversation); the old home's writes after the copy are saved apart and listed,
  never merged; a trigger's fire the old leader claimed and did not ack is replayed by its daemon to the new
  leader as after any crash (at least once); no Settings screen for it.
- **The standby takes no data**: it answers who leads and nothing else. The old machine's
  console is served by its host replica of the new leader instead
  ([The old leader's console](./leader-switch-console.md), whose own list of what is not built
  yet starts with the new leader taking the old machine as a host by itself).
- **This machine's sessions across the switch with the daemon in the server's process** (the default) are
  [kept by the standby](#standby) on every machine shape, the Mac's plain `web` included. Not run yet on
  the Mac or between the two dev boxes, only in the remote rehearsal and its tests. A short window
  remains where no process watches the old machine's CLIs (from the stop to the standby's hold, and on
  a switch back from that machine's standby stop to its leader's boot); they keep running and the next
  holder adopts them from the registry. A turn that ends inside that window is not tested on its own.
- No Settings screen (it needs the user's approval of the design).
- Backups are not a door: a stopped old leader backs up nothing, but a server that lost the
  permission while running keeps its backup schedule.
