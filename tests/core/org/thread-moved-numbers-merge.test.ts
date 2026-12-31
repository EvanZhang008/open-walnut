/**
 * A card that comes to a task where an old record of it still stands (it was there before and moved on) keeps the numbers of
 * its messages as the numbers of the task they came from (thread-requests-write.ts): only a message that already stands on a
 * live card there is no arrival. Before, the old record's copy counted as "already here", the number stayed bare, and it
 * read as one of this task's own: merged with a card of this task, two Requests of the same number were one, and an open
 * question of the card that came was hidden behind the other card's answered one. Made-up garden data, both stores.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-moved-numbers-merge'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { moveThreadTo } from '../../../src/core/org/thread-follow.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { Task } from '../../../src/core/types.js'

const OPTIONS = [{ label: 'North' }, { label: 'South' }]
let n = 0, clock = Date.parse('2026-12-20T08:00:00.000Z')
const tick = () => vi.setSystemTime(clock += 30_000)
async function node(name: string): Promise<string> {
  const id = (await addTask({ title: `${name} ${++n}`, category: 'Garden', project: 'Plot' } as never)).task.id as string
  await updateTaskRaw(id, () => ({ threads_on: true, session_id: `s-${id}`, phase: 'IN_PROGRESS', status: 'in_progress' }) as never, { push: false })
  return id
}
const his = async (on: string, text: string, threadId?: string) => { tick(); return ((await store.fileThreadMessage(on, { text, via: threadId ? 'follow-up' : 'chat', at: new Date().toISOString(), sid: `s-${on}`, ...(threadId ? { threadId, key: `k-${++n}` } : {}) } as never)) as unknown as { thread: { id: string } }).thread.id }
const asks = async (on: string, id: string, ask: string) => { tick(); await store.patchThread(on, id, { state: 'needs', ask, reply: `${ask} Both are ready.`, options: OPTIONS, user_kind: 'user_own', user_kind_why: 'His own garden' } as never, `task:${on}` as never) }
const moved = async (from: string, id: string, to: string) => { tick(); await moveThreadTo({ from: (await getTask(from)) as Task, threadId: id, to, by: 'human' }) }
const live = async (on: string, id: string) => (await store.readThreads(on)).threads.find((t) => t.id === id && !t.movedTo && !t.closed) as OrgThread

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it.each([['came once', 1], ['came before and went back', 2]] as const)('a card that %s, merged with a card of the task it came to: its open question still waits', async (_how, visits) => {
    const home = await node('Beds'), there = await node('Hedge')
    // His first words on the task it comes to: Request 1 there.
    const m = await his(there, 'Which hedge is cut first?')
    const k = await his(home, 'Which bed gets the bulbs?')
    await asks(home, k, 'North or south bed for the bulbs?')
    // His other words on it, the question left open.
    await his(home, 'The tulips can wait a week.', k)
    for (let i = 1; i < visits; i++) { await moved(home, k, there); await moved(there, k, home) }
    await moved(home, k, there)
    // The card of the task it came to: its question, his pick, then the agent's answer.
    await asks(there, m, 'North or south hedge first?')
    const q = waitingOnCard(await live(there, m))[0]!
    tick(); await store.fileThreadMessage(there, { text: 'South', via: 'follow-up', threadId: m, at: new Date().toISOString(), sid: `s-${there}`, key: `pick-${++n}`, answers: { ask_id: q.id } } as never)
    tick(); await store.patchThread(there, m, { state: 'answered', reply: 'The south hedge is cut.' } as never, `task:${there}` as never)
    const before = waitingOnCard(await live(there, k)).map((w) => w.ask)
    expect(before).toEqual(['North or south bed for the bulbs?'])
    tick(); await store.mergeThread(there, m, k, 'human')
    const t = await live(there, k)
    expect(waitingOnCard(t).map((w) => w.ask), JSON.stringify(t.messages.map((x) => [x.id, (x as { req?: number }).req, (x as { reqNode?: string }).reqNode]))).toEqual(before)
    // His two matters are two Requests on the joined card.
    expect(drawnRequests(t as never).filter((r) => r.ids.length).length).toBeGreaterThanOrEqual(2)
  })

  it('a message a live card there holds too keeps the mark it has there, and is its own task\'s again at home', async () => {
    const home = await node('Beds'), there = await node('Hedge')
    const at = (min: number) => new Date(clock + min * 60_000).toISOString()
    const msg = (id: string, req: number, more: object = {}) => ({ id, at: at(req), text: `Bed ${req} is dug.`, via: 'chat', req, ...more })
    const t = { id: 'th-0f0000000001', title: 'The beds', state: 'working', createdAt: at(0), updatedAt: at(3), messages: [msg('tm-0f0000000001', 1), msg('tm-0f0000000002', 2)] }
    const k = { id: 'th-0f0000000002', title: 'The second bed', state: 'working', createdAt: at(2), updatedAt: at(3), messages: [msg('tm-0f0000000002', 2, { reqNode: home })] }
    await writeThreadsFor(home, (cur) => ({ file: { ...cur, threads: [...cur.threads, t] as never }, out: null }))
    await writeThreadsFor(there, (cur) => ({ file: { ...cur, threads: [...cur.threads, k] as never }, out: null }))
    const marks = async (on: string) => (await live(on, t.id)).messages.map((m) => [m.id, (m as { req?: number }).req, (m as { reqNode?: string }).reqNode ?? null])
    await moved(home, t.id, there)
    expect(await marks(there)).toEqual([['tm-0f0000000001', 1, home], ['tm-0f0000000002', 2, home]])
    await moved(there, t.id, home)
    expect(await marks(home)).toEqual([['tm-0f0000000001', 1, null], ['tm-0f0000000002', 2, null]])
  })
})
