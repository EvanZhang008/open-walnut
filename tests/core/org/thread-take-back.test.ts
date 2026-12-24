/**
 * A choice he took back before the agent read it leaves its decision waiting on him, as before his press
 * (src/core/org/thread-take-back.ts). 2026-12-24: Discard on a choice that never arrived left the card
 * saying "Chose ...", its buttons gone, while the agent went on waiting for the answer.
 *
 * Real: the threads store on a temp home, the sessions, and the listener that hears a row leave its queue. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-take-back'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { repliedSinceAsk } from '../../../src/core/org/ask-threads.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { startThreadReplies } from '../../../src/core/org/thread-reply.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'

const NODE = 'node-take-back'
const SID = '53000000-0000-4000-8000-0000000000d7'
const ID = 'th-000000d70001'
const ROW = 'qm-take-back-1'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const card = {
  id: ID, title: 'Tomato stakes', titled: true, createdAt: at(0), updatedAt: at(6), state: 'needs', by: `task:${NODE}`,
  ask: 'Bamboo canes or steel spirals for the tomatoes?', askId: 'ask-stakes-1', needsAt: at(6),
  options: [{ id: 'o-cane', label: 'Bamboo canes', recommended: true }, { id: 'o-spiral', label: 'Steel spirals' }],
  opener: { text: 'The tomatoes are a foot tall and leaning.', at: at(0), from: 'node', by: `task:${NODE}` },
  reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5), messages: [],
}
let replies: { stop: () => void } | null = null
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** Its decision as the page reads it: the state, the choices, and which asks stand answered. */
const asks = (t: OrgThread) => ({
  state: t.state, askId: t.askId, needsAt: t.needsAt, options: t.options, status: status5Of(t)?.status,
  answered: [t.opener, ...t.messages].flatMap((x) => x?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => r.acted?.how ?? null),
})
const send = (text: string, key = ROW, minute = 20) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(minute), key })
/** The row leaves its queue as he takes it out: his Delete or Discard, or a Stop. */
const taken = {
  discard: (id = ROW) => bus.emit(EventNames.SESSION_QUEUE_LEFT, { sessionId: SID, messageIds: [id], exits: { [id]: { step: 'removed', why: 'discarded by human (console)' } } }, ['main-ai'], { source: 'test' }),
  stop: (id = ROW) => bus.emit(EventNames.SESSION_QUEUED_CANCELLED, { sessionId: SID, messageIds: [id] }, ['main-ai'], { source: 'test' }),
}

for (const [name, requests, before] of [['numbered requests', true, true], ['requests off', false, false]] as const) describe(`his choice taken back unread (${name})`, () => {
  const seed = (threads: object[]) => fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
  beforeEach(async () => {
    replies?.stop()
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await seed([card])
    await updateConfig({ experimental: { threads_requests: requests, threads_answer_before_ask: before, task_threads: true, threads_pop_up: true, threads_reply_tag: requests } })
    setThreadsRequests(requests)
    setAnswerBeforeAsk(before)
    setReplyTag(requests)
    await createSessionRecord(SID, NODE, 'Garden', '/tmp', { initialProcessStatus: 'idle' })
    replies = startThreadReplies({ firstMs: 3_600_000 })
    // The store's first write files what the card asks.
    await store.patchThread(NODE, ID, { title: 'Tomato stakes' }, 'human')
  })
  afterEach(() => { setThreadsRequests(false); setAnswerBeforeAsk(false); setReplyTag(false) })
  afterAll(async () => { replies?.stop(); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  for (const how of ['discard', 'stop'] as const) for (const [what, words] of [['an option', 'Bamboo canes'], ['his own words', 'Canes, and tie them loosely']] as const) {
    it(`${what}, then a ${how}: the decision is his again, with its choices, and stays so after a restart`, async () => {
      const was = asks(await read())
      expect(was.state).toBe('needs')
      if (requests) expect(was.answered, 'filed, and open').toEqual([null])
      await send(words)
      expect((await read()).state).toBe('working')
      expect((await read()).options).toBeUndefined()
      taken[how]()
      await vi.waitFor(async () => expect((await read()).state).toBe('needs'), { timeout: 5000, interval: 25 })
      closeThreadsDb()
      expect(asks(await read())).toEqual(was)
      // His words stay on the thread and say they were taken back.
      expect((await read()).messages.at(-1)).toMatchObject({ text: words, delivery: { state: 'dropped', withdrawn: true } })
      // And he can answer it again.
      await send('Steel spirals', 'qm-take-back-2', 22)
      expect((await read()).state).toBe('working')
    })
  }

  it('a row that left because the agent read it opens nothing', async () => {
    await send('Bamboo canes')
    bus.emit(EventNames.SESSION_QUEUE_LEFT, { sessionId: SID, messageIds: [ROW], exits: { [ROW]: { step: 'read' } } }, ['main-ai'], { source: 'test' })
    await send('And the soil too?', 'qm-take-back-3', 21)
    taken.discard('qm-take-back-3')
    taken.discard('qm-of-nothing')
    await new Promise((r) => setImmediate(r))
    await store.patchThread(NODE, ID, { title: 'Tomato stakes' }, 'human')
    expect((await read()).state).toBe('working')
  })

  for (const [order, rows] of [['the choice first', [ROW, 'qm-take-back-4']], ['the later words first', ['qm-take-back-4', ROW]]] as const) {
    it(`words he sent after it go or stand with it, ${order}: his decision is back once nothing of his is on its way`, async () => {
      const was = asks(await read())
      await send('Bamboo canes')
      await send('Tie them loosely', 'qm-take-back-4', 21)
      await store.noteWordsTakenBack(NODE, rows[0]!)
      expect((await read()).state, 'the other one still goes').toBe('working')
      await store.noteWordsTakenBack(NODE, rows[1]!)
      expect(asks(await read())).toEqual(was)
    })
  }

  it('his answer to the task\'s own question the card shows: the question is unanswered again', async () => {
    closeThreadsDb()
    const { ask: _a, askId: _i, needsAt: _n, options: _o, ...plain } = card
    await fsp.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await seed([{ ...plain, state: 'answered', reportAsk: { id: 'ask-report-1', at: at(6), ask: 'Bamboo canes or steel spirals?', options: ['Bamboo canes', 'Steel spirals'] } }])
    const was = asks(await read())
    await send('Bamboo canes')
    expect(repliedSinceAsk(await read(), at(6))).toBe(true)
    await store.noteWordsTakenBack(NODE, ROW)
    expect(repliedSinceAsk(await read(), at(6))).toBe(false)
    expect(asks(await read())).toEqual(was)
    // Two of his in a row, both taken back: as it stood before the first.
    await send('Bamboo canes', 'qm-take-back-5', 22)
    await send('Tie them loosely', 'qm-take-back-6', 23)
    await store.noteWordsTakenBack(NODE, 'qm-take-back-6')
    await store.noteWordsTakenBack(NODE, 'qm-take-back-5')
    expect(asks(await read())).toEqual(was)
  })

  it('words of the node after it stand', async () => {
    await send('Bamboo canes')
    await store.patchThread(NODE, ID, { state: 'answered', reply: 'The canes are in and tied.' }, `task:${NODE}`)
    const was = await read()
    await store.noteWordsTakenBack(NODE, ROW)
    const now = await read()
    expect(asks(now)).toEqual(asks(was))
    expect(now.reply).toBe('The canes are in and tied.')
  })
})
