/**
 * Compact, the write (experiment threads_compact, src/core/org/thread-compact-run.ts), on a real
 * threads file with no server, after review round 1:
 *
 *   S4  Undo is kept on the thread, not in the process: a file that says "undone" (as a process that
 *       has since restarted left it) keeps Walnut's own run off those replies; he may always ask himself;
 *   C4  (round 2) a reply that comes after an Undo does not void it: the run counts only the replies
 *       outside the ones he undid, combines when those alone are enough, and its record names only
 *       them; the memory goes once none of the replies he undid is unread;
 *   C5  (round 2) only his own ask for that one thread goes over the memory: a run of the whole node
 *       and a session's ask skip with `undone`, and the count of a preview leaves the thread out;
 *   C6  (round 2) each `compacted` row carries the `at` of the record the run wrote;
 *   R1  a record whose newest part he read is replaced by the next run, never kept beside a second;
 *   R2  the write checks the words too: a reply written anew at the same time while the model read
 *       is not written under words that were read from the old ones;
 *   S5  a caller's deadline that ran out writes nothing: the thread is left for the next run;
 *   N1  what is off is named, switch by switch;
 *   N2  an Undo that names another record than the stored one changes nothing.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-compact-run'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { withAnswerBy } from '../../../src/lib/answer-by.js'
import { COMPACT_ASKED_MIN, COMPACT_AUTO_MIN, compactDrawn, compactParts, partRef, undoneRecord, withoutCompact, type CompactThread, type ThreadCompact } from '../../../src/core/org/thread-compact.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { COMPACT_NEEDS, THREADS_OFF_WHY, compactNode, compactOffWhy, compactOn, compactRunCounts, undoCompact } from '../../../src/core/org/thread-compact-run.js'

const NODE = 'node-compact-run'
const MOMENT = '2026-12-01T00:00:00.000Z'
const T0 = Date.now() - 6 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const BEDS = 'th-0000000cb001', SHED = 'th-0000000cb002', POND = 'th-0000000cb003', HEDGE = 'th-0000000cb004'
const mid = (t: string, n: number) => `tm-${t.slice(-4)}00000${n}`

/** His message `n` of thread `t`, asked at minute `min`, with the node's answer a minute later (or none); `read`: he read it. */
const q = (t: string, n: number, min: number, asked: string, said?: string, read = false) => ({
  id: mid(t, n), at: at(min), text: asked, via: 'chat', readsNothing: true,
  ...(said ? { answer: { text: said, at: at(min + 1), part: true } } : {}), ...(read ? { readAt: at(min + 2) } : {}),
})
const thread = (id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(200), by: 'task:lead', messages, ...extra,
}) as unknown as OrgThread

/** The raised beds thread: three replies he has not read, and a fourth question still waiting. */
const beds = (extra: Record<string, unknown> = {}) => thread(BEDS, 'Raised beds', [
  q(BEDS, 1, 10, 'Are the raised beds filled?', 'Two of the beds are filled.'),
  q(BEDS, 2, 20, 'And the third?', 'Correction: only one bed is filled, the soil ran out.'),
  q(BEDS, 3, 30, 'Is it done now?', 'All beds are filled now, with 40 bags of soil.'),
  q(BEDS, 4, 40, 'Are they planted?'),
], extra)

async function seed(...threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const stored = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const view = (t: OrgThread) => t as unknown as CompactThread
const refsOf = (t: OrgThread) => compactParts(view(t), new Set(), Date.now()).map(partRef)
const drawn = async (id: string) => { const all = (await store.readThreads(NODE)).threads; return compactDrawn(view(all.find((t) => t.id === id)!), sharedAnswers(all), Date.now(), true) }
const answer = (messageId: string, text: string) => store.setThreadAnswers(NODE, new Map([[messageId, { text, at: new Date().toISOString() }]]))
const auto = () => compactNode(NODE, { min: COMPACT_AUTO_MIN, by: 'agent', auto: true })
/** His ask: for one thread it is his own (the thread menu's Compact); with none, a run of the whole node. */
const asked = (only?: string) => compactNode(NODE, { min: COMPACT_ASKED_MIN, by: 'human', ...(only ? { only, own: true } : {}) })
/** One `compacted` row as a run answers it: the record's own time with it (C6). */
const row = (thread: string, title: string, parts: number, model = false) => ({ thread, title, parts, model, at: expect.any(String) })
/** He read these messages' replies elsewhere (a write as his Acknowledge of each leaves it: the read mark alone). */
const readReplies = (thread: string, ns: readonly number[]) => store.writeThreadsFor(NODE, (cur) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === thread ? { ...t, messages: t.messages.map((m) => (ns.some((n) => m.id === mid(thread, n)) ? { ...m, readAt: new Date().toISOString() } : m)) } : t)) },
  out: true,
}))

