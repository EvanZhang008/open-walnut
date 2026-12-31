/**
 * The chat card's Reply reads the answer it is on, as the Threads page's does: his words from each card a reply drew in the
 * chat, sent as the card names it (chat-card-reply-model.ts replyTargetOf) and filed by the store, leave that answer no longer
 * asking him once the page is opened anew, and every other one he has not read still his to read (2026-12-26: the card said
 * "Replied" and the server held the answer unread, before and after a reload). Closed threads too: his words stand under the
 * answer he wrote them on. The same shapes as tests/web/reply-stays-read.test.ts. Made-up garden threads, on a temp home.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-reply-stays-read'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import * as store from '../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { boxOfWire, boxWire } from '../../src/core/org/box-ref.js'
import { forgetBoxInput } from '../../src/core/org/box-input-switch.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { THREAD_REPLY_MAX, clipTo } from '../../src/core/org/thread-answer-max.js'
import { unrecordedOf } from '../../src/core/org/thread-unrecorded'
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyTargetOf, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { requestGroups } from '../../src/core/org/request-groups.js'
import { requestSwitches } from '../helpers/request-page.js'
import { SHAPES, ago, asking, shapedThread, type Shaped } from '../helpers/request-shapes.js'

const NODE = 'node-chat-reply-stays-read'
const NONE: ReadonlySet<string> = new Set()
const read = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const served = (t: OrgThread) => ({ ...t, status5: status5Of(t as never, Date.now()) }) as never as Parameters<typeof replyTargetOf>[0]
/** The chat's card of the reply `r`: its row a second before its turn filed it, naming it by its id, as a real session ends. */
const rowOf = (r: { at: string; id?: string }) => ({ at: new Date(Date.parse(r.at) - 1000).toISOString(), streaming: false, turnAt: r.at, ...(r.id ? { replies: [r.id] } : {}) })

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

let made = 0
const newId = () => { made += 1; return `th-c${String(made).padStart(11, '0')}` }
const STATES = ['answered', 'working', 'closed'] as const

describe.each(['And how deep is it?', 'ok, thanks'])('his Reply "%s" on a card in the chat', (words) => {
  it.each(SHAPES.flatMap((s) => STATES.map((state) => [s.map((x) => x || '-').join(' '), state, s] as const)))('%s, %s: the answer he replies to is read after a reload, with the rest of its Request unless he only thanked, and no other', async (_name, state, shape) => {
    const count = shapedThread('th-0123456789ab', shape, 'answered').messages.flatMap((m) => m.replies).length
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) {
      const id = newId()
      const made: Shaped = { ...shapedThread(id, shape, state === 'closed' ? 'answered' : state), ...(state === 'closed' ? { closed: { at: ago(1), by: 'walnut' } } : {}) } as never
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, made as never] }, out: null }))
      const before = await read(id), r = made.messages.flatMap((m) => m.replies)[i]!, row = rowOf(r)
      const cardOf = (t: OrgThread) => partStandingOf(served(t), NONE, Date.now(), row, { words: r.text, closed: true }, true)
      const drawn = cardOf(before)
      const target = replyTargetOf(served(before), NONE, Date.now(), drawn.answer?.box ?? null, drawn.answer?.replies ?? drawn.replies)
      const box = target.box
      const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: words, inChat: true, threadId: id, ...(box ? { box: boxOfWire(boxWire(box) as never)! } : {}) })
      await cap!.commit({ told: false })
      closeThreadsDb()
      const after = await read(id), said = after.messages.filter((m) => m.text === words)
      const why = `replied to ${r.text} (${drawn.foot}, ${JSON.stringify(drawn.answer)}, ${JSON.stringify(target)})`
      expect(said, why).toHaveLength(1)
      expect(said[0], why).toMatchObject({ replyTo: { thread: id, id: r.id } })
      const its = requestGroups(before as never).find((g) => made.messages.some((m) => g.ids.includes(m.id) && m.replies.includes(r)))!
      const handled = words === 'ok, thanks' ? [r.text] : made.messages.flatMap((m) => (its.ids.includes(m.id) ? m.replies.map((x) => x.text) : []))
      expect(asking(after), why).toEqual(asking(before).filter((x) => !handled.includes(x)))
      // Under that card after a reload, and under no other.
      const under = made.messages.flatMap((m) => m.replies).filter((x) => {
        const s = partStandingOf(served(after), NONE, Date.now(), rowOf(x), { words: x.text, closed: true }, true)
        return sentRepliesOf(served(after), { ...rowOf(x), box: s.answer?.box, replies: s.answer?.replies ?? s.replies ?? [] }, `card-${x.id}`, new Map()).some((y) => y.m.id === said[0]!.id)
      })
      expect(under.map((x) => x.text), why).toEqual([r.text])
    }
  })
})

