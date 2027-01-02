/**
 * Undo of his pick on a decision (src/core/org/thread-pick-back.ts), through the store on both backends:
 * - the question waits on him again with its options, and his message stays, marked taken back;
 * - a pick he had changed leaves no earlier pick standing;
 * - once the agent wrote, for as long as no other option can be pressed either, it is refused and his pick stands.
 * A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-pick-back'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { takePickBack } from '../../../src/core/org/thread-pick-back.js'
import { pickOf, repickOn, type RepickThread } from '../../../src/core/org/thread-repick.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'

let NODE = 'node-pick-back'
let n = 0
const ID = 'th-00000e1d0001', M1 = 'tm-00000e1d01', ASK = 'ask-roof'
const LABELS = ['Replace the sheet', 'Patch it', 'Leave it']
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const view = (t: OrgThread) => t as unknown as RepickThread
const askOf = (t: OrgThread): ThreadReply => (t.messages[0] as unknown as { replies: ThreadReply[] }).replies.find((r) => r.kind === 'ask')!
const picked = (t: OrgThread) => pickOf(askOf(t), view(t))?.label
const taken = (t: OrgThread) => t.messages.filter((m) => m.delivery?.withdrawn).map((m) => m.text)

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-pick-back-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    const asks = { ask: 'Patch the roof or replace the sheet?', askId: ASK }
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: [{
      id: ID, title: 'The shed roof', titled: true, state: 'needs', createdAt: ago(60), updatedAt: ago(30), by: 'agent', ...asks, needsAt: ago(30),
      reply: 'A patch lasts one winter.', replyAt: ago(30), options: LABELS.map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [{ id: M1, at: ago(60), text: 'the shed roof leaks again', via: 'chat', req: 1, round: 'A',
        replies: [{ name: 'A1', id: 'rp-00000e1d01', at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', text: 'A patch lasts one winter.', options: LABELS, by: `task:${NODE}`, ...asks }] }],
    } as unknown as OrgThread] } }))
  })
  const pick = async (text: string, box?: { re: string; replies: string[] }) =>
    (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, threadId: ID, key: `qm-${n}-${text}`, ...(box ? { box } : { press: { ask: ASK, pick: text } }) } as never))!.commit({ told: false })
  const asksAgain = (t: OrgThread) => {
    expect(t).toMatchObject({ state: 'needs', askId: ASK, ask: 'Patch the roof or replace the sheet?' })
    expect(t.options?.map((o) => o.label)).toEqual(LABELS)
    expect(askOf(t).acted).toBeUndefined()
    expect(picked(t)).toBeUndefined()
  }

  it('the question waits on him again, and his message stays, marked taken back', async () => {
    await pick('Patch it')
    expect(picked(await read())).toBe('Patch it')
    expect(await takePickBack(NODE, ID, ASK)).toMatchObject({ undone: true })
    const t = await read()
    asksAgain(t)
    expect(taken(t)).toEqual(['Patch it'])
  })

  it('a pick he had changed: none of them stands', async () => {
    await pick('Replace the sheet')
    await pick('Patch it', repickOn(view(await read()), ASK)!)
    expect(await takePickBack(NODE, ID, ASK)).toMatchObject({ undone: true })
    const t = await read()
    asksAgain(t)
    expect(taken(t)).toEqual(['Replace the sheet', 'Patch it'])
  })

  it('another option after it is his pick, and a second Undo takes that one back', async () => {
    await pick('Patch it')
    await takePickBack(NODE, ID, ASK)
    await pick('Leave it')
    expect(picked(await read())).toBe('Leave it')
    expect(await takePickBack(NODE, ID, ASK)).toMatchObject({ undone: true })
    asksAgain(await read())
  })

  it('once the agent wrote, it is refused and his pick stands', async () => {
    await pick('Patch it')
    await store.patchThread(NODE, ID, { state: 'working', reply: 'The patch is ordered.' }, `task:${NODE}`)
    const before = await read()
    expect(await takePickBack(NODE, ID, ASK)).toMatchObject({ undone: false })
    expect(await read()).toEqual(before)
    expect(picked(before)).toBe('Patch it')
  })

  it('with nothing picked it changes nothing', async () => {
    const before = await read()
    expect(await takePickBack(NODE, ID, ASK)).toMatchObject({ undone: false })
    expect(await read()).toEqual(before)
  })
})