/** The hedge thread: six questions, the first `answered` of them answered and not read. */
const HEDGE_SAID = [
  'The north side of the hedge is trimmed.',
  'The south side is trimmed too.',
  'The clippings are on the compost.',
  'The gap by the gate is planted with 4 hornbeams.',
  'The new plants are watered and staked.',
  'The hedge is done: trimmed, planted and mulched.',
]
const hedge = (answered: number, extra: Record<string, unknown> = {}) => thread(HEDGE, 'Hedge', HEDGE_SAID.map((said, i) => q(HEDGE, i + 1, (i + 1) * 10, `Hedge question ${i + 1}?`, i < answered ? said : undefined)), extra)
const ALL_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true }
/** A switch as the words name it: its name and its config.yaml key (a part of Threads has no row in Settings). */
const nameOf = (id: string) => `"${EXPERIMENTAL_FEATURES.find((f) => f.id === id)!.name}" (experimental.${id}: true)`

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: ALL_ON })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setAuditReadOverride('compact', null)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('S4: Undo is kept on the thread', () => {
  it('compact, undo: what is left is the undone memory and nothing else; Walnut\'s own run leaves those replies alone', async () => {
    await seed(beds())
    const before = await stored(BEDS)
    const ran = (await auto()).compacted
    expect(ran).toEqual([row(BEDS, 'Raised beds', 3)])
    const record = (await stored(BEDS)).compact!
    // C6: the row names the record it wrote.
    expect(ran[0]!.at).toBe(record.at)
    expect(record).toMatchObject({ parts: refsOf(before), by: 'agent', auto: true, model: false, text: 'All beds are filled now, with 40 bags of soil.' })
    expect(record.undone).toBeUndefined()

    expect(await undoCompact(NODE, BEDS, 'human')).toBe('undone')
    const now = await stored(BEDS)
    // The one field that differs from the thread before the compact: `compact`, now the memory of the Undo.
    expect(now.compact).toEqual({ text: '', parts: record.parts, at: expect.any(String), by: 'human', undone: true })
    expect(withoutCompact(now)).toEqual(before)
    expect(await drawn(BEDS)).toBeNull()
    // A second Undo has nothing to take.
    expect(await undoCompact(NODE, BEDS, 'human')).toBe('none')

    const again = await auto()
    expect(again).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'undone' }] })
    expect((await stored(BEDS)).compact).toEqual(now.compact)
  })

  it('after a restart: a process that never saw the Undo reads it from the file and still leaves the replies alone', async () => {
    // The file as a server that has since stopped left it: the undone memory is all there is of the Undo.
    const plain = beds()
    const left = undoneRecord({ text: 'Combined.', parts: refsOf(plain), at: at(100), by: 'agent', auto: true }, at(120), 'human')
    await seed(beds({ compact: left }))
    expect((await stored(BEDS)).compact).toEqual(left)
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'undone' }] })
    expect((await stored(BEDS)).compact).toEqual(left)

    // A new reply arrives: his Undo still stands. One reply outside what he undid is nothing to combine.
    await answer(mid(BEDS, 4), 'Planted with beans and peas.')
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'undone' }] })
    expect((await stored(BEDS)).compact).toEqual(left)
    expect(await drawn(BEDS)).toBeNull()
  })

  it('he asks himself on replies he undid: combined, his, and the memory is gone', async () => {
    const plain = beds()
    await seed(beds({ compact: undoneRecord({ text: 'Combined.', parts: refsOf(plain), at: at(100), by: 'agent', auto: true }, at(120), 'human') }))
    expect((await asked(BEDS)).compacted).toEqual([row(BEDS, 'Raised beds', 3)])
    const now = await stored(BEDS)
    expect(now.compact).toMatchObject({ by: 'human' })
    expect(now.compact!.undone).toBeUndefined()
    expect(now.compact!.auto).toBeUndefined()
    expect(now.compact!.apart).toBeUndefined()
  })

  it('nothing of an Undo is kept in the process: the run module holds no table of undone compacts', async () => {
    const src = (await fsp.readFile(path.resolve(__dirname, '../../../src/core/org/thread-compact-run.ts'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/new (?:Map|Set|WeakMap)\b/)
    expect(src).toMatch(/undoneRecord\(/)
    expect(src).toMatch(/compactPlan\(/)
  })
})

describe('C4: a reply that comes after his Undo does not void it', () => {
  it('three combined by itself, Undo, a fourth reply: nothing is combined; three new ones: only they are, the undone ones a box each', async () => {
    await seed(hedge(3))
    const first = (await auto()).compacted
    expect(first).toEqual([row(HEDGE, 'Hedge', 3)])
    const undid = (await stored(HEDGE)).compact!.parts
    expect(await undoCompact(NODE, HEDGE, 'human', first[0]!.at)).toBe('undone')

    // The node's next turn writes a fourth reply: one reply outside what he undid.
    await answer(mid(HEDGE, 4), HEDGE_SAID[3]!)
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'undone' }] })
    expect((await stored(HEDGE)).compact).toMatchObject({ undone: true, parts: undid })
    expect(await drawn(HEDGE)).toBeNull()
    // A fifth: two outside, still fewer than the run by itself combines.
    await answer(mid(HEDGE, 5), HEDGE_SAID[4]!)
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'undone' }] })
    expect((await stored(HEDGE)).compact).toMatchObject({ undone: true, parts: undid })

    // A sixth: the three new ones alone are enough. The record names only them and keeps the undone ones beside it.
    await answer(mid(HEDGE, 6), HEDGE_SAID[5]!)
    const second = (await auto()).compacted
    expect(second).toEqual([row(HEDGE, 'Hedge', 3)])
    const now = await stored(HEDGE)
    expect(now.compact).toMatchObject({ by: 'agent', auto: true, text: HEDGE_SAID[5], at: second[0]!.at })
    expect(now.compact!.undone).toBeUndefined()
    expect(now.compact!.parts.map((p) => p.id)).toEqual([4, 5, 6].map((n) => mid(HEDGE, n)))
    expect(now.compact!.apart).toEqual(undid)
    // What the page draws from: the record holds over its own three parts, and all six replies are
    // still unread boxes, so the three he undid are boxes of their own before the combined one.
    expect((await drawn(HEDGE))!.parts.map((p) => p.id)).toEqual([4, 5, 6].map((n) => mid(HEDGE, n)))
    expect(refsOf(now).map((p) => p.id)).toEqual([1, 2, 3, 4, 5, 6].map((n) => mid(HEDGE, n)))
    // Nothing was read by any of it.
    expect(now.messages.some((m) => m.readAt)).toBe(false)

    // The next run finds nothing more: the undone ones are not "new replies beside the record".
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'compacted' }] })
    expect((await stored(HEDGE)).compact).toEqual(now.compact)

    // He undoes the newer record too: the memory holds all six, and Walnut leaves all six alone.
    expect(await undoCompact(NODE, HEDGE, 'human', second[0]!.at)).toBe('undone')
    expect((await stored(HEDGE)).compact).toEqual({ text: '', parts: [...undid, ...now.compact!.parts], at: expect.any(String), by: 'human', undone: true })
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'undone' }] })
  })

  it('a reply he undid that the node wrote anew is a new reply: it counts outside the memory', async () => {
    const plain = hedge(5)
    // He undid replies 1 to 3; replies 4 and 5 came since.
    await seed(hedge(5, { compact: undoneRecord({ text: 'Combined.', parts: refsOf(plain).slice(0, 3), at: at(100), by: 'agent', auto: true }, at(120), 'human') }))
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'undone' }] })
    // The same turn end heard again with fuller words: reply 3 keeps its time and gets new words.
    await store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === mid(HEDGE, 3) ? { ...m, answer: { ...m.answer!, text: 'The clippings are on the compost, 6 barrows of them.' } } : m)) })) },
      out: true,
    }))
    expect((await auto()).compacted).toEqual([row(HEDGE, 'Hedge', 3)])
    const now = await stored(HEDGE)
    expect(now.compact!.parts.map((p) => p.id)).toEqual([3, 4, 5].map((n) => mid(HEDGE, n)))
    expect(now.compact!.apart!.map((p) => p.id)).toEqual([1, 2].map((n) => mid(HEDGE, n)))
  })

  it('the memory goes once none of the replies he undid is unread: an undone record goes whole', async () => {
    const left = undoneRecord({ text: 'Combined.', parts: refsOf(beds()), at: at(100), by: 'agent', auto: true }, at(120), 'human')
    await seed(beds({ compact: left }))
    // He reads two of the three: one is still unread, the memory stays.
    await readReplies(BEDS, [1, 2])
    expect(await auto()).toEqual({ compacted: [], skipped: [] })
    expect((await stored(BEDS)).compact).toEqual(left)
    // He reads the last: nothing of the memory is unread, a run takes it off, and nothing else of the thread moves.
    await readReplies(BEDS, [3])
    const before = await stored(BEDS)
    expect(await auto()).toEqual({ compacted: [], skipped: [] })
    const after = await stored(BEDS)
    expect(after.compact).toBeUndefined()
    expect(after).toEqual(withoutCompact(before))
  })

  it('a standing record that keeps undone replies beside it: once he read those, only `apart` goes', async () => {
    const all = refsOf(hedge(6))
    const standing: ThreadCompact = { text: HEDGE_SAID[5]!, parts: all.slice(3), at: at(150), by: 'agent', auto: true, model: false, apart: all.slice(0, 3) }
    await seed(hedge(6, { compact: standing }))
    expect((await stored(HEDGE)).compact).toEqual(standing)
    await readReplies(HEDGE, [1, 2])
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'compacted' }] })
    expect((await stored(HEDGE)).compact).toEqual(standing)
    await readReplies(HEDGE, [3])
    expect(await auto()).toEqual({ compacted: [], skipped: [{ thread: HEDGE, why: 'compacted' }] })
    const { apart: _gone, ...kept } = standing
    expect((await stored(HEDGE)).compact).toEqual(kept)
    expect((await drawn(HEDGE))!.parts).toHaveLength(3)
  })
})