describe('his Reply on a card whose answer is in no box of its thread any more', () => {
  type R = { id: string; name: string; text: string; min: number; from?: string }
  const POST = 'first post'
  const kept = (r: R) => ({ id: r.id, name: r.name, kind: 'answer', text: r.text, at: ago(r.min), filedAt: ago(r.min), from: r.from ?? 'answer', placed: true })
  /** A thread the agent opened: what it said under its first post, his question, and its answers there; the newest has the box. */
  const opened = (id: string, first: R[], answers: R[]) => ({
    id, title: 'Tests', titled: true, state: 'answered', tno: 1, by: 'agent', createdAt: ago(95), updatedAt: ago(1),
    opener: { text: 'I run the tests now.', at: ago(95), req: 1, round: 'A', replies: first.map(kept) },
    messages: [{ id: `tm-${id.slice(-10)}10`, at: ago(50), text: 'And now?', via: 'chat', by: 'human', readsNothing: true, req: 2, round: 'A', replies: answers.map(kept), answer: { text: answers.at(-1)!.text, at: ago(answers.at(-1)!.min), part: true } }],
  })
  let n = 0
  /** Files his Reply on the card whose row names the reply `mine` and was filed at `min`, and gives what still asks him before and after, and his message. */
  async function reply(first: (k: string) => R[], answers: (k: string) => R[], mine: (k: string) => string, min: number) {
    n += 1
    const key = String(n).padStart(4, '0'), id = `th-d0000000${key}`
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, opened(id, first(key), answers(key)) as never] }, out: null }))
    const before = await read(id)
    const s = partStandingOf(served(before), NONE, Date.now(), rowOf({ at: ago(min), id: mine(key) }), { closed: true }, true)
    expect(String(s.answer?.box), 'in no box of his message').not.toMatch(/^tm-/)
    const target = replyTargetOf(served(before), NONE, Date.now(), s.answer?.box ?? null, s.answer?.replies ?? s.replies)
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'And how deep is it?', inChat: true, threadId: id, box: boxOfWire(boxWire(target.box!) as never)! })
    await cap!.commit({ told: false })
    closeThreadsDb()
    const after = await read(id)
    // What asks him to read it, each once. The first post here has no reply of its own, so it asks by the thread (thread-unrecorded.ts), and by an
    // id once his Reply filed it, unread still (2026-12-27, thread-unrecorded-write.ts): the same words, never one more.
    const ids = (t: OrgThread) => {
      const m = status5Of(t as never, Date.now()).messages, post = (t.opener as { id?: string }).id
      return [...unrecordedOf(t as never).filter((u) => !u.read).map((u) => (u.under === 'opener' ? POST : u.under)), ...Object.keys(m).filter((k) => k.startsWith('rp-') && m[k] === 'read').map((k) => (k === post ? POST : k))].sort()
    }
    return { key, before: ids(before), after: ids(after), his: after.messages.find((m) => m.text === 'And how deep is it?')! }
  }
  const NEWER = 'Two of them fail again.'
  const MINE = (k: string) => `rp-mine${k}`, GONE = (k: string) => `rp-gone${k}`

  // His words read the Request of his message whole (request-replied.ts); the first post is another.
  it('the same words said under the first post long before are another answer', async () => {
    const r = await reply((k) => [{ id: `rp-old${k}`, name: 'A1', text: 'Done, all green.', min: 85 }], (k) => [{ id: `rp-mine${k}`, name: 'A1', text: 'Done, all green.', min: 45 }, { id: `rp-new${k}`, name: 'A2', text: NEWER, min: 30 }], MINE, 45)
    expect(r.his.replyTo?.id).toBe(`rp-mine${r.key}`)
    expect(r.after).toEqual([POST, `rp-old${r.key}`])
  })

  it('a reply the thread keeps no more names none, and one of that very moment under the first post is another answer', async () => {
    const r = await reply((k) => [{ id: `rp-side${k}`, name: 'A1', text: 'The log is in the folder.', min: 45 }], (k) => [{ id: `rp-new${k}`, name: 'A1', text: NEWER, min: 30 }], GONE, 45)
    expect(r.his.replyTo).toBeUndefined()
    expect(r.before).toEqual([POST, `rp-new${r.key}`, `rp-side${r.key}`])
    expect(r.after).toEqual([POST, `rp-side${r.key}`])
  })

  it('nor is an answer of that moment that ends in its words', async () => {
    const r = await reply(() => [], (k) => [{ id: `rp-mine${k}`, name: 'A1', text: 'The log is long.\n\nNot yet. Done, all green.', min: 45 }, { id: `rp-new${k}`, name: 'A2', text: NEWER, min: 30 }], GONE, 45)
    expect(r.his.replyTo).toBeUndefined()
    expect(r.after).toEqual([POST])
  })

  it('an answer the store cut short is that answer', async () => {
    const whole = `The run is over. ${'Bed after bed is dug and level. '.repeat(400)}`.trim()
    const r = await reply(() => [], (k) => [{ id: `rp-mine${k}`, name: 'A1', text: clipTo(whole, THREAD_REPLY_MAX), min: 45 }, { id: `rp-new${k}`, name: 'A2', text: NEWER, min: 30 }], MINE, 45)
    expect(r.his.replyTo?.id).toBe(`rp-mine${r.key}`)
    expect(r.after).toEqual([POST])
  })
})
