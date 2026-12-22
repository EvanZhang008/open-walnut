/**
 * His Undo of one Acknowledge where the card is no longer his to take back (thread-ack-undo.ts): a
 * press the same write merged away (a join that waited on his decision) is never recorded and its Undo
 * is refused; a thread merged or moved since keeps no record in any of its forms; a record out of reach
 * leaves what is stored on the next write of the node, on both stores; an Undo puts a title back only
 * through the same cleaning every title write gets; a drop beside his read is no press to record. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ack-undo-gone'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, readNodeForCheck, threadsDb } from '../../../src/core/org/threads-db.js'
import { _forgetThreadsSyncForTesting } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { moveThreadIn, moveThreadOut, normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { mergedRecord } from '../../../src/core/org/thread-merged-record.js'
import { ACK_UNDO_MS, undoPress, withoutStaleRecords } from '../../../src/core/org/thread-ack-undo.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setJoinLater, setOneMatter } from '../../../src/core/org/thread-one-matter.js'

const NODE = 'node-ack-undo-gone'
const BY = `task:${NODE}` as const
const T0 = Date.now()
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString()
const A = 'th-000000b80001'
const B = 'th-000000b80002'
const M1 = 'tm-b80001'
const GONE = /Too late to undo/

/** A open: the node's own post, which it works on. B: the node's question to him, which it asked to join into A once he decides. */
const threadA = () => ({
  id: A, title: 'Greenhouse vents', titled: true, state: 'working', createdAt: ago(40), updatedAt: ago(30), by: BY,
  opener: { text: 'The vent schedule for the frost week', at: ago(40), from: 'task', by: BY }, messages: [],
})
/** A card with his answered question on it (the title and stay cases). */
const asked = (title = 'Greenhouse vents') => ({
  id: A, title, titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(30), by: BY,
  messages: [{ id: M1, at: ago(40), text: `${title}\nShould the vents stay open at night?`, via: 'chat', answer: { text: 'Until the frost comes.', at: ago(35), part: true } }],
})
const threadB = () => ({
  id: B, title: 'Vents at night', titled: true, state: 'needs', ask: 'Open the north vent tonight?', reply: 'Frost after midnight.', replyAt: ago(20), reply_by: BY,
  createdAt: ago(20), updatedAt: ago(20), by: BY, needsAt: ago(20), messages: [],
  opener: { text: 'The north vent at night', at: ago(20), from: 'task', by: BY },
  // `asked`: the node's own word (a mark with no turn and no `asked` is given up since 2026-12-19, thread-join-due.ts `no_turn`).
  joinAfter: { into: A, at: ago(10), by: BY, asked: true },
})
/** A record of his press on the card, `min` minutes ago. */
const record = (min: number) => ({ at: ago(min), boxes: [], fields: { state: { was: 'answered', now: 'pending' } } })

async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const one = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
/** What the store holds for `id`, unread by any reader's view: the database row, or the JSON file. */
const stored = async (id: string): Promise<OrgThread> => {
  if (await useThreadsDb()) return readNodeForCheck(NODE).threads.find((t) => t.id === id)!
  const raw = JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), 'utf8')) as { threads: OrgThread[] }
  return raw.threads.find((t) => t.id === id)!
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_ack_stays: true, ack_means_known: true } })
})
afterEach(() => { setJoinLater(false); setOneMatter(false); vi.useRealTimers() })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('his Acknowledge that lets a waiting join merge the card away records nothing, and its Undo is refused', async () => {
    setOneMatter(true)
    setJoinLater(true)
    await seed([threadA(), threadB()])
    const pressed = await store.patchThread(NODE, B, { close: 'acked' }, 'human')
    // The same write made the join that waited on his decision: B is a merged record now.
    expect(pressed.mergedInto?.id).toBe(A)
    expect(pressed.ackUndo).toBeUndefined()
    expect((await stored(B)).ackUndo).toBeUndefined()
    const intoBefore = await one(A)
    expect(intoBefore.was).toEqual([B])
    await expect(store.patchThread(NODE, B, { unack: { at: new Date().toISOString() } }, 'human')).rejects.toThrow(GONE)
    // Nothing half undone: B stays merged, its words stay in A.
    expect((await one(B)).mergedInto?.id).toBe(A)
    expect((await one(A)).messages).toEqual(intoBefore.messages)
  })

  it('a record out of reach leaves what is stored at the next write of the node, whichever thread it changed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    await seed([{ ...asked(), ackUndo: [record(ACK_UNDO_MS / 60_000 - 1)] }, { ...threadB(), joinAfter: undefined }])
    // Read while in reach (the database imports the file with it).
    expect((await one(A)).ackUndo).toHaveLength(1)
    vi.setSystemTime(Date.now() + 2 * 60_000)
    await store.patchThread(NODE, B, { watch: true }, 'human')
    expect((await stored(A)).ackUndo).toBeUndefined()
  })

})

