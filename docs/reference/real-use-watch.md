# Real use: watching what ships

Walnut counts how its tools, requests and pages behave in real use, and tells the task that
shipped a change when real use shows a problem with it. Code: `src/core/usage-watch/`.

## What is recorded

On the leader only, in `WALNUT_HOME/local/usage-watch.sqlite` (this machine, never synced):

- **Tool calls.** Every session's Walnut MCP tools and `walnut` CLI reach the server through its
  host daemon's gateway (`sessions/walnut-mcp-mount.ts`), so the gateway's `tools.call`
  (`peers/capability-router.ts`) records each one: the op name, the client (`mcp` or `cli`,
  `unknown` for an older one), how it ended (ok, refused, bad arguments, error, timeout,
  unreachable, from fixed error codes), the time, and the answer's size measured the way the
  client prints it (`lib/tool-answer-size.ts`). An answer over the client's limit counts as
  *over budget*; an MCP answer past `fitToolAnswer`'s cap counts as *spilled* (Walnut's MCP server
  saved it to a file).
- **Confirmed cuts.** Claude Code's own note in a tool result (`exceeds maximum allowed tokens`,
  `Output too large`) is read by the session hook (`usage-watch/session-hook.ts`) and counted on
  the op the call named. Only a confirmed cut rings an alarm.
- **Failed tool calls by session.** Every failed Walnut tool call a session's agent read, on every
  host, as the session hook sees the result (`is_error`, not a replayed line): its session, task,
  host, op, client and an error code read off the result (`toolErrorCode` in
  `usage-watch/normalize.ts`: the CLI's failure JSON, the MCP server's `walnut: <code>:` line, or
  Claude Code's own refusal, such as `no_such_tool` after the MCP link dropped, or no answer at all:
  `no_daemon` for a gateway socket that is gone, `hub_timeout` and `hub_unreachable`). This counts
  what the server never answered too. The hook sees a result only while the server reads the session
  live, and a call gets no answer exactly while the server or the host's daemon is away (2026-11-24:
  all 9 such failures the read missed fell inside a deploy restart). So the client that saw it keeps
  it in the session's one file, `no-answer/<session>.ndjson` beside the daemon socket, whichever
  client it is (the host's MCP server, the hub's own MCP mount, the in-session CLI, the hub's CLI that
  is a Mac session's `walnut`), and the session's next call that gets through, by any of them, tells
  the hub (`tools.list` with `report.no_answer`, `lib/no-answer-report.ts`); a report the host daemon
  answered for an away server (`offline: true`) stays kept. A guard reads the clients from the
  source (`tests/core/usage-watch/no-answer-clients-guard.test.ts`). The recorder keeps what it is
  told before it starts, and a failure both the hook and the client tell counts once (`record.ts`).
  A session's Walnut MCP server that is gone (Claude Code's `mcp_status` at a turn end says failed,
  absent, connected with no tool, or still pending a turn later) counts once per drop as a failed
  `tools/list` with code `tools_gone` (`usage-watch/mount-watch.ts`); a role's shorter list
  (`mcp_tools_by_role`) is that session's whole list and counts nothing. Each turn's `init` line
  says the tools the turn starts with, and is judged against the last one of the same process
  (`judgeTurnTools`): a turn that starts with walnut connected or failed and none of its tools, after
  a turn that had them, counts at its start, and the session runner restarts the server
  (`mcp_reconnect`), whose tools then reach the running turn (2026-11-29: two turns ran 4 h 08 min and
  54 min with none, and the turn-end ask saw the mount back by then). A process's first turn, and the
  first after its server (re)started, are left to the turn end: a new server's first list often comes
  within the turn (64 of 1,394 process starts). A restart waits, at most 10 minutes, for a background
  agent that may be calling the server (never for a background shell command), and tools that never
  come back are restarted once, not at every turn. The
  host's server names its build in `serverInfo.version`; one older than its machine's daemon runs now
  is restarted between turns, once per build, with no background work running (`walnutServerBehind`;
  the hub's own mount is never judged). A report whose range starts before the first recorded failure
  says where its record starts (`dataFrom`). `usage_watch {"action":"errors","by":"op|code|session|host"}`
  reads them grouped; `"session":"<id or its start>"` lists one session's (or task's) one by one
  (`usage-watch/tool-errors.ts`). Kept 14 days, at most 50,000.
