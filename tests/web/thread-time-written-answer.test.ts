/**
 * By conversation, the next answer an agent writes to a question he asked stands in that question's item (2026-12-25:
 * written as the thread's summary, as every card line is, it came on top as an "Update" with no question of his, and his
 * question stayed days down with the older answer). The write and the read
 * are the store's own; what is drawn is the page's. Invented garden data.
 * Words kept with the mark that they answer none (ThreadReply.noAnswer) are items of their own, each with a key that reads it alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-time-written-answer'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import * as store from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { namingReplies } from '../../web/src/api/org-threads'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { acksOf } from '../../web/src/components/org/request-one-answer'
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack'
import { boxesIn, byConversation } from '../../web/src/components/org/thread-time-model'

const NOW = Date.now()
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ID = 'th-000000000001'
const ASKED = 'Why does the gate not shut?', FIRST = 'The latch is worn, a new one is ordered.', NEXT = 'The new latch is on and the gate shuts.'
const question = { id: 'tm-000000000001', at: at(240), text: ASKED, via: 'chat', readsNothing: true, req: 1, answer: { text: FIRST, at: at(200) },
  replies: [{ name: 'A1', n: 1, id: 'rp-000000000001', at: at(200), filedAt: at(200), kind: 'answer', from: 'summary', text: FIRST }] }
const STORED: Array<[string, string, object]> = [
  ['a thread with no summary', 'node-a', {}],
  ['a thread whose summary is the first answer', 'node-b', { reply: FIRST, replyAt: at(200) }],
  ['the same, written as a reply', 'node-c', { reply: FIRST, replyAt: at(200), replyIs: 'reply' }],
]

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})

const drawn = async (node: string) => byConversation(
  (await store.readThreads(node)).threads.map((t) => ({ ...t, status5: status5Of(t as unknown as Status5Thread, Date.now()) })) as unknown as OrgThread[],
  new Set(), Date.now(), { everyAck: true, status: true, once: true, decision: (t) => ({ stored: t, decides: false }) })

describe('the next answer to a question with one he has not read', () => {
  it.each(STORED)('on %s: one item with his question and both, as new as the newest; read, it is one item still', async (_what, node, more) => {
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ id: ID, title: 'Gate', titled: true, state: 'answered', createdAt: at(300), updatedAt: at(200), messages: [question], ...more }] }))
    const sent = new Date().toISOString()
    await store.patchThread(node, ID, { reply: NEXT, state: 'answered' }, 'agent')
    const [item, ...others] = await drawn(node)
    expect(others).toEqual([])
    expect(item!.b!.messages.map((m) => m.text)).toEqual([ASKED])
    expect([item!.b!.text, ...(item!.b!.more ?? []).map((r) => r.text)]).toEqual([FIRST, NEXT])
    expect(item!.read).toBe(false)
    expect(item!.at >= sent, 'as new as the answer that just came').toBe(true)
    await store.patchThread(node, ID, { ack_answers: [item!.b!.ack!, ...(item!.b!.also ?? [])] }, 'human')
    const after = await drawn(node)
    expect(after.map((c) => [c.id, c.read])).toEqual([[item!.id, true]])
  })
})

/** Every key drawn: one for each message he has not read (EachResponse.tsx), named as its press names it, with the words it reads. */
const keysOf = async (node: string) => (await drawn(node)).flatMap((c) => boxesIn(c).flatMap((b) => {
  const { before, after } = besideOwn(b)
  return [...before, ownWords(b), ...after].flatMap((p) => { const { acks } = eachOf(c.t, b, p); return acks.length ? [{ acks, words: p.text! }] : [] })
}))
const press = (node: string, acks: Array<{ id: string; at: string; words?: string }>) => store.patchThread(node, ID, namingReplies(ackAnswersPatch(acks)) as never, 'human')

describe('each Acknowledge drawn by conversation names what the store has, and reads that one alone', () => {
  const said = (name: string, min: number, text: string, more: object = {}) => ({ name, id: `rp-00000000010${name.slice(1)}`, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
  const his = (n: number, min: number, text: string, more: object = {}) => ({ id: `tm-00000000001${n}`, at: at(min), text, via: 'chat', readsNothing: true, ...more })
  const van = (replies: object[], more: object = {}) => [his(1, 200, 'order the plants', { req: 1, round: 'A', asks: 'Order the plants', replies }), his(2, 30, 'and who has the gate key', { req: 2, round: 'B', sameAs: 'tm-000000000011', re: 'tm-000000000011', ...more })]
  /** Two answers of the node that name none of his messages, as a write keeps them (ThreadReply.noAnswer). */
  const unnamed = (messages: any[]) => messages.map((m, i) => (i < messages.length - 1 ? m : { ...m, replies: [...(m.replies ?? []), ...['The shed key is on the hook.', 'The hook is by the door.'].map((text, k) => said(`U${k + 7}`, 15 - k, text, { from: 'summary', noAnswer: true }))] }))
  it.each<[string, object[]]>([
    ['replies with ids, beside one read', van([said('A1', 170, 'The van is booked.', { acted: { how: 'ack', at: at(165) } }), said('A2', 60, 'Twelve are packed.'), said('A3', 50, 'The last two came.')])],
    ['replies from before ids', van([{ ...said('A1', 60, 'Twelve are packed.'), id: undefined }, { ...said('A2', 50, 'The last two came.'), id: undefined }])],
    ['no answer at all', van([])],
  ])('%s, and two that name none of his messages', async (_what, messages) => {
    const node = 'node-keys'
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ id: ID, title: 'Plant order', titled: true, state: 'answered', createdAt: at(300), updatedAt: at(14), messages: unnamed(messages) }] }))
    let keys = await keysOf(node)
    expect(keys.map((k) => k.words)).toEqual(expect.arrayContaining(['The shed key is on the hook.', 'The hook is by the door.']))
    while (keys.length) {
      const { acks, words } = keys[0]!
      await press(node, acks)
      const next = await keysOf(node)
      expect(next.map((k) => k.words).sort(), words).toEqual(keys.slice(1).map((k) => k.words).sort())
      keys = next
    }
    // The question nobody answered by name waits all the same.
    expect((await drawn(node)).flatMap(boxesIn).filter((b) => b.kind === 'waiting' && b.waits !== false).flatMap((b) => b.messages.map((m) => m.text)).at(-1)).toBe('and who has the gate key')
  })

  it('one key for all of a box reads all of it', async () => {
    const node = 'node-all'
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ id: ID, title: 'Plant order', titled: true, state: 'answered', createdAt: at(300), updatedAt: at(20), messages: van([said('A1', 60, 'Twelve are packed.'), said('A2', 50, 'The last two came.')]) }] }))
    await store.patchThread(node, ID, { reply: 'The shed key is on the hook.', state: 'answered' }, 'agent')
    for (const b of (await drawn(node)).flatMap(boxesIn)) if (b.ack) await press(node, acksOf(b))
    expect(await keysOf(node)).toEqual([])
  })
})
