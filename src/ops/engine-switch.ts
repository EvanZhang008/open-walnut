import { z } from 'zod';
import { defineOp } from './registry.js';
import { SESSION_ENGINE_IDS } from '../core/types.js';
import { withOutcome } from './outcome.js';
import { TASK_RECEIPT } from './task-answers.js';
import { thisMachine } from '../core/own-machine.js';
import { answerPlatform } from './answer-platform.js';

defineOp({
  name: 'task_switch_engine',
  title: 'Switch a task to another coding engine',
  description:
    'Change the coding engine a task runs on (e.g. Claude Code to Codex, and back) INSIDE the same task: '
    + 'its current session ends and a new session on the other engine starts in the same task, directory and task directory, '
    + 'carrying everything the old session had in its context (its last compaction summary and every turn after it, in full; '
    + 'the oldest turns only when it would not fit the new engine\'s window) plus a transcript file of the whole task. '
    + 'Switching back to an engine the task used before resumes its earlier session there, given only the turns it missed, while that session\'s history is still a prefix of the task\'s conversation '
    + '(same host and directory, same model, nothing compacted or changed since, keeping its prompt cache); otherwise it starts a new session too. A task has one active session at a time; '
    + 'its earlier sessions stay its history. text is the message the new session starts with; without it the new session answers one ready line and waits. '
    + 'While the task\'s session is in a turn the switch waits for that turn to end (state pending), unless when is "now", which stops the turn and switches at once (a person\'s pick in the app does that). '
    + 'The new session runs on the same host as the old one: a switch never moves the work. An engine that host cannot run (its CLI is not installed there; the custom engine runs on the primary machine only) is refused with 409 engine_not_on_host; '
    + 'moving the work to another host is task_move (same task). '
    + 'To change only the model, use the session\'s model switch instead. Only switch when the user asked for another engine; '
    + 'task_transfer does any of these from one pick (engine, host, directory, model), always in the same task.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix'),
    engine: z.enum(SESSION_ENGINE_IDS).describe('The engine to switch to'),
    text: z.string().optional().describe('The message the new session starts with (what to do next); omit to start it with the carried context alone'),
    when: z.enum(['now', 'turn_end']).optional().describe('now: stop a running turn and switch at once; turn_end (an agent\'s default): wait for the turn to end'),
    model: z.string().min(1).optional().describe('Model for the new session; omit for the engine default'),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Reasoning effort for a new Claude Code session'),
    permission_mode: z.enum(['plan', 'default', 'dontAsk', 'accept', 'auto', 'bypass']).optional().describe('Permission mode the new session starts in; omit to keep the current one'),
    confirm_move: z.boolean().optional().describe('Ignored: a switch never moves the work (kept so older callers still switch)'),
    reason: z.string().max(200).optional().describe('Why, in a few words ("to run browser tests"): the session shows who asked and why, so the user never reads it as their own doing'),
    wait_ms: z.number().int().min(0).max(25_000).optional().describe('How long to wait for the new session before answering "switching" (default 25000)'),
  },
  bind: { method: 'POST', path: '/tasks/:id/switch-engine' },
  waitCutNext: 'It goes on by itself: task_sessions shows when the new session is up.',
  timeoutMs: 60_000,
  mapResult: ({ body }) => switchOutcome(body),
  answer: TASK_RECEIPT,
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

function switchOutcome(body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = String(b.taskId ?? '');
  if (b.state === 'pending') {
    return withOutcome(b, `The switch of task ${id} to ${String(b.engine)} waits for its running turn to end; then it runs by itself.`,
      `walnut tools call task_sessions '{"id":"${id}"}' to see it land.`);
  }
  if (b.state === 'switching') {
    return withOutcome(b, `Task ${id} is switching to ${String(b.engine ?? 'the new engine')}; the new session is still starting.`,
      `Nothing to poll: the session that asked is told if it does not happen (task_sessions shows where it stands).`);
  }
  if (b.resumed === true) {
    return withOutcome(b,
      `Task ${id} is back on ${String(b.engine)}: its earlier session ${String(b.sessionId ?? '')} resumed with the ${String(b.carriedTurns ?? 0)} turn(s) it missed.`,
      `Talk to it with task_send to task ${id}, as before.`);
  }
  return withOutcome(b,
    `Task ${id} now runs on ${String(b.engine)} in its new session ${String(b.sessionId ?? '')}`
      + (typeof b.carriedTurns === 'number' ? `, carrying ${b.carriedTurns} turn${b.carriedTurns === 1 ? '' : 's'}` : '')
      + (typeof b.trimmedTurns === 'number' && b.trimmedTurns > 0 ? ` (${b.trimmedTurns} older left out to fit)` : '') + '.',
    `Talk to it with task_send to task ${id}, as before.`);
}

