/**
 * A task that asks him several questions at once hides none of them: every one is his to answer however many there are, the task
 * above, the Brief and the line to its lead say how many wait, the older one has its choices and its id when its turn comes, a task
 * that left its question to this one goes on waiting there, a lead answers one by its id whatever shows first, and a line he sets
 * on the task himself ends them all.
 *
 * What's real: server, task store, threads store, routes, the status derive. Mocked: constants and the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-several-questions-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsOn } from '../../src/core/org/ask-threads.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { addedAskLine } from '../../src/core/sessions/brief-structure.js'
import { prepareAskAnswer } from '../../src/core/sessions/ask-answer.js'
import { seenOf } from '../../src/core/sessions/status-push.js'
import type { UserStatus } from '../../src/core/user-status.js'

const SOON = { timeout: 15_000, interval: 100 }
interface Node { id: string; sid: string }
interface Question { ask: string; picks: [string, string] }
const PAINT: Question = { ask: 'Which paint for the fence?', picks: ['Linseed oil', 'Green paint'] }
const SHED: Question = { ask: 'Where shall the shed stand?', picks: ['By the hedge', 'By the gate'] }

let port = 0
let n = 0
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: { status: number; text: string }): void => expect(r.status, r.text.slice(0, 600)).toBeLessThan(300)

async function node(over: { under?: Node; cards?: boolean } = {}): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })
  went(made)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: !!over.cards, ...(over.under ? { parent_task_id: over.under.id } : {}) } as never, { source: 'test' })
  return { id, sid }
}
/** `w` puts `q` to him, and the id it goes by. */
async function asks(w: Node, q: Question, more: object = {}): Promise<string> {
  went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: q.ask, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: 'a choice only the user makes', ...more }, w.sid))
  return (await getTask(w.id)).status_report!.ask_id!
}
const answers = async (lead: Node, w: Node, askId: string, text: string): Promise<void> =>
  went(await call('POST', '/api/v1/messages', { to: w.id, text, title: 'Decided', expect_reply: false, answers_ask: true, ask_id: askId }, lead.sid))
