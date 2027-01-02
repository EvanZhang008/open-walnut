/**
 * Every op a host's own Walnut server answers while the primary is away (the `host` rows of
 * src/replica/away-op-decisions.ts), called by a session on the cloud companion's own machine
 * (`__cloudbox__`) while the companion leads: src/core/leader/companion-own-server.ts.
 *
 * Pinned, by a walk over the table itself (a row with no case here fails):
 *   - with the copies held, each call ends as its case says: an answer from the copies, a write taken
 *     once (its records are in the companion's journal, a resend adds none), or a refusal whose words
 *     are true, which leaves the journal as it was;
 *   - with only the settings copy held, no answer is an empty one for "not known";
 *   - a local task of another is as any other to a session there: read, written to and started, its conversation
 *     included, and the service its project syncs to gets none of it, on the primary too;
 *   - a task a led host made by itself and called local is listed and read, marked local, and nothing of it is written
 *     here, where an outside service could get it; one its plugin keeps to its own view is in no list;
 *   - another host gains nothing, and with the switch off this machine gets what it got before;
 *   - what the companion took lands on the primary once, also when it is drained again, and never
 *     over what was changed there meanwhile.
 *
 * Real: the server (cloud mode), its backup leader, the bridge door, the gateway, the op registry,
 * the routes, the copies' own stores, the companion's journal and its door, the primary's drain.
 * Stand-ins: each machine's Walnut server (a bridge socket sending `gateway-request` frames) and the
 * copy rounds (rows put as the primary's rounds put them). No session runs; the primary is a second
 * module graph over its own temp home, there only for the drain at the end.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import express from 'express'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-own-machine', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})
const pairing = vi.hoisted(() => ({ cfg: { enabled: false } as { enabled: boolean; url?: string; token?: string } }))
vi.mock('../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => pairing.cfg,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import type { Task } from '../../src/core/types.js'
import { addTask, applyTaskReplica, ensureProject, getTask, listTasks, setProjectMetadata, updateTaskRaw } from '../../src/core/task-manager.js'
import { setPluginsKeepingTasksFromLeader } from '../../src/core/plugins/plugin-task-visibility.js'
import { createDevice } from '../../src/core/device-auth.js'
import { namesMadeTask } from '../../src/web/routes/host-started-tasks-v1.js'
import { listQueuedOps } from '../../src/core/task-queue.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { gatewayTakes, takenFromEveryHost } from '../../src/core/leader/backup-gateway.js'
import { OWN_MACHINE_EXPERIMENT } from '../../src/core/leader/companion-own-server.js'
import { opsAnsweredHere } from '../../src/replica/away-op-decisions.js'
import { emptyThreads, openThread } from '../../src/core/org/threads-model.js'
import { threadParts, threadsRowKey, type ThreadsRow } from '../../src/core/replication/kinds/threads-wire.js'
import { threadsFollower } from '../../src/core/replication/kinds/threads-follower.js'
import { CONFIG_KIND, configFollower } from '../../src/core/replication/kinds/config.js'
import { INBOX_BODIES_KIND, INBOX_KIND, inboxBodiesFollower, inboxFollower } from '../../src/core/replication/kinds/inbox.js'
import { ROUTINES_KIND } from '../../src/core/replication/kinds/routines.js'
import { routinesFollower } from '../../src/core/replication/kinds/routines-follower.js'
import { REQUESTS_KIND, requestsFollower } from '../../src/core/replication/kinds/requests.js'
import { BOARDS_KIND, boardsFollower } from '../../src/core/replication/kinds/boards.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { companionHostReplicaCommand } from '../../src/core/companion-host-replica.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { listQueuedOps } from '../../src/core/task-queue.js'
import { sha12 } from '../../src/core/replication/kind.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { listOps } from '../../src/ops/index.js'
import { OWN_ANSWERS_CAPABILITY } from '../../src/providers/wait-hand-core.js'
import { LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../src/providers/leader-core.js'
import { STARTS_SESSIONS_EXPERIMENT } from '../../src/core/leader/own-started.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost, type LedReply } from '../helpers/led-asks-host.js'
import { createStandInPm } from '../helpers/own-machine-pm.js'
import { createMockPlugin, createSpySync } from '../core/plugin-test-utils.js'

const WALNUT = 'walnut-own-machine'
const SID = (n: number) => `11111111-2222-4333-8444-5555555557${String(n).padStart(2, '0')}`
const BOX_SID = SID(1), FAR_SID = SID(2), QUIET_SID = SID(3)
const THREAD = 'th-aaaaaaaaaaaa'
/** The outside service the project `Slipway` syncs to. */
const SERVICE = 'harbourboard'
const T0 = '2026-12-30T08:00:00.000Z'
const at = new Date(Date.now() - 60_000).toISOString()
const BEDS = '# Beds\n\nNorth bed first.\n'
const MAC_HOME_DIR = `${WALNUT_HOME}-mac`
let port = 0
/** The server's express app. */
let app: unknown
/** The caller's task, a task on another host, one nobody works on, and two in a project that syncs outside: a local one, and one that is there. */
let mine = '', far = '', shed = '', quiet = '', outside = ''
let box: FakeLedHost
let other: FakeLedHost
const sockets = new Set<WebSocket>()
/** That machine's process manager, for the task that is started here. */
const { pm, answer: pmAnswer } = createStandInPm(() => ({}))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A frame of that machine with no thread write held. */
const FRAME = { threadWrites: [] as unknown[] }
const line = (o: unknown) => JSON.stringify(o) + '\n'

