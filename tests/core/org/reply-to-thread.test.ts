/**
 * "Reply to thread..." at the foot of the lighter card (threads_light_card): words of his about the thread as a whole. They
 * name no answer (box-ref.ts WHOLE_THREAD), so nothing he has not read is read by them, whatever they say; on a card that
 * waits on his decision they are sent as his answer to it, which ends it as his answer always did and reads nothing beside
 * it. Walked through the store on a temp home, read back after a reload. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-to-thread'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { WHOLE_THREAD, boxRefOf } from '../../../src/core/org/box-ref.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { forgetChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { forgetRequestResponse, setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'

const NODE = 'node-reply-to-thread', ID = 'th-000000c70001'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ASK = 'Green netting or string for the peas?'
const answer = (name: string, min: number, text: string) => ({ id: `rp-c7${name.toLowerCase()}`, name, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer' })

/** Two questions of his answered and not read, and (`asks`) a decision asked under the second. */
const card = (asks: boolean) => ({
  id: ID, title: 'Pea netting', titled: true, tno: 1, createdAt: at(0), updatedAt: at(6), state: asks ? 'needs' : 'answered', by: `task:${NODE}`,
  ...(asks ? { ask: ASK, askId: 'ask-c7', needsAt: at(6), options: [{ id: 'o-net', label: 'Green netting' }, { id: 'o-str', label: 'String' }] } : {}),
  messages: [
    { id: 'tm-c70001', at: at(1), text: 'How high do they climb?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: 'About five feet.', at: at(2) }, replies: [answer('A1', 2, 'About five feet.')] },
    { id: 'tm-c70002', at: at(3), text: 'What do they climb on?', via: 'chat', readsNothing: true, req: 2, round: 'B', answer: { text: 'Netting goes up in ten minutes.', at: at(4) },
      replies: [answer('B1', 4, 'Netting goes up in ten minutes.'), ...(asks ? [{ id: 'rp-c7b2', name: 'B2', at: at(6), filedAt: at(6), kind: 'ask', text: `Both hold in the wind; netting is quicker to put up.\n\n${ASK}`, from: 'ask', ask: ASK, options: ['Green netting', 'String'], askId: 'ask-c7' }] : [])] },
  ],
})
const seed = (asks: boolean): void => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [card(asks)] }))
}
const reload = () => { closeThreadsDb(); _resetThreadsBackendForTesting() }
const read = async (): Promise<OrgThread> => { reload(); return (await store.readThreads(NODE)).threads.find((t) => t.id === ID)! }
const send = (text: string, more: object = {}) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(20), ...more })
/** What the card's boxes hold unread, by the marks an older app reads. */
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId)
/** The answers still his to read, by the id each is served with. */
const unread = (t: OrgThread) => Object.entries(status5Of(t as unknown as Status5Thread, Date.now()).messages).filter(([, s]) => s === 'read').map(([id]) => id).sort()

beforeEach(async () => {
  reload()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads: true, threads_card_boxes: true, threads_box_input: true, threads_choice_reads_box: true, threads_requests: true, threads_request_response: true, threads_answer_before_ask: true } } as never)
  forgetChoiceReads()
  setRequestResponse(true)
})
afterEach(() => { forgetRequestResponse(); reload() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('his words to the whole thread', () => {
  it('pass the wire as a box, on every server', () => {
    expect(boxRefOf(WHOLE_THREAD, undefined, undefined, undefined)).toEqual({ re: WHOLE_THREAD })
  })

  for (const text of ['Leave a gap for the gate, please.', 'Thanks!', 'ok']) {
    it(`"${text}" reads none of the answers he has not read, and is a message of its own`, async () => {
      seed(false)
      const before = unread(await read())
      expect(before).toHaveLength(2)
      const filed = await send(text, { re: WHOLE_THREAD })
      const t = await read()
      expect(unread(t)).toEqual(before)
      expect(t.state, 'it stays with him: he has not read the two').toBe('answered')
      const mine = t.messages.find((m) => m.id === filed.message.id)!
      expect(mine.text).toBe(text)
      expect(mine.re, 'it names no answer').toBeUndefined()
      expect(boxes(t)).toEqual(['tm-c70001', 'tm-c70002'])
    })
  }

  it('that name no box at all are his receipt for the whole card in those marks: why the foot names the thread', async () => {
    seed(false)
    expect(boxes(await read())).toHaveLength(2)
    await send('Leave a gap for the gate, please.')
    expect(boxes(await read())).toEqual([])
  })

  it('on a waiting decision, sent as his answer to it, they end the decision and read its Request alone', async () => {
    seed(true)
    const before = unread(await read())
    expect(before).toHaveLength(2)
    await send('Neither, use the old canes.', { press: { ask: 'ask-c7' } })
    const t = await read()
    expect(t.state).toBe('working')
    expect(t.options).toBeUndefined()
    expect(unread(t)).toEqual(before.slice(0, 1))
  })

  it('begun before the decision came, they leave it waiting', async () => {
    seed(true)
    const before = unread(await read())
    await send('Leave a gap for the gate, please.', { re: WHOLE_THREAD })
    const t = await read()
    expect(t.state).toBe('needs')
    expect(unread(t)).toEqual(before)
  })
})
