/**
 * Compact, the write (experiment threads_compact, src/core/org/thread-compact-run.ts), on a real threads
 * file with no server. The words are the agent's own; with none, the newest reply's words stand for all:
 *
 *   S4  an Undo is kept on the thread, not in the process: a file that says "undone" (as a process that
 *       has since restarted left it) keeps the agent's write off those replies; he may always ask himself;
 *   C4  a reply that comes after an Undo does not void it: a write counts only the replies outside the
 *       ones he undid, and its record names only them; the memory goes once none of those is unread;
 *   C5  only his own ask for that one thread goes over the memory: his press takes it off (forgetUndo)
 *       before its agent is asked, and nothing he sees changes by the press;
 *   R1  a record whose newest part he read is replaced by the next write, never kept beside a second;
 *   R2  a reply written anew while the write waits is not covered by words checked against the old ones;
 *   W   an agent's own words that drop a fact of the newest reply are refused, and nothing is written;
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
import { compactDrawn, compactParts, partRef, undoneRecord, withoutCompact, type CompactThread, type ThreadCompact } from '../../../src/core/org/thread-compact.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { COMPACT_NEEDS, THREADS_OFF_WHY, compactAskStay, compactOffWhy, compactOn, compactThread, forgetUndo, undoCompact } from '../../../src/core/org/thread-compact-run.js'
import { storeNumbered } from '../../helpers/numbered-threads.js'

const NODE = 'node-compact-run'
const MOMENT = '2026-12-01T00:00:00.000Z'
const T0 = Date.now() - 6 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const BEDS = 'th-0000000cb001', SHED = 'th-0000000cb002', HEDGE = 'th-0000000cb004'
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
  await storeNumbered(NODE)
}
const stored = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const view = (t: OrgThread) => t as unknown as CompactThread
const refsOf = (t: OrgThread) => compactParts(view(t), new Set(), Date.now()).map(partRef)
const drawn = async (id: string) => { const all = (await store.readThreads(NODE)).threads; return compactDrawn(view(all.find((t) => t.id === id)!), sharedAnswers(all), Date.now(), true) }
const answer = (messageId: string, text: string) => store.setThreadAnswers(NODE, new Map([[messageId, { text, at: new Date().toISOString() }]]))
/** The agent's write on thread `id`: its own combined words, or with none the newest reply's stand for all (`keep` latest). */
const combine = (id: string, text: string | null = null) => compactThread(NODE, id, { by: `task:${NODE}`, text })
/** His own write on that one thread. */
const his = (id: string) => compactThread(NODE, id, { by: 'human', text: null, own: true })
/** The answer of a write that combined: the record's own time with it (C6). */
const did = (thread: string, title: string, parts: number, model = false) => ({ compacted: [{ thread, title, parts, model, at: expect.any(String) }], skipped: [] })
const left = (thread: string, why: string) => ({ compacted: [], skipped: [{ thread, why }] })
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
  setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('S4: Undo is kept on the thread', () => {
  it('compact, undo: what is left is the undone memory and nothing else; the agent\'s next write leaves those replies alone', async () => {
    await seed(beds())
    const before = await stored(BEDS)
    const ran = await combine(BEDS)
    expect(ran).toEqual(did(BEDS, 'Raised beds', 3))
    const record = (await stored(BEDS)).compact!
    // The answer names the record it wrote.
    expect(ran.compacted[0]!.at).toBe(record.at)
    expect(record).toMatchObject({ parts: refsOf(before), by: `task:${NODE}`, model: false, text: 'All beds are filled now, with 40 bags of soil.' })
    expect(record.undone).toBeUndefined()

    expect(await undoCompact(NODE, BEDS, 'human')).toBe('undone')
    const now = await stored(BEDS)
    // The one field that differs from the thread before the compact: `compact`, now the memory of the Undo.
    expect(now.compact).toEqual({ text: '', parts: record.parts, at: expect.any(String), by: 'human', undone: true })
    expect(withoutCompact(now)).toEqual(before)
    expect(await drawn(BEDS)).toBeNull()
    // A second Undo has nothing to take.
    expect(await undoCompact(NODE, BEDS, 'human')).toBe('none')

    expect(await combine(BEDS)).toEqual(left(BEDS, 'undone'))
    expect((await stored(BEDS)).compact).toEqual(now.compact)
  })

  it('after a restart: a process that never saw the Undo reads it from the file and still leaves the replies alone', async () => {
    // The file as a server that has since stopped left it: the undone memory is all there is of the Undo.
    const plain = beds()
    const memory = undoneRecord({ text: 'Combined.', parts: refsOf(plain), at: at(100), by: 'agent', auto: true }, at(120), 'human')
    await seed(beds({ compact: memory }))
    expect((await stored(BEDS)).compact).toEqual(memory)
    expect(await combine(BEDS)).toEqual(left(BEDS, 'undone'))
    expect((await stored(BEDS)).compact).toEqual(memory)

    // A new reply arrives: his Undo still stands. One reply outside what he undid is nothing to combine.
    await answer(mid(BEDS, 4), 'Planted with beans and peas.')
    expect(await combine(BEDS)).toEqual(left(BEDS, 'undone'))
    expect((await stored(BEDS)).compact).toEqual(memory)
    expect(await drawn(BEDS)).toBeNull()
  })

  it('he asks himself on replies he undid: combined, his, and the memory is gone', async () => {
    const plain = beds()
    await seed(beds({ compact: undoneRecord({ text: 'Combined.', parts: refsOf(plain), at: at(100), by: 'agent', auto: true }, at(120), 'human') }))
    expect(await his(BEDS)).toEqual(did(BEDS, 'Raised beds', 3))
    const now = await stored(BEDS)
    expect(now.compact).toMatchObject({ by: 'human' })
    expect(now.compact!.undone).toBeUndefined()
    expect(now.compact!.auto).toBeUndefined()
    expect(now.compact!.apart).toBeUndefined()
  })

  it('nothing of an Undo is kept in the process: the module holds no table of undone compacts', async () => {
    const src = (await fsp.readFile(path.resolve(__dirname, '../../../src/core/org/thread-compact-run.ts'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/new (?:Map|Set|WeakMap)\b/)
    expect(src).toMatch(/undoneRecord\(/)
    expect(src).toMatch(/compactPlan\(/)
  })
})

describe('C4: a reply that comes after his Undo does not void it', () => {
  it('three combined, Undo, a fourth reply: nothing is combined; two new ones: only they are, the undone ones a box each', async () => {
    await seed(hedge(3))
    const first = await combine(HEDGE)
    expect(first).toEqual(did(HEDGE, 'Hedge', 3))
    const undid = (await stored(HEDGE)).compact!.parts
    expect(await undoCompact(NODE, HEDGE, 'human', first.compacted[0]!.at)).toBe('undone')

    // A fourth reply: one reply outside what he undid is nothing to combine.
    await answer(mid(HEDGE, 4), HEDGE_SAID[3]!)
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'undone'))
    expect((await stored(HEDGE)).compact).toMatchObject({ undone: true, parts: undid })
    expect(await drawn(HEDGE)).toBeNull()

    // A fifth: the two new ones are enough. The record names only them and keeps the undone ones beside it.
    await answer(mid(HEDGE, 5), HEDGE_SAID[4]!)
    const second = await combine(HEDGE)
    expect(second).toEqual(did(HEDGE, 'Hedge', 2))
    const now = await stored(HEDGE)
    expect(now.compact).toMatchObject({ text: HEDGE_SAID[4], at: second.compacted[0]!.at })
    expect(now.compact!.undone).toBeUndefined()
    expect(now.compact!.parts.map((p) => p.id)).toEqual([4, 5].map((n) => mid(HEDGE, n)))
    expect(now.compact!.apart).toEqual(undid)
    // What the page draws from: the record holds over its own two parts, and all five replies are still
    // unread boxes, so the three he undid are boxes of their own before the combined one.
    expect((await drawn(HEDGE))!.parts.map((p) => p.id)).toEqual([4, 5].map((n) => mid(HEDGE, n)))
    expect(refsOf(now).map((p) => p.id)).toEqual([1, 2, 3, 4, 5].map((n) => mid(HEDGE, n)))
    // Nothing was read by any of it.
    expect(now.messages.some((m) => m.readAt)).toBe(false)

    // A second write finds nothing more: the undone ones are not "new replies beside the record".
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'compacted'))
    expect((await stored(HEDGE)).compact).toEqual(now.compact)

    // He undoes the newer record too: the memory holds all five, and all five are left alone.
    expect(await undoCompact(NODE, HEDGE, 'human', second.compacted[0]!.at)).toBe('undone')
    expect((await stored(HEDGE)).compact).toEqual({ text: '', parts: [...undid, ...now.compact!.parts], at: expect.any(String), by: 'human', undone: true })
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'undone'))
  })

  it('a reply he undid that the node wrote anew is a new reply: it counts outside the memory', async () => {
    const plain = hedge(4)
    // He undid replies 1 to 3; reply 4 came since.
    await seed(hedge(4, { compact: undoneRecord({ text: 'Combined.', parts: refsOf(plain).slice(0, 3), at: at(100), by: 'agent', auto: true }, at(120), 'human') }))
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'undone'))
    // The same turn end heard again with fuller words: reply 3 keeps its time and gets new words.
    await store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === mid(HEDGE, 3) ? { ...m, answer: { ...m.answer!, text: 'The clippings are on the compost, 6 barrows of them.' } } : m)) })) },
      out: true,
    }))
    expect(await combine(HEDGE)).toEqual(did(HEDGE, 'Hedge', 2))
    const now = await stored(HEDGE)
    expect(now.compact!.parts.map((p) => p.id)).toEqual([3, 4].map((n) => mid(HEDGE, n)))
    expect(now.compact!.apart!.map((p) => p.id)).toEqual([1, 2].map((n) => mid(HEDGE, n)))
  })

  it('the memory goes once none of the replies he undid is unread: an undone record goes whole', async () => {
    const memory = undoneRecord({ text: 'Combined.', parts: refsOf(beds()), at: at(100), by: 'agent', auto: true }, at(120), 'human')
    await seed(beds({ compact: memory }))
    // He reads two of the three: one is still unread, the memory stays.
    await readReplies(BEDS, [1, 2])
    expect(await combine(BEDS)).toEqual(left(BEDS, 'few'))
    expect((await stored(BEDS)).compact).toEqual(memory)
    // He reads the last: nothing of the memory is unread, a write takes it off, and nothing else of the thread moves.
    await readReplies(BEDS, [3])
    const before = await stored(BEDS)
    expect(await combine(BEDS)).toEqual(left(BEDS, 'few'))
    const after = await stored(BEDS)
    expect(after.compact).toBeUndefined()
    expect(after).toEqual(withoutCompact(before))
  })

  it('a standing record that keeps undone replies beside it: once he read those, only `apart` goes', async () => {
    const all = refsOf(hedge(6))
    const standing: ThreadCompact = { text: HEDGE_SAID[5]!, parts: all.slice(3), at: at(150), by: `task:${NODE}`, model: false, apart: all.slice(0, 3) }
    await seed(hedge(6, { compact: standing }))
    expect((await stored(HEDGE)).compact).toEqual(standing)
    await readReplies(HEDGE, [1, 2])
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'compacted'))
    expect((await stored(HEDGE)).compact).toEqual(standing)
    await readReplies(HEDGE, [3])
    expect(await combine(HEDGE)).toEqual(left(HEDGE, 'compacted'))
    const { apart: _gone, ...kept } = standing
    expect((await stored(HEDGE)).compact).toEqual(kept)
    expect((await drawn(HEDGE))!.parts).toHaveLength(3)
  })
})