// ── what devbox started by itself: a local task, one that is not, and one its plugin keeps to its own view ──
interface Led { task: string; sid: string; title: string; local?: true; plugin?: string }
const LED: Record<'local' | 'open' | 'plugged', Led> = {
  local: { task: 'mledlocal-0001', sid: SID(11), title: 'Fern shelf', local: true },
  open: { task: 'mledopen-0005', sid: SID(15), title: 'Rose arch' },
  // Its plugin keeps its tasks to its own view (Task.plugin_only).
  plugged: { task: 'mledplugin-0006', sid: SID(16), title: 'Reed pond', plugin: 'reeds' },
}
const wordsOf = (l: Led): string[] => [l.task, l.sid, l.title, `/srv/${l.task}`]
/** What a led host's process manager answers to `leader.sessions`; null: it says nothing. */
let ledSays: Record<string, unknown> | null = {
  modes: {}, starting: [], sessions: Object.values(LED).map((l) => ({
    sid: l.sid, taskId: l.task, title: l.title, cwd: `/srv/${l.task}`, mode: 'bypass', startedAt: Date.now() - 50_000, state: 'working',
    made: [{
      v: 2, seq: 1, kind: 'task-create', taskId: l.task, at: Date.now() - 50_000, opId: `op-${l.task}`, actor: { kind: 'plugin-job', plugin: l.plugin ?? 'garden', job: 'worker' },
      fields: { title: l.title, description: `Notes on ${l.title}` }, placement: { project: 'Garden beds' }, ...(l.local ? { private: true, localOnly: true } : {}),
    }],
  })),
}
/** What the phone's live feed says first, up to the snapshot that names `until`. */
async function feedStart(until: string): Promise<string> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), 20_000)
  let said = ''
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/v1/events`, { headers: { Authorization: `Bearer ${phoneToken}` }, signal: stop.signal })
    const text = new TextDecoder()
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) if ((said += text.decode(chunk, { stream: true })).includes(until)) return said
    throw new Error(`the feed never named ${until}: ${said.slice(0, 400)}`)
  } finally { clearTimeout(timer); stop.abort() }
}
/** A person's own read, on the phone. */
let phoneToken = ''
const phone = async (p: string): Promise<string> => (await fetch(`http://127.0.0.1:${port}${p}`, { headers: { Authorization: `Bearer ${phoneToken}` } })).text()

// ── the copies, put as the primary's rounds put them ──

async function fill(kind: { key(r: never): string; hash(r: never): string }, f: { sync(x: never): Promise<unknown>; put(x: never): Promise<unknown> }, rows: unknown[]): Promise<void> {
  await f.sync({ entries: rows.map((r) => ({ k: kind.key(r as never), h: kind.hash(r as never) })), asOf: Date.now() } as never)
  expect(await f.put({ rows, last: true } as never)).toMatchObject({ ok: true })
}
function fillFiles(kind: 'notes' | 'memory' | 'skills', bodies: Record<string, string>): void {
  const entries = Object.entries(bodies).map(([k, b]) => ({ k, h: sha12(b), n: Buffer.byteLength(b) }))
  const { need } = companionHostReplicaCommand('replica.sync', { kind, entries, asOf: Date.now() }) as unknown as { need: string[] }
  expect(companionHostReplicaCommand('replica.put', { kind, files: need.map((k) => ({ k, body: bodies[k]! })) })).toMatchObject({ ok: true })
}
const settings = (on: boolean, starts = false) => fill(CONFIG_KIND as never, configFollower() as never, [{ key: 'experimental', value: { threads: true, task_threads: true, topics: true, [OWN_MACHINE_EXPERIMENT]: on, ...(starts ? { [STARTS_SESSIONS_EXPERIMENT]: true } : {}) } }])

async function putThreads(): Promise<void> {
  const rows: ThreadsRow[] = []
  for (const taskId of [mine, quiet]) {
    const file = openThread(emptyThreads(taskId), { title: 'Plan the garden', text: 'Which beds come first?', from: 'node', state: 'working', id: THREAD }, `task:${taskId}`, at).file
    const parts = (await threadParts(taskId, file.threads[0]!))!
    rows.push(...parts.map((p) => p.row), { t: taskId, threads: [[THREAD, parts.map((p) => p.hash)]] })
  }
  const f = threadsFollower()
  await f.sync({ entries: rows.map((r) => ({ k: threadsRowKey(r), h: sha12(JSON.stringify(r)) })), asOf: Date.now() })
  expect(await f.put({ rows, last: true })).toMatchObject({ ok: true })
}

