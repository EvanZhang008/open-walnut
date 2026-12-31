/**
 * An agent's words end his decision only when the agent says they are his answer (thread_file `answers`) and Walnut finds
 * them in a message he wrote after it was asked (core/org/answer-said.ts); then that message of his answers it, as his.
 * Without `answers`, or with words he never wrote, they stand beside the decision as the agent's, the decision still waits,
 * and the answer says which field ends it. On a card kept from the agent's task its words are added and answer nothing,
 * whatever they are. His own typing, from his page into a session on another host too, answers as before. Each on its own
 * card and its own route (the task's own Threads, and a card of a task below), on both stores; made-up garden data only.
 *
 * Real: server, task store, threads store, routes, ops. Mocked: constants (temp home), the CLI, the send into a session.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-agent-words-answer'))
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
  const SIDS: Record<string, string> = {}
  const T: Record<string, string> = {}
  let k = 0

  async function rest(who: string | null, method: string, p: string, body?: unknown): Promise<Got> {
    const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-walnut-caller-sid': SIDS[who]! } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: res.status, text: await res.text() }
  }
  async function op(who: string, name: string, args: Record<string, unknown>): Promise<Got> {
    const r = await executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SIDS[who]!, forAgent: 'mcp' }) as Any
    return { status: r.ok ? 'ok' : 'refused', text: JSON.stringify(r) }
  }
  const v1 = (task: string, th?: string) => `/api/v1/tasks/${T[task]}/threads${th ? `/${th}` : ''}`
  async function task(key: string, title: string, over: Record<string, unknown> = {}, by?: string): Promise<void> {
    SIDS[key] = `${db ? 'd' : 'c'}${++k}000000-aaaa-4bbb-8ccc-00000000cafe`
    if (by) {
      const g = await op(by, 'task_create', { title, project: PROJECT, record_only: true, ...over })
      expect(g.status, g.text).toBe('ok')
      T[key] = json(g).result.id
    } else {
      const g = await rest(null, 'POST', '/api/v1/tasks', { title, project: PROJECT, ...over })
      expect(g.status, g.text).toBe(201)
      T[key] = json(g).task.id
    }
    await createSessionRecord(SIDS[key]!, T[key]!, PROJECT, WALNUT_HOME)
    await updateSessionRecord(SIDS[key]!, { process_status: 'idle' } as never)
    await updateTaskRaw(T[key]!, { threads_on: true, phase: 'IN_PROGRESS', session_id: SIDS[key] } as never, { source: 'test' })
    ;(sessionRunner as Any).sessions.set(SIDS[key], { sessionId: SIDS[key], askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  }
  async function open(who: string, args: Record<string, unknown>): Promise<string> {
    const g = await op(who, 'thread_create', { from: 'node', request: { title: String(args.title), about: 'Asked in the garden.' }, ...args })
    const id = json(g).result?.thread?.id
    expect(id, g.text.slice(0, 600)).toBeTruthy()
    return id
  }
  /** A decision of `who` that waits on him: larch or cedar for trellis `n`. */
  async function decision(who: string, n: string): Promise<string> {
    const id = await open(who, { title: `Trellis ${tag} ${n}`, tldr: `Pick ${n}`, description: `A trellis, ${n}.`, reply: `Trellis ${n} fell twice.`, state: 'answered' })
    const g = await op(who, 'thread_update', { id, needs: 'you', ask: `Larch or cedar for trellis ${n}?`, reply: `Trellis ${n} fell twice. Both hold.`, user_kind: 'user_own', user_kind_why: 'the trellis is his to pick', options: [{ label: `Larch${n}`, recommended: true }, { label: `Cedar${n}` }] })
    expect(g.status, g.text.slice(0, 600)).toBe('ok')
    return id
  }
  const stored = async (node: string, id: string) => (await readThreads(T[node]!)).threads.find((t) => t.id === id) as Any
  /** He writes `text` on another card of `node` (a task below L), from his own page of L: words of his an agent may quote. */
  async function heWrites(node: string, text: string): Promise<void> {
    const other = await open(node, { title: `Notes ${tag} ${++k}`, tldr: 'Notes', description: 'His notes.', reply: 'Noted.', state: 'answered' })
    const g = await rest(null, 'POST', v1('L'), { thread: other, text, owner: T[node] })
    expect([200, 201], g.text.slice(0, 300)).toContain(g.status)
  }
  const waits = async (node: string, id: string, n: string) => expect(await stored(node, id), 'his decision still waits').toMatchObject({ state: 'needs', ask: `Larch or cedar for trellis ${n}?` })

  beforeAll(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: db } } as never)
    await task('L', `Mend the fence ${tag}`)
    await task('Q', `Rake the path ${tag}`, {}, 'L')
    await task('P', `Rose bed ${tag}`, { local: true }, 'L')
    await settleSyncGates(); await settleBackgroundPushes()
    expect((await getTask(T.P!) as Any).sync_hold, 'P is kept local').toBeTruthy()
  }, 240_000)

  // Who files, on whose card: the task on its own Threads, and its lead on the card of the task below.
  const ROUTES = [['the task on its own card', 'Q', 'Q'], ['its lead on the card below', 'L', 'Q']] as const

  it.each(ROUTES)('%s: the label with no answers stands beside, as the agent\'s, and says which field ends it', async (_how, who, node) => {
    const n = `${who}plain`
    const id = await decision(node, n)
    const g = await op(who, 'thread_file', { thread: id, text: `Larch${n}` })
    expect(g.status, g.text.slice(0, 400)).toBe('ok')
    expect(g.text).toContain('answers: true')
    await waits(node, id, n)
    const m = (await stored(node, id)).messages.at(-1)
    expect([m.text, m.beside]).toEqual([`Larch${n}`, true])
    expect(m.by ?? m.delivery?.by).toBe(`task:${T[who]}`)
  })

  it.each(ROUTES)('%s: answers with words he never wrote stands beside, and the decision waits', async (_how, who, node) => {
    const n = `${who}never`
    const id = await decision(node, n)
    const g = await op(who, 'thread_file', { thread: id, text: `Larch${n} is the one he wants`, answers: true })
    expect(g.status, g.text.slice(0, 400)).toBe('ok')
    expect(g.text).toMatch(/Filed beside the decision, which still asks him/)
    await waits(node, id, n)
  })

  it.each(ROUTES)('%s: answers with words he wrote after it was asked ends it, by his own message', async (_how, who, node) => {
    const n = `${who}his`
    const id = await decision(node, n)
    const words = `For trellis ${n}: Larch${n} is the one, it lasts`
    await heWrites(node, words)
    const g = await op(who, 'thread_file', { thread: id, text: words, answers: true })
    expect(g.status, g.text.slice(0, 400)).toBe('ok')
    const t = await stored(node, id)
    expect(t.state, `his answer ended it: ${g.text.slice(0, 400)}`).not.toBe('needs')
    const his = t.messages.find((m: Any) => m.text === words)
    expect([!!his, his?.beside, his?.delivery?.by], 'his own message, as his').toEqual([true, undefined, undefined])
  })

  it('on a card kept from the agent\'s task, its words answer nothing, his own words quoted too', async () => {
    const n = 'kept'
    const id = await decision('P', n)
    const words = `For trellis ${n}: Larch${n} is the one, it lasts`
    await heWrites('P', words)
    for (const args of [{ text: `Larch${n}` }, { text: words, answers: true }]) {
      const g = await op('L', 'thread_file', { thread: id, ...args })
      expect(g.status, g.text.slice(0, 400)).toBe('ok')
      expect(g.text).toMatch(/kept private by its task/)
      expect(g.text).not.toContain('Larch or cedar')
      await waits('P', id, n)
    }
  })

  it('his own press from his page, into a session on another host, ends it as before', async () => {
    const n = 'far'
    const id = await decision('Q', n)
    await updateSessionRecord(SIDS.Q!, { host: 'box-1' } as never)
    const t = await stored('Q', id)
    const g = await rest(null, 'POST', `/api/v1/sessions/${SIDS.Q}/messages`, { text: `Larch${n}`, messageId: `qm-u-${db ? 'd' : 'c'}1111111-2222-4333-8444-555555555555`, threadId: id, threadAsk: t.askId, threadPick: `Larch${n}` })
    expect([200, 201, 202], g.text.slice(0, 300)).toContain(g.status)
    await vi.waitFor(async () => expect((await stored('Q', id)).state).not.toBe('needs'), { timeout: 10_000, interval: 200 })
    await updateSessionRecord(SIDS.Q!, { host: undefined } as never)
  })
})
