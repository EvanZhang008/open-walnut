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
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyTargetOf, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { requestSwitches } from '../helpers/request-page.js'
import { SHAPES, ago, asking, shapedThread, type Shaped } from '../helpers/request-shapes.js'

const NODE = 'node-chat-reply-stays-read'
const NONE: ReadonlySet<string> = new Set()
const read = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const served = (t: OrgThread) => ({ ...t, status5: status5Of(t as never, Date.now()) }) as never as Parameters<typeof replyTargetOf>[0]
/** The chat's card of the reply `r`: its row a second before its turn filed it, as a real session ends. */
const rowOf = (r: { at: string }) => ({ at: new Date(Date.parse(r.at) - 1000).toISOString(), streaming: false, turnAt: r.at })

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
  it.each(SHAPES.flatMap((s) => STATES.map((state) => [s.map((x) => x || '-').join(' '), state, s] as const)))('%s, %s: the answer he replies to is read after a reload, and no other', async (_name, state, shape) => {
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
      expect(asking(after), why).toEqual(asking(before).filter((x) => x !== r.text))
      // Under that card after a reload, and under no other.
      const under = made.messages.flatMap((m) => m.replies).filter((x) => {
        const s = partStandingOf(served(after), NONE, Date.now(), rowOf(x), { words: x.text, closed: true }, true)
        return sentRepliesOf(served(after), { ...rowOf(x), box: s.answer?.box, replies: s.answer?.replies ?? s.replies ?? [] }, `card-${x.id}`, new Map()).some((y) => y.m.id === said[0]!.id)
      })
      expect(under.map((x) => x.text), why).toEqual([r.text])
    }
  })
})