async function putCopies(): Promise<void> {
  const letter = (id: string, taskId: string, sessionId: string, subject: string) => ({ id, subject, type: 'question', bodyFormat: 'markdown', textPreview: 'North or south?', sender: { kind: 'session', sessionId, taskId, title: subject }, createdAt: Date.parse(T0), read: false, pinned: false, archived: false, thread: [] })
  await fill(INBOX_KIND as never, inboxFollower() as never, [letter('lt-garden-0001', mine, BOX_SID, 'Pick a bed'), letter('lt-quiet-0001', quiet, QUIET_SID, 'Quiet plan asks')])
  await fill(INBOX_BODIES_KIND as never, inboxBodiesFollower() as never, [{ name: 'lt-garden-0001.md', body: 'North or south?' }])
  const job = (id: string, owner: string) => ({ id, job: { id, name: 'Seed watch', enabled: true, createdAtMs: 1, updatedAtMs: 1, schedule: { kind: 'every', everyMs: 600_000 }, check: { run: 'exit 0', host: '__cloudbox__' }, payload: { kind: 'agentTurn', message: 'Look' }, ownerTaskId: owner }, status: {} })
  await fill(ROUTINES_KIND as never, routinesFollower() as never, [job('job-1', mine), job('job-quiet', quiet)])
  await fill(REQUESTS_KIND as never, requestsFollower() as never, [{ id: 'rq-000000000001', fromSessionId: BOX_SID, fromTaskId: mine, toTaskId: far, preview: 'Review the docs', status: 'pending', createdAt: T0, deadlineAt: Date.now() + 3_600_000 }])
  await fill(BOARDS_KIND as never, boardsFollower() as never, [{ task_id: mine, html: '<!doctype html><html><body><p>Hi</p><walnut-thread id="t1"></walnut-thread></body></html>', version: 3, updated_at: T0, updated_by: `task:${mine}`, threads: { t1: [{ id: 'bm-aaaaaa', author: 'user', text: 'Which bed?', ts: T0 }] }, marks: {}, projects: {}, checks: {}, choices: {}, reminders: {}, section_seen: {}, lanes: null, cards: {}, kanban_seen: null }])
  const session = (sid: string, taskId: string, host: string) => ({ claudeSessionId: sid, taskId, project: 'Acme', host, process_status: 'running', startedAt: at, lastActiveAt: at, messageCount: 3, cwd: '/home/user/work' })
  await fill(SESSIONS_KIND as never, sessionsFollower() as never, [session(BOX_SID, mine, '__cloudbox__'), session(FAR_SID, far, 'devbox'), session(QUIET_SID, quiet, 'newdev')])
  await putThreads()
  const doc = (p: string, title: string, content: string) => JSON.stringify({ path: p, title, category: 'global', content, createdAt: T0, updatedAt: T0 })
  fillFiles('notes', { 'garden/beds.md': BEDS, [`nodes/${quiet}/plan.md`]: '# Quiet plan\n\nThe shady bed.\n' })
  fillFiles('memory', { global: doc('MEMORY.md', 'Global Memory', '# Garden memory\n\n- Basil likes warmth\n'), user: doc('USER.md', 'User Profile', '# Ada\n'), 'files.v1': '{"v":1}' })
  fillFiles('skills', { 'garden-plan': JSON.stringify({ dirName: 'garden-plan', name: 'garden-plan', description: 'Plan a bed', content: '# Garden plan\n', enabled: true, source: 'global' }) })
  await fs.mkdir(path.join(WALNUT_HOME, 'triage'), { recursive: true })
}

// ── the calls ──

/** The companion's journal as it is now: a write changes it, one that joins an earlier record too. */
const records = () => JSON.stringify(companionJournalRecords())
async function ask(host: FakeLedHost, op: string, args: Record<string, unknown>, callId = newCallId()): Promise<LedReply> {
  return host.call(op, args, { frame: { ...FRAME, payload: { name: op, args, callId, client: 'program' } } })
}

/** What a call must end as. */
type Want =
  | { ok: (r: Record<string, any>) => boolean }
  /** An answer, and a write in the journal; `none`: a message, which the companion delivers itself. */
  | { wrote: (r: Record<string, any>) => boolean; journal?: 'none' }
  /** A read the primary alone answers: final, with words that say so. */
  | 'needs-the-primary'
  /** A write the primary alone makes: nothing taken, so this machine's process manager holds it or waits. */
  | 'nothing-taken'
  /** Refused by the route for a reason that is true with the primary there too. */
  | { said: string; words: RegExp }
interface Case { args?: (state: 'copies' | 'bare') => Record<string, unknown>; copies: Want; bare: Want }

const NEEDS = 'needs-the-primary', UNTAKEN = 'nothing-taken'
const mac = { copies: NEEDS, bare: NEEDS } as const
const heldHere = { copies: UNTAKEN, bare: UNTAKEN } as const
const thisMacOnly: Want = { said: 'local_only', words: /only available to sessions on this/ }
const macSessionsOnly = { copies: thisMacOnly, bare: thisMacOnly }
const has = (...texts: string[]) => (r: Record<string, any>) => { const t = JSON.stringify(r); return texts.every((x) => t.includes(x)) }
/** The same answer with or without the copies: it reads the task store, which the companion always has. */
const both = (w: Want) => ({ copies: w, bare: w })

