/**
 * The card line's word on its reply through the store's three doors (experiment threads_reply_said;
 * src/core/org/threads-store.ts WriteOpts.said: setThreadAnswers, writeOwnThreads, patchThread), on
 * both backends (the database may run a write's step again, C18): with the switch on each door's
 * words are filed with the line's kind and marked said; with it off the layer never hears the word
 * and files by the rule as before, whatever the door hands it (the brake is the store's). Long holding
 * words are the case that differs: the rule reads them as news, the line as holding words (C1). The
 * switch is in force only with the reply as the card (threads_reply_is_card, reply-said-switch.ts), so
 * the reply as the card is on here, and a test turns it off. A place the store refused goes to the
 * door's own list (WriteOpts.saidOut). A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-said-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { replySaidNow, setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import type { SaidRefusal } from '../../../src/core/org/thread-requests-said.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { saidOfLines, type SaidLine } from '../../../src/core/org/reply-said.js'
import { readCardTags } from '../../../src/lib/card-tag.js'

let NODE = 'node-said'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const kinds = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies.map((x) => [x.name, x.kind, x.said ?? false]))
const LONG_HOLDING = 'Still on it: beds 1 to 3 are heavy clay, so I am checking whether 15 cm still holds for tulip bulbs in clay before I give you the depth to plant at.'
const by = () => `task:${NODE}` as const
const working = (thread: string): SaidLine[] => [{ thread, kind: 'working' }]
/**
 * The reply as the card in force: it needs card lines and one matter on too (reply-is-card-switch.ts),
 * and in the config, which the store reads again as it files his message (fileThreadMessage).
 */
async function replyIsCard(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on)
}

afterAll(async () => {
  setThreadsRequests(false)
  setReplySaid(false)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-said-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
    setReplySaid(true)
    await replyIsCard(true)
  })
  const asked = () => store.fileThreadMessage(NODE, { text: 'How deep do the tulip bulbs go?', via: 'chat', at: ago(30) })

  describe.each([['on', true, 'working', true], ['off', false, 'update', false]] as const)('switch %s', (_s, on, kind, marked) => {
    beforeEach(() => setReplySaid(on))

    it('setThreadAnswers: the line\'s part', async () => {
      const q = await asked()
      await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: working(q.thread.id) })
      expect(await kinds(q.thread.id)).toEqual([['A1', kind, marked]])
    })

    it('writeOwnThreads: the line\'s state and summary', async () => {
      const q = await asked()
      await store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'working', reply: LONG_HOLDING } }], opens: [] }), by(), undefined, undefined, undefined, undefined, working(q.thread.id))
      expect(await kinds(q.thread.id)).toEqual([['A1', kind, marked]])
    })

    it('patchThread: a line\'s write through thread_update\'s door', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'working', reply: LONG_HOLDING }, by(), undefined, { said: working(q.thread.id) })
      expect(await kinds(q.thread.id)).toEqual([['A1', kind, marked]])
    })
  })

  it.each([['on', true, 'update', true], ['off', false, 'working', false]] as const)('C2, switch %s: short news on an update line is an update reply, the thread still working', async (_s, on, kind, marked) => {
    setReplySaid(on)
    const q = await asked()
    // The line as the turn's end reads it, and the word it hands every door (reply-card.ts saidLinesNow).
    const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="update"/>`, { said: true }).cards)
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Bed 3 planted.', at: ago(29), part: true, interim: true }]]), { said })
    expect(await kinds(q.thread.id)).toEqual([['A1', kind, marked]])
  })

  it('C4: a place each of three doors refused goes to the list each door was handed, once per write; the reply is filed by the rule', async () => {
    const q = await asked()
    const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="answered" continues="#9"/>`, { said: true }).cards)
    const saidOut: SaidRefusal[] = []
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Fifteen centimetres, pointed end up.', at: ago(29), part: true }]]), { said, saidOut })
    expect(saidOut.map((r) => [r.thread, r.what, r.code])).toEqual([[q.thread.id, 'continues', 'unknown']])
    expect(saidOut[0]!.text).toContain(`#9 is no request of ${q.thread.id}; its requests: #1`)
    await store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'answered', reply: 'Fifteen centimetres, pointed end up.' } }], opens: [] }), by(), undefined, undefined, undefined, { refused: [], said: saidOut }, said)
    expect(await kinds(q.thread.id)).toEqual([['A1', 'answer', true]])
    await store.patchThread(NODE, q.thread.id, { reply: 'Fifteen centimetres, pointed end up, in every bed.' }, by(), undefined, { said, saidOut })
    expect(saidOut.map((r) => r.code)).toEqual(['unknown', 'unknown', 'unknown'])
    // A door handed no list hears nothing of it, and the write is the same.
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Fifteen centimetres, pointed end up, in clay too.', at: ago(28), part: true }]]), { said })
    expect(saidOut).toHaveLength(3)
  })

  it('with the switch off a place is never checked: nothing is refused', async () => {
    setReplySaid(false)
    const q = await asked()
    const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="answered" continues="#9"/>`, { said: true }).cards)
    const saidOut: SaidRefusal[] = []
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Fifteen centimetres, pointed end up.', at: ago(29), part: true }]]), { said, saidOut })
    expect(saidOut).toEqual([])
  })

  it('on with the reply not the card: the switch is not in force, the reader refuses the attributes and the store files by the rule', async () => {
    await replyIsCard(false)
    expect(replySaidNow()).toBe(false)
    // The line reader of every server door: continues is not an attribute it knows.
    expect(readCardTags('<walnut-card thread="th-00000000c1" state="answered" continues="#1"/>', cardReadNow(false)).cards).toEqual([])
    const q = await asked()
    const saidOut: SaidRefusal[] = []
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: [{ thread: q.thread.id, kind: 'working', reqs: [9] }], saidOut })
    expect(await kinds(q.thread.id)).toEqual([['A1', 'update', false]])
    expect(saidOut).toEqual([])
    await replyIsCard(true)
    expect(replySaidNow()).toBe(true)
  })

  it('a door that hands no word files by the rule as before, with the switch on', async () => {
    const q = await asked()
    await store.patchThread(NODE, q.thread.id, { state: 'working', reply: LONG_HOLDING }, by())
    expect(await kinds(q.thread.id)).toEqual([['A1', 'update', false]])
  })

  it('with requests off nothing is numbered, the word or not', async () => {
    setThreadsRequests(false)
    const q = await asked()
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: working(q.thread.id) })
    const t = await read(q.thread.id)
    expect(t.messages[0]!.req).toBeUndefined()
    expect(t.messages[0]!.answer?.text).toBe(LONG_HOLDING)
  })
})