describe('C5: only his own ask for that one thread goes over a compact he undid', () => {
  const undone = () => undoneRecord({ text: 'Combined.', parts: refsOf(beds()), at: at(100), by: 'agent', auto: true }, at(120), 'human')

  it('the agent\'s write skips it; his press takes the memory off, changes nothing he sees, and the agent may combine again', async () => {
    await seed(beds({ compact: undone() }))
    expect(await combine(BEDS)).toEqual(left(BEDS, 'undone'))
    expect(await compactAskStay(NODE, BEDS, false)).toBe('undone')
    expect((await stored(BEDS)).compact).toEqual(undone())
    // His press on that card: it may be asked about, and the memory is what goes.
    expect(await compactAskStay(NODE, BEDS, true)).toBeNull()
    const before = await stored(BEDS)
    expect(await forgetUndo(NODE, BEDS)).toBe(undone().at)
    expect(await stored(BEDS)).toEqual(withoutCompact(before))
    expect(await combine(BEDS)).toEqual(did(BEDS, 'Raised beds', 3))
  })

  it('a press on a card with no Undo to forget writes nothing; one with too few unread replies asks nothing', async () => {
    await seed(beds(), hedge(1))
    const before = await store.readThreads(NODE)
    expect(await forgetUndo(NODE, BEDS)).toBeUndefined()
    expect(await store.readThreads(NODE)).toEqual(before)
    expect(await compactAskStay(NODE, HEDGE, true)).toBe('few')
    expect(await compactAskStay(NODE, 'th-000000000bad', true)).toBe('no_thread')
  })
})