defineOp({
  name: 'task_sessions',
  title: 'List the sessions a task held',
  description:
    'Every session a task held over its life, oldest first: engine, model, host, when it started, and which one is active now '
    + '(the others are earlier sessions an engine switch replaced). Read one with session_history.',
  input: { id: z.string().min(1).describe('Task id or unique prefix') },
  bind: { method: 'GET', path: '/tasks/:id/sessions' },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'task_move',
  title: 'Move a task to another host',
  description:
    'Move a task\'s work to another host in ONE step, keeping the task: same task id, same conversation, its open requests, queued messages and Board stay with it. '
    + 'Its current session stops and a new one starts on the target host in the task\'s task directory there, carrying everything the old session had in its context. '
    + 'What moves is what the TASK works in, never a shared checkout\'s other files: every git repository in its task directory that holds anything a remote lacks '
    + '(commits no remote has, uncommitted and untracked files), the task directory\'s own files (drafts, plans, notes), and, when the session ran in a shared checkout '
    + 'outside the task directory, only the files that session itself changed there. The target host\'s Walnut server sets each repository up (a `--shared` clone of a checkout it '
    + 'already has, else a clone of the remote, then the commits, the changes and the untracked files); anything it could not set up becomes the new session\'s first steps. '
    + 'The old host\'s copies stay as they are. While the session is in a turn (an agent moving itself), the move waits for that turn to end (state pending), two hours at most, then runs over it; `when: "now"` stops the turn and moves at once, and the new session goes on from there. '
    + 'What ran in the background there (a dev server, a test run, an armed wakeup) stops, and a trigger\'s check script stays on the old host: the new session is given each one to start or move; `preview: true` names them first and moves nothing. '
    + 'A task with no session yet moves too: its files go along and it will start on that host, but nothing starts now (state placed; leave out text, engine and model). A finished task moves without a turn: it stays finished. '
    + '`team: true` moves every open task under it too, one after another, and names the finished ones it leaves where they ran (team_left). Starts need no subtask budget: a move replaces a session, it adds none. '
    + 'Use it when the user asks to move work to another machine, or when a host is overloaded (host_load says which). A task in an isolated workspace moves too: the workspace rides whole and the task no longer runs in it (it stays on the old host as it was). '
    + 'NEVER move a task to run ONE step elsewhere (UI tests on clouddev, an iOS build on a Mac): call subagent_run with `host` instead, which runs that step there in a copy of the work and brings its answer and files back into this turn.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix'),
    host: z.string().min(1).describe('Where it goes: a host alias, or "local" for this Mac'),
    text: z.string().optional().describe('The message the new session starts with; default: check the work is set up, then carry on'),
    engine: z.enum(SESSION_ENGINE_IDS).optional().describe('Engine on the new host; default the task\'s own'),
    model: z.string().min(1).optional().describe('Model for the new session; default the engine\'s'),
    carry: z.enum(['whole', 'summary']).optional().describe('How the conversation goes: summary (its session writes one first), or whole (all of it, else no move). Leave it out for the user\'s default'),
    team: z.boolean().optional().describe('Move every open task under this one too'),
    when: z.enum(['now', 'turn_end']).optional().describe('"now": stop its running turn and move at once (a move that already waits runs now). Default "turn_end". Your own session always waits for your turn'),
    preview: z.boolean().optional().describe('Only say what would stop or stay behind, and what holds the move; nothing moves'),
    same_conversation: z.boolean().optional().describe('true: the new session continues the same Claude Code conversation, every turn of it, or the move is refused and the task stays. Unset: where that is not possible it goes as text, or as `carry` says'),
    user_request: z.string().optional().describe('The user\'s words asking for the move, quoted (recorded with it). A task kept local moves to a machine other people use too (shared_hosts) only with one whole message of theirs from that task\'s chat or a thread about it: Walnut looks it up; anywhere else it needs none'),
    reason: z.string().max(200).optional().describe('Why, in a few words ("to run browser tests"): the session shows who asked and why, so the user never reads it as their own doing'),
    check_only: z.boolean().optional().describe('Move nothing: answer what the move would meet there. `blockers` refuse it (host away, engine missing or signed out, disk full), `warnings` do not (busy, or what that host lacks of the task\'s MCP servers, instructions, hooks, plugins, skills and tools: `gaps`), `unknown` could not be read'),
    leave: z.array(z.string().min(1).max(300)).max(100).optional().describe('Folders of the task directory (relative to it, none inside a repository, which moves whole) that stay on the old host: copies of the user\'s data, old output. Nothing there is deleted, and the new session is told where they are'),
    override_readiness: z.boolean().optional().describe('Move although the host reads signed out or out of disk (a blocker marked `overridable`): only when you know that reading is wrong'),
    wait_ms: z.number().int().min(0).max(180_000).optional().describe('How long to wait for the move before answering "moving" (default 25000)'),
  },
  bind: { method: 'POST', path: '/tasks/:id/move' },
  waitCutNext: 'It goes on by itself: task_sessions shows when the moved session is up.',
  timeoutMs: 200_000,
  mapResult: ({ body }) => moveOutcome(body),
  answer: TASK_RECEIPT,
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