describe('C5: only his own ask for that one thread goes over a compact he undid', () => {
  const undone = () => undoneRecord({ text: 'Combined.', parts: refsOf(beds()), at: at(100), by: 'agent', auto: true }, at(120), 'human')
  const shed = () => thread(SHED, 'Tool shed', [q(SHED, 1, 10, 'Is the shed tidy?', 'The shed is swept.'), q(SHED, 2, 20, 'Is the lock oiled?', 'The lock is oiled.')])
  const threads = async () => (await store.readThreads(NODE)).threads

  it('a run of the whole node (the Organize key, a session\'s run with no thread) skips it with `undone`; its preview does not count it', async () => {
    await seed(beds({ compact: undone() }), shed())
    // What a preview counts: the shed's two replies, never the beds' three.
    expect(compactRunCounts(await threads(), Date.now(), COMPACT_ASKED_MIN)).toEqual({ threads: 1, replies: 2 })
    expect(await asked()).toEqual({ compacted: [row(SHED, 'Tool shed', 2)], skipped: [{ thread: BEDS, why: 'undone' }] })
    expect((await stored(BEDS)).compact).toEqual(undone())
    expect(compactRunCounts(await threads(), Date.now(), COMPACT_ASKED_MIN)).toEqual({ threads: 0, replies: 0 })
    // `own` with no thread named is no ask for one thread.
    expect((await compactNode(NODE, { min: COMPACT_ASKED_MIN, by: 'human', own: true })).skipped).toContainEqual({ thread: BEDS, why: 'undone' })
    expect((await stored(BEDS)).compact).toEqual(undone())
  })

  it('a session\'s ask for that one thread skips it too; his own ask from the thread\'s menu still combines', async () => {
    await seed(beds({ compact: undone() }))
    expect(await compactNode(NODE, { min: COMPACT_ASKED_MIN, by: 'task:lead', only: BEDS })).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'undone' }] })
    expect((await stored(BEDS)).compact).toEqual(undone())
    expect(await asked(BEDS)).toEqual({ compacted: [row(BEDS, 'Raised beds', 3)], skipped: [] })
    expect((await stored(BEDS)).compact).toMatchObject({ by: 'human', parts: refsOf(beds()) })
  })

  it('with a reply outside what he undid, a whole-node run he asked for combines only the outside ones when they are two', async () => {
    const plain = hedge(5)
    await seed(hedge(5, { compact: undoneRecord({ text: 'Combined.', parts: refsOf(plain).slice(0, 3), at: at(100), by: 'agent', auto: true }, at(120), 'human') }))
    expect(compactRunCounts(await threads(), Date.now(), COMPACT_ASKED_MIN)).toEqual({ threads: 1, replies: 2 })
    expect((await asked()).compacted).toEqual([row(HEDGE, 'Hedge', 2)])
    const now = await stored(HEDGE)
    expect(now.compact!.parts.map((p) => p.id)).toEqual([4, 5].map((n) => mid(HEDGE, n)))
    expect(now.compact!.apart!.map((p) => p.id)).toEqual([1, 2, 3].map((n) => mid(HEDGE, n)))
    // His own ask from the menu then takes all five as one, and the memory is gone.
    expect((await asked(HEDGE)).compacted).toEqual([row(HEDGE, 'Hedge', 5)])
    expect((await stored(HEDGE)).compact!.apart).toBeUndefined()
  })
})

