/**
 * A card with three unread replies: the next message to its task names it with the call that puts one summary in their place,
 * once, and the call leaves him that one reply, a wider title, and a decision that waits as it was (src/core/org/unread-pile.ts).
 *
 * What's real: server, routes, stores, the ops, the send path with its hints, the turn end. Mocked: constants, the daemon file
 * reader, the CLI and the side question's answer. Made-up garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-unread-pile-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { cliTakesAndAnswers, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000d11e'
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const unread = async (id: string) => { const t = await thread(id); return [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => !r.acted && !r.told) }

beforeAll(async () => { await startFlow({ sid: SID, title: 'Hang the garden gate', project: 'Garden' }); await setTag(true, LIVE_THREADS_FLAGS); flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Hanging the gate.' }, 180_000)
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await stopFlow() })

describe.each([['the JSON files', false], ['the database', true]] as const)('a card where unread replies pile up, on %s', (_store, onDb) => {
  beforeAll(async () => { _resetThreadsBackendForTesting(onDb); await readThreads(flow.taskId); expect(threadsDbOnNow()).toBe(onDb) })
  const N = onDb ? ' at the pond' : ''

  it('is named once with the next message, and the call it gives leaves one reply and the decision', async () => {
    await say(`How are the beds${N}?`)
    let rows = await cliTakesAndAnswers()
    const made = await op('thread_create', { request: { title: 'Say where this stands' }, title: `Beds${N}`, from: 'chat' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const id = (made as { result: { thread: { id: string } } }).result.thread.id
    const answer = async (words: string) => { await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" state="done" latest="Told"/>`)) }
    await answer(`Both beds${N} are dug, and the peas can go in on Monday.`)
    /** The hint his next message carries, as the send path builds it; carried ones are kept as told. */
    const hint = async (): Promise<string> => {
      const sent = await prepareHintedSend(SID, await getSessionByClaudeId(SID), 'And how is the path?', { sentBy: 'person' })
      await sent.commit()
      return /Walnut \(threads-pile\)[^]*?<\/system-reminder>/.exec(sent.enqueueText)?.[0] ?? ''
    }
    for (const [ask, words] of [[`Does the fence hold${N}?`, `The fence${N} holds, but two of its posts are rotten at the foot.`], [`What did the seeds cost${N}?`, `The seeds${N} cost 14 euros, and the shop is closed until January 4.`]] as const) {
      expect(await hint(), 'under three').toBe('')
      await say(ask); rows = await cliTakesAndAnswers(); await answer(words)
    }
    await vi.waitFor(async () => expect((await unread(id)).length).toBe(3), { timeout: 20_000, interval: 100 })
    const asks = await op('thread_update', { id, state: 'needs', ask: `Oak or pine for the posts${N}?`, reply: `Oak or pine for the two posts${N}? Oak lasts longer.`, options: [{ label: 'Oak' }, { label: 'Pine' }], user_kind: 'user_own', user_kind_why: 'He asked to choose the wood himself.' })
    expect(asks.ok, JSON.stringify(asks)).toBe(true)

    const said = await hint()
    expect(said).toContain(`${id} "Beds${N}", 3 replies`)
    expect(await hint(), 'said once').toBe('')
    const call = JSON.parse(new RegExp(`thread_update (\\{"id":"${id}".*\\})`).exec(said)![1]!) as { covers: string }
    const summary = `You asked: how are the beds${N}? Dug; the peas can go in on Monday. You asked: does the fence hold? It does, but two posts are rotten at the foot. You asked: what did the seeds cost? 14 euros; the shop is closed until January 4.`
    const one = await op('thread_update', { ...call, title: `Beds, fence and seeds${N}`, reply: summary })
    expect(one.ok, JSON.stringify(one)).toBe(true)
    const left = await unread(id), t = await thread(id)
    expect(left.map((r) => r.kind).sort(), 'the summary and the decision, which it does not answer').toEqual(['ask', 'update'])
    expect(left.find((r) => r.kind !== 'ask')!.text).toContain('January 4')
    expect(waitingOnCard(t).map((w) => w.labels), 'its choices are kept').toEqual([['Oak', 'Pine']])
    expect(t.title).toBe(`Beds, fence and seeds${N}`)
    expect(await hint(), 'no pile any more').toBe('')
    // A plain reply beside the decision is one more message, and its answer says how to reword the question instead.
    const plain = await op('thread_update', { id, reply: `The shop closes at six today${N}.` })
    expect(JSON.stringify(plain)).toContain('Filed as a message under the question, which stays as it was')
    expect((await unread(id)).map((r) => r.kind).sort()).toEqual(['ask', 'update', 'update'])
    const again = await op('thread_update', { id, state: 'needs', ask: `Oak or pine for the posts${N}?`, reply: `Oak or pine for the two posts${N}? Oak is in stock.`, options: [{ label: 'Oak' }, { label: 'Pine' }], user_kind: 'user_own', user_kind_why: 'He asked to choose the wood.' })
    expect(JSON.stringify(again)).not.toContain('Filed as a message under the question')
  }, 240_000)
})
