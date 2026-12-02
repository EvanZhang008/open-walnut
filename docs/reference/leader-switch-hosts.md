# The main Walnut in Settings > Remote Hosts

The [leader switch](./leader-switch.md) seen from the console: Settings > Remote Hosts says which machine is the main
Walnut (the leader: it keeps the tasks and runs Main), which host keeps its standby copy and how far behind it is, what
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
  is set but this server started without the write permission, which loads only at start), Sending (the first copy is
  on its way, with what was sent), Copy stopped (with the reason), Not ready (the last check of the standby refused),
  Copy behind (more than five minutes, the switch's window), Needs a look (a witness that has not confirmed this
  machine, named by where it is kept), Ready.
- **On a row**, a tag: Your main Walnut on this machine's row, Standby copy on the row of the host that keeps it, whose
  state line adds "standby copy 12 s behind".
- **In a row's menu** (the ··· key), on the standby's row: "Move main Walnut here...", disabled with its reason when
  the section is not set up, the host is not one of `leader_switch.machines` (by its id or `host_key`), or this server
  holds no permission or does not lead. On another row, while a standby copy is kept elsewhere: "Move the standby copy
  here...", disabled ("Walnut keeps one standby copy, on <host>; moving it is not offered here").

The page reads `GET /api/leader-hosts` every 15 s while it is in view, and every second while a check runs.

## Who may act

`canAct` is `isOnThisMachine(req)`: the person at this machine's window, or a session this machine runs (agent parity:
no route refuses a session for being one). A paired device, a phone or a browser elsewhere, reads the same facts and
gets no menu item; its help line names the machine to open ("To move it, open Remote Hosts in Walnut on <machine>").
`POST /api/leader-hosts/check` from it is 403 `not_on_this_machine`. A follower sends these routes to the leader
(`replica/route-table.ts`, `needs-leader`).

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
the way back was run on real machines." A ready verdict names the command that moves it now
(`walnut leader switch --to <machine>`).

Each check leaves the candidate's check report and its job log in the standby's switch folder, as the command's
preflight does (one per check). One check at a time per server, kept in memory until the next: asking again while it runs returns the running one
(409 `check_running` only for another host). Other refusals: 409 `not_set_up`, `not_standby` (the row keeps no
standby copy), `not_a_machine` (the standby is not in `leader_switch.machines`).

## Tests

- `tests/core/leader/switch/readiness.test.ts`, `hosts-view.test.ts`, `tests/core/standby/copy-state.test.ts`: the
  rows, the verdict, the witness cache, the copy's progress.
- `tests/web/routes/leader-hosts.test.ts`: off, roles, who may act, each refusal, one at a time.
- `tests/web/leader-hosts-model.test.ts`: every word the page says.
- The rehearsal (`scripts/leader-switch/hosts-view-rehearsal.ts`, real servers and daemons): `--remote` runs
  `hosts-view` first (a dev world: ready) and in `mac-shaped` the refused check before the switch (B reaches a majority
  only through the relay) and the one-way check once B leads with `relay_commit` off. With
  `LEADER_HOSTS_BROWSER=<dir>` each is walked in a browser (`hosts-view-browser.ts`; `LEADER_HOSTS_BROWSER_ENGINES=chromium,webkit`) at the Mac app's window size and
  as a phone, recorded.

## Not built yet

- Moving from the window: start, resume and cancel, the running view, the result. The window offers the
  check only; the command line does the switch.
- Setting up from a host's Details: the standby copy, the witness picker, Save setup, Restart Walnut, the first copy's
  progress against its total and Retry; "Keep a standby copy here...".
- More settings > Main Walnut: witnesses, standby, automatic takeover. Taking over automatically stays
  refused while the way back is one-way.
- The standby's own page after a takeover, the phone with no leader; the guards for a cut link during a
  switch; the names after a switch.