describe('a title stored with a code before the rule that hides it (a database row of an older build)', () => {
  it('a press his Undo puts back never writes the code back into the title, nor keeps it in its record', async () => {
    _resetThreadsBackendForTesting(true)
    const CODE = '739204'
    await seed([asked()])
    await one(A)
    // The row as an older build left it: the code as the title, never read through today's cleaning.
    const row = threadsDb().prepare('SELECT body FROM threads WHERE node = ? AND id = ?').get(NODE, A) as { body: string }
    threadsDb().prepare('UPDATE threads SET body = ? WHERE node = ? AND id = ?').run(JSON.stringify({ ...JSON.parse(row.body), title: CODE }), NODE, A)
    _forgetThreadsSyncForTesting()
    expect((await stored(A)).title).toBe(CODE)
    const pressed = await store.patchThread(NODE, A, { ack_answers: [{ id: M1, at: ago(35) }], ack_skip_stale: true }, 'human')
    expect(pressed.title).not.toContain(CODE)
    expect(JSON.stringify((await stored(A)).ackUndo)).not.toContain(CODE)
    const back = await store.patchThread(NODE, A, { unack: { at: pressed.ackUndo!.at(-1)!.at, boxes: [M1] } }, 'human')
    expect(back.messages[0]!.readAt).toBeUndefined()
    expect(back.title).not.toContain(CODE)
    expect((await stored(A)).title).not.toContain(CODE)
  })
})

describe('readers while a press can be taken back', () => {
  it('share one object per stored version', async () => {
    await seed([{ ...asked(), ackUndo: [record(1)] }])
    const first = await store.readThreads(NODE)
    expect(first.threads[0]!.ackUndo).toEqual([{ at: record(1).at, boxes: [] }])
    expect(await store.readThreads(NODE)).toBe(first)
  })
})

describe('only his Acknowledge is a press to record', () => {
  it('a close of another kind (a drop) records nothing', async () => {
    await seed([asked()])
    const dropped = await store.patchThread(NODE, A, { ack_answers: [{ id: M1, at: ago(35) }], close: 'dropped' }, 'human')
    expect(dropped.closed?.how).toBe('dropped')
    expect(dropped.ackUndo).toBeUndefined()
  })
})

describe('an Undo refused because everything changed since', () => {
  it('drops that record, so no reader is offered its Undo again', async () => {
    const rec = record(1)
    await seed([{ ...asked(), ackUndo: [rec] }])
    expect((await one(A)).ackUndo).toHaveLength(1)
    await expect(store.patchThread(NODE, A, { unack: { at: rec.at } }, 'human')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })
    expect((await one(A)).ackUndo).toBeUndefined()
  })
})

describe('every form of a thread merged or moved away keeps no record and refuses its Undo', () => {
  const pressedA = () => ({ ...asked(), state: 'pending', ackUndo: [record(1)] }) as unknown as OrgThread
  const into = { id: 'th-000000b80009', title: 'Vents' }
  const out = moveThreadOut({ version: 1, taskId: NODE, threads: [pressedA()] }, A, { task: 'node-other', title: 'Other' }, BY, ago(0))
  // Each form, as its writer leaves it, with the record it may have carried from an older build.
  const forms: Array<[string, OrgThread]> = [
    ['the merged record', { ...mergedRecord(pressedA(), into, BY, ago(0)), ackUndo: [record(1)] } as OrgThread],
    ['the moved pointer', { id: A, title: 'Greenhouse vents', state: 'pending', messages: [], createdAt: ago(40), updatedAt: ago(0), by: BY, closed: { how: 'dropped', at: ago(0), by: BY, told: true }, movedTo: { task: 'node-other', title: 'Other', at: ago(0), by: BY, kind: 'work' }, ackUndo: [record(1)] } as unknown as OrgThread],
    ['the copy a move leaves behind', { ...out.file.threads[0]!, ackUndo: [record(1)] }],
  ]
  for (const [name, t] of forms) {
    it(`${name}: its Undo is refused`, () => {
      expect(undoPress(t, { at: record(1).at }).undone).toBe(false)
    })
  }
  it('the merged record and the moved pointer read from disk drop it', () => {
    const read = normalizeThreads({ version: 1, taskId: NODE, threads: forms.slice(0, 2).map(([, t]) => t) }, NODE).threads
    expect(read.map((t) => t.ackUndo)).toEqual([undefined, undefined])
  })
  it('a move takes none with it, and leaves none behind', () => {
    expect(out.file.threads[0]!.ackUndo).toBeUndefined()
    expect(moveThreadIn({ version: 1, taskId: 'node-other', threads: [] }, out.thread, { task: NODE, title: 'Node' }, BY, ago(0)).thread.ackUndo).toBeUndefined()
  })
  it('withoutStaleRecords keeps the same file when every record is in reach', () => {
    const file = { version: 1 as const, taskId: NODE, threads: [pressedA()] }
    expect(withoutStaleRecords(file)).toBe(file)
  })
})