describe('R1: a record whose newest part he read is replaced, never kept beside a second', () => {
  it('Walnut\'s own run combines the replies still unread anew: one record, over exactly them', async () => {
    // The record names replies 1 to 3; he read the third (the newest) elsewhere, and a fourth came.
    const base = thread(SHED, 'Tool shed', [
      q(SHED, 1, 10, 'Is the shed tidy?', 'The shed is swept.'),
      q(SHED, 2, 20, 'Is the lock oiled?', 'The lock is oiled.'),
      q(SHED, 3, 30, 'Is the roof tight?', 'The roof is patched with 2 sheets of felt.'),
      q(SHED, 4, 40, 'And the window?', 'The window has a new pane.'),
    ])
    const stale: ThreadCompact = { text: 'The roof is patched with 2 sheets of felt.', parts: refsOf(base).slice(0, 3), at: at(100), by: 'agent', auto: true, model: false }
    const read = { ...base, messages: base.messages.map((m, i) => (i === 2 ? { ...m, readAt: at(110) } : m)), compact: stale } as OrgThread
    await seed(read)
    expect(await drawn(SHED)).toBeNull()

    expect((await auto()).compacted).toEqual([row(SHED, 'Tool shed', 3)])
    const now = await stored(SHED)
    expect(now.compact!.parts.map((p) => p.id)).toEqual([mid(SHED, 1), mid(SHED, 2), mid(SHED, 4)])
    expect(now.compact!.text).toBe('The window has a new pane.')
    expect(now.compact!.at).not.toBe(stale.at)
    expect((await drawn(SHED))!.parts.map((p) => p.id)).toEqual([mid(SHED, 1), mid(SHED, 2), mid(SHED, 4)])
    // He read nothing by it: the third reply is still the only read one.
    expect(now.messages.map((m) => !!m.readAt)).toEqual([false, false, true, false])
  })
})

