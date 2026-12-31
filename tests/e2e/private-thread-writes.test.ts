/**
 * What a task may write on a thread kept from it: plain messages, nothing else (core/org/thread-kept-write.ts). Every door
 * that writes a thread (turn-wrote.ts TURN_WRITE_DOORS, the thread ops of the registry, the items, question-line, parent,
 * compact and outdated routes, a card line) is called as an outside task on a private task's threads, by its op and by its
 * route, and each is refused with nothing stored, or (a plain message) stored with the decision on the card still waiting.
 * What Walnut does by itself around such a call (a message sent to the private task, its parent closed, the parent's own
 * report) leaves the private task's threads and decision whole. Its own session, its subagent, its session on another host,
 * a task the thread was handed to, and his page keep writing it. Both stores; made-up garden data only.
 *
 * Real: server, task store, threads store, routes, ops, card lines. Mocked: constants (temp home), the CLI, the send into
 * a session.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-private-thread-writes'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async () => ({ queued: true })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProject, getTask, settleBackgroundPushes, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { TURN_WRITE_DOORS, TURN_WRITE_OPS } from '../../src/core/org/turn-wrote.js'
import { setCallerAlias } from '../../src/core/sessions/acp-caller-sid.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { registry } from '../../src/core/integration-registry.js'
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js'
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js'
import { createSpySync, createMockPlugin } from '../core/plugin-test-utils.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { executeOp } from '../../src/ops/index.js'

type Any = any
const PROJECT = 'Allotment'
const PLUGIN = 'fake-tracker'
let base = ''

interface Got { status: number | string; text: string }
const json = (g: Got): Any => { try { return JSON.parse(g.text) } catch { return {} } }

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
}, 120_000)

afterAll(async () => {
  setPrivacyJudgeForTest(null)
  registry.unregister(PLUGIN)
  await stopServer()
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  const tag = db ? 'db' : 'json'
  const sid = (k: string, i: number) => `${(db ? 'b' : 'a')}${i}000000-aaaa-4bbb-8ccc-0000000000${k.charCodeAt(0).toString(16)}`
  const SIDS: Record<string, string> = {}
  const T: Record<string, string> = {}
  const TH: Record<string, string> = {}

  async function rest(who: string | null, method: string, p: string, body?: unknown): Promise<Got> {
    const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-walnut-caller-sid': SIDS[who] ?? who } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: res.status, text: await res.text() }
  }
  async function op(who: string, name: string, args: Record<string, unknown>): Promise<Got> {
    const r = await executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SIDS[who] ?? who, forAgent: 'mcp' }) as Any
    return { status: r.ok ? 'ok' : 'refused', text: JSON.stringify(r) }
  }
  const v1 = (task: string, th?: string) => `/api/v1/tasks/${T[task]}/threads${th ? `/${th}` : ''}`
  async function task(k: string, title: string, over: Record<string, unknown> = {}, by?: string): Promise<void> {
    SIDS[k] = sid(k, Object.keys(SIDS).length + 1)
    if (by) {
      const g = await op(by, 'task_create', { title, project: PROJECT, record_only: true, ...over })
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
    const g = await op(who, 'thread_create', { from: 'node', request: { title: String(args.title), about: 'Asked in the garden.' }, ...args })
    const id = json(g).result?.thread?.id
    expect(id, g.text.slice(0, 600)).toBeTruthy()
    return id
  }
  /** A decision on P that waits on him, with tasks [H]: what no outside write may change. */
  async function decision(n: string): Promise<string> {
    const id = await open('P', { title: `Trellis ${tag} ${n}`, tldr: `Pick ${n}`, description: `A trellis, ${n}.`, reply: `Trellis ${n} fell twice.`, state: 'answered' })
    const g = await op('P', 'thread_update', { id, needs: 'you', ask: `Larch or cedar for trellis ${n}?`, reply: `Trellis ${n} fell twice. Both hold.`, user_kind: 'user_own', user_kind_why: 'the trellis is his to pick', options: [{ label: `Larch${n}`, recommended: true }, { label: `Cedar${n}` }], add_tasks: [T.H] })
    expect(g.status, g.text.slice(0, 600)).toBe('ok')
    return id
  }
  const stored = async (node: string, id: string) => (await readThreads(T[node]!)).threads.find((t) => t.id === id) as Any
  const settle = async () => { for (let i = 0; i < 2; i++) await syncUserStatuses(null, Date.now() + 60_000); await settleUserStatusSync(); await new Promise((x) => setTimeout(x, 150)) }
  /** P's threads as stored, each by id. */
  const snapP = async () => Object.fromEntries((await readThreads(T.P!)).threads.map((t) => [t.id, JSON.stringify(t)]))
  const refused = (g: Got) => g.status === 'refused' || (typeof g.status === 'number' && g.status >= 400)
  /** Refused, nothing of P's stored threads moved, and no word of the thread quoted. */
  async function held(name: string, run: () => Promise<Got>, words: readonly string[] = []): Promise<void> {
    const before = await snapP()
    const g = await run()
    await new Promise((x) => setTimeout(x, 30))
    expect.soft(refused(g), `${name}: ${g.text.slice(0, 400)}`).toBe(true)
    expect.soft(await snapP(), `${name} changed P`).toEqual(before)
    for (const w of words) expect.soft(g.text, `${name} quotes it`).not.toContain(w)
  }

  beforeAll(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: db } } as never)
    await task('L', `Mend the fence ${tag}`)
    await task('P', `Rose bed ${tag}`, { local: true }, 'L')
    await task('H', `Dig the pond edge ${tag}`, {}, 'P')
    await task('U', `Paint the shed ${tag}`)
    await settleSyncGates(); await settleBackgroundPushes()
    expect((await getTask(T.P!) as Any).sync_hold, 'P is kept local').toBeTruthy()
    TH.P = await decision('main')
    TH.L = await open('L', { title: `Fence posts ${tag}`, reply: 'Six posts are rotten.', tldr: 'Six posts', description: 'Change the posts.', state: 'answered' })
    TH.U = await open('U', { title: `Shed paint ${tag}`, reply: 'Two coats are on.', tldr: 'Two coats', description: 'Paint it.', state: 'answered' })
    await settle()
  }, 240_000)

  it('every thread op a session writes with is walked here, and every door Walnut lists', () => {
    // A new write op or door has to be named in WALKED below, so its refusal is walked the day it is added.
    expect(Object.keys(TURN_WRITE_OPS).filter((o) => TURN_WRITE_OPS[o] !== null && !WALKED_OPS.has(o))).toEqual([])
    expect(Object.keys(TURN_WRITE_DOORS).filter((d) => !WALKED_DOORS.has(d))).toEqual([])
  })

  it.each(['L', 'U'])('a thread_update of any kind on a private thread is refused whole, as %s', async (who) => {
    const words = [`Larch or cedar for trellis main`, `Trellis ${tag} main`]
    for (const args of [
      { tldr: 'Looked at' }, { latest: 'Looked at' }, { state: 'done', reply: 'The fence is up.' }, { reply: 'More from the fence.' },
      { watch: true }, { reopen: true }, { drop_tasks: [T.H] }, { close: 'acked', close_why: 'over' }, { outdated: 'The weather turned.' },
      { artifacts: [{ kind: 'link', ref: 'https://example.com/fence', title: 'Fence plan' }] }, { request: { title: 'Lids', messages: ['#1'] } },
      { known: 'all' }, { branch_of: TH[who] }, { needs: 'you', ask: 'Is it over?', user_kind: 'user_own', user_kind_why: 'a pick of herb cover, the owner\'s call', options: [{ label: 'Yes' }, { label: 'No' }] },
      { user_words: 'Take the second one' }, { title: 'Another name' },
    ]) {
      await held(`thread_update ${JSON.stringify(args)}`, () => op(who, 'thread_update', { id: TH.P, ...args }), words)
      await held(`thread_update task=P ${JSON.stringify(args)}`, () => op(who, 'thread_update', { id: TH.P, task: T.P, ...args }), words)
      await held(`PATCH ${JSON.stringify(args)}`, () => rest(who, 'PATCH', v1(who, TH.P), args), words)
    }
  })

  it.each(['L', 'U'])('a new thread on the private task, a Request title, a parent, a Compact, fields by id, a question line, outdated: refused, as %s', async (who) => {
    await held('thread_create task=P', () => op(who, 'thread_create', { from: 'node', title: 'Gate weight', reply: 'It is heavy.', state: 'answered', request: { title: 'Weight' }, task: T.P }))
    await held('thread_file new task=P', () => op(who, 'thread_file', { text: 'Please weigh the gate.', task: T.P }))
    await held('thread_parent task=P', () => op(who, 'thread_parent', { name: 'Garden', threads: [TH.P], task: T.P }))
    await held('thread-parents node=P', () => rest(who, 'POST', `/api/v1/tasks/${T.P}/thread-parents`, { name: 'Garden', threads: [TH.P] }))
    for (const keep of ['apart', 'latest', 'combined']) await held(`thread_compact ${keep}`, () => op(who, 'thread_compact', { thread: TH.P, keep, ...(keep === 'combined' ? { text: 'One line.' } : {}) }))
    await held('compact undo', () => rest(who, 'POST', '/api/v1/org/threads-compact/undo', { node: T[who], thread: TH.P }))
    await held('items node=L', () => rest(who, 'POST', '/api/v1/org/thread-items', { node: T[who], thread: TH.P, artifacts: [{ kind: 'link', ref: 'https://example.com/f', title: 'F' }] }))
    await held('items node=P', () => rest(who, 'POST', '/api/v1/org/thread-items', { node: T.P, thread: TH.P, artifacts: [{ kind: 'link', ref: 'https://example.com/f', title: 'F' }] }))
    const msg = (await stored('P', TH.P)).messages.at(-1)?.id ?? 'tm-abcdef0123'
    await held('question-lines', () => rest(who, 'POST', `${v1(who, TH.P)}/question-lines`, { lines: [{ message: msg, asks: 'What to know?' }] }))
    await held('organize outdated node=P', () => rest(who, 'POST', '/api/v1/org/organize/outdated', { node: T.P, thread: TH.P, why: 'The weather turned.' }))
    await held('split', () => op(who, 'thread_split', { id: TH.P, message: msg }))
    await held('move', () => op(who, 'thread_move', { id: TH.P, to: T[who] }))
    await held('merge into its own', () => op(who, 'thread_update', { id: TH.P, merge_into: TH[who], left_open: 'none' }))
    await held('merge its own in', () => op(who, 'thread_update', { id: TH[who], merge_into: TH.P, left_open: 'none' }))
    await held('undo', () => rest(who, 'POST', `${v1(who, TH.P)}/undo`, { kind: 'merge', at: new Date().toISOString(), owner: T.P }))
  })

  it('a card that would step aside the private decision (supersedes) is refused before anything is written', async () => {
    const id = await decision('superseded')
    const titles = async () => (await readThreads(T.L!)).threads.map((t) => t.title)
    const had = await titles()
    await held('supersedes on create', () => op('L', 'thread_create', { from: 'node', title: 'Fence stain', reply: 'Oil or wax fit.', needs: 'you', user_kind: 'user_own', user_kind_why: 'a pick of fence finish, the owner\'s call', options: [{ label: 'Oil' }, { label: 'Wax' }], request: { title: 'Stain' }, supersedes: [id] }))
    expect(await titles(), 'no card of L was opened by the refused call').toEqual(had)
    expect(await stored('P', id)).toMatchObject({ state: 'needs' })
  })

  it('a card line of an outside task on a private thread writes nothing there', async () => {
    const id = await decision('lines')
    for (const line of [
      `<walnut-card thread="${id}" state="answered"/>`, `<walnut-card thread="${id}" state="working" latest="Fence crew looked"/>`,
      `<walnut-card thread="${id}" state="needs" ask="Is it over?" kind="user_own" why="a pick of herb cover"/>`, `<walnut-card thread="${id}" state="done" words="close that one"/>`,
      `<walnut-card thread="${id}" merge="${TH.L}"/>`, `<walnut-card thread="${TH.L}" merge="${id}"/>`,
    ]) {
      const before = await snapP()
      resetHeldCards()
      await applyReplyCards({ task: await getTask(T.L!) as Any, sessionId: SIDS.L!, reply: `The fence crew looked at it.\n\n${line}` } as Any)
      expect.soft(await snapP(), line).toEqual(before)
    }
    expect(await stored('P', id)).toMatchObject({ state: 'needs', tasks: [T.H] })
  })

  it('a plain message is the one write an outside task makes there: stored, the decision still waits, answered with the id alone', async () => {
    const id = await decision('plain')
    const n = (await stored('P', id)).messages.length
    const g = await op('L', 'thread_file', { thread: id, text: 'Measure the fence rail twice.' })
    expect(g.status, g.text.slice(0, 400)).toBe('ok')
    expect(g.text).toMatch(/kept private by its task/)
    expect(g.text).not.toContain('Larch or cedar')
    const after = await stored('P', id)
    expect(after.messages.length).toBe(n + 1)
    expect(after).toMatchObject({ state: 'needs', ask: 'Larch or cedar for trellis plain?', tasks: [T.H] })
    // Said to answer the decision there: still only words of another task, filed beside it.
    const said = await op('L', 'thread_file', { thread: id, text: 'Larchplain', answers: true })
    expect([said.status, /kept private by its task/.test(said.text), said.text.includes('Larch or cedar')], said.text.slice(0, 400)).toEqual(['ok', true, false])
    expect(await stored('P', id)).toMatchObject({ state: 'needs', ask: 'Larch or cedar for trellis plain?' })
    expect((await stored('P', id)).messages.length).toBe(n + 2)
  })

  it.each([['its own card', false], ['its own card through task=P', true]] as const)('a choice\'s label filed by an outside task on %s answers nothing and goes as that task\'s', async (_how, viaP) => {
    const id = await decision(viaP ? 'labelp' : 'label')
    const label = viaP ? 'Larchlabelp' : 'Larchlabel'
    for (const text of [label, `${label.toLowerCase()}.`, '1', 'Acknowledged']) {
      const g = await op('L', 'thread_file', { thread: id, text, ...(viaP ? { task: T.P } : {}) })
      expect(g.status, g.text.slice(0, 400)).toBe('ok')
      const t = await stored('P', id), m = t.messages.at(-1)
      expect([t.state, t.askId !== undefined, (t.replies ?? []).some((r: Any) => r.acted), m.text, m.beside, m.by], text).toEqual(['needs', true, false, text, true, `task:${T.L}`])
    }
    const page = json(await rest(null, 'GET', v1('P', id)))
    expect(page.thread?.state, 'his page still asks him').toBe('needs')
  })

  it('a thread moved onto the private task by an outside task is refused, nothing moved', async () => {
    const mine = await open('L', { title: `Fence rail ${tag}`, reply: 'The rail is cut.', tldr: 'Rail cut', description: 'Cut the rail.', state: 'answered' })
    await held('thread_move to P', () => op('L', 'thread_move', { id: mine, to: T.P }))
    await held('thread_move to P by its title', () => op('L', 'thread_move', { id: mine, to: `Rose bed ${tag}` }))
    expect((await stored('L', mine))?.movedTo, 'it stays on L').toBeUndefined()
  })

  // The sweep's moment is recorded once in this Walnut: only the first store's cards are older than it.
  it.runIf(!db)('a sweep of the older cards by an outside task passes over the private ones, by a count alone', async () => {
    const id = await open('P', { title: `Frost cloth ${tag}`, tldr: 'Cloth short', description: 'Cover the herbs.', reply: 'The herbs froze twice under it.', state: 'answered' })
    expect((await rest(null, 'POST', '/api/v1/org/threads-sweep/start', {})).status).toBe(200)
    for (const scope of [{ scope: 'all' }, { scope: 'node', node: T.P }]) {
      const before = await snapP()
      const g = await rest('L', 'POST', '/api/v1/org/threads-sweep/ack-older', scope)
      expect(g.status, g.text.slice(0, 300)).toBe(200)
      expect.soft(await snapP(), JSON.stringify(scope)).toEqual(before)
      expect.soft([json(g).kept_out, json(g).threads?.includes(id), g.text.includes('Frost cloth')], JSON.stringify(scope)).toEqual([expect.stringMatching(/^\d+ cards? kept private/), false, false])
    }
    // His own sweep reads it: it was an older card the outside task passed over.
    const his = await rest(null, 'POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node: T.P })
    expect(json(his).threads, his.text.slice(0, 300)).toContain(id)
  })

  it('the private task, its subagent, its session on another host, the task it was handed to and his page write it whole', async () => {
    const id = await decision('whole')
    expect((await op('P', 'thread_update', { id, tldr: 'P looked' })).status).toBe('ok')
    expect((await op('H', 'thread_update', { id, tldr: 'H looked' })).status).toBe('ok')
    // A subagent's own session acts for the session that ran it (its record names no task).
    const sub = `${db ? 'b' : 'a'}5000000-aaaa-4bbb-8ccc-00000000aaaa`
    await createSessionRecord(sub, '', '', WALNUT_HOME); setCallerAlias(sub, SIDS.P!)
    expect((await rest(sub, 'PATCH', v1('P', id), { latest: 'Its subagent looked' })).status).toBe(200)
    // P's session on another host: its record on the primary names P.
    await updateSessionRecord(SIDS.P!, { host: 'box-1' } as never)
    expect((await rest('P', 'PATCH', v1('P', id), { latest: 'P on box-1 looked' })).status).toBe(200)
    await updateSessionRecord(SIDS.P!, { host: undefined } as never)
    expect((await rest(null, 'PATCH', v1('P', id), { latest: 'He looked' })).status).toBe(200)
    expect((await stored('P', id)).latest).toBe('He looked')
    // A session Walnut cannot place is kept from it.
    await held('an unknown session', () => rest('c7000000-aaaa-4bbb-8ccc-00000000cccc', 'PATCH', v1('P', id), { latest: 'Who is this' }))
  })

  it('what Walnut does by itself around the outside task\'s calls leaves P\'s threads and decision whole', async () => {
    const id = await decision('derived')
    const was = await stored('P', id)
    await op('L', 'task_send', { to: T.P, text: 'The fence is up.', expect_reply: false })
    await op('L', 'task_report_set', { id: T.L, report: { state: 'working', next: 'Setting posts.' } })
    await settle()
    await op('L', 'task_complete', { id: T.L, note: 'The fence is done.' })
    await settle()
    const now = await stored('P', id)
    expect(now).toMatchObject({ state: 'needs', ask: was.ask, askId: was.askId, options: was.options, tasks: [T.H] })
    expect(now.messages.map((m: Any) => m.id)).toEqual(expect.arrayContaining(was.messages.map((m: Any) => m.id)))
  })
})

/** The thread ops and doors this file walks (the first test fails when one is added that is not here). */
const WALKED_OPS = new Set(['thread_update', 'thread_create', 'thread_split', 'thread_file', 'thread_move', 'thread_parent', 'thread_compact'])
const WALKED_DOORS = new Set([
  'PATCH /tasks/:id/threads/:thread', 'POST /tasks/:id/threads/open', 'POST /tasks/:id/threads/:thread/split', 'reply card lines',
  'POST /tasks/:id/threads', 'POST /tasks/:id/threads/:thread/move', 'POST /tasks/:id/threads/:thread/undo', 'POST /org/threads-compact/run',
  'POST /org/threads-compact/undo', 'POST /tasks/:id/thread-parents',
  // His own doors and doors that write nothing of the thread: his follow-up, his read marks, a count, a rename of a parent named by its own node, an inbox update filed by its own task.
  'PUT /tasks/:id/threads/:thread/follow-ups/:messageId', 'POST /tasks/:id/threads/:thread/shown', 'POST /tasks/:id/threads/:thread/request-count',
  'PATCH /tasks/:id/thread-parents/:parent', 'inbox update filed as a thread',
])