function moveOutcome(body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = String(b.taskId ?? '');
  if (typeof b.canMove === 'boolean') {
    const said = [b.blockers, b.warnings, b.unknown].flatMap((l) => (Array.isArray(l) ? l as Array<{ words?: unknown }> : [])).map((f) => String(f.words ?? '')).join(' ');
    return withOutcome(b, `Nothing moved. Task ${id} ${b.canMove ? 'can' : 'cannot'} move to ${String(b.hostName ?? 'that host')} now.${said ? ` ${said}` : ' Nothing it has now is missing there.'}`,
      b.canMove ? 'task_move without check_only moves it.' : 'Put the blocker right on that host, or pick another host (host_load).');
  }
  const where = String(b.host ?? 'the new host') === '__local__' ? thisMachine(answerPlatform()) : String(b.host ?? 'the new host');
  if (b.state === 'preview') {
    const lines = Array.isArray(b.running) ? (b.running as Array<{ words?: unknown }>).map((r) => `${String(r.words)}.`) : [];
    return withOutcome(b, `Nothing moved. A move of task ${id} to ${where} ${b.waitsFor ? `would wait first (${String(b.waitsFor)})` : 'would run at once'}. ${lines.length ? lines.join(' ') : 'Nothing of it runs in the background, and no trigger of it is checked there.'}`,
      `task_move with the same id and host, without preview, moves it.`);
  }
  const team = (Array.isArray(b.team) && b.team.length ? ` ${b.team.length} task(s) under it follow, one after another.` : '')
    + (Array.isArray(b.team_left) && b.team_left.length ? ` Left where they are: ${(b.team_left as Array<Record<string, unknown>>).map((t) => `${String(t.title)} (${String(t.taskId)}: ${String(t.why)})`).join('; ')}.` : '');
  if (b.state === 'placed') {
    const lines = Array.isArray(b.moved) ? (b.moved as unknown[]).map(String) : [];
    return withOutcome(b,
      `Task ${id} has no session yet: it will start on ${where}${b.cwd ? ` in ${String(b.cwd)}` : ''}.${b.queued ? ' Its waiting start now waits for that host.' : ' Nothing was started.'}${lines.length ? ` ${lines.join(' ')}` : ''}${team}`,
      b.queued ? 'Nothing to do: it starts when that host has room.' : `Start it when the user wants it to run: task_start {"id":"${id}"}.`);
  }
  if (b.state === 'there') {
    return withOutcome(b, `Task ${id} is on ${where} already, and nothing under it moved.${team}`, 'Nothing to do, unless the user wants one of those moved too: move it by its own id.');
  }
  if (b.state === 'pending') {
    return withOutcome(b, `The move of task ${id} to ${where} waits for ${b.waitsFor === 'background' ? 'the background work its last turn left (10 minutes at most)' : b.waitsFor === 'person' ? 'an answer to its open prompt (10 minutes at most; half a minute when a person asked for the move), then asks it again there' : 'its running turn to end'}; then it runs by itself.${team}`,
      `walnut tools call task_sessions '{"id":"${id}"}' to see it land.`);
  }
  if (b.state === 'moving' || b.state === 'switching') {
    return withOutcome(b, `Task ${id} is moving to ${where}; its work is still being copied and set up.${team}`,
      `Nothing to poll: the session that asked is told if it does not happen (task_sessions shows where it stands; the result is on the task, engine_switch).`);
  }
  const moved = Array.isArray(b.moved) ? (b.moved as unknown[]).map(String) : [];
  return withOutcome(b,
    `Task ${id} now runs on ${where} in its new session ${String(b.sessionId ?? '')}, same task and conversation`
      + (typeof b.carriedTurns === 'number' ? ` (${b.carriedTurns} turn${b.carriedTurns === 1 ? '' : 's'} carried)` : '') + '.'
      + (moved.length ? ` Moved: ${moved.join(' ')}` : ' It had no work of its own to move.') + team,
    `Talk to it with task_send to task ${id}, as before.`);
}

defineOp({
  name: 'host_load',
  title: 'How busy each host is',
  description:
    'Every host work can run on (this Mac and each enabled host): load average per CPU (over the cap, `ownLoadPerCpu` is our own processes\' share of it, which the caps judge; `ownThreads` the runnable threads behind it), CPU busy share and the cores idle now (`freeCpus`: judge free CPU by these, the load counts threads, not CPU used), memory available, free disk, sessions in a turn against the host\'s limit, '
    + 'whether it is over a placement cap and why, and a room score. A first task_start that names no host goes by these numbers: it keeps the host it would use unless that host '
    + 'is over a cap and another has room (Mac-only work, such as iOS or the Mac app, stays on the Mac). Use it before moving work with task_move.',
  input: {},
  bind: { method: 'GET', path: '/hosts/load' },
  tags: { readonly: true, remote: 'allow' },
});