const statusOf = async (w: Node): Promise<UserStatus> => (await getTask(w.id)).user_status!
const asked = (s: UserStatus): string[] => (s.state === 'needs' ? s.actions ?? [] : []).filter((i) => i.kind === 'ask').map((i) => i.summary)
/** What each reads, once it stays so. */
async function reads(nodes: Node[], check: () => Promise<void>): Promise<void> {
  const once = async (): Promise<void> => { for (const w of nodes) await syncUserStatuses(new Set([w.id])); await settleUserStatusSync(); await check() }
  await vi.waitFor(once, SOON)
  for (let i = 0; i < 2; i++) await once()
}
/** Every open question in its status, on a board where a task keeps no cards. */
async function setCards(on: boolean): Promise<void> {
  went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, ask_threads: on } }))
  await vi.waitFor(async () => expect(await askThreadsOn()).toBe(on), { timeout: 10_000 })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  await setCards(false)
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('several questions of one task', () => {
  it('however many it asks, he is asked every one', async () => {
    const w = await node(), beds = Array.from({ length: 20 }, (_, i): Question => ({ ask: `What grows in bed ${i + 1}?`, picks: ['Kale', 'Beet'] }))
    for (const q of beds) await asks(w, q)
    await reads([w], async () => {
      const s = await statusOf(w)
      expect(asked(s).sort()).toEqual(beds.map((q) => q.ask).sort())
      expect(s.more).toBe(19)
    })
  }, 120_000)

  it('the task above, the Brief and the line to its lead say how many wait; the older one keeps its choices and its id when its turn comes', async () => {
    const lead = await node(), w = await node({ under: lead })
    const paint = await asks(w, PAINT)
    await reads([w, lead], async () => {
      expect(await statusOf(w)).not.toHaveProperty('more')
      expect((await statusOf(lead)).asks).toMatchObject([{ ask: PAINT.ask, decision: { id: paint } }])
      expect((await statusOf(lead)).asks![0]).not.toHaveProperty('also')
    })
    const key = (await statusOf(w)).decision!.key, shed = await asks(w, SHED)
    await reads([w, lead], async () => {
      const t = await getTask(w.id)
      expect(t.user_status).toMatchObject({ ask: SHED.ask, more: 1 })
      expect((await statusOf(lead)).asks).toMatchObject([{ ask: SHED.ask, decision: { id: shed }, also: ['and 1 more'] }])
      expect(addedAskLine(t as never, false, [t] as never)).toMatch(/: Decide: Where shall the shed stand\? \u00b7 1 more$/)
      expect(seenOf(t).words).toBe(`${SHED.ask} \u00b7 1 more`)
    })
    await answers(lead, w, shed, 'By the hedge.')
    await reads([w, lead], async () => {
      const s = await statusOf(w)
      expect(s).toMatchObject({ state: 'needs', ask: PAINT.ask, decision: { id: paint, key } })
      expect(s).not.toHaveProperty('more')
      expect((await statusOf(lead)).asks).toMatchObject([{ ask: PAINT.ask, decision: { id: paint }, form: { options: PAINT.picks.map((label) => ({ label })) } }])
    })
  }, 90_000)

  it('a task that left its question to this one waits there still when a newer one is asked beside it', async () => {
    const lead = await node(), w = await node({ under: lead })
    const paint = await asks(w, PAINT)
    await reads([w], async () => expect(asked(await statusOf(w))).toEqual([PAINT.ask]))
    await asks(lead, { ...PAINT, ask: 'What goes on the fence?' }, { same_as: w.id })
    const waits = async (): Promise<void> => {
      const s = await statusOf(lead)
      expect(s).toMatchObject({ state: 'waiting', sameAsk: { id: w.id, ask: PAINT.ask, decision: paint } })
      expect(asked(s)).toEqual([])
    }
    await reads([w, lead], waits)
    await asks(w, SHED)
    await reads([w, lead], async () => { expect(asked(await statusOf(w)).sort()).toEqual([SHED.ask, PAINT.ask].sort()); await waits() })
    // Answered there, it is answered for both: the lead's own is not put to him again.
    await answers(lead, w, paint, 'Linseed oil.')
    await reads([w, lead], async () => { expect(asked(await statusOf(w))).toEqual([SHED.ask]); expect((await statusOf(lead)).state).not.toBe('needs') })
  }, 90_000)

  it('a lead answers the question it names by its id while a prompt or a letter shows first; one shown on another task is answered there', async () => {
    const lead = await node(), w = await node({ under: lead }), paint = await asks(w, PAINT)
    await reads([w], async () => expect((await statusOf(w)).decision?.id).toBe(paint))
    for (const source of ['prompt', 'letter'] as const) {
      await updateTaskRaw(w.id, (cur) => ({ user_status: { ...cur.user_status, state: 'needs', source, ask: 'May it run the saw?', decision: undefined } }) as never, { source: 'test' })
      const p = await prepareAskAnswer(lead.id, w.id, 'Linseed oil.', undefined, lead.sid, { askId: paint })
      expect(p.where, source).toBe('report')
      expect(p.line, source).toContain(PAINT.ask)
      expect(p.settle, source).toBeUndefined()
    }
    await updateTaskRaw(w.id, (cur) => ({ user_status: { state: 'waiting', kind: 'task', at: cur.user_status!.at, sameAsk: { id: lead.id, title: 'Garden', ask: PAINT.ask, key: '', stamp: 'x', at: new Date().toISOString() } } }) as never, { source: 'test' })
    await expect(prepareAskAnswer(lead.id, w.id, 'Linseed oil.', undefined, lead.sid, { askId: paint })).rejects.toMatchObject({ code: 'no_open_ask' })
  }, 60_000)

  it('where the task stands, set by him, ends every question its report asks him itself', async () => {
    const w = await node()
    await asks(w, PAINT)
    await asks(w, SHED)
    await reads([w], async () => expect(asked(await statusOf(w)).sort()).toEqual([SHED.ask, PAINT.ask].sort()))
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'I build it myself.' }))
    await reads([w], async () => { const s = await statusOf(w); expect(asked(s)).toEqual([]); expect(s.state).not.toBe('needs') })
  }, 60_000)

  it('one that waits on a card of its own counts too', async () => {
    await setCards(true)
    try {
      const lead = await node(), w = await node({ under: lead, cards: true })
      await asks(w, PAINT)
      await reads([w], async () => expect(await statusOf(w)).not.toHaveProperty('more'))
      await asks(w, SHED)
      await reads([w, lead], async () => {
        expect(await statusOf(w)).toMatchObject({ state: 'needs', ask: SHED.ask, more: 1 })
        expect((await statusOf(lead)).asks).toMatchObject([{ ask: SHED.ask, also: ['and 1 more'] }])
      })
    } finally { await setCards(false) }
  }, 60_000)
})
