import { z } from 'zod';
import { defineOp } from './registry.js';
import { SESSION_ENGINE_IDS } from '../core/types.js';
import { withOutcome } from './outcome.js';
import { TASK_RECEIPT } from './task-answers.js';
import { COMPANION_VIEW_NOTE } from '../core/hosts/companion-fleet-words.js';
import { leaderWords } from '../core/replication/needs-leader.js';

defineOp({
  name: 'task_transfer',
  title: 'Move a task\'s work to another engine, host, directory or model, in the same task',
  description:
    'Move a task\'s work in ONE pick of engine, host, directory and how the conversation goes, keeping the task: same task id, conversation, requests, queue and Board. '
    + 'Another host is a move (as task_move: its own work, an isolated workspace included, rides, and a new session starts there); '
    + 'another engine is a switch (as task_switch_engine); another directory, or mode=brief, starts a new session of the same engine in the same task; '
    + 'only model, effort or permission_mode changes the running session in place. A new session carries the conversation (mode=carry) '
    + 'or starts from a summary its session writes (mode=brief), with the task\'s whole transcript as a file. '
    + 'While its session is in a turn, an agent\'s transfer waits for the turn to end (state pending); a person\'s stops the turn. '
    + 'cwd="auto" (the default on a host change) lets the move place the work under the task directory there. '
    + 'For a NEW task carrying the conversation, fork the session instead (POST /api/v1/sessions/:id/fork). Only transfer when the user asked for it.',
  input: {
    id: z.string().min(1).describe('Task id or unique prefix of the task to move'),
    engine: z.enum(SESSION_ENGINE_IDS).optional().describe('Target coding engine; omit to keep the current one'),
    host: z.string().min(1).optional().describe('Target host alias ("__local__" = the primary machine); omit to keep the current one'),
    cwd: z.string().min(1).optional().describe('Absolute directory on the target host the session runs in, or "auto" (the default on a host change)'),
    mode: z.enum(['carry', 'brief']).optional().describe('carry: bring the conversation; brief: start the new session from a summary. Leave it out for the user\'s default'),
    model: z.string().min(1).optional().describe('Model; omit for the current model (same engine) or the engine default'),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Reasoning effort (Claude Code); omit to keep the current one (same engine)'),
    permission_mode: z.enum(['plan', 'default', 'dontAsk', 'accept', 'auto', 'bypass']).optional().describe('Permission mode; omit to keep the current one'),
    message: z.string().min(1).optional().describe('What the task should do next once it has moved'),
    keep_source: z.boolean().optional().describe('Ignored: a transfer keeps the task (kept so older callers still transfer)'),
    wait_ms: z.number().int().min(0).max(25_000).optional().describe('How long to wait for it to finish before answering "running" (default 20000)'),
  },
  bind: { method: 'POST', path: '/tasks/:id/transfer' },
  timeoutMs: 60_000,
  mapResult: ({ body }) => transferOutcome(body),
  answer: TASK_RECEIPT,
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});

function transferOutcome(body: unknown): unknown {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.state === 'unconfirmed') {
    return withOutcome(
      b,
      `Transfer ${String(b.transferId)} is unconfirmed: this server lost track of it while task ${String(b.taskId)} was still starting. `
        + 'Nothing was completed or removed; the source task is open.',
      `walnut tools call task_history '{"id":"${String(b.taskId)}"}' to see whether the new task's session runs.`,
    );
  }
  if (b.state === 'running') {
    return withOutcome(
      b,
      `Transfer ${String(b.transferId)} is still moving the work (packing and copying can take minutes).`,
      `Nothing to poll: the session that asked is told if it does not happen (transfer_get with id ${String(b.transferId)} shows where it stands).`,
    );
  }
  const target = (b.target ?? {}) as { engine?: string; host?: string; cwd?: string };
  const ref = `<task-ref id="${String(b.taskId ?? '')}" label="${String(b.title ?? '').replace(/"/g, '&quot;')}"/>`;
  const id = String(b.taskId);
  if (b.switchState === 'pending') {
    return withOutcome({ ...b, ref }, `Task ${id} moves to ${target.engine} on ${target.host} once its running turn ends; then it runs by itself, in the same task.`,
      `walnut tools call task_sessions '{"id":"${id}"}' to see it land.`);
  }
  if (b.history === 'live') {
    return withOutcome({ ...b, ref }, `Task ${id} keeps its session, which runs with the new settings now.`, `Talk to it with task_send to task ${id}, as before.`);
  }
  return withOutcome({ ...b, ref },
    `Task ${id} goes on in the same task: ${target.engine} on ${target.host} in ${target.cwd}${b.sessionId ? `, session ${String(b.sessionId)}` : ''}`
      + `${b.switchState === 'switching' ? ' (still starting)' : ''}; the conversation came ${b.history === 'brief' ? 'as a summary' : b.history === 'resumed' ? 'back to its earlier session there' : 'along'}.`,
    `Talk to it with task_send to task ${id}, as before.`);
}