describe('R1: a record whose newest part he read is replaced, never kept beside a second', () => {
  it('the next write combines the replies still unread anew: one record, over exactly them', async () => {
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

    expect(await combine(SHED)).toEqual(did(SHED, 'Tool shed', 3))
    const now = await stored(SHED)
    expect(now.compact!.parts.map((p) => p.id)).toEqual([mid(SHED, 1), mid(SHED, 2), mid(SHED, 4)])
    expect(now.compact!.text).toBe('The window has a new pane.')
    expect(now.compact!.at).not.toBe(stale.at)
    expect((await drawn(SHED))!.parts.map((p) => p.id)).toEqual([mid(SHED, 1), mid(SHED, 2), mid(SHED, 4)])
    // He read nothing by it: the third reply is still the only read one.
    expect(now.messages.map((m) => !!m.readAt)).toEqual([false, false, true, false])
  })
})

describe('R2: the write covers only the replies its words were checked against', () => {
  it('a reply written anew between the check and the write: nothing is written (`changed`)', async () => {
    await seed(beds())
    // The same turn end heard again with fuller words: the newest answer's words change, its time stays.
    const anew = () => store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === mid(BEDS, 3) ? { ...m, answer: { ...m.answer!, text: 'All beds are filled now, with 45 bags of soil and 2 of compost.' }, replies: undefined } : m)) } as OrgThread)) },
      out: true,
    }))
    // Both wait on the node's lock: the one asked first writes first, after the compact read the file.
    const real = store.readThreads
    const spy = vi.spyOn(store, 'readThreads').mockImplementationOnce(async (id) => { const file = await real(id); await anew(); return file })
    try { expect(await combine(BEDS, 'All beds are filled now, with 40 bags of soil.')).toEqual(left(BEDS, 'changed')) } finally { spy.mockRestore() }
    expect((await stored(BEDS)).compact).toBeUndefined()
    // Asked again, the words are read from what stands now.
    expect(await combine(BEDS)).toEqual(did(BEDS, 'Raised beds', 3))
    expect((await stored(BEDS)).compact!.text).toBe('All beds are filled now, with 45 bags of soil and 2 of compost.')
  })
})

