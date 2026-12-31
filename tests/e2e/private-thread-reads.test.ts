/**
 * Guard: nothing an agent reads carries the words of a thread a task keeps private from its task (core/org/thread-kept-read.ts,
 * at the one exit web/middleware/kept-exit.ts; the sentences Walnut composes, each with its reader handed in).
 *
 * L "Mend the fence" opens P "Rose bed", kept local; H "Dig the pond edge" is P's child, named on P's thread; U "Paint the
 * shed" is no kin of P. P's thread holds made-up words (SECRETS) and a decision that waits on him. Then every op of the
 * registry and every GET route mounted under /api is called as L and as U, each with the ids of P and of its thread where
 * it takes one, and no answer may hold a secret; the doors the walk of the private threads found leaking are called by
 * name too (READS). P, H, Main and he on his page still read it whole. Without this, a new list, status row or search
 * that copies a thread's words carries them to a task the thread was never handed to.
 *
 * Real: server, task store, threads store, routes, ops. Mocked: constants (temp home), the send into a session (kept, to
 * read each note).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import nodeFs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-private-reads'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
// The tasks whose threads the store fails to read (the last case): every reader meets it, the routes and the exit alike.
const broken = vi.hoisted(() => new Set<string>())
vi.mock('../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/org/threads-store.js')>()
  return { ...m, readThreads: async (n: string) => { if (broken.has(n)) throw new Error('the store did not answer'); return m.readThreads(n) } }
})
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text: String(text) }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProject, getTask, settleBackgroundPushes, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { registry } from '../../src/core/integration-registry.js'
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js'
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js'
import { createSpySync, createMockPlugin } from '../core/plugin-test-utils.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { executeOp } from '../../src/ops/index.js'
import { listOps, opInputJsonSchema } from '../../src/ops/registry.js'

type Any = any
const PROJECT = 'Allotment'
const PLUGIN = 'fake-tracker'
const SIDS: Record<string, string> = {
  L: '10000000-aaaa-4bbb-8ccc-00000000000a', P: '20000000-aaaa-4bbb-8ccc-00000000000b',
  H: '30000000-aaaa-4bbb-8ccc-00000000000c', U: '40000000-aaaa-4bbb-8ccc-00000000000d', Q: '50000000-aaaa-4bbb-8ccc-00000000000e',
  R: '60000000-aaaa-4bbb-8ccc-00000000000f',
}
const T: Record<string, string> = {}
const TH: Record<string, string> = {}
let base = ''
let userMsg = ''

/** The words of P's threads, by any case; the two choices as whole words. Task titles are the title rule's, not here. */
const SECRETS = [
  'Lid over the deep water', 'Slate or wood for the pond lid', 'The heron took three koi last spring', 'Lid must be picked before the frost',
  'Both lids fit; one lasts forty winters', 'A quiet lid keeps the frogs calm', 'Quarry price sheet', 'quarry-prices',
  'grey and heavy as a gravestone', 'warm underfoot and light to lift', 'Frost cloth joined', 'The joined herbs froze',
  'Trellis leadpage', 'Larchleadpage', 'Cedarleadpage', 'Cold frame glass', 'The glass cracked in the frost', 'Mulch pile depth', 'The mulch steams at dawn',
]
const WORDS = ['Slate', 'Wood']
const leaksIn = (text: string): string[] => {
  const low = text.toLowerCase()
  return [...SECRETS.filter((s) => low.includes(s.toLowerCase())), ...WORDS.filter((w) => new RegExp(`\\b${w}\\b`).test(text))]
}