/** One case per `host` row. What this machine's process manager answers before the companion is asked is still walked here. */
const CASES: Record<string, Case> = {
  task_list: both({ ok: has('Garden lead', 'Docs') }),
  task_get: { args: () => ({ id: far }), ...both({ ok: has('Docs') }) },
  task_get_bulk: { args: () => ({ ids: [mine, far] }), ...both({ ok: has('Garden lead', 'Docs') }) },
  task_create: { args: () => ({ title: 'Plant the herb bed', project: 'Acme', description: 'Which herbs go where', record_only: true }), ...both({ wrote: has('Plant the herb bed') }) },
  task_update: { args: (s) => ({ id: mine, priority: s === 'bare' ? 'important' : 'backlog' }), ...both({ wrote: has('"priority"') }) },
  task_update_bulk: { args: () => ({ updates: [{ id: far, title: 'Docs lead two' }] }), ...both({ wrote: has('Docs lead two') }) },
  task_complete: { args: () => ({ id: far, result: 'Written' }), ...both({ wrote: has('COMPLETE') }) },
  task_complete_bulk: { args: () => ({ ids: [far] }), ...both({ wrote: has('complete') }) },
  task_note_write: { args: (s) => ({ id: mine, content: s === 'bare' ? 'The north bed gets the sun.' : 'The south bed gets the sun.' }), ...both({ wrote: has('Task note replaced') }) },
  task_pin_set: { args: (s) => ({ id: s === 'bare' ? mine : shed, pinned: true }), ...both({ wrote: has('Task pinned') }) },
  task_focus_tier_set: { args: (s) => ({ id: mine, tier: s === 'bare' ? 'focus' : 'wait' }), ...both({ wrote: (r) => [...r.focus_tasks, ...r.wait_tasks].includes(mine) }) },
  task_start: { args: () => ({ id: far }), ...heldHere },
  // Its session runs on another machine: that one's to stop, or the primary's. One of this machine: companion-own-machine-controls-e2e.test.ts.
  task_stop: { args: () => ({ id: far }), copies: UNTAKEN, bare: { said: 'no_session', words: /has no session/ } },
  task_start_check: { args: () => ({ mode: 'default' }), ...mac },
  transfer_get: { args: () => ({ id: 'tr-0123456789ab' }), ...both({ said: 'transfer_not_found', words: /No such transfer on this server/ }) },
  task_history: { args: () => ({ id: mine }), copies: { ok: has('Tidying the beds') }, bare: NEEDS },
  task_sessions: { args: () => ({ id: mine }), copies: { ok: has(BOX_SID) }, bare: NEEDS },
  task_dir: { copies: { ok: has(mine) }, bare: NEEDS },
  tag_display_list: mac,
  // With no copy of the sessions the companion knows none that runs: this machine's process manager keeps the message.
  task_send: { args: () => ({ to: far, text: 'Ready' }), copies: { wrote: (r) => r.delivered === true, journal: 'none' }, bare: UNTAKEN },
  session_send: { args: () => ({ to: far, text: 'Ready too' }), copies: { wrote: (r) => r.delivered === true, journal: 'none' }, bare: UNTAKEN },
  session_start: { args: () => ({ task: far }), ...heldHere },
  request_get: { args: () => ({ id: 'rq-000000000001' }), copies: { ok: has('Review the docs') }, bare: NEEDS },
  open_items: mac,
  op_result: { args: () => ({ call_id: 'oc-000000000000000000000000' }), ...both({ ok: has('This server has no record of the call') }) },
  session_list: { copies: { ok: has(BOX_SID, FAR_SID) }, bare: NEEDS },
  session_transcript: { args: () => ({ id: BOX_SID }), copies: { ok: has('Tidying the beds') }, bare: NEEDS },
  walnut_status: both({ ok: has('REPLICA') }),
  app_state: mac,
  status_check: mac,
  search: { args: () => ({ q: 'garden' }), ...both({ ok: has('Garden lead') }) },
  memory_read: { copies: { ok: has('Basil likes warmth') }, bare: NEEDS },
  // Whose session asks is read from the sessions copy.
  agent_memory_read: { copies: { ok: has('from_copy') }, bare: NEEDS },
  agent_memory_write: { args: () => ({ content: 'Basil likes warmth.' }), ...heldHere },
  agent_skill_read: mac,
  brief_read: { copies: { ok: has('Garden lead') }, bare: NEEDS },
  note_read: { args: () => ({ path: 'garden/beds.md' }), copies: { ok: has('North bed first') }, bare: NEEDS },
  note_write: { args: () => ({ path: 'garden/new.md', content: '# New\n' }), copies: { wrote: has('garden/new.md') }, bare: UNTAKEN },
  note_edit: { args: () => ({ path: 'garden/beds.md', old_str: 'North', new_str: 'South' }), copies: { wrote: has('garden/beds.md') }, bare: UNTAKEN },
  note_search: { args: () => ({ q: 'beds' }), copies: { ok: has('garden/beds.md') }, bare: NEEDS },
  skill_read: { args: () => ({ dirName: 'garden-plan' }), copies: { ok: has('# Garden plan') }, bare: NEEDS },
  project_list: both({ ok: has('Acme') }),
  project_metadata_get: { args: () => ({ name: 'Acme' }), ...both({ ok: has('Acme') }) },
  project_tracking_get: { args: () => ({ project: 'Acme' }), ...both({ ok: has('no tracking note yet') }) },
  // This project has no recorded note, and recording one is the primary's; one with a recorded note is written below.
  project_tracking_ensure: { args: () => ({ project: 'Acme' }), ...heldHere },
  folder_list: both({ ok: (r) => Array.isArray(r.folders) }),
  board_get: { args: () => ({ task: mine }), copies: { ok: has('Which bed?') }, bare: NEEDS },
  board_set: { args: () => ({ html: '<!doctype html><html><body><p>Hi</p></body></html>' }), ...heldHere },
  board_edit: { args: () => ({ edits: [{ old: 'Hi', new: 'Ho' }] }), ...heldHere },
  board_post: { args: () => ({ thread: 't1', text: 'Seen' }), ...heldHere },
  board_project_set: { args: () => ({ id: 'beds', title: 'Beds' }), ...heldHere },
  org_get: { copies: { ok: has(mine) }, bare: NEEDS },
  thread_list: { copies: { ok: has('Plan the garden') }, bare: NEEDS },
  thread_get: { args: () => ({ id: THREAD }), copies: { ok: has('Which beds come first?') }, bare: NEEDS },
  topic_list: mac,
  topic_read: { args: () => ({ id: 'tp-aaaaaaaaaaaa' }), ...mac },
  feature_node_connections: mac,
  human_inbox_send: { args: () => ({ subject: 'Seeds arrived', type: 'info', markdown: 'All of them.' }), ...heldHere },
  human_inbox_list: { copies: { ok: has('Pick a bed') }, bare: NEEDS },
  human_inbox_get: { args: () => ({ id: 'lt-garden-0001' }), copies: { ok: has('North or south?') }, bare: NEEDS },
  triage_rule_list: mac,
  trigger_list: { copies: { ok: has('Seed watch') }, bare: NEEDS },
  trigger_create: { args: () => ({ run: 'exit 0', every: '10m', prompt: 'Look', description: 'Watches the seeds' }), ...heldHere },
  trigger_test: { args: () => ({ run: 'exit 0' }), ...heldHere },
  trigger_pause: { args: () => ({ id: 'job-1' }), ...heldHere },
  trigger_resume: { args: () => ({ id: 'job-1' }), copies: { wrote: has('was already running; nothing changed'), journal: 'none' }, bare: UNTAKEN },
  trigger_delete: { args: () => ({ id: 'job-1' }), ...heldHere },
  trigger_update: { args: () => ({ id: 'job-1', name: 'n' }), ...heldHere },
  trigger_templates: mac,
  health_status: macSessionsOnly,
  health_sleep: macSessionsOnly,
  health_daily: macSessionsOnly,
  health_series: { args: () => ({ metric: 'steps' }), ...macSessionsOnly },
  health_samples: { args: () => ({ type: 'steps' }), ...macSessionsOnly },
  health_recordings: { args: () => ({ type: 'ecg' }), ...macSessionsOnly },
  day_review: macSessionsOnly,
  places_status: macSessionsOnly,
  places_visits: macSessionsOnly,
  time_timeline: macSessionsOnly,
  plugin_settings: { args: () => ({ plugin: 'mail' }), ...mac },
  mcp_servers: mac,
  mcp_tools: { args: () => ({ server: 'seeds' }), ...mac },
  hint_list: mac,
  workspace_providers: { args: () => ({ cwd: '/home/user/work' }), ...mac },
  link_check: { args: () => ({ text: `/tasks/${mine}` }), ...both({ ok: (r) => r.missing.length === 0 }) },
  reply_language_check: { args: () => ({ text: 'hello' }), ...both({ ok: has('gated') }) },
  api: { args: () => ({ method: 'GET', path: '/api/v1/tasks' }), ...both({ ok: has('Garden lead') }) },
  host_profile_get: { args: () => ({ host: '__cloudbox__' }), ...mac },
  browser_status: mac,
}

