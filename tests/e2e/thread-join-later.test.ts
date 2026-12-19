/**
 * A join that waited on his decision is made once he decides (experiment threads_join_later,
 * src/core/org/thread-join-due.ts; 2026-12-01: in real use a session's join onto a decision card was
 * refused, the decision ended six minutes later, and two cards on one matter stood for six hours).
 * On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 *
 *   - a card of the node's waits on his decision; he types a remark on its matter, chat until a thread
 *     takes it (thread-chat-first.ts);
 *   - the node's thread_update merge_into of it is refused, in words that say Walnut makes the join
 *     itself once the decision is made (a card line's merge= merges nothing: merges are calls); the
 *     reply gives the remark its own line, and the decision stays as he sees it;
 *   - his answer from the card: in that same write the two are ONE thread holding his remark and his
 *     answer, and the remark's thread id reads as the kept thread.
 *
 * What's real: server, routes, task and threads stores, the send path, the PATCH route, the turn end,
 * the card lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-join-later', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { threadIdNow, type OrgThread } from '../../src/core/org/threads-model.js'
import { joinLaterNow, oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { joinLaterWords } from '../../src/core/org/thread-join-later.js'
import { cliTakes, flow, setTag, say, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000e2b7'
const ASK = 'Buy a proving basket or borrow one?'
const REMARK = 'The dough for the Saturday loaf rises well in a lined bowl'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
const openIds = async () => (await threads()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_join_later: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(joinLaterNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)
afterAll(stopFlow)

describe('a join refused because its card waited on his decision', () => {
  it('is kept, then made by his answer: one thread holds his remark, and its id reads as the kept thread', async () => {
    const at = new Date().toISOString()
    const decision: OrgThread = {
      id: 'th-d0c15100b2c3', title: 'Proving basket: buy or borrow?', titled: true, state: 'needs', ask: ASK,
      reply: 'Borrow the neighbour\'s basket for now? I recommend it: we bake twice a month.', options: [{ id: 'o1', label: 'Borrow', recommended: true }, { id: 'o2', label: 'Buy' }],
      messages: [], createdAt: at, updatedAt: at, by: `task:${flow.taskId}`, needsAt: at,
      opener: { text: 'Buy a proving basket or borrow one for the Saturday loaf?', at, from: 'task', by: `task:${flow.taskId}` },
    } as OrgThread
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, decision] }, out: undefined }))

    await say(REMARK)
    const rows = await cliTakes()
    // A chat-only note names no thread (thread-capture.ts): the store says which one holds his remark.
    const remark = (await threads()).find((t) => t.messages.some((m) => m.text === REMARK))!.id
    expect(remark).not.toBe(decision.id)

    // The node's join is refused in words that promise it, and kept.
    const res0 = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${remark}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ merge_into: decision.id }) })
    expect(res0.status).toBeGreaterThanOrEqual(400)
    expect(await res0.text()).toContain(joinLaterWords(remark, decision.id))
    expect((await thread(remark)).joinAfter).toMatchObject({ into: decision.id, by: `task:${flow.taskId}` })

    // The turn ends with the remark's own line: the threads apart, the decision as he sees it.
    await turnEnds(rows, `Good: a lined bowl works as well as a basket.\n\n<walnut-card thread="${remark}" state="answered" title="Lined bowl for the dough"/>`)
    await vi.waitFor(async () => expect((await thread(remark)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
    expect(await openIds()).toEqual(expect.arrayContaining([remark, decision.id]))
    expect(await thread(decision.id)).toMatchObject({ state: 'needs', messages: [] })
    expect((await thread(decision.id)).options).toHaveLength(2)
    expect((await thread(remark)).joinAfter?.into).toBe(decision.id)

    // His answer from the card ends the decision; the join is made in that same write.
    await say(`Answer to "${ASK}": Borrow`, decision.id)
    await vi.waitFor(async () => expect(await openIds()).toEqual([decision.id]), { timeout: 20_000, interval: 200 })
    const kept = await thread(decision.id)
    expect(kept.messages.map((m) => m.text)).toEqual([REMARK, `Answer to "${ASK}": Borrow`])
    expect(kept.state).not.toBe('needs')
    expect(kept.joinAfter).toBeUndefined()
    expect(threadIdNow(await readThreads(flow.taskId), remark)).toBe(decision.id)
    // The remark's id answers as the kept thread, saying where it went.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${remark}`)
    expect(res.status).toBe(200)
    const body = await res.json() as { thread: OrgThread; merged_from?: { id: string; into: { id: string } } }
    expect(body.thread.id).toBe(decision.id)
    expect(body.thread.messages.map((m) => m.text)).toContain(REMARK)
    expect(body.merged_from).toMatchObject({ id: remark, into: { id: decision.id } })
  }, 90_000)
})