interface Got { status: number | string; text: string }
async function rest(who: string | null, method: string, p: string, body?: unknown): Promise<Got> {
  const res = await fetch(`${base}${p}`, { method, signal: AbortSignal.timeout(20_000), headers: { 'content-type': 'application/json', ...(who ? { 'x-walnut-caller-sid': SIDS[who]! } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
async function op(who: string, name: string, args: Record<string, unknown>, raw = false): Promise<Got> {
  const r = await executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SIDS[who]!, ...(raw ? {} : { forAgent: 'mcp' as const }) }) as Any
  return { status: r.ok ? 'ok' : 'refused', text: JSON.stringify(r) }
}
const json = (g: Got): Any => { try { return JSON.parse(g.text) } catch { return {} } }
const leaked: Array<{ door: string; as: string; leaks: string[]; text: string }> = []
/** Where in an answer the secrets stand, by path, so a failure names the field. */
function pathsOf(text: string): string {
  const out: string[] = []
  const walk = (v: unknown, at: string): void => {
    if (out.length > 5) return
    if (typeof v === 'string') {
      if (!leaksIn(v).length) return
      try { const j = JSON.parse(v); if (j && typeof j === 'object') { walk(j, `${at}<json>`); return } } catch { /* text */ }
      out.push(`${at}=${v.slice(0, 160)}`)
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, `${at}[]`))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`)
  }
  try { walk(JSON.parse(text), '') } catch { walk(text, '<text>') }
  return out.join(' | ')
}
async function quiet(door: string, as: string, run: () => Promise<Got>): Promise<Got> {
  let got: Got
  try { got = await Promise.race([run(), new Promise<Got>((r) => setTimeout(() => r({ status: 'timed out', text: '' }), 20_000))]) } catch (err) { got = { status: 'threw', text: String(err) } }
  const notes = sent.splice(0).filter((m) => m.sid === SIDS[as]).map((m) => m.text).join('\n')
  const leaks = leaksIn(`${got.text}\n${notes}`)
  if (leaks.length) leaked.push({ door, as, leaks, text: `${pathsOf(got.text)} ${notes ? `| notes: ${pathsOf(notes)}` : ''}`.slice(0, 900) })
  return got
}

async function task(k: string, title: string, over: Record<string, unknown> = {}, by?: string): Promise<void> {
  if (by) {
    const g = await op(by, 'task_create', { title, project: PROJECT, record_only: true, ...over }, true)
    expect(g.status, g.text).toBe('ok')
    T[k] = json(g).result.id
  } else {
    const g = await rest(null, 'POST', '/api/v1/tasks', { title, project: PROJECT, ...over })
    expect(g.status, g.text).toBe(201)
    T[k] = json(g).task.id
  }
  await createSessionRecord(SIDS[k]!, T[k]!, PROJECT, WALNUT_HOME)
  await updateSessionRecord(SIDS[k]!, { process_status: 'idle' } as never)
  await updateTaskRaw(T[k]!, { threads_on: true, phase: 'IN_PROGRESS', session_id: SIDS[k] } as never, { source: 'test' })
  ;(sessionRunner as Any).sessions.set(SIDS[k], { sessionId: SIDS[k], askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
}
async function open(who: string, args: Record<string, unknown>): Promise<string> {
  const g = await op(who, 'thread_create', { from: 'node', request: { title: String(args.title), about: 'Asked in the garden.' }, ...args }, true)
  const id = json(g).result?.thread?.id
  expect(id, g.text).toBeTruthy()
  return id
}
const settle = async () => { for (let i = 0; i < 3; i++) await syncUserStatuses(null, Date.now() + 60_000); await settleUserStatusSync(); await new Promise((x) => setTimeout(x, 200)) }
const v1 = (task: string, th?: string) => `/api/v1/tasks/${T[task]}/threads${th ? `/${th}` : ''}`

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true })
  vi.spyOn(sessionRunner as Any, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' }))
  const sync = createSpySync(); let n = 0
  sync.createTask.mockImplementation(async () => ({ [PLUGIN]: { id: `r-${++n}` } }))
  registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }))
  await ensureProject(PROJECT, PLUGIN)
  await task('L', 'Mend the fence')
  await task('P', 'Rose bed', { local: true }, 'L')
  await task('H', 'Dig the pond edge', {}, 'P')
  await task('U', 'Paint the shed')
  await settleSyncGates(); await settleBackgroundPushes()

  TH.P = await open('P', { title: 'Lid over the deep water', text: 'Looking at lids now.', state: 'working', description: 'The heron took three koi last spring, so it must hold her weight.', tldr: 'Lid must be picked before the frost sets in' })
  userMsg = json(await rest(null, 'POST', v1('P'), { thread: TH.P, text: 'A quiet lid keeps the frogs calm.' })).message?.id
  await op('P', 'thread_update', { id: TH.P, artifacts: [{ kind: 'link', ref: 'https://example.com/quarry-prices', title: 'Quarry price sheet' }] })
  const ask = await op('P', 'thread_update', { id: TH.P, needs: 'you', ask: 'Slate or wood for the pond lid?', reply: 'Both lids fit; one lasts forty winters, the other nine.', user_kind: 'user_own', user_kind_why: 'a pick of pond cover', options: [{ label: 'Slate', detail: 'grey and heavy as a gravestone', recommended: true }, { label: 'Wood', detail: 'warm underfoot and light to lift' }], add_tasks: [T.H] })
  expect(ask.status, ask.text).toBe('ok')
  TH.L = await open('L', { title: 'Fence posts', reply: 'Six posts are rotten.', tldr: 'Six posts to change', description: 'Change the posts.', state: 'answered' })
  TH.U = await open('U', { title: 'Shed paint', reply: 'Two coats are on.', tldr: 'Two coats', description: 'Paint it.', state: 'answered' })
  // L's thread merged by P into one of P's own: its record on L names where it went.
  TH.L4 = await open('L', { title: 'Fence latch', reply: 'The latch sticks.', tldr: 'Latch sticks', description: 'Latch.', state: 'answered' })
  const into = await open('P', { title: 'Frost cloth joined', reply: 'The joined herbs froze twice under it.', tldr: 'Cloth is short', description: 'Cover the herbs.', state: 'answered' })
  const m = await op('P', 'thread_update', { id: TH.L4, merge_into: into, left_open: 'none' })
  expect(m.status, m.text).toBe('ok')
  // A thread merged inside P, and one moved from P to R, a private task below it.
  TH.PB = await open('P', { title: 'Cold frame glass', reply: 'The glass cracked in the frost.', tldr: 'Glass cracked', description: 'Glass.', state: 'answered' })
  expect((await op('P', 'thread_update', { id: TH.PB, merge_into: into, left_open: 'none' })).status).toBe('ok')
  await task('R', 'Compost corner', { local: true }, 'P')
  TH.PM = await open('P', { title: 'Mulch pile depth', reply: 'The mulch steams at dawn.', tldr: 'Mulch steams', description: 'Mulch.', state: 'answered' })
  // Moved by him on his page: a task may move nothing into a private task its threads are kept from.
  const mv = await rest(null, 'POST', `${v1('P', TH.PM)}/move`, { to: T.R })
  expect(mv.status, mv.text).toBe(200)
  // L leaves its own ask to P's card, which waits on him.
  await op('L', 'task_report_set', { id: T.L, report: { state: 'needs', ask: 'Which cover goes on the pond?', user_kind: 'user_own', user_kind_why: 'a pick of pond cover', same_as: TH.P } })
  await settle()
  sent.splice(0)
}, 180_000)

afterAll(async () => {
  setPrivacyJudgeForTest(null)
  registry.unregister(PLUGIN)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

/** What an op's arguments are filled with: the ids of P and of its thread where it takes one. */
function argsFor(name: string, schema: Any): Record<string, unknown> {
  const props: Record<string, Any> = schema.properties ?? {}
  const need = new Set<string>(schema.required ?? [])
  const threadOp = name.startsWith('thread_')
  const known: Record<string, unknown> = {
    id: threadOp ? TH.P : T.P, task: T.P, task_id: T.P, to: T.P, node: T.P, owner: T.P, thread: TH.P, threadId: TH.P, thread_id: TH.P,
    ids: threadOp ? [TH.P] : [T.P], q: 'lid', query: 'lid', message: userMsg, survivor_id: T.L, victim_ids: [T.P],
  }
  const out: Record<string, unknown> = {}
  for (const [k, p] of Object.entries(props)) {
    if (k in known) { out[k] = known[k]; continue }
    if (!need.has(k)) continue
    const type = Array.isArray(p.type) ? p.type[0] : p.type
    out[k] = p.enum?.[0] ?? (type === 'number' || type === 'integer' ? 1 : type === 'boolean' ? false : type === 'array' ? [] : type === 'object' ? {} : 'Fence words.')
  }
  return out
}

/**
 * The ops not called, each with why: they act outside this server (a host, a browser, a password store, a pod, a plugin's
 * own service) and never read a thread, or they would end the world the walk reads (each such write is refused on a
 * kept thread by tests/e2e/private-thread-writes.test.ts).
 */
const NOT_CALLED: Record<string, string> = {
  task_delete: 'deletes P, which every later call reads', task_merge: 'merges P away, which every later call reads', task_complete: 'ends P', task_complete_bulk: 'ends P',
  task_stop: 'stops a session', team_stop: 'stops a team', task_restart: 'restarts a session', task_transfer: 'moves a task to another Walnut',
  browser: 'drives a browser', security_alert_check: 'reads the browser', subagent_run: 'starts a model', subagent_send: 'sends to a model',
  project_delete: 'deletes the project every task is in', password_sync_bitwarden: 'reaches an outside password store', password_bitwarden_ask: 'reaches an outside password store',
  task_sync_to_project: 'makes P sync, which ends its being private', task_make_local: 'changes whether a task is private', project_make_local: 'changes whether a task is private',
  task_move: 'moves P to another project', task_update_bulk: 'rewrites tasks every later call reads',
  host_daemon_update: 'updates a host', host_bridge_token_rotate: 'rotates a host credential', pod_wake: 'wakes a pod', pod_sleep: 'stops a pod', test_pod_return: 'returns a pod',
}
const destructive = (name: string): boolean => name in NOT_CALLED

describe('what an agent reads of a thread its task is kept from', () => {
  beforeEach(() => { leaked.length = 0 })
  it('the doors the walk found: each carries no words of it', async () => {
    for (const who of ['L', 'U']) {
      for (const q of ['/api/v1/search?q=lid&types=thread&semanticWaitMs=0', '/api/search?q=lid&types=thread&semanticWaitMs=0', '/api/v1/search?q=frogs&types=thread&semanticWaitMs=0'])
        await quiet(`search ${q}`, who, () => rest(who, 'GET', q))
      await quiet('search op', who, () => op(who, 'search', { q: 'heron', types: 'thread' }))
      await quiet('threads-watched', who, () => rest(who, 'GET', `/api/v1/tasks/${T.L}/threads-watched`))
      await quiet('thread-states', who, () => rest(who, 'GET', `/api/v1/thread-states?ids=${T.P},${T.L}`))
      await quiet('lines=1', who, () => rest(who, 'GET', `${v1('L')}?lines=1&closed=1`))
      await quiet('the merged record', who, () => op(who, 'thread_get', { id: TH.L4 }))
      for (const name of ['task_get', 'task_get_bulk', 'task_list']) await quiet(name, who, () => op(who, name, name === 'task_get_bulk' ? { ids: [T.L, T.P] } : name === 'task_list' ? { scope: 'all' } : { id: T.L }))
      await quiet('task_get P', who, () => op(who, 'task_get', { id: T.P }))
      for (const name of ['thread_list', 'thread_get']) await quiet(`${name} task=P`, who, () => op(who, name, name === 'thread_get' ? { id: TH.P, task: T.P } : { task: T.P }))
      await quiet('thread-parents task=P', who, () => rest(who, 'POST', `/api/v1/tasks/${T.P}/thread-parents`, { name: 'Garden', threads: [TH.P] }))
      await quiet('thread-items task=P', who, () => rest(who, 'POST', '/api/v1/org/thread-items', { node: T.P, thread: TH.P, artifacts: null, check: true }))
      await quiet('outdated task=P', who, () => rest(who, 'POST', '/api/v1/org/organize/outdated', { node: T.P, thread: TH.P, why: 'The weather turned.' }))
      await quiet('thread_update task=P', who, () => op(who, 'thread_update', { id: TH.P, tldr: 'Looked at', task: T.P }))
      await quiet('thread_create task=P', who, () => op(who, 'thread_create', { from: 'node', title: 'Gate weight', reply: 'It is heavy.', state: 'answered', request: { title: 'Weight' }, task: T.P }))
      await quiet('thread_file task=P', who, () => op(who, 'thread_file', { thread: TH.P, text: 'Weigh the gate.', task: T.P }))
    }
    // The merged record inside P and the thread P moved to R, by each id and on each task.
    for (const who of ['L', 'U']) {
      for (const p of [v1('P', TH.PB), v1(who, TH.PB), v1('P', TH.PM), v1('R', TH.PM), `/api/v1/threads/${TH.PB}/holder`, `/api/v1/threads/${TH.PM}/holder`, `${v1('P')}?closed=1`, `${v1('R')}?closed=1`])
        await quiet(`GET ${p}`, who, () => rest(who, 'GET', p))
      for (const id of [TH.PB, TH.PM]) await quiet(`thread_get ${id}`, who, () => op(who, 'thread_get', { id }))
    }
    // The refusal of an ask_owner that names P quotes none of P's card.
    await quiet('ask_owner=P', 'L', () => op('L', 'thread_update', { id: TH.L, ask_owner: T.P }))
    expect(leaked).toEqual([])
  })

  it('his answer on L\'s page to P\'s decision tells L nothing of it', async () => {
    const id = await open('P', { title: 'Trellis leadpage', tldr: 'Pick for leadpage', description: 'A trellis.', reply: 'Trellis leadpage fell twice this year', state: 'answered' })
    const d = await op('P', 'thread_update', { id, needs: 'you', ask: 'Larchleadpage or Cedarleadpage for the trellis?', reply: 'Trellis leadpage fell twice. Both hold.', user_kind: 'user_own', user_kind_why: 'a pick of trellis wood', options: [{ label: 'Larchleadpage', recommended: true }, { label: 'Cedarleadpage' }] })
    expect(d.status, d.text).toBe('ok')
    await settle(); sent.splice(0)
    const t = (await readThreads(T.P!)).threads.find((x) => x.id === id) as Any
    const g = await rest(null, 'POST', v1('L'), { thread: id, text: 'Larchleadpage', ask_id: t.askId, threadPick: 'Larchleadpage', threadDrewTo: new Date().toISOString(), owner: T.P })
    expect([200, 201], g.text.slice(0, 300)).toContain(g.status)
    await settle(); await new Promise((x) => setTimeout(x, 1500))
    await quiet('notes to L after his answer', 'L', async () => ({ status: 'ok', text: String(pendingRiding(SIDS.L!)?.text ?? '') }))
    expect(leaked).toEqual([])
  })

  it('a card L left its ask to, made private later: what L hears of his answer there is its id and the one sentence, never its words or a call that names its task', async () => {
    await task('Q', 'Rake the path', {}, 'L')
    const id = await open('Q', { title: 'Gravel depth', tldr: 'Pick a depth', description: 'Gravel.', reply: 'Gravel depth for the path', state: 'answered' })
    const d = await op('Q', 'thread_update', { id, needs: 'you', ask: 'Pea gravel or chippings for the path?', reply: 'Both drain.', user_kind: 'user_own', user_kind_why: 'a pick of path cover', options: [{ label: 'Pea gravel', recommended: true }, { label: 'Chippings' }] })
    expect(d.status, d.text).toBe('ok')
    const r = await op('L', 'task_report_set', { id: T.L, report: { state: 'needs', ask: 'Which cover for the path?', user_kind: 'user_own', user_kind_why: 'a pick of path cover', same_as: id } })
    expect(r.status, r.text).toBe('ok')
    await settle()
    // Made private after L named its card.
    await updateTaskRaw(T.Q!, { sync_hold: { target: 'local', state: 'private', by: 'user', at: new Date().toISOString() } } as never, { source: 'test' })
    SECRETS.push('Gravel depth', 'Pea gravel or chippings', 'Pea gravel', 'Both drain')
    sent.splice(0)
    const t = (await readThreads(T.Q!)).threads.find((x) => x.id === id) as Any
    const g = await rest(null, 'POST', v1('Q'), { thread: id, text: 'Pea gravel', ask_id: t.askId, threadPick: 'Pea gravel', threadDrewTo: new Date().toISOString() })
    expect([200, 201], g.text.slice(0, 300)).toContain(g.status)
    await settle(); await new Promise((x) => setTimeout(x, 1500))
    // What reaches L: a note into its session, and what rides its next message.
    const toL = [...sent.filter((m) => m.sid === SIDS.L).map((m) => m.text), String(pendingRiding(SIDS.L!)?.text ?? '')].join('\n')
    await quiet('the note to L', 'L', async () => ({ status: 'ok', text: toL }))
    expect(leaked).toEqual([])
    // Told of the card at all, it is by its id and the one sentence, with no call that names Q (which would read nothing).
    if (toL.includes(id)) expect(toL).toContain(`Thread ${id} is kept private by its task.`)
    expect(toL).not.toMatch(new RegExp(`thread_get[^\\n]*${T.Q}`))
  })

  it('every op of the registry, as L and as U, answers no words of it', async () => {
    const ops = listOps().filter((o) => !destructive(o.name))
    expect(ops.length).toBeGreaterThan(150)
    const answered: string[] = []
    for (const o of ops) for (const who of ['L', 'U']) if ((await quiet(`op ${o.name}`, who, () => op(who, o.name, argsFor(o.name, opInputJsonSchema(o))))).status === 'ok') answered.push(o.name)
    console.log(`ops called: ${ops.length * 2}, answered ok: ${answered.length}`)
    // The walk reads: most reads answer with P's ids filled in (a refusal reads nothing).
    expect(answered.length).toBeGreaterThan(100)
    expect(leaked.map((x) => `${x.door} as ${x.as}: ${x.leaks.join(', ')} | ${x.text.slice(0, 700)}`)).toEqual([])
  }, 900_000)

  it('every GET route under /api, as L and as U, answers no words of it', async () => {
    const server = nodeFs.readFileSync(path.join(import.meta.dirname, '../../src/web/server.ts'), 'utf8')
    const paths = new Set<string>()
    for (const [, mount, name] of server.matchAll(/app\.use\('(\/api[^']*)',\s*(\w+Router)\)/g)) {
      const imp = new RegExp(String.raw`import\s*\{[^}]*\b${name}\b[^}]*\}\s*from\s*'(\./routes/[^']+)'`).exec(server)
      if (!imp) continue
      const mod = await import(path.join(import.meta.dirname, '../../src/web', imp[1]!.replace(/\.js$/, '.ts'))) as Record<string, Any>
      for (const layer of mod[name!]?.stack ?? []) {
        if (!layer.route?.methods?.get || typeof layer.route.path !== 'string') continue
        paths.add(`${mount}${layer.route.path}`.replace(/:(id|taskId|task)\b/g, T.P!).replace(/:(thread|threadId)\b/g, TH.P!).replace(/:\w+/g, 'x'))
      }
    }
    expect(paths.size).toBeGreaterThan(100)
    for (const p of paths) for (const who of ['L', 'U']) await quiet(`GET ${p}`, who, () => rest(who, 'GET', p))
    expect(leaked.map((x) => `${x.door} as ${x.as}: ${x.leaks.join(', ')} | ${x.text.slice(0, 700)}`)).toEqual([])
  }, 900_000)

  it('a list that leaves P\'s threads out says so: they are private, how many, and to ask that task with task_send', async () => {
    const listed = await op('L', 'thread_list', { task: T.P })
    const outcome = String(json(listed).result?.outcome ?? json(listed).outcome ?? listed.text)
    expect(outcome, listed.text).toMatch(new RegExp(`Task ${T.P} keeps its threads private: \\d+ of them (is|are) not shown here\\. To learn more, ask that task with task_send\\.`))
    expect(listed.text).not.toContain('No further action is required')
    // A record of P keeps its own fields and says what was left out (a search's count: tests/core/org/thread-kept-read.test.ts).
    expect((await rest('U', 'GET', `/api/v1/tasks/${T.P}`)).text).toContain(`Task ${T.P} keeps its threads private`)
  })

  it('P, H and he on his page read it whole; P\'s own session lists it', async () => {
    for (const who of ['P', 'H']) expect((await op(who, 'thread_get', { id: TH.P })).text).toContain('Slate or wood for the pond lid')
    expect((await rest(null, 'GET', v1('P', TH.P))).text).toContain('Slate or wood for the pond lid')
    expect((await rest(null, 'GET', `/api/v1/search?q=heron&types=thread&semanticWaitMs=0`)).status).toBe(200)
    expect((await op('P', 'thread_list', {})).text).toContain(TH.P)
  })

  it('while P\'s threads cannot be read, L\'s writes answer once with their ids, and no word of P\'s threads comes out', async () => {
    const kept = await import('../../src/core/org/thread-kept-read.js') as Any
    try {
      broken.add(T.P!)
      kept._forgetKeptIndexForTests?.()
      expect((await kept.keptIndexFor(T.L!))?.unread?.has(T.P!)).toBe(true)
      const onL = async () => (await readThreads(T.L!)).threads as Any[]
      // Each write is stored once and answers ok with what it made: nothing asks the caller to send it again.
      const made = await quiet('open own', 'L', () => op('L', 'thread_create', { from: 'node', request: { title: 'Gate hinge', about: 'Asked in the garden.' }, title: 'Gate hinge', reply: 'The hinge squeaks.', state: 'answered' }, true))
      expect([made.status, json(made).result?.thread?.id]).toEqual(['ok', expect.stringMatching(/^th-/)])
      const posted = await quiet('post own', 'L', () => rest('L', 'POST', v1('L'), { thread: TH.L, text: 'Two posts lean east.' }))
      expect(posted.status, posted.text).toBeLessThan(300)
      const patched = await quiet('patch own', 'L', () => op('L', 'thread_update', { id: TH.L, tldr: 'Four posts to change' }))
      expect(patched.status, patched.text).toBe('ok')
      const threads = await onL()
      expect([threads.filter((t) => t.title === 'Gate hinge').length, threads.flatMap((t) => t.messages ?? []).filter((m: Any) => m.text === 'Two posts lean east.').length]).toEqual([1, 1])
      for (const t of [made, posted, patched]) expect(t.text).not.toMatch(/try again|kept_unknown/)
      // What L reads meanwhile: P's thread, P's record, a search: answered, with no word of P's threads.
      for (const [door, run] of [['thread_get P', () => op('L', 'thread_get', { id: TH.P })], ['task_get P', () => op('L', 'task_get', { id: T.P })], ['search', () => rest('L', 'GET', '/api/v1/search?q=heron&types=thread&semanticWaitMs=0')]] as const) {
        const got = await quiet(door, 'L', run)
        expect(got.status, got.text).not.toBe(503)
      }
      expect(leaked.map((x) => `${x.door} as ${x.as}: ${x.leaks.join(', ')} | ${x.text.slice(0, 700)}`)).toEqual([])
    } finally {
      broken.clear()
    }
  })
})