defineOp({
  name: 'transfer_get',
  title: 'Read a running task transfer',
  description:
    'Read back a transfer task_transfer started that was still running when it answered: the result once it is done, its error if it failed. '
    + 'Waits up to wait_ms (default 25000) for it to finish.',
  input: {
    id: z.string().min(1).describe('Transfer id (xf-...) from task_transfer'),
    wait_ms: z.number().int().min(0).max(25_000).default(25_000).describe('How long to wait for it to finish (default 25000)'),
  },
  bind: { method: 'GET', path: '/transfers/:id' },
  timeoutMs: 40_000,
  mapResult: ({ body }) => transferOutcome(body),
  tags: { readonly: true, remote: 'allow', primaryOnly: true },
});

defineOp({
  name: 'host_profile_get',
  title: 'What Walnut knows about a host',
  description:
    'Read the profile Walnut keeps for an execution host: the kind of machine (laptop, public or private cloud VM, managed dev box), ' +
    'the system and installed tools from its last probe, known repository paths, which hosts it can copy from directly, ' +
    'and what Walnut has learned the host is used for (regenerated in the background from the sessions that ran there). ' +
    '`summary` is the same in a few lines.',
  input: {
    host: z.string().min(1).describe('Host alias ("__local__" = the primary machine)'),
  },
  bind: { method: 'GET', path: '/hosts/:host/profile' },
  tags: { readonly: true, remote: 'allow' },
});

/**
 * host_list for an agent: one compact row per host, what a task picks a host by. The whole card
 * (history, vitals, daemon, placement reasons) is host_get's; 2026-11-21 a fleet answered up to
 * 104,000 characters and 18 answers were cut by the agent's harness.
 */
function fleetRows({ result }: { result: unknown }): unknown {
  const b = (result ?? {}) as Record<string, unknown>
  if (!Array.isArray(b.hosts)) return result
  const hosts = (b.hosts as Array<Record<string, unknown>>).map((h) => {
    const conn = (h.connection ?? {}) as { connected?: unknown; phaseLabel?: unknown; unstable?: unknown }
    const caps = (h.capabilities ?? {}) as { tags?: unknown; unknown?: unknown }
    const place = (h.placement ?? {}) as { busy?: unknown; weight?: unknown; longRunning?: { ok?: unknown } }
    const sessions = (h.sessions ?? {}) as { running?: unknown }
    return {
      host: h.host,
      label: h.label,
      connected: conn.connected === true,
      ...(conn.connected !== true && typeof conn.phaseLabel === 'string' ? { why: conn.phaseLabel } : {}),
      ...(conn.unstable ? { unstable: true } : {}),
      kind: (h.system as { kind?: unknown } | null)?.kind ?? null,
      tags: Array.isArray(caps.tags) ? caps.tags : [],
      ...(Array.isArray(caps.unknown) && caps.unknown.length ? { unknown: caps.unknown } : {}),
      sessions: typeof sessions.running === 'number' ? sessions.running : null,
      busy: place.busy ?? null,
      ...(place.weight === 0 ? { never_picked: true } : {}),
      long_running_ok: place.longRunning?.ok === true,
    }
  })
  return {
    hosts,
    ...(typeof b.checkedAt === 'number' ? { checkedAt: b.checkedAt } : {}),
    outcome: b.outcome,
    next: 'Ask for a host by tag in task_create or task_start: host "@ios", "@ios+always-on". host_get {"host":"<alias>"} gives one host\'s whole card '
      + '(system, vitals, history, its Walnut server, placement reasons); "_full": true gives every card.',
  }
}

/**
 * host_get for an agent: the whole card, with the newest history buckets when they do not all fit
 * (buckets are oldest first, so the generic cut would keep the oldest). 2026-11-21: up to 21,600 characters.
 */
