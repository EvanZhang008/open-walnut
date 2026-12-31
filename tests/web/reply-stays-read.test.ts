/**
 * A message that got a Reply is read for good: a Reply from any box of a card drawn as Requests, sent as the page names it
 * (box-reply-ref.ts boxReplyRef) and filed by the store, leaves that message no longer asking once the page is opened
 * anew, because the read state must come from the store and "Needs you" must not return after a reload. A Reply with words
 * of its own reads the whole Request it was typed in, and a short "ok, thanks" is words as any (no list says what a thanks
 * is); every other message stays unread. Made-up garden threads, on a temp home.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-stays-read'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import * as store from '../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { boxOfWire, boxWire } from '../../src/core/org/box-ref.js'
import { forgetBoxInput } from '../../src/core/org/box-input-switch.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page.js'

const NODE = 'node-reply-stays-read'
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString()
const T0 = Date.now()
const read = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
/** The words that ask to be read; one reply filed under two messages is one. */
const asking = (t: OrgThread): string[] => {
  const of = status5Of(t as never, Date.now()).messages
  const all = t.messages.flatMap((m) => (m as { replies?: Array<{ id: string; text: string }> }).replies ?? [])
  return [...new Set(all.filter((r) => of[r.id] === 'read').map((r) => r.text))].sort()
}

let made = 0
type Kind = 'answer' | 'update'
const reply = (name: string, kind: Kind, min: number, acked = false) => { made += 1; return { id: `rp-${String(made).padStart(12, '0')}`, name, kind, text: `Bed ${made} is dug and warm enough.`, at: ago(min), filedAt: ago(min), from: kind === 'answer' ? 'answer' : 'summary', placed: true, ...(acked ? { acted: { how: 'ack', at: ago(1) } } : {}) } }
/** Human messages with their replies: `u` an update, `a` an answer, a capital one already acknowledged. */
const thread = (id: string, shape: readonly string[], state: 'answered' | 'working') => {
  let min = 90
  const messages = shape.map((s, i) => {
    const asked = ago(min -= 3)
    const replies = [...s].map((c, j) => reply(`A${j + 1}`, c.toLowerCase() === 'a' ? 'answer' : 'update', (min -= 3), c !== c.toLowerCase()))
    const own = replies.filter((r) => r.from === 'answer').pop()
    return { id: `tm-${id.slice(-10)}${i}0`, at: asked, text: `When is bed ${i + 1} dug?`, via: 'chat', by: 'human', readsNothing: true, req: i + 1, round: 'A', replies, ...(own ? { answer: { text: own.text, at: own.at, part: true } } : {}) }
  })
  const summary = messages.flatMap((m) => m.replies).filter((r) => r.from === 'summary').pop()
  return { id, title: 'Beds by the wall', titled: true, state, tno: 1, by: 'agent', createdAt: ago(95), updatedAt: ago(1), messages, ...(summary ? { reply: summary.text, replyAt: summary.at } : {}) }
}
const SHAPES = [['a'], ['u'], ['aa'], ['au'], ['ua'], ['uu'], ['aua'], ['Aa'], ['aA'], ['a', 'a'], ['u', 'a'], ['aa', 'u'], ['a', ''], ['ua', 'uu', 'a'], ['A', 'a', 'u']] as const

beforeAll(async () => {
  requestSwitches(true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_box_input: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_requests: true, threads_request_response: true, threads_card_boxes: true } })
  forgetBoxInput()
})
afterAll(async () => {
  requestSwitches(false)
  forgetBoxInput()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const THANKS = 'ok, thanks'
const repliesOf = (m: OrgThread['messages'][number]) => (m as { replies?: Array<{ id: string; text: string }> }).replies ?? []
describe.each(['And how deep is it?', THANKS])('his Reply "%s"', (words) => {
  it.each(SHAPES.flatMap((s) => (['answered', 'working'] as const).map((state) => [s.map((x) => x || '-').join(' '), state, s] as const)))('%s, %s: each message he replies to is read after a reload, with its Request by words of his, and no other', async (_name, state, shape) => {
    const count = requestPageBoxes(thread('th-0123456789ab', shape, state) as never).boxes.open.length
    let tried = 0
    for (let i = 0; i < count; i++) {
      made += 1
      const id = `th-${String(made).padStart(12, '0')}`
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, thread(id, shape, state) as never] }, out: null }))
      const before = await read(id)
      const { t, boxes } = requestPageBoxes(before)
      const b = boxes.open[i]
      // The message over the Reply key: the last the box shows (box-reply-ref.ts boxReplyRef).
      const his = b && (besideOwn(b).after.at(-1) ?? ownWords(b)).text
      if (!b || !his) continue
      tried += 1
      const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: words, inChat: true, threadId: id, box: boxOfWire(boxWire(boxReplyRef(t, b) as never) as never)! })
      await cap!.commit({ told: false })
      closeThreadsDb()
      const after = await read(id)
      expect(after.messages.filter((m) => m.text === words)).toHaveLength(1)
      const its = shape.flatMap((_s, k) => { const all = repliesOf(before.messages[k]!).map((r) => r.text); return all.includes(his) ? all : [] })
      expect(asking(after), `replied to ${his}`).toEqual(asking(before).filter((x) => !its.includes(x)))
    }
    expect(tried).toBeGreaterThan(0)
  })
})
