/**
 * The thread his chat message opens is placed by the session's own word (experiment threads_one_matter,
 * src/core/org/thread-for-now.ts). On a real server, the real card-line path
 * (tests/helpers/reply-card-flow.ts): he types, the CLI takes the line, the Stop hook asks, the turn ends.
 * 2026-12-19: the Stop check's hold and the turn end's judge that once placed such a thread are gone;
 * the agent alone files his messages: it opens a thread for his chat (thread_create from chat) before
 * its lines name it.
 *
 *   2. apart="...": two cards, the reason kept, and the duplicate check does not pair them;
 *   4. no other open thread: nothing asked, the mark goes once the session opens a thread for it;
 *   5. switch off: no mark, no hold.
 *
 * What's real: server, routes, task and threads stores, the send path, the Stop check, the turn end,
 * the card lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-for-now', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { repeatCandidates } from '../../src/core/org/thread-audit-rules.js'
import { cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0a1'

async function switches(one: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: one })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(one) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
const openIds = async () => (await threads()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)

/** His message, taken by the CLI: the rows and the thread it opened. */
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: await filedUnderNow(rows[0]!) } }
/** Until the turn end has written the reply's answered line on the thread opened for his message (its mark went with the open). */
const settled = (id: string) => vi.waitFor(async () => { const t = await thread(id); expect(t.forNow).toBeUndefined(); expect(t.state).toBe('answered') }, { timeout: 20_000, interval: 200 })

let pear = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Orchard' })
  await switches(true)
  // His first question: alone on the node, nothing to join, nothing asked (4).
  const { rows, id } = await asks('How far back should I cut the pear tree this winter?')
  expect((await thread(id)).forNow).toBeTruthy()
  // The session opens a thread for his chat (thread_create from chat takes the thread Walnut held it on).
  pear = await opensHisChat('Pear tree winter cut')
  expect(pear).toBe(id)
  const reply = `About a third of last year's growth, just above an outward bud.\n\n<walnut-card thread="${pear}" state="answered" title="Pear tree winter cut"/>`
  const stop = await stopHook(reply)
  expect(stop.decision, stop.reason).toBeUndefined()
  await turnEnds(rows, reply)
  await settled(pear)
  expect((await thread(pear)).state).toBe('answered')
}, 60_000)
afterAll(stopFlow)

describe('the reply that answers his message places the thread it opened', () => {
  it('4. his first message, with no other open thread: nothing was asked, the mark went when the session opened it', async () => {
    expect(await openIds()).toEqual([pear])
  })

  it('2. apart="...": two cards, the reason kept, and the duplicate check does not pair them', async () => {
    const { rows, id: held } = await asks('Who first worked out the pear tree cut?')
    const id = await opensHisChat('Pear tree cut history', { separate_reason: 'the history of the cut, not how to make it' })
    expect(id).toBe(held)
    const reply = `Gardeners in old monasteries, as far as anyone wrote it down.\n\n<walnut-card thread="${id}" state="answered" title="Pear tree cut history" apart="the history of the cut, not how to make it"/>`
    const stop = await stopHook(reply)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, reply)
    await settled(id)
    const kept = await thread(id)
    expect(kept.apart).toMatchObject({ reason: 'the history of the cut, not how to make it', by: `task:${flow.taskId}`, from: [pear] })
    expect((await openIds()).sort()).toEqual([pear, id].sort())
    const all = await threads()
    const pairs = repeatCandidates(flow.taskId, [{ task: { id: flow.taskId, title: 'Orchard helper' }, threads: all }], Date.now())
    expect(pairs.some((c) => [c.a.thread.id, c.b.thread.id].sort().join() === [pear, id].sort().join())).toBe(false)
  }, 90_000)
})

describe('5. switch off', () => {
  it('no mark, no hold, the thread stays its own', async () => {
    await switches(false)
    const { rows, id } = await asks('Should the cuts be sealed with paint?')
    expect((await thread(id)).forNow).toBeUndefined()
    const reply = `No: they heal faster open.\n\n<walnut-card thread="${id}" state="answered" title="Sealing cuts"/>`
    const stop = await stopHook(reply)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, reply)
    await vi.waitFor(async () => expect((await thread(id)).state).toBe('answered'), { timeout: 20_000, interval: 200 })
    expect((await thread(id)).mergedInto).toBeUndefined()
  }, 60_000)
})