describe('R2: the write checks the words the model read', () => {
  it('a reply written anew at the same time while the model read: nothing is written (`changed`)', async () => {
    await seed(beds())
    setAuditReadOverride('compact', async () => {
      // The same turn end heard again with fuller words: the newest answer's words change, its time stays.
      await store.writeThreadsFor(NODE, (cur) => ({
        file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === mid(BEDS, 3) ? { ...m, answer: { ...m.answer!, text: 'All beds are filled now, with 45 bags of soil and 2 of compost.' } } : m)) })) },
        out: true,
      }))
      return 'All beds are filled now, with 40 bags of soil.'
    })
    expect(await asked(BEDS)).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'changed' }] })
    expect((await stored(BEDS)).compact).toBeUndefined()
    // Asked again, the words are read from what stands now.
    setAuditReadOverride('compact', null)
    expect((await asked(BEDS)).compacted).toHaveLength(1)
    expect((await stored(BEDS)).compact!.text).toBe('All beds are filled now, with 45 bags of soil and 2 of compost.')
  })
})

describe('S5: a caller\'s deadline that ran out writes nothing', () => {
  it.each([
    ['no read is started (the run\'s own loop sees the time is up)', 1_000],
    ['the read answers that no time is left', 2_200],
  ])('%s: the thread is left for the next run, with no stand-in words', async (_what, left) => {
    await seed(beds())
    let reads = 0
    setAuditReadOverride('compact', async () => { reads++; return 'All beds are filled now, with 40 bags of soil.' })
    const out = await withAnswerBy(Date.now() + left, () => asked())
    expect(out).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'later' }] })
    expect(reads).toBe(0)
    expect((await stored(BEDS)).compact).toBeUndefined()
    // The next run, with time, combines it with the model's words.
    expect((await asked()).compacted).toEqual([row(BEDS, 'Raised beds', 3, true)])
  })

  it('a read the caller\'s deadline cut short of its own budget: left for the next run too', async () => {
    await seed(beds())
    setAuditReadOverride('compact', () => new Promise<string>(() => {}))
    const started = Date.now()
    // The caller waits 4 s more: the read gets 2.5 s of its 20 s, and the model does not answer in them.
    // The model never answers: a read that waited out its own budget instead of the caller's would outlast this test.
    const out = await withAnswerBy(started + 4_000, () => asked())
    expect(out).toEqual({ compacted: [], skipped: [{ thread: BEDS, why: 'later' }] })
    expect((await stored(BEDS)).compact).toBeUndefined()
  }, 20_000)

  it('a read that had its whole budget and failed still gets the stand-in words: the compact happens', async () => {
    await seed(beds())
    setAuditReadOverride('compact', async () => { throw new Error('the model is down') })
    expect((await asked()).compacted).toEqual([row(BEDS, 'Raised beds', 3)])
    expect((await stored(BEDS)).compact).toMatchObject({ model: false, text: 'All beds are filled now, with 40 bags of soil.' })
  })

  it('threads the run did not reach before the caller stops waiting are all left, none half done', async () => {
    const more = (id: string, title: string) => thread(id, title, [q(id, 1, 10, 'Is it done?', `${title}: started.`), q(id, 2, 20, 'And now?', `${title}: done.`)])
    await seed(beds(), more(SHED, 'Tool shed'), more(POND, 'Pond'), more(HEDGE, 'Hedge'))
    const out = await withAnswerBy(Date.now() + 1_000, () => asked())
    expect(out.compacted).toEqual([])
    expect(out.skipped.map((s) => s.why)).toEqual(['later', 'later', 'later', 'later'])
    for (const id of [BEDS, SHED, POND, HEDGE]) expect((await stored(id)).compact, id).toBeUndefined()
  })
})