- **Requests** from the browser and the phone, by the route template Express matched (an op's own
  call to the API is counted under its tool, a test run's not at all).
- **Page errors**: a failed or timed-out request as its route template, or a thrown error as its
  type and the built code bundle it came from. Never a message, URL, argument or answer.

Hourly rows are kept 30 days, problem events 14 days (at most 5,000), with no session or task id; only the failed tool calls above name their session and task.

## Alarms

`health-monitor/usage-alarms.ts` adds rows to Walnut Health: answers cut, tool errors (fewer for
a watched tool), bad arguments as a share of the calls sessions made (its note names the session most of them came from, or
says how many share them: `usage-watch/wrong-callers.ts`; one session counts for at most 3, so one
agent's loop does not ring: `usage-watch/wrong-calls.ts`), slow reads, server errors per request, and
page failures. Their action is `route` (`usage-watch/route.ts`): the armed watch whose ship is the
latest owns the target; a complete owner's project lead hears it instead (an automated note never
reopens a task), the Walnut project's when that project has none; with no watch, the Walnut project's lead; with no lead, the fix-task way. A
recipient gets the day's first note at once and the rest at most every 4 hours, each note row
written before it is sent and marked sent only after the session took it. An alarm that is a state
(the share of bad arguments) and has ended while its note waited is left out of it, and a note with
nothing left is not sent; one that counts failures is always told. Who hears a note is asked
again as it is sent, for its task may have completed while it waited; one nobody hears, or whose
reader could not be reached 6 times in an hour, is kept on that alarm's one fix task (Walnut Health's
`fileUntold`: the last one, reopened when it closed, else a new one in the Walnut project). It runs
nothing, and is kept with fix tasks turned off too: dropping it would lose the alarm. A note's line says the
count and the codes of the calls it counted, each with its share (`usage-watch/runtime.ts`
`alarmLine`; guard `tests/core/usage-watch/alarm-codes.test.ts`).

A page failure rings only for one cause the page alone can see. A request that never reached the
server never rings: one the page's connection queue gave up on (`rejected`), and one that failed
with a network error (`failed`: the server was down, restarting or asleep, or the network was), whose
cause rings on its own or is not Walnut's; nor does a failure of a request whose route already rings
for server errors. A request the browser itself refused (`refused by the browser`: no network error
in its error text) is the page's own fault and rings like a thrown error. A request that timed out
waits one minute: one route timing out alone rings by its route; when three or more different
requests timed out within a minute of it, the server or the network stalled, and that stall counts
once as `page requests timed out together` (so a stall that recurs rings as one note); within two
minutes of the server's start it rings nothing. All of them still show in the Page errors table.
2026-11-22, replayed on the day's 360 page failures: 11 kinds rang before, 1 rings now (the threads
route timing out, which was also a slow read).

## Watches and unwatched closes

