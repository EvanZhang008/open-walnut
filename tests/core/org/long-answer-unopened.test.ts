/**
 * A long answer he has not opened (threads_light_card) stays unread through every write that does not name it: the other answers'
 * Acknowledge, his Reply to one of them, his answer to the decision beside it, and "Acknowledge all before <day>", which leaves its
 * card alone unless the page says he had it whole in front of him (src/core/org/long-answer.ts). Its own Acknowledge reads it.
 * Walked through the store on a temp home, read back after a reload. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-long-unopened'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { forgetChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { holdsUnopened, mayBeLong } from '../../../src/core/org/long-answer.js'
import { forgetRequestResponse, setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { replyBox } from '../../../src/core/org/thread-requests.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { readOlderIn } from '../../../src/core/org/thread-sweep-batch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'

const NODE = 'node-long-unopened', ID = 'th-000000c80001'
const at = ((t0) => (min: number) => new Date(t0 + min * 60_000).toISOString())(Date.now() - 60 * 60_000)
const ASK = 'Three boards or two for the seat?'
const LONG = ['Take the cedar boards.', 'I looked at three kinds:', '| Wood | Price |\n|---|---|\n| Cedar | 90 |\n| Pine | 40 |', '- Pine wants paint.\n- Oak splits.', 'The saw is booked for Friday.'].join('\n\n')
const answer = (name: string, min: number, text: string) => ({ id: `rp-c8${name.toLowerCase()}`, name, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', placed: true })
const long = 'rp-c8a1', short = 'rp-c8a2', other = 'rp-c8b1'

/** One Request with the long answer and a short one after it, another with a short one, and (`asks`) a decision under that. */
const card = (asks = false) => ({
  id: ID, title: 'Garden bench', titled: true, tno: 1, createdAt: at(0), updatedAt: at(8), state: asks ? 'needs' : 'answered', by: `task:${NODE}`,
  ...(asks ? { ask: ASK, askId: 'ask-c8', needsAt: at(8), options: [{ id: 'o-3', label: 'Three' }, { id: 'o-2', label: 'Two' }] } : {}),
  messages: [
    { id: 'tm-c80001', at: at(1), text: 'Which wood?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: 'The boards are cut.', at: at(4) }, replies: [answer('A1', 2, LONG), answer('A2', 4, 'The boards are cut.')] },
    { id: 'tm-c80002', at: at(5), text: 'Where does it go?', via: 'chat', readsNothing: true, req: 2, round: 'B', answer: { text: 'By the pond.', at: at(6) },
      replies: [answer('B1', 6, 'By the pond.'), ...(asks ? [{ id: 'rp-c8b2', name: 'B2', at: at(8), filedAt: at(8), kind: 'ask', text: ASK, from: 'ask', ask: ASK, options: ['Three', 'Two'], askId: 'ask-c8' }] : [])] },
  ],
}) as unknown as OrgThread
const seed = (asks = false): void => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [card(asks)] }))
}
const reload = () => { closeThreadsDb(); _resetThreadsBackendForTesting() }
const read = async (): Promise<OrgThread> => { reload(); return (await store.readThreads(NODE)).threads.find((t) => t.id === ID)! }
const unread = (t: OrgThread) => Object.entries(status5Of(t as unknown as Status5Thread, Date.now()).messages).filter(([, s]) => s === 'read').map(([id]) => id).sort()
/** An answer as the card's keys name it. */
const name = (req: number, n: string, min: number, words: string) => ({ id: replyBox({ req, name: n }), at: at(min), words })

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

describe('a long answer he has not opened', () => {
  it('"Acknowledge 2" reads the two it names, one of them newer in the same Request; the card stays open with it', async () => {
    seed()
    expect(unread(await read())).toEqual([long, short, other])
    await store.patchThread(NODE, ID, { ack_answers: [name(1, 'A2', 4, 'The boards are cut.'), name(2, 'B1', 6, 'By the pond.')] }, 'human')
    const t = await read()
    expect(unread(t)).toEqual([long])
    expect(t.closed).toBeUndefined()
    await store.patchThread(NODE, ID, { ack_answers: [name(1, 'A1', 2, LONG)] }, 'human')
    expect(unread(await read()), 'its own reads it').toEqual([])
  })

  it('his Reply to the answer after it in the same Request reads that Request, and no other', async () => {
    seed()
    await store.fileThreadMessage(NODE, { text: 'Cut two more.', via: 'follow-up', threadId: ID, at: at(20), re: 'tm-c80001', reAt: at(4), reply: short } as never)
    expect(unread(await read())).toEqual([other])
  })

  it('his answer to the decision beside it reads its own Request alone', async () => {
    seed(true)
    const before = unread(await read())
    expect(before).toEqual([long, short, other])
    await store.fileThreadMessage(NODE, { text: 'Three', via: 'follow-up', threadId: ID, at: at(20), answers: { ask_id: 'ask-c8', option: 'o-3' }, press: { ask: 'ask-c8' } } as never)
    const t = await read()
    expect(t.state).not.toBe('needs')
    expect(unread(t)).toEqual([long, short])
  })

  it('"Acknowledge all before <day>" leaves its card whole, unless he had it whole in front of him', () => {
    const file = { version: 1, taskId: NODE, threads: [card()] } as never, now = Date.now(), press = (whole?: Record<string, string[]>) => readOlderIn(file, new Map([[ID, true]]), new Date(now).toISOString(), new Date(now).toISOString(), now, 'human', whole)
    expect(press({}).read).toEqual([])
    expect(press({ [ID]: [short, other] }).read, 'the short ones say nothing of it').toEqual([])
    const all = press({ [ID]: [long] })
    expect(all.read.map((r) => r.thread)).toEqual([ID])
    expect(unread(all.file.threads[0] as OrgThread)).toEqual([])
    expect(press().read.map((r) => r.thread), 'a page that says nothing of it reads as before').toEqual([ID])
  })
})

describe('an answer that may be long', () => {
  it('has a second block and the lines for it on the narrowest card', () => {
    expect(mayBeLong(LONG)).toBe(true)
    for (const text of ['', 'By the pond.', 'A word. '.repeat(200), 'One.\n\nTwo.', 'One.\nTwo.\nThree.\nFour.']) expect(mayBeLong(text), text.slice(0, 20)).toBe(false)
    expect(mayBeLong(`One.\n\n${'word '.repeat(40)}`)).toBe(true)
    // Two letters' room each.
    expect(mayBeLong(`\u597d\n\n${'\u597d'.repeat(65)}`)).toBe(true)
    expect(mayBeLong('Look:\n\n![the bench](/tmp/bench.png)')).toBe(true)
  })
  it('read, it holds nothing back; words no reply records count too', () => {
    const now = Date.now(), t = card(), done = { ...t, messages: t.messages.map((m) => ({ ...m, replies: (m as unknown as { replies: object[] }).replies.map((r) => ({ ...r, acted: { how: 'ack', at: at(9) } })) })) } as unknown as Parameters<typeof holdsUnopened>[0]
    expect(holdsUnopened(t as never, {}, now)).toBe(true)
    expect(holdsUnopened(done, {}, now)).toBe(false)
  })
})