/** Whether the journal changed since `before`: a task write joins it just after its answer (the store's own event), so it is given a moment. */
async function changedSince(before: string, expected: boolean): Promise<boolean> {
  for (let i = 0; i < (expected ? 40 : 3) && records() === before; i++) await sleep(50)
  return records() !== before
}

/** How `r` misses what the case wants; null: it does not. */
function miss(op: string, want: Want, r: LedReply, added: boolean): string | null {
  const said = JSON.stringify(r).slice(0, 420)
  // An op taken from every host keeps the refusal every host gets: its route's own (tests/e2e/companion-own-machine-controls-e2e.test.ts..
  if (takenFromEveryHost(op) && (want === NEEDS || (want === UNTAKEN && r.code !== 'hub_unreachable'))) return !r.ok && r.api?.code === 'needs_leader' && /Mac/.test(r.message ?? '') && !added ? null : said
  if (want === NEEDS) return !r.ok && r.code === 'needs_leader' && r.api?.code === 'needs_leader' && (r.detail as { final?: unknown } | undefined)?.final === true && /Mac/.test(r.message ?? '') && !added ? null : said
  if (want === UNTAKEN) return !r.ok && r.code === 'hub_unreachable' && !added ? null : said
  if (typeof want === 'object' && 'said' in want) return !r.ok && r.api?.code === want.said && want.words.test(r.message ?? '') && !added ? null : said
  if (!r.ok || !r.result) return said
  if ('ok' in want) return want.ok(r.result) && !added ? null : `(journal ${added ? 'changed' : 'as it was'}) ${said}`
  return want.wrote(r.result) && added === (want.journal !== 'none') ? null : `(journal ${added ? 'changed' : 'as it was'}) ${said}`
}

/** Every op once, a write resent with its call id. `state`: which copies are here. */
async function walk(state: 'copies' | 'bare'): Promise<string[]> {
  const wrong: string[] = []
  for (const op of opsAnsweredHere()) {
    const c = CASES[op]
    if (!c) { wrong.push(`${op}: no case`); continue }
    const want = c[state], args = c.args?.(state) ?? {}, callId = newCallId()
    const before = records()
    const r = await ask(box, op, args, callId)
    const writes = typeof want === 'object' && 'wrote' in want
    const bad = miss(op, want, r, await changedSince(before, writes && want.journal !== 'none'))
    if (bad) wrong.push(`${op}: ${bad}`)
    if (writes) {
      const after = records()
      const again = await ask(box, op, args, callId)
      if (!again.ok || await changedSince(after, false)) wrong.push(`${op}: a resend (journal ${records() === after ? 'as it was' : 'changed'}): ${JSON.stringify(again).slice(0, 300)}`)
    }
  }
  return wrong
}

/** What the primary's store was before anything was written here: its own home for the drain. */
async function keepForThePrimary(): Promise<void> {
  await fs.rm(MAC_HOME_DIR, { recursive: true, force: true })
  await fs.cp(path.join(WALNUT_HOME, 'tasks'), path.join(MAC_HOME_DIR, 'tasks'), { recursive: true })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  app = server.listeners('request')[0]
  port = (server.address() as AddressInfo).port
  setPluginsKeepingTasksFromLeader(['reeds'])
  phoneToken = (await createDevice('own-machine-phone')).token
  mine = (await addTask({ title: 'Garden lead', project: 'Acme' })).task.id
  far = (await addTask({ title: 'Docs lead', project: 'Acme' })).task.id
  shed = (await addTask({ title: 'Tool shed', project: 'Acme' })).task.id
  await ensureProject('Slipway', SERVICE)
  await setProjectMetadata('Slipway', { default_host: '__cloudbox__', default_cwd: '/home/user/work' })
  await setProjectMetadata('Dock', { default_host: '__cloudbox__', default_cwd: '/home/user/work' })
  quiet = (await addTask({ title: 'Quiet plan', project: 'Slipway' })).task.id
  outside = (await addTask({ title: 'Rig the boom', project: 'Slipway' })).task.id
  for (const id of [mine, far]) await updateTaskRaw(id, { org_role: 'lead' } as never)
  await updateTaskRaw(mine, { session_id: BOX_SID } as never)
  await updateTaskRaw(far, { session_id: FAR_SID } as never)
  await setProjectMetadata('Orchard', { tracking_note: 'orchard/tracking.md' })
  await updateTaskRaw(quiet, { source: 'local', sync_hold: { state: 'chosen', by: 'user', at: T0, target: SERVICE } } as never)
  await updateTaskRaw(outside, { source: SERVICE, sync_hold: undefined } as never)
  await keepForThePrimary()
  await settings(true)
  const said = line({ type: 'user', uuid: 'u-1', timestamp: at, sessionId: BOX_SID, message: { role: 'user', content: 'Start with the beds' } })
    + line({ type: 'assistant', uuid: 'a-1', timestamp: at, session_id: BOX_SID, message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'Tidying the beds now.' }] } })
  const world = {
    port, walnutId: WALNUT, sockets,
    callerOf: (alias: string) => (alias === '__cloudbox__' ? { sid: BOX_SID, taskId: mine, title: 'Garden lead' } : { sid: FAR_SID, taskId: far, title: 'Docs lead' }),
    answer: (cmd: Record<string, any>, alias: string) => {
      if (cmd.cmd === 'leader.sessions' && alias === 'devbox') return ledSays ?? 'silent' as const
      return cmd.cmd === 'read-history' ? { main: said, cut: false, size: Buffer.byteLength(said) } : pmAnswer(cmd, alias)
    },
  }
  box = await fakeLedHost(world, '__cloudbox__', ['leader-v1', 'read-history', LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY])
  other = await fakeLedHost(world, 'devbox', ['leader-v1', 'leader-host-sessions-v1'])
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && !(leader.leadFor('__cloudbox__') && leader.leadFor('devbox')); i++) {
    await sleep(200)
    await leader.tick()
  }
  expect(leader.leadFor('__cloudbox__')).toBeTruthy()
  expect(leader.leadFor('devbox')).toBeTruthy()
  await macDrains(['task-fields', 'task-create', 'task-move', 'note', 'memory', 'session-meta', 'start-asked'])
}, 180_000)