A task that ships (a land, deploy, push to main or publish its session ran, or `usage_watch`
`ship`) names what real use should show: `usage_watch {"action":"set","targets":[...],"checks":{...}}`.
A tool's answers are held to the tool's own cap (`ops/answer.ts`), compared as each call is recorded
(`answer-cap.ts`, `Agg.overOwn`) without a failure's words or the note added after the cap; the watch
has no number of its own (2026-12-28: a fixed 20,000 failed `browser`, whose cap is 24,000, on a right
answer). `max_answer_chars` sets a stricter or wider one for a watch.
At its check time each target is judged (Passed, Failed, Too little use, Unknown) and the verdict
goes to the task, or to its lead when it is complete. One that ends Too little use with no failure and
no new code tells nobody (`runtime.ts` `nothingToTell`): there is nothing to do about it, and the Real
Use page and `usage_watch get` show it (2026-12-27, the lead: 41 of them in three days, a turn each).
A failure is told once: a failed verdict that
reached a task keeps the hours of what it failed on (a place's page errors, an op's or route's own
faults when their rate failed it, its new codes), and another watch's verdict over the same hours
leaves those out and names the watch that had them; more of them in that hour, or any other hour,
still count. A verdict claims its hours only once it was told, and one judged before verdicts kept
them claims nothing (`usage-watch/reported.ts`; 2026-12-18: one page error failed four `page:home`
watches and reopened four finished tasks, rq-cd32c20a3471). A route target counts the calls of the tools
whose op binds it (an op with a handler of its own names none, since it may call other routes), a
tool's own request being kept under its op (`usage-watch/route-target.ts` `toolRoutesOf`): their
count, faults and codes, never their time (its p95 is judged on the route's timed requests alone),
and never a call that did not reach the route (a host away, arguments refused before any request).
An op's alarm goes to a watch on the op itself; only with none does its failure alarm reach a route
watch counting it, and its size alarms never do (`watches.ts` `armedWatchesFor`). A target nobody
used in the last week is refused when the watch is armed, with the routes, tools or places used lately
that are most like it (`usage-watch/unused-target.ts`), unless the setter names it in `new_targets` as
new in this ship or seldom used by its nature (27 of those 41 held a target of 0 uses, and 20 a tool or route nobody had used the
week before either). One used too little to judge is named when the watch is armed: `set` answers with each one whose recorded part of the last week, at
that rate, gives fewer uses by the watch's last check than a verdict needs (`quiet`, `watches.ts`
`quietTargets`; the watch is still armed). 2026-11-29, replayed on a copy of the Mac's store, its 90
watches of 11-22 to 11-27 judged again by the same code (tools' calls counted under their routes):
it would have named, when they were armed, 31 of the 40 that end Too little use, and a target of 3
of the 27 that pass (two of them new in that ship: a route first recorded under its public name, a
new tool). A tool's failure rate and its new error codes
count only Walnut's own faults (errors and timeouts). The caller's side (bad arguments, and a rule's
refusal by design: `same_ask`, `reply_language`, `user_kind`, a conflict, a stopped trigger) is
reported apart: `caller_side` on each target and report row, a "not failures" line in the verdict,
the report's `caller_side` list, and the bad-arguments alarm (`usage-watch/agg.ts` `ownFaults`,
`callerSide`; 2026-11-25: a watch failed `task_report_set` at 21.7% on agents' wrong arguments
alone). How agents use a tool is read from the calls sessions made: a call from no session (a script,
a trigger's check, a plugin, a model run outside Walnut) stays in every count, is named beside it as
`no_session`, and is in neither that alarm nor any `caller_side` (`agg.ts` `sessionCalls`;
2026-12-26: a practice run with no session made 49 of `thread_create`'s 57 calls, and the alarm said
agents call it wrong). A practice run labels its calls (`WALNUT_TEST_RUN=<label>` in its environment)
or has no way to the user's Walnut. A host away (`unreachable`, `asleep`) is neither. A tool that fails because a sign-in ran
out says so where it throws (`authKind: 'sign-in-required'`; the words are never read) and answers
`sign_in_required`: neither while an open letter asks the user for that machine's sign-in, since the
letter is where it is told, and a fault under that code once no letter does, so a tool that still
fails after the user signed in rings as before (`usage-watch/sign-in-asked.ts`; 2026-12-24: a chat
tool rang "A tool keeps failing" for a sign-in the user already had a letter about). An op that answers its failure inside
its result names whose it is (`resultErrorKind`, read from the result): a `task_create` whose
start was refused by design (`hosts_full`, the start needs the Mac, the running-subtask cap, the
start route's own refusal) is the caller's side under that code, a server away or none answering
the start is neither, and only a start that broke is a fault (`ops/task-execution.ts`
`startFailureKind`; 2026-12-19: one `hosts_full` failed a watch as a new code `start_failed`). A task that
closes after it shipped with no watch and no exemption is recorded as `unwatched` on the page,
whoever closes it (`usage-watch/closed-unwatched.ts`: the gap shows, nothing is refused). A ship is a command the session ran (its first word, as
a shell reads the line), never a word a command only reads or prints. An
exemption (`usage_watch {"action":"exempt","kind":...,"reason":...}`) names its kind: `copy`,
`colour`, `docs` or `tests` (nothing in real use can show it), `not_shipped`, or
`watched_elsewhere` (real use is watched outside Walnut, a pipeline alarm or a dashboard; the
reason says what watches it, who reads it and when). A Walnut trigger that checks the change
counts as a watch too.

The alarms' notes, the unwatched record and the prompt's rule line are behind the experimental
flag `real_use_watch` (off by default); recording and the Settings › Diagnostics › Real Use page
are always on.