describe('N1: what is off is named, switch by switch', () => {
  const why = async (off: Record<string, boolean>) => { await updateConfig({ experimental: { ...ALL_ON, ...off } }); return compactOffWhy() }

  it('everything on: nothing is missing', async () => {
    expect(await compactOffWhy()).toBeNull()
    expect(await compactOn()).toBe(true)
    expect([...COMPACT_NEEDS]).toEqual(['threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter'])
  })

  it('Threads off: Compact is off with them, and the words say to turn Threads on', async () => {
    expect(await why({ threads: false })).toBe(`Compact is off: ${THREADS_OFF_WHY}`)
    expect(THREADS_OFF_WHY).toBe('Threads are off. Turn Threads on in Settings, Experimental.')
  })

  it('its own switch off: that one is named', async () => {
    expect(await why({ threads_compact: false })).toBe(`Compact is off: it is turned off for this Walnut. Set ${nameOf('threads_compact')} in config.yaml to turn it on.`)
  })

  it.each(COMPACT_NEEDS.map((id) => [id]))('only %s off: only that switch is named, never one that is on', async (id) => {
    const said = (await why({ [id]: false }))!
    expect(said).toBe(`Compact needs one more switch, turned off for this Walnut: set ${nameOf(id)} in config.yaml.`)
    for (const other of COMPACT_NEEDS) if (other !== id) expect(said, other).not.toContain(nameOf(other))
    expect(await compactOn()).toBe(false)
  })

  it('several off: each is named', async () => {
    const said = (await why({ threads_reply_is_card: false, threads_one_matter: false }))!
    expect(said).toBe(`Compact needs 2 more switches, turned off for this Walnut: set ${nameOf('threads_reply_is_card')} and ${nameOf('threads_one_matter')} in config.yaml.`)
    expect(said).not.toContain(nameOf('threads_card_boxes'))
  })
})

describe('N2: an Undo says which record it means', () => {
  it('another record than the stored one: nothing changes; the stored one\'s own time: undone', async () => {
    await seed(beds())
    expect((await asked(BEDS)).compacted).toHaveLength(1)
    const record = (await stored(BEDS)).compact!
    // A page that still shows an older record presses Undo.
    expect(await undoCompact(NODE, BEDS, 'human', at(1))).toBe('stale')
    expect((await stored(BEDS)).compact).toEqual(record)
    expect(await undoCompact(NODE, BEDS, 'human', record.at)).toBe('undone')
    expect((await stored(BEDS)).compact!.undone).toBe(true)
    // Nothing left to undo, whichever record is named.
    expect(await undoCompact(NODE, BEDS, 'human', record.at)).toBe('none')
    expect(await undoCompact(NODE, BEDS, 'human')).toBe('none')
  })
})
