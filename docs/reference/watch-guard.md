# Watches that stop

Everything in Walnut whose job is to tell someone later (a trigger, a routine, `task_watch`, a wait
clock, a Board reminder, the health monitor, a queue of undelivered messages, an early reminder) can
itself stop, fail every time, or stay quiet when it should have spoken. Its silence then reads as
"nothing to tell". `src/core/watch-guard/` finds that and says it.

## Two layers

| Layer | What it sees | Who hears |
|---|---|---|
| **The watch pass** (`run.ts`, every 5 minutes at the end of the routine sweeps, experiment `watch_guard`) | each kind in `sources.ts`: what is broken now, read from the state the watches already keep | the owner task, then the task above it |
| **The heartbeats** (`loops.ts` `watchLoop`) | a clock of the server that hangs, stopped, or fails every time | Walnut Health's alarm `watch.loop_down`, one per loop; the health monitor's own heartbeat is read by the watch pass, so each layer watches the other |

Messages waiting for their session (held, queued, parked) have an alarm of their own, `delivery.stuck`.

## Who hears, and how often

`ledger.ts` keeps one row per fault in `routine-state/watch-faults.json`:

1. The owner hears once. Most faults are told where they happen (`trigger-health.ts`, `missed-runs.ts`,
   `check-stalls.ts`, `host-away.ts`), which record it with `noteWatchTold`; the pass tells only what
   those did not.
2. Still broken after the kind's `upAfterMs` (2 hours for a stopped trigger), the task above hears once.
3. Works again: the row is cleared. Broken again within 24 hours, nobody hears twice in that day. A
   fault that was only not seen for a while (a restart, a wake) has the same `sinceMs` and goes on.

An owner that is closed, has no session, or stands on an error its next turn meets again is passed
over: the first task above it that can read hears instead, a live one before one that has to be woken
(`tell.ts`). One task gets one message per pass, however many watches it is about. What a person
paused, and a watch whose task is closed, is never a fault.

2026-12-20: a trigger stopped after five failed checks. Its owner heard it that second and only
acknowledged it; it was found 64 hours later. Replayed (`tests/core/watch-guard/replay.test.ts`): the
task above hears after 2 hours and 4 minutes.

## A promise with a time

A check may print `due` on a quiet run: what it must have told, and by when (skill `walnut-trigger`).
Walnut judges it by what it saw go out itself (a fire with that id; for a sign-in, a letter that asked
for that host up to that expiry), never by what the check believes it told. A letter that asked counts
after a renewal took that part out of it too: `credentialAsk` is what is still to do, `credentialAsked`
what the user was asked before (2026-12-30: a renewed machine was read as never asked).

## Adding a watch or a clock

- A new kind of watch: a `WatchKind` in `types.ts` and its entry in `sources.ts` (it does not compile
  without one), and its op in `tests/core/watch-guard/watch-kinds-guard.test.ts`, which fails on an op
  whose input sets a time and that no kind covers.
- A new repeating clock: an id in `WATCH_LOOPS`, `watchLoop(id, everyMs)` where it starts, `beat.tick(...)`
  for each pass, `beat.stop()` where it stops, `loopFailed(id, err)` where a pass catches its own error.
  A clock whose run sets its timer anew and that something else may run too beats inside the run
  (`beat.pass` in its check), never in the timer, which may never ring while the check works.
  `tests/core/watch-guard/watch-loops-guard.test.ts` fails on a `setInterval` that neither joins nor is
  listed there with the reason it tells nobody anything.

All of it runs inside the server: while the server itself is down, nothing here speaks.