const HOST_GET_MAX = 12_000
function hostCard({ result, max = HOST_GET_MAX }: { result: unknown; max?: number }): unknown {
  const b = (result ?? {}) as Record<string, unknown>
  const host = b.host as Record<string, unknown> | undefined
  const history = host?.history as { buckets?: unknown[] } | null | undefined
  if (!host || !history || !Array.isArray(history.buckets) || JSON.stringify(b).length <= max) return result
  const buckets = history.buckets
  const rest = JSON.stringify({ ...b, host: { ...host, history: { ...history, buckets: [] } } }).length
  let room = max - rest - 600
  let keep = 0
  for (let i = buckets.length - 1; i >= 0 && room > 0; i--) {
    room -= JSON.stringify(buckets[i]).length + 1
    if (room >= 0) keep++
  }
  const kept = buckets.slice(buckets.length - keep)
  return {
    ...b,
    host: { ...host, history: { ...history, buckets: kept } },
    historyShown: `The newest ${kept.length} of ${buckets.length} history buckets; fewer days, a larger bucket, or "_full": true shows them all.`,
  }
}

/** One line per host, so an agent reads the fleet without walking the day buckets. */
function fleetOutcome(body: unknown, one: boolean) {
  const b = (body ?? {}) as { hosts?: Array<Record<string, unknown>>; host?: Record<string, unknown> }
  const hosts = one ? (b.host ? [b.host] : []) : (b.hosts ?? [])
  const lines = hosts.map((h) => String((h as { line?: unknown }).line ?? h.host))
  // A list in the cloud companion's view (core/hosts/companion-fleet.ts) says so first: nothing in it
  // is a reading, and the Mac is left out. One card says it in its own line.
  if (!one && hosts.some((h) => h.seenBy === 'companion')) lines.unshift(leaderWords(COMPANION_VIEW_NOTE))
  return withOutcome(b as Record<string, unknown>, lines.length ? lines.join('\n') : 'Walnut knows no hosts yet.',
    one ? 'history.buckets are oldest first; history.outages newest first.' : 'Pick a host for long-running work only where placement.longRunning.ok; host_get gives one host\'s history.');
}

defineOp({
  name: 'host_list',
  title: 'Every host Walnut runs work on, and how each is doing',
  description:
    'Every host Walnut runs work on, one row each (this Mac first): alias, label, whether it is connected, its kind, `tags` (what '
    + 'a task can use it for: always-on, cloud or local, macos or linux, ios, browser = the user\'s own signed-in browser through the '
    + 'Walnut extension, docker, mcp:<server>, and the user\'s own tags; `unknown` names what its Walnut server has not reported yet), '
    + 'sessions open there, whether placement finds it busy, and whether a job that must keep running fits (`long_running_ok`). '
    + '`outcome` has one line per host. Ask for a host by tag in task_create or task_start: host "@ios", "@browser", "@ios+always-on". '
    + 'host_get gives one host\'s whole card (system, vitals, history, spend, its Walnut server, placement reasons). Read-only; never dials a host.',
  input: {
    days: z.number().int().min(1).max(31).optional().describe('History window in days (default 30, one bucket a day)'),
  },
  bind: { method: 'GET', path: '/hosts' },
  timeoutMs: 20_000,
  mapResult: ({ body }) => fleetOutcome(body, false),
  answer: { kind: 'content', whole: 'host_get {"host":"<alias>"}', shape: fleetRows },
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'host_get',
  title: 'One host\'s card and history',
  description:
    'One host of the fleet view (see host_list) with its history at the resolution you ask: `days` back (1 to 31) in buckets of '
    + '`bucket` minutes (default one a day; one an hour when days is 1). Each bucket: minutes covered, up, linked, average CPU use and '
    + 'available memory, most sessions running. 404 for a host Walnut does not know.',
  input: {
    host: z.string().min(1).describe('Host alias ("__local__" = the primary machine)'),
    days: z.number().int().min(1).max(31).optional().describe('History window in days (default 30)'),
    bucket: z.number().int().min(5).max(44_640).optional().describe('Bucket size in minutes (default 1440, or 60 for one day)'),
  },
  bind: { method: 'GET', path: '/hosts/:host' },
  timeoutMs: 20_000,
  mapResult: ({ body }) => fleetOutcome(body, true),
  answer: { kind: 'content', max: HOST_GET_MAX, shape: hostCard },
  tags: { readonly: true, remote: 'allow' },
});
