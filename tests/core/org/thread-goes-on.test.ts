/**
 * A card line's seen="yes" on words he typed in the chat (src/core/org/thread-goes-on.ts; 2026-12-24, the user: he had
 * replied, and the answer he replied to was still his to acknowledge). His chat message alone reads nothing
 * (2026-12-03); the agent's word makes it a receipt for the last answer before it, on both records (the read
 * mark and the reply's own act), in both stores, and for nothing else. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-goes-on'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { chatWordOf, readByHisWords } from '../../../src/core/org/thread-goes-on.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

let NODE = 'node-goes-on'
let n = 0
const NOW = Date.parse('2026-12-24T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
/** The clock stands `min` minutes ago: an answer keeps when it was filed, and he can have read it only after that. */
const then = (min: number) => { vi.setSystemTime(NOW - min * 60_000) }
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const BIN = 'Behind the shed, out of the sun.', CAGE = 'Beside the bin.'
/** Every reply on `t`: its words, and how he acted on it. */
const acts = (t: OrgThread) => requestsOf(t).flatMap((r) => r.replies.map((x) => [x.text, x.acted?.how ?? null]))
const readAts = (t: OrgThread) => t.messages.map((m) => m.readAt ?? null)
const say = (text: string, min: number, threadId?: string, via: 'chat' | 'follow-up' = 'chat') => { then(min); return store.fileThreadMessage(NODE, { text, via, at: ago(min), ...(threadId ? { threadId } : {}) }) }
const answer = (id: string, text: string, min: number) => { then(min); return store.setThreadAnswers(NODE, new Map([[id, { text, at: ago(min) }]])) }

/** Two questions of his, each answered and neither read, then his words in the chat, `min` minutes ago. */
async function goesOn(min = 5) {
  const q1 = await say('Where does the compost bin go?', 30)
  const id = q1.thread.id
  await answer(q1.message.id, BIN, 29)
  const q2 = await say('And the leaf cage?', 20, id)
  await answer(q2.message.id, CAGE, 19)
  const his = await say('Beside the bin then. How wide should the cage be?', min, id)
  then(0)
  const t = await read(id)
  expect(acts(t), 'his words alone read nothing').toEqual([[BIN, null], [CAGE, null]])
  return { id, his: his.message, t }
}

afterAll(async () => {
  vi.useRealTimers()
  setThreadsRequests(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-goes-on-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true)
  })

  it('the last answer before his words is replied to, on both records; the earlier one he never opened stays his to read', async () => {
    const { id, his } = await goesOn()
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    const t = await read(id)
    expect(acts(t)).toEqual([[BIN, null], [CAGE, 'reply']])
    expect(readAts(t)).toEqual([null, his.at, null])
    expect(t.closed).toBeUndefined()
    // The same line again changes nothing: the last answer is read, and the earlier one is not taken in its place.
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    expect(await read(id)).toEqual(t)
  })

  it('no message of his on it this turn: nothing is read, and it says so', async () => {
    const { id, t } = await goesOn()
    expect(await readByHisWords(NODE, [{ thread: id }], NOW)).toEqual([{ thread: id, why: 'not_his' }])
    expect(await read(id)).toEqual(t)
  })

  it('his words came before he could have read the answer: it stays his to read, and so does the one before it', async () => {
    const { id, his, t } = await goesOn(18.99)
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([{ thread: id, why: 'too_soon' }])
    expect(await read(id)).toEqual(t)
  })

  it('three questions typed before any answer came leave three answers to read', async () => {
    const q = [await say('Where does the compost bin go?', 30)]
    const id = q[0]!.thread.id
    for (const [text, min] of [['And the leaf cage?', 29], ['And the hose?', 28]] as const) q.push(await say(text, min, id))
    then(18)
    await store.setThreadAnswers(NODE, new Map(q.map((x, i) => [x.message.id, { text: `Answer ${i + 1}.`, at: ago(20 - i) }])))
    const before = await read(id)
    expect(await readByHisWords(NODE, [{ thread: id, his: q[2]!.message.id }], NOW)).toEqual([])
    expect(await read(id)).toEqual(before)
    expect(acts(before).map(([, how]) => how)).toEqual([null, null, null])
  })

  const decide = (id: string) => store.patchThread(NODE, id, { state: 'needs', reply: 'Oak or larch for the cage?', options: [{ label: 'Oak' }, { label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'A matter of taste.' } as never, `task:${NODE}`)

  it('a card that waited on his decision when he wrote is left as it is', async () => {
    const { id, his } = await goesOn()
    then(10)
    await decide(id)
    then(0)
    const t = await read(id)
    expect(t.state).toBe('needs')
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([{ thread: id, why: 'decides' }])
    expect(await read(id)).toEqual(t)
  })

  it('a decision asked after his words is another matter: the answer he went on from is replied to, the decision waits', async () => {
    const { id, his } = await goesOn()
    await decide(id)
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    const t = await read(id)
    expect(t.state).toBe('needs')
    expect(acts(t)).toEqual([[BIN, null], [CAGE, 'reply'], ['Oak or larch for the cage?', null]])
  })
})

describe('chatWordOf', () => {
  const m = (id: string, more: Record<string, unknown> = {}) => ({ id, at: ago(5), text: 'And the lid?', via: 'chat', ...more }) as OrgThread['messages'][number]
  it('takes his newest chat message, never one from the card, a box, or another agent', () => {
    expect(chatWordOf([m('tm-1'), m('tm-2')])?.id).toBe('tm-2')
    expect(chatWordOf([m('tm-1', { via: 'follow-up' })])).toBeUndefined()
    expect(chatWordOf([m('tm-1', { re: 'tm-0' }), m('tm-2', { inBox: true }), m('tm-3', { chose: true })])).toBeUndefined()
    expect(chatWordOf([])).toBeUndefined()
  })
})
