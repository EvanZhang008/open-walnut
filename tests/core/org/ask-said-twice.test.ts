/**
 * A decision and a reply that says it again, in one turn of the node (src/core/org/thread-covered.ts withSaidByAsk,
 * ask-beside-reply.ts; 2026-12-25), in both stores. The turn end itself: tests/e2e/ask-said-twice.test.ts. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-said-twice'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { messagesOn } from '../../helpers/numbered-threads.js'
import { besideAskNote, besideLine } from '../../../src/core/org/ask-beside-reply.js'
import { decisionNote } from '../../../src/core/org/reply-card-told.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { writeSaidByAsk } from '../../../src/core/org/thread-covered.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

let NODE = 'node-said-twice', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c03'
const NOW = Date.parse('2026-12-25T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const OLD = 'The bed is marked out.', NEWS = 'The pear bed is dug, its clay holds water.', DECISION = 'Clay holds water in the pear bed: break it by hand, or hire the digger?'
/** The line that put the decision: its session, and when its turn began. */
const LINE = { covers: true, sid: SID, since: ago(10) }
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const all = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies)
const acts = async (id: string) => (await all(id)).map((x) => [x.text, x.acted?.how ?? null])
/** The node's own session writes, `min` minutes ago. */
const write = (id: string, patch: ThreadPatch, min: number) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, patch, `task:${NODE}`, { sid: SID } as never) }
const ask = (id: string, min: number) => write(id, { state: 'needs', ask: 'By hand or digger?', reply: DECISION, options: [{ label: 'By hand' }, { label: 'Hire the digger' }], user_kind: 'user_own', user_kind_why: 'The digger costs him money.' } as never, min)

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-said-twice-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the pear bed?', via: 'chat', at: ago(60) })).thread.id
    await write(id, { state: 'answered', reply: OLD }, 50)
  })

  it('the receipt names what this turn wrote, and the call it gives leaves the decision alone to read', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    await ask(id, 4)
    const at = (await all(id)).find((r) => r.text === NEWS)!.at
    const note = besideAskNote(await read(id), ago(10), NOW)!
    expect(note).toContain(`2 messages of the same Request to read`)
    expect(note).toContain(`${at} "${NEWS}"`)
    const { covers } = JSON.parse(/thread_update (\{.*?\})/.exec(note)![1]!) as { covers: string }
    expect(covers).toBe(`#1 ${at}`)
    await write(id, { covers }, 3)
    expect(await acts(id)).toEqual([[OLD, 'done'], [NEWS, 'done'], [DECISION, null]])
    expect(besideAskNote(await read(id), ago(10), NOW)).toBeUndefined()
    expect((await read(id)).state).toBe('needs')
  })

  it('an unread reply of an earlier turn is told too, once: as the decision is put, never in a later turn', async () => {
    await ask(id, 4)
    expect(besideAskNote(await read(id), ago(10), NOW)).toContain(`a message of the same Request to read, and he should read one: ${ago(50)} "${OLD}"`)
    expect(besideAskNote(await read(id), ago(3), NOW)).toBeUndefined()
    await write(id, { covers: ago(50), state: 'needs', decision: 'same', reply: `${DECISION} ${OLD}` }, 3)
    expect((await acts(id))[0]).toEqual([OLD, 'done'])
    expect(messagesOn(await read(id), new Date().toISOString())).toEqual([[OLD, 'acknowledged'], [`${DECISION} ${OLD}`, 'decide']])
  })

  it('no decision: the receipt says nothing', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 3)
    expect(besideAskNote(await read(id), ago(10), NOW)).toBeUndefined()
  })

  it('an unread reply under another Request is not named and stays, by the call and by covers="yes" on a line', async () => {
    const OTHER = 'The gate latch sticks when it rains.'
    vi.setSystemTime(NOW - 40 * 60_000)
    const gate = (await store.fileThreadMessage(NODE, { text: 'And the gate?', via: 'follow-up', at: ago(40), threadId: id, readsNothing: true } as never)).message.id
    await store.setThreadAnswers(NODE, new Map([[gate, { text: OTHER, at: ago(35), part: true, sid: SID }]]))
    vi.setSystemTime(NOW - 30 * 60_000)
    await store.fileThreadMessage(NODE, { text: 'Dig the pear bed then.', via: 'follow-up', at: ago(30), threadId: id, readsNothing: true } as never)
    await write(id, { state: 'answered', reply: NEWS }, 20)
    await ask(id, 4)
    vi.setSystemTime(NOW)
    const note = besideAskNote(await read(id), ago(10), NOW)!
    expect(note).toContain(NEWS)
    for (const not of [OTHER, OLD]) expect(note).not.toContain(not)
    expect(await besideLine(NODE, id, LINE)).toBeUndefined()
    const now = new Map((await acts(id)) as Array<[string, string | null]>)
    expect([OLD, OTHER, NEWS, DECISION].map((x) => now.get(x))).toEqual([null, null, 'done', null])
  })

  it('a line that left covers out is told with what he still reads there; what another task wrote is never taken by it', async () => {
    await ask(id, 4)
    vi.setSystemTime(NOW)
    const [thread, , note] = (await besideLine(NODE, id, { ...LINE, covers: false }))!
    expect([thread, note.includes(OLD)]).toEqual([id, true])
    expect((await acts(id))[0]).toEqual([OLD, null])
    // Another session of the task wrote it: this one may never have seen it.
    expect((await besideLine(NODE, id, { ...LINE, sid: 'sess-other' }))![2]).toContain(OLD)
    expect((await acts(id))[0]).toEqual([OLD, null])
    expect(await besideLine(NODE, id, LINE)).toBeUndefined()
    expect((await acts(id))[0]).toEqual([OLD, 'done'])
  })

  it("what a card line of this session wrote is taken off; one of another session of the task, or with no session on record, stays his to read", async () => {
    await updateConfig({ experimental: { reply_turn_threads: true } } as never)
    const line = (min: number, reply: string, turn: Parameters<typeof writtenByTurn>[0]) => { vi.setSystemTime(NOW - min * 60_000); return writtenByTurn(turn, () => store.patchThread(NODE, id, { state: 'answered', reply }, `task:${NODE}`)) }
    await line(9.98, NEWS, { sid: SID, at: ago(10), row: 'msg-a1' })
    await ask(id, 4)
    vi.setSystemTime(NOW)
    expect(await besideLine(NODE, id, LINE)).toBeUndefined()
    expect((await acts(id)).slice(0, 2)).toEqual([[OLD, 'done'], [NEWS, 'done']])
    // A moment after this one's last turn ended, and it never saw the words (2026-12-29: they were taken off, unread).
    for (const [words, turn] of [['Do not dig: a pipe runs there.', { sid: 'sess-other', at: ago(9.9), row: 'msg-b1' }], ['The digger is rented out until Monday.', null]] as const) {
      await line(9.9, words, turn)
      await ask(id, 2)
      vi.setSystemTime(NOW)
      expect((await besideLine(NODE, id, LINE))![2]).toContain(words)
      expect((await acts(id)).find(([text]) => String(text).includes(words))?.[1]).toBeNull()
    }
  })

  it('the long call names its Request alone too: a newer message of another one neither refuses it nor goes', async () => {
    const OTHER = 'The gate latch sticks when it rains.'
    vi.setSystemTime(NOW - 40 * 60_000)
    const gate = (await store.fileThreadMessage(NODE, { text: 'And the gate?', via: 'follow-up', at: ago(40), threadId: id, readsNothing: true } as never)).message.id
    await store.setThreadAnswers(NODE, new Map([[gate, { text: OTHER, at: ago(35), part: true, sid: SID }]]))
    vi.setSystemTime(NOW - 30 * 60_000)
    await store.fileThreadMessage(NODE, { text: 'Dig the pear bed then.', via: 'follow-up', at: ago(30), threadId: id, readsNothing: true } as never)
    await write(id, { state: 'answered', reply: NEWS }, 20)
    await ask(id, 4)
    // The other one came after the message the note names.
    await store.rewriteThreads(NODE, (f: unknown) => ({ file: JSON.parse(JSON.stringify(f).replaceAll(ago(35), ago(2))), ids: new Set([id]) }) as never)
    const covers = /"covers":"([^"]+)"/.exec(besideAskNote(await read(id), ago(10), NOW)!)![1]!
    expect(covers).toMatch(new RegExp(`^#\\d+ ${ago(20).replaceAll('.', '\\.')}$`))
    await write(id, { state: 'needs', decision: 'same', reply: `${DECISION} ${NEWS}`, covers } as never, 1)
    const now = new Map((await acts(id)) as Array<[string, string | null]>)
    expect([now.get(NEWS), now.get(OTHER)]).toEqual(['done', null])
  })

  it('a decision that is up stays told as up when the look beside it fails', async () => {
    await ask(id, 4)
    const fails = vi.spyOn(store, 'readThreads').mockRejectedValue(new Error('disk'))
    try { expect(await besideLine(NODE, id, LINE)).toBeUndefined() } finally { fails.mockRestore() }
  })

  it('a note of both kinds says which decision was not written and which only has more to read beside it', () => {
    const [head, more] = decisionNote(['th-a: no options'], ['Beside this decision on th-b he still has a message']).split('Written, with messages he has to read beside it:')
    expect([head!.includes('th-a'), head!.includes('th-b'), more!.includes('th-b')]).toEqual([true, false, true])
  })

  it('one another task wrote there while the session wrote its decision stays his to read, and is told', async () => {
    const LATE = 'The digger is rented out until Monday.'
    await write(id, { state: 'answered', reply: NEWS }, 20)
    vi.setSystemTime(NOW - 5 * 60_000)
    await store.patchThread(NODE, id, { reply: LATE }, 'task:node-shop', { sid: 'sess-shop' } as never)
    await ask(id, 4)
    vi.setSystemTime(NOW)
    const [, , note] = (await besideLine(NODE, id, LINE))!
    expect([note.includes(LATE), note.includes(NEWS)]).toEqual([true, true])
    const now = new Map((await acts(id)) as Array<[string, string | null]>)
    expect([OLD, NEWS, LATE].map((x) => now.get(x))).toEqual([null, null, null])
  })

  it('the reply that says the decision again is held by it; one before it stays his to read, and nothing is gone', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    await ask(id, 4)
    const replies = await all(id), at = replies.find((r) => r.text === NEWS)!.at, asked = replies.find((r) => r.kind === 'ask')!
    await writeSaidByAsk(NODE, [{ thread: id, at }])
    expect(await acts(id)).toEqual([[OLD, null], [NEWS, 'done'], [DECISION, null]])
    expect((await all(id)).find((r) => r.text === NEWS)!.acted).toMatchObject({ how: 'done', in: asked.at })
    const t = await read(id)
    await writeSaidByAsk(NODE, [{ thread: id, at }])
    expect(await read(id)).toEqual(t)
  })

  it('with no decision waiting nothing is held', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    const t = await read(id)
    await writeSaidByAsk(NODE, [{ thread: id, at: (await all(id)).find((r) => r.text === NEWS)!.at }])
    expect(await read(id)).toEqual(t)
  })
})