describe('W: the agent\'s own words', () => {
  it('are stored as they are, marked its own; words that drop a fact of the newest reply are refused with why, and nothing is written', async () => {
    await seed(beds())
    expect(await combine(BEDS, 'All beds are filled.')).toMatchObject({ compacted: [], skipped: [{ thread: BEDS, why: 'words', miss: { why: 'lost' } }] })
    expect((await stored(BEDS)).compact).toBeUndefined()
    const words = 'All three beds are filled, with 40 bags of soil; the soil had run out once.'
    expect(await combine(BEDS, words)).toEqual(did(BEDS, 'Raised beds', 3, true))
    expect((await stored(BEDS)).compact).toMatchObject({ text: words, model: true, by: `task:${NODE}` })
    expect((await stored(BEDS)).messages.some((m) => m.readAt)).toBe(false)
  })
})

describe('N1: what is off is named, switch by switch', () => {
  const why = async (off: Record<string, boolean>) => { await updateConfig({ experimental: { ...ALL_ON, ...off } }); return compactOffWhy() }

  it('everything on: nothing is missing', async () => {
    expect(await compactOffWhy()).toBeNull()
    expect(await compactOn()).toBe(true)
    expect([...COMPACT_NEEDS]).toEqual(['threads_card_boxes'])
  })

  it('Threads off: Compact is off with them, and the words say to turn Threads on', async () => {
    expect(await why({ threads: false })).toBe(`Compact is off: ${THREADS_OFF_WHY}`)
    expect(THREADS_OFF_WHY).toBe('Threads are off. Turn Threads on in Settings, Experimental.')
  })

  it('its own switch off: that one is named', async () => {
    expect(await why({ threads_compact: false })).toBe(`Compact is off: it is turned off for this Walnut. Set ${nameOf('threads_compact')} in config.yaml to turn it on.`)
  })

  it('the boxed card off: that switch is named', async () => {
    expect(await why({ threads_card_boxes: false })).toBe(`Compact needs one more switch, turned off for this Walnut: set ${nameOf('threads_card_boxes')} in config.yaml.`)
    expect(await compactOn()).toBe(false)
  })

  it('an old off of a part that always comes with Threads takes nothing away', async () => {
    expect(await why({ threads_reply_is_card: false, threads_reply_tag: false, threads_one_matter: false })).toBeNull()
    expect(await compactOn()).toBe(true)
  })
})

describe('N2: an Undo says which record it means', () => {
  it('another record than the stored one: nothing changes; the stored one\'s own time: undone', async () => {
    await seed(beds())
    expect((await his(BEDS)).compacted).toHaveLength(1)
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