afterAll(async () => {
  closeAllBridges()
  for (const ws of sockets) ws.terminate()
  await stopServer()
  for (const dir of [WALNUT_HOME, MAC_HOME_DIR]) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)

describe('the companion as its own machine\'s Walnut server', () => {
  it('has a case for every op a host\'s own server answers, and none for another', () => {
    expect(Object.keys(CASES).sort()).toEqual([...opsAnsweredHere()].sort())
  })

  it('a kind it holds no copy of is never told as empty', async () => {
    expect(await walk('bare')).toEqual([])
  }, 600_000)

  it('answers each from its copies, and takes each write once', async () => {
    await putCopies()
    expect(await walk('copies')).toEqual([])
    // What `walnut_status` lists there is what each of them ended as (core/leader/companion-answers.ts).
    const list = await box.call('', {}, { frame: { ...FRAME, capability: OWN_ANSWERS_CAPABILITY, payload: {} } })
    expect(list.ok, JSON.stringify(list)).toBe(true)
    const said = list.result as unknown as { answers: string[]; held: string[]; needsPrimary: string[] }
    // One project's tracking note is made here, another's is not; a resume that changes nothing is no change;
    // a session of this machine is stopped here, another machine's is not.
    const inPart = ['project_tracking_ensure', 'trigger_resume', 'task_stop']
    const current = new Set(listOps().map((o) => o.name))
    const works = (op: string) => { const w = CASES[op]!.copies; return typeof w === 'object' && ('ok' in w || 'wrote' in w) }
    const ownWay = (op: string) => typeof CASES[op]!.copies === 'object' && 'said' in (CASES[op]!.copies as object) && op !== 'transfer_get'
    for (const op of opsAnsweredHere()) {
      if (inPart.includes(op) || !current.has(op)) continue
      if (ownWay(op)) expect({ op, listed: [...said.answers, ...said.held, ...said.needsPrimary].includes(op) }).toEqual({ op, listed: false })
      else expect({ op, works: said.answers.includes(op) }).toEqual({ op, works: works(op) || op === 'transfer_get' })
    }
    expect(said.needsPrimary).toContain('task_start')
    expect(said.held.filter((op) => said.answers.includes(op))).toEqual([])
    // A session that runs reads as running wherever its task is read, not only in the list of the sessions.
    for (const [op, args] of [['task_get', { id: mine }], ['task_get_bulk', { ids: [mine], fields: ['execution'] }], ['task_list', { q: 'Garden lead' }]] as const) {
      expect({ op, r: JSON.stringify((await ask(box, op, args)).result) }).toEqual({ op, r: expect.stringContaining('"execution":{"state":"running"') })
    }
    // The passthrough writes where another host's does, and never this companion's own settings.
    const passed = await ask(box, 'api', { method: 'PATCH', path: `/api/v1/tasks/${shed}`, body: { priority: 'immediate' } })
    expect(passed).toMatchObject({ ok: true })
    for (const [method, p] of [['PUT', '/api/config'], ['POST', `/api/v1/tasks/${shed}/start`], ['POST', '/api/v1/sessions']]) {
      expect(await ask(box, 'api', { method, path: p, body: { user: { name: 'x' } } })).toMatchObject({ ok: false, code: 'hub_unreachable' })
    }
    // A task made with a start is made once, and its start is kept for the primary, as with the switch off.
    const made = await ask(box, 'task_create', { title: 'Water the seedlings', project: 'Acme', description: 'Every morning' })
    expect(made).toMatchObject({ ok: true, result: { title: 'Water the seedlings', execution: { state: 'not_started' } } })
    expect(companionJournalRecords().filter((r) => (r as { taskId?: unknown }).taskId === made.result!.id).map((r) => r.kind).sort()).toEqual(['start-asked', 'task-create'])
    // A project whose tracking note is recorded and is not in the copy: written once, as a note.
    const ensured = await ask(box, 'project_tracking_ensure', { project: 'Orchard' })
    expect(ensured).toMatchObject({ ok: true, result: { path: 'orchard/tracking.md', created: true } })
  }, 600_000)

  it('a task a led host made and calls local is listed and read, marked local, and nothing of it is written here; a plugin\'s own is in no list', async () => {
    const [tasks, sessions] = [await phone('/api/v1/tasks'), await phone('/api/v1/sessions')]
    for (const l of [LED.local, LED.open]) expect({ task: l.task, listed: [tasks.includes(l.title), sessions.includes(l.sid)] }).toEqual({ task: l.task, listed: [true, true] })
    expect([tasks, sessions, await feedStart(LED.open.sid)].map((x) => wordsOf(LED.plugged).filter((w) => x.includes(w)))).toEqual([[], [], []])
    expect(JSON.parse(await phone(`/api/v1/tasks/${LED.local.task}`)).task).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } })
    // An outside service is given what the store, the queue to the primary or the journal holds: none has it, a change asked for included.
    for (const op of ['task_update', 'task_complete']) expect(await ask(box, op, { id: LED.local.task, ...(op === 'task_update' ? { title: 'Fern shelf two' } : { result: 'Done' }) })).toMatchObject({ ok: false })
    expect((await listTasks()).filter((t) => t.id.startsWith('mled'))).toEqual([])
    expect([records(), JSON.stringify(await listQueuedOps())].filter((x) => x.includes('mled'))).toEqual([])
    // The primary took the task's record and was cut off before its session's: each is still listed once, the task local.
    const row = JSON.parse(await phone(`/api/v1/tasks/${LED.local.task}`)).task as Task
    await applyTaskReplica({ rows: [row] })
    const of = async (p: string, key: 'tasks' | 'sessions', id: string) => (JSON.parse(await phone(p))[key] as Array<{ id: string }>).filter((x) => x.id === id)
    expect([(await of('/api/v1/tasks', 'tasks', LED.local.task)).length, (await of('/api/v1/sessions', 'sessions', LED.local.sid)).length]).toEqual([1, 1])
    expect(await getTask(LED.local.task)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } })
    // That host says nothing any more: what it told last stays listed.
    ledSays = null
    await sleep(2_000)
    for (let i = 0; i < 2; i++) expect(await phone('/api/v1/sessions')).toContain(LED.open.sid)
  }, 120_000)

  it('a fixed path beside `/tasks/:id` is no task a host made: it asks no host', () => {
    interface Layer { route?: { path?: unknown }; handle?: { stack?: Layer[] } }
    const paths = (layers: Layer[]): string[] => layers.flatMap((l) => [...(typeof l.route?.path === 'string' ? [l.route.path] : []), ...paths(l.handle?.stack ?? [])])
    const fixed = [...new Set(paths((app as { router: { stack: Layer[] } }).router.stack).map((p) => /^\/tasks\/([^/:]+)/.exec(p)?.[1]).filter((p): p is string => !!p))]
    expect(fixed).toEqual(expect.arrayContaining(['enriched', 'groups', 'quick-parse', 'start-check']))
    expect(fixed.filter(namesMadeTask)).toEqual([])
    expect([mine, LED.open.task].map(namesMadeTask)).toEqual([true, true])
  })

  it('a local task of another is as any other to a session here: read, written to and started, its conversation too', async () => {
    await settings(true, true)
    try {
      const token = (await createDevice('garden-phone')).token
      pm.modes = { [BOX_SID]: 'default' }
      const startOne = async (title: string, more: Record<string, unknown>) => {
        const made = await deviceCall(port, token, 'POST', '/api/v1/tasks', { title, description: 'Notes on the ferns', ...more })
        const id = (made.body.task?.id ?? made.body.id) as string
        const started = await ask(box, 'task_start', { id })
        const ran = [...pm.runs.values()].filter((r) => r.taskId === id)
        expect(ran, JSON.stringify(started)).toHaveLength(1)
        return { id, sid: ran[0]!.sid as string }
      }
      const { id: fern, sid } = await startOne('Fern shelf', { project: 'Slipway', local: true })
      const plain = await startOne('Hose rack', { project: 'Dock' })
      const history = async (one: { id: string; sid: string }) => JSON.stringify(await ask(box, 'task_history', { id: one.id }))
        .replaceAll(one.id, 'ID').replaceAll(one.sid, 'SID').replace(/"exportedAt":"[^"]*"/, '"exportedAt":"NOW"')
      expect(await history({ id: fern, sid })).toBe(await history(plain))
      const untold: string[] = []
      for (const [op, args, says] of [
        ['task_get', { id: fern }, 'Notes on the ferns'], ['task_get', { id: quiet }, 'Quiet plan'], ['task_list', { q: 'Fern' }, fern], ['session_list', {}, sid],
        ['session_transcript', { id: sid }, 'Tidying the beds now.'],
        ['search', { q: 'Quiet' }, quiet], ['note_read', { path: `nodes/${quiet}/plan.md` }, 'The shady bed.'],
        ['api', { method: 'GET', path: `/api/v1/tasks/${quiet}` }, 'Quiet plan'],
      ] as const) {
        const r = await ask(box, op, args)
        if (!r.ok || !JSON.stringify(r.result).includes(says)) untold.push(`${op} ${JSON.stringify(args)}: ${JSON.stringify(r).slice(0, 400)}`)
      }
      expect(untold).toEqual([])
      for (const id of [fern, quiet, outside]) {
        const before = records()
        expect(await ask(box, 'task_update', { id, description: `Moss under ${id}` })).toMatchObject({ ok: true })
        expect({ id, wrote: id === fern || await changedSince(before, true) }).toEqual({ id, wrote: true })
        expect((await getTask(id)).description).toBe(`Moss under ${id}`)
      }
      const sent = box.delivered.length
      expect(await ask(box, 'task_send', { to: fern, text: 'Ready' })).toMatchObject({ ok: true })
      expect(box.delivered.length).toBe(sent + 1)
      // It is local still, in the row that goes to the primary too.
      expect((await getTask(fern)).sync_hold).toMatchObject({ target: SERVICE })
      expect((await listQueuedOps()).some((op) => op.type === 'create' && op.task.id === fern && !!op.task.sync_hold)).toBe(true)
    } finally { await settings(true) }
  }, 60_000)

  it('another host gains nothing, and with the switch off this machine has today\'s list', async () => {
    const extra = opsAnsweredHere().filter((op) => !gatewayTakes(op))
    expect(extra.length).toBeGreaterThan(40)
    const gained = async (host: FakeLedHost) => {
      const out: string[] = []
      const before = records()
      for (const op of extra) {
        const r = await ask(host, op, CASES[op]!.args?.('copies') ?? {})
        if (r.ok || r.code !== 'hub_unreachable' || (r.detail as { why?: unknown } | undefined)?.why !== 'op') out.push(`${op}: ${JSON.stringify(r).slice(0, 200)}`)
      }
      if (records() !== before) out.push('the journal grew')
      return out
    }
    expect(await gained(other)).toEqual([])
    await settings(false)
    expect(await gained(box)).toEqual([])
  }, 600_000)

  it('what it took lands on the primary once, never over what was changed there meanwhile', async () => {
    expect(companionJournalRecords().length).toBeGreaterThan(5)
    closeAllBridges()
    for (const ws of sockets) ws.terminate()
    await stopServer()
    const base = await vi.importMock<Record<string, unknown>>('../../src/constants.js').catch(() => null) ?? createMockConstants('companion-own-machine')
    const onMac = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, typeof v === 'string' ? v.replaceAll(WALNUT_HOME, MAC_HOME_DIR) : v]))
    // The companion's journal behind its real door, then the primary over its own home.
    vi.resetModules()
    vi.doMock('../../src/constants.js', () => ({ ...base, CLOUD_MODE: true }))
    const door = await import('../../src/web/routes/bridge-journal.js')
    const journal = await import('../../src/core/companion-journal.js')
    const auth = await import('../../src/core/device-auth.js')
    const token = (await auth.createDevice('bridge-local', { kind: 'machine' })).token
    const app = express()
    app.use(door.BRIDGE_JOURNAL_PATH, door.createBridgeJournalRouter())
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
    try {
      // The door looks its devices up in the newest module graph, which is the primary's from here on.
      await fs.copyFile(path.join(WALNUT_HOME, 'auth.json'), path.join(MAC_HOME_DIR, 'auth.json'))
      pairing.cfg = { enabled: true, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/bridge`, token }
      vi.resetModules()
      vi.doMock('../../src/constants.js', () => ({ ...onMac, CLOUD_MODE: false }))
      // The start it kept is the primary's own next step (tests/core/leader/start-kept.test.ts): nothing here runs a session.
      vi.doMock('../../src/core/offline-merge/asked-starts.js', async (orig) => ({ ...(await orig<object>()), runAskedStarts: async () => {} }))
      vi.stubEnv('WALNUT_CAPABILITIES', '')
      const tm = await import('../../src/core/task-manager.js')
      const vault = (await import('../../src/core/notes/note-paths.js')).notesRoot()
      expect(vault.startsWith(MAC_HOME_DIR)).toBe(true)
      await fs.mkdir(path.join(vault, 'garden'), { recursive: true })
      await fs.writeFile(path.join(vault, 'garden/beds.md'), BEDS)
      // The service that project syncs to there, with every text it is handed.
      const sync = createSpySync()
      ;(await import('../../src/core/integration-registry.js')).registry.register(SERVICE, createMockPlugin({ id: SERVICE, sync }))
      const judge = await import('../../src/core/private-tasks/privacy-judge.js')
      judge.setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' }))
      const drain = await import('../../src/core/companion-journal-drain.js')
      await tm.updateTask(far, { title: 'Docs lead, renamed on the Mac' } as never)
      expect(await drain.drainCompanionJournalNow()).not.toBeNull()
      const all = async () => (await tm.taskStoreForReplica()).tasks
      const tasks = await all()
      expect(tasks.filter((t) => t.title === 'Plant the herb bed')).toHaveLength(2)
      expect(tasks.find((t) => t.id === mine)).toMatchObject({ priority: 'backlog', pinned: true, focus_tier: 'wait', note: expect.stringContaining('The south bed gets the sun.') })
      // Closed here, and renamed there meanwhile: both hold.
      expect(tasks.find((t) => t.id === far)).toMatchObject({ title: 'Docs lead, renamed on the Mac', phase: 'COMPLETE' })
      const note = (p: string) => fs.readFile(path.join(vault, p), 'utf8')
      expect(await note('garden/beds.md')).toContain(BEDS.replace('North', 'South'))
      expect(await note('garden/new.md')).toContain('# New')
      expect(await note('orchard/tracking.md')).toContain('Orchard')
      expect(journal.companionJournalRecords()).toEqual([])
      // The task that is in the service is changed there; the local one, changed the same way, is not told of.
      const handed = () => JSON.stringify(Object.values(sync).flatMap((fn) => (fn as { mock?: { calls: unknown[][] } }).mock?.calls ?? []))
      expect(tasks.find((t) => t.id === quiet)).toMatchObject({ description: `Moss under ${quiet}`, source: 'local' })
      await vi.waitFor(() => expect(handed()).toContain(`Moss under ${outside}`), 10_000)
      await (await import('../../src/core/private-tasks/push-check.js')).settlePushChecks()
      await tm.settleBackgroundPushes()
      for (const s of [quiet, 'Quiet plan']) expect(handed()).not.toContain(s)
      judge.setPrivacyJudgeForTest(null)
      const once = JSON.stringify(await all())
      await drain.drainCompanionJournalNow()
      expect(JSON.stringify(await all())).toBe(once)
      ;(await import('../../src/core/task-db.js')).closeDb()
    } finally {
      vi.unstubAllEnvs()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 300_000)
})
