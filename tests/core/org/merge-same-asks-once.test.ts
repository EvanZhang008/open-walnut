/**
 * A merge said to be one decision (decision "same") of a card asking him its own question and the card holding the task's own
 * question (its report's place): ONE question waits on the card that stays, in every order (which card is older, which goes under,
 * through beforeMerge as the route picks it, the state of the report's card, a card of his request or the one Walnut opened, the
 * question filed as a message or on the card alone), and his answer to it leaves nothing waiting. The question held in the task's
 * place keeps its words on its message, as asked before (undecided-write.ts askSameOnce). Both stores. Made-up garden cards.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-same-asks-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { beforeMerge } from '../../../src/core/org/thread-merge-left.js'
import { undoThreadChange, undoableOf } from '../../../src/core/org/thread-change-undo.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'

const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
let n = 0
async function node(): Promise<string> {
  const id = (await addTask({ title: `Bed ${++n}`, project: 'Plot' } as never)).task.id
  await updateTaskRaw(id, () => ({ threads_on: true, session_id: `s-${id}`, phase: 'IN_PROGRESS', status: 'in_progress' }) as never, { push: false } as never)
  return id
}
const live = async (on: string): Promise<OrgThread[]> => (await store.readThreads(on)).threads.filter((t) => !t.closed && !t.movedTo && !t.mergedInto)
const replies = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies))
const pick = (on: string, thread: string, askId: string, text: string) => store.fileThreadMessage(on, { text, via: 'follow-up', threadId: thread, at: new Date().toISOString(), sid: `s-${on}`, key: `k-${++n}`, answers: { ask_id: askId } } as never)

const CAGE = 'Where does the cage go?', NET = 'Which net goes over the chard?', BENCH = 'Does the bench go under the pear?'
const ORDERS = (['his request', 'walnut card'] as const).flatMap((kind) => (['report', 'question'] as const).flatMap((older) =>
  (['question goes under', 'report goes under'] as const).flatMap((dir) => (['working', 'pending', 'answered'] as const).flatMap((st) =>
    (['with its message', 'on the card alone'] as const).map((filed) => ({ kind, older, dir, st, filed }))))))

type Order = (typeof ORDERS)[number]
/** The two cards on a new node of his: the task's report asks NET on its card `r`, and `q` asks him CAGE. `answered`: he answered NET there first; `bench`: a third question waited on `q` before that. */
async function twoCards({ kind, older, st, filed }: Order, answered = false, bench = false): Promise<{ a: string; q: string; r: string }> {
  const a = await node(), k = String(++n).padStart(10, '0'), R = `ask-rep${k.slice(-4)}`
  const options = [{ label: 'The fine net' }, { label: 'No net' }]
  await updateTaskRaw(a, { status_report: { ask: NET, ask_id: R, ask_options: options, now: 'Waits on the net', state: 'needs', at: ago(20) } } as never, { source: 'test' } as never)
  const q = `th-0b${k}`, r = `th-0a${k}`, [qa, ra] = older === 'question' ? [90, 60] : [60, 90]
  const Q = {
    id: q, title: 'The fruit cage', titled: true, state: 'working', createdAt: ago(qa), updatedAt: ago(qa), by: 'human',
    messages: [{ id: `tm-0c${k}`, at: ago(qa), text: 'Where should the cage go?', via: 'chat' }],
    ...(filed === 'on the card alone' ? { state: 'needs', ask: CAGE, reply: 'North is sheltered.', replyAt: ago(10), needsAt: ago(10), askId: `ask-q${k.slice(-5)}`, userKind: 'user_own', options: [{ label: 'North' }, { label: 'Shed' }] } : {}),
  }
  const RC = {
    id: r, title: NET, titled: true, state: st, createdAt: ago(ra), updatedAt: ago(20), by: `task:${a}`,
    ...(kind === 'walnut card'
      ? { opener: { text: 'The fine net keeps the birds off.', at: ago(ra), from: 'task', by: `task:${a}` }, messages: [], askThread: { id: R, at: ago(20) } }
      : { messages: [{ id: `tm-0d${k}`, at: ago(ra), text: 'Net the chard please', via: 'chat' }] }),
    reportAsk: { id: R, ask: NET, at: ago(20), options: options.map((o) => o.label) },
  }
  await store.writeThreadsFor(a, (x) => ({ file: { ...x, threads: (answered && !bench ? [RC] : [Q, RC]) as unknown as OrgThread[] }, out: undefined }))
  if (bench) {
    await store.patchThread(a, q, { state: 'needs', ask: BENCH, reply: 'It is dry there.', options: [{ label: 'Yes' }, { label: 'No' }], user_kind: 'user_own', user_kind_why: 'His own garden' } as never, `task:${a}` as never)
    await pick(a, r, R, 'The fine net')
  } else if (answered) {
    // He answered the task's question on its card; only then does the task ask the cage question, on a card of its own.
    await pick(a, r, R, 'The fine net')
    await store.writeThreadsFor(a, (x) => ({ file: { ...x, threads: [...x.threads, { ...Q, createdAt: ago(5), updatedAt: ago(5), messages: Q.messages.map((m) => ({ ...m, at: ago(5) })) } as unknown as OrgThread] }, out: undefined }))
  }
  if (filed === 'with its message' || answered) await store.patchThread(a, q, { state: 'needs', ask: CAGE, reply: 'North is sheltered.', options: [{ label: 'North' }, { label: 'Shed' }], user_kind: 'user_own', user_kind_why: 'His own garden' } as never, `task:${a}` as never)
  return { a, q, r }
}
/** The merge, decision "same", the way beforeMerge turns it as the route does: the card that stays. */
async function merged(a: string, dir: Order['dir'], q: string, r: string): Promise<OrgThread> {
  const [goes, stays] = dir === 'report goes under' ? [r, q] : [q, r]
  const way = await beforeMerge({ writer: a, id: goes, into: stays, by: `task:${a}`, left: 'none', opts: { sameDecision: true } } as never) as { from: OrgThread; into: string; refusal?: Error }
  expect(way.refusal?.message).toBeUndefined()
  await store.mergeThread(a, way.from.id, way.into, `task:${a}` as never, { sameDecision: true })
  return (await live(a)).find((t) => t.id === way.into)!
}
const cageWaits = (t: OrgThread | undefined): boolean => !!t && waitingOnCard(t).some((w) => w.ask === CAGE)

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs()
  })

  it.each(ORDERS)('$kind, older $older, $dir, the report\'s card $st, the question $filed: one question waits, and his answer ends it', async (order) => {
    const { a, q, r } = await twoCards(order)
    const kept = await merged(a, order.dir, q, r)
    const waits = waitingOnCard(kept)
    expect(waits.map((w) => w.kind), JSON.stringify(waits)).toHaveLength(1)
    // The cage question the task's question took the place of keeps its words on the card, as asked before.
    if (order.filed === 'with its message') expect(replies(kept).some((x) => x.ask === CAGE && x.options?.join() === 'North,Shed')).toBe(true)
    await pick(a, kept.id, waits[0]!.id!, waits[0]!.labels[0]!)
    expect(waitingOnCard((await live(a)).find((t) => t.id === kept.id)!)).toEqual([])
  })

  // Taken back, the two are two again: the question the merge ended waits on its card, and the task going on with it keeps it so.
  it.each(ORDERS.filter((o) => o.st === 'working'))('$kind, older $older, $dir, the question $filed: taken back, the cage question waits again, also once the task goes on', async (order) => {
    const { a, q, r } = await twoCards(order)
    const kept = await merged(a, order.dir, q, r)
    const stored = (await store.readThreads(a)).threads
    const change = (await undoableOf(stored, stored, Date.now())).get(kept.id)?.find((c) => c.kind === 'merge')
    expect(change, 'the merge can be taken back').toBeDefined()
    await undoThreadChange(a, kept.id, { kind: 'merge', at: change!.at, ...(change!.thread ? { thread: change!.thread } : {}) } as never, 'human' as never)
    expect(cageWaits((await live(a)).find((t) => t.id === q)), 'after the Undo').toBe(true)
    // The task goes on with the cage card (thread_update state wip): a question he has not decided stays through it.
    await store.patchThread(a, q, { state: 'working' } as never, `task:${a}` as never)
    expect(cageWaits((await live(a)).find((t) => t.id === q)), 'after the task went on').toBe(true)
  })

  // A question asked after his answer to the other is not ended by that older answer, merged as one or not: he is asked it.
  it.each((['question goes under', 'report goes under'] as const).flatMap((dir) => (['his request', 'walnut card'] as const).map((kind) => ({ dir, kind }))))('he answered the task\'s question, then the task asked the cage question: merged as one ($kind, $dir), the cage question still waits', async ({ dir, kind }) => {
    const order = { kind, older: 'report', dir, st: 'working', filed: 'with its message' } as Order
    const { a, q, r } = await twoCards(order, true)
    expect(cageWaits((await live(a)).find((t) => t.id === q)), 'before the merge').toBe(true)
    const kept = await merged(a, dir, q, r)
    expect(cageWaits(kept), JSON.stringify(waitingOnCard(kept))).toBe(true)
  })

  // Another question that waits there is not the task's question: it takes the place of nothing.
  it.each(ORDERS.filter((o) => o.filed === 'with its message'))('$kind, older $older, $dir, the report\'s card $st: he answered the task\'s question while a third one waited beside the cage question: merged as one, both still wait', async (order) => {
    const { a, q, r } = await twoCards(order, true, true)
    const asked = (t: OrgThread | undefined) => (t ? waitingOnCard(t).map((w) => w.ask).sort() : [])
    expect(asked((await live(a)).find((t) => t.id === q)), 'before the merge').toEqual([BENCH, CAGE])
    expect(asked(await merged(a, order.dir, q, r))).toEqual([BENCH, CAGE])
  })
})
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
