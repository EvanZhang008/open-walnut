/**
 * A card's seen mark: the one rule of whether a card is seen (src/core/org/card-seen.ts cardSeen),
 * how a card is named (cardRefOf), a mark kept only whole (normalizeSeenMark) and found
 * (seenMarkOf, replySeenMarkOf), and a reply seen by its box's read wherever he made it (replySeen);
 * and the store (src/core/org/card-seen-store.ts): one mark per card and writer (a session's never
 * replaces nor undoes his), a mark read under the thread its card named while that id lives here
 * (merged, moved), re-homed with a moved thread, pruned when its thread or its task is gone, capped
 * with a session's marks first, a file it cannot read set aside once, a newer release's file left
 * untouched, its start (`since`) kept, and one parse per change of the file. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-seen-store'))
// Which tasks exist, for the store's prune of marks of deleted tasks.
const tasks = vi.hoisted(() => ({ known: new Set<string>() }))
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/task-manager.js')>()),
  listTasksByIds: async (ids: string[]) => ids.filter((id) => tasks.known.has(id)).map((id) => ({ id })),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { HUMAN_BY, SEEN_UNDO_MS, boxReadByHim, cardRefOf, cardSeen, markedBeforeBox, normalizeSeenMark, replySeen, replySeenMarkOf, seenKeyOf, seenMarkOf, type SeenMark } from '../../../src/core/org/card-seen.js'
import { CARD_SEEN_VERSION, CardSeenNewer, MAX_MARKS, _cardSeenParsesForTesting, cardSeenFile, cardSeenOf, cardSeenOfMany, cardSeenRead, markCardSeen, threadKnownOn, unmarkCardSeen, type StoredMark } from '../../../src/core/org/card-seen-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const T = 'th-00000000ab01'
const AT = '2026-12-14T10:00:00.000Z'
const mark = (row: string, at = AT, by = HUMAN_BY, thread = T): SeenMark => ({ thread, row, how: 'acknowledged', at, by })

describe('cardSeen: is this card seen, and how', () => {
  it('nothing known: white (null)', () => {
    expect(cardSeen({})).toBeNull()
    expect(cardSeen({ mark: null, read: null, replied: false, chose: false, nothingForHim: false })).toBeNull()
  })
  it('in order: his reply, his choice, his mark, the store\'s read, nothing for him', () => {
    const his = { by: HUMAN_BY }
    expect(cardSeen({ replied: true, chose: true, mark: his, read: 'read', nothingForHim: true })).toBe('replied')
    expect(cardSeen({ chose: true, mark: his, read: 'read', nothingForHim: true })).toBe('chose')
    expect(cardSeen({ mark: his, read: 'read', nothingForHim: true })).toBe('acknowledged')
    expect(cardSeen({ read: 'read', nothingForHim: true })).toBe('read')
    expect(cardSeen({ read: 'acknowledged' })).toBe('acknowledged')
    expect(cardSeen({ nothingForHim: true })).toBe('nothing')
  })
  it('a card with a box to read: its box decides, his mark on the card is not read', () => {
    expect(cardSeen({ mark: { by: HUMAN_BY }, boxToRead: true })).toBeNull()
    expect(cardSeen({ mark: { by: HUMAN_BY }, boxToRead: true, read: 'read' })).toBe('read')
  })
  it('a mark a task wrote greys nothing', () => {
    expect(cardSeen({ mark: { by: 'task:bed-lead' } })).toBeNull()
    expect(cardSeen({ mark: { by: 'task:bed-lead' }, nothingForHim: true })).toBe('nothing')
  })
})

describe('naming a card and its mark', () => {
  it('a card is named whole and in shape, or not at all', () => {
    const ok = { thread: T, row: 'msg-garden-1' }
    expect(cardRefOf(ok)).toEqual(ok)
    expect(cardRefOf({ ...ok, part: 'pbeans' })).toEqual(ok)
    for (const bad of [null, 5, {}, { row: 'msg-garden-1' }, { thread: T }, { ...ok, thread: 'bed-3' }, { ...ok, row: '' }, { ...ok, row: '   ' }, { ...ok, row: 'a\nb' }, { ...ok, row: 'x'.repeat(201) }, { ...ok, row: 7 }]) {
      expect(cardRefOf(bad), JSON.stringify(bad)).toBeNull()
    }
  })
  it('a mark from disk or the wire is kept only whole, and only as an Acknowledge', () => {
    const m = mark('msg-garden-1')
    expect(normalizeSeenMark(m)).toEqual(m)
    expect(normalizeSeenMark({ ...m, node: 'bed-lead' })).toEqual(m)
    for (const how of ['chose', 'replied', 'nothing', 'glanced', undefined]) expect(normalizeSeenMark({ ...m, how }), String(how)).toBeNull()
    expect(normalizeSeenMark({ ...m, at: 'soon' })).toBeNull()
    expect(normalizeSeenMark({ ...m, by: '' })).toBeNull()
    expect(normalizeSeenMark({ ...m, row: '' })).toBeNull()
  })
  it('found by thread and row, his own first (a newer session mark never answers over his); another row or thread finds none', () => {
    const a = mark('msg-garden-1', '2026-12-14T10:00:00.000Z')
    const a2 = mark('msg-garden-1', '2026-12-14T11:00:00.000Z', 'task:bed-lead')
    const b = mark('msg-garden-2', '2026-12-14T12:00:00.000Z')
    const all = [a2, a, b]
    expect(seenMarkOf(all, { thread: T, row: 'msg-garden-1' })).toEqual(a)
    expect(seenMarkOf([a2], { thread: T, row: 'msg-garden-1' })).toEqual(a2)
    expect(seenMarkOf(all, { thread: T, row: 'msg-garden-9' })).toBeNull()
    expect(seenMarkOf(all, { thread: 'th-00000000ab02', row: 'msg-garden-1' })).toBeNull()
    expect(seenMarkOf(null, { thread: T, row: 'msg-garden-1' })).toBeNull()
    expect(seenKeyOf(a)).toBe(seenKeyOf(a2))
    expect(seenKeyOf(a)).not.toBe(seenKeyOf(b))
  })
  it('a reply finds the mark of the chat row it was drawn on; with no row known, none (never by words)', () => {
    const all = [mark('msg-garden-1'), mark('msg-garden-2')]
    expect(replySeenMarkOf(all, { id: T }, { msgId: 'msg-garden-2' })).toEqual(all[1])
    expect(replySeenMarkOf(all, { id: T }, { msgId: 'msg-garden-9' })).toBeNull()
    expect(replySeenMarkOf(all, { id: T }, {})).toBeNull()
    expect(replySeenMarkOf(all, { id: 'th-00000000ab02' }, { msgId: 'msg-garden-1' })).toBeNull()
    // A card drawn for a thread merged since: found from the thread it went into, by its `was`.
    expect(replySeenMarkOf(all, { id: 'th-00000000ab02', was: [T] }, { msgId: 'msg-garden-1' })).toEqual(all[0])
  })
})

describe('replySeen: one rule for the chat card and the Threads page', () => {
  const filed = Date.parse('2026-12-14T10:00:00.000Z')
  const box = (open: boolean) => ({ id: 'tm-00000000aa01', filedAt: filed, open })
  it('a box he read in the Threads list stays seen after newer words replace it (review r2 M1)', () => {
    const read = { ackUndo: [{ boxes: ['tm-00000000aa01'] }] }
    expect(replySeen(read, { box: box(false) })).toBe('acknowledged')
    expect(replySeen({ ackedAt: '2026-12-14T10:05:00.000Z' }, { box: box(false) })).toBe('acknowledged')
    expect(replySeen({}, { box: box(false) })).toBeNull()
  })
  it('a mark counts only where no box is to read; his close after the box reads it, a reaction close does not', () => {
    expect(replySeen({}, { box: box(true), mark: { by: HUMAN_BY } })).toBeNull()
    expect(replySeen({}, { box: box(false), mark: { by: HUMAN_BY } })).toBe('acknowledged')
    expect(replySeen({}, { mark: { by: 'task:bed-lead' } })).toBeNull()
    expect(boxReadByHim({ closed: { how: 'acked', by: HUMAN_BY, at: '2026-12-14T10:01:00.000Z' } }, 'x', filed)).toBe(true)
    expect(boxReadByHim({ closed: { how: 'acked', by: HUMAN_BY, reacted: true, at: '2026-12-14T10:01:00.000Z' } }, 'x', filed)).toBe(false)
  })
  it('a reply he marked seen while no box held it, whose box was filed later, reads seen through the mark (owner 2026-12-15)', () => {
    const his = { by: HUMAN_BY, at: '2026-12-14T09:58:00.000Z' }
    // Marked on the card while it had no box (missing): seen.
    expect(replySeen({}, { mark: his })).toBe('acknowledged')
    // Its box filed after the mark, open and unread in the thread's store: still seen, through the mark.
    expect(replySeen({}, { mark: his, box: box(true) })).toBe('acknowledged')
    expect(replySeen(null, { mark: his, box: { filedAt: filed, open: true } })).toBe('acknowledged')
    expect(markedBeforeBox(his, box(true))).toBe(true)
    // A mark after the box was filed, one on its way (no time yet), or a session's: the box's own read decides.
    expect(replySeen({}, { mark: { by: HUMAN_BY, at: '2026-12-14T10:02:00.000Z' }, box: box(true) })).toBeNull()
    expect(replySeen({}, { mark: { by: HUMAN_BY }, box: box(true) })).toBeNull()
    expect(replySeen({}, { mark: { by: 'task:bed-lead', at: his.at }, box: box(true) })).toBeNull()
  })
  it('a card with no box to read drawn before the store began is seen "earlier"; one with a box keeps the box\'s truth', () => {
    expect(replySeen({}, { earlier: true })).toBe('earlier')
    expect(replySeen({}, { box: box(false), earlier: true })).toBe('earlier')
    expect(replySeen({}, { box: box(true), earlier: true })).toBeNull()
    expect(cardSeen({ earlier: true, boxToRead: true })).toBeNull()
  })
})

// --- the store ---------------------------------------------------------------------------

const A = 'th-0000000a0001'
const B = 'th-0000000b0001'
const C = 'th-0000000c0001'
const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({ id, title: `Bed ${id}`, state: 'working', messages: [], createdAt: AT, updatedAt: AT, ...over }) as unknown as OrgThread
const closedAt = { at: AT, kind: 'dropped', by: 'agent' } as unknown as OrgThread['closed']
/** A's record of a thread merged into `into` here, and `into` keeping its id. */
const mergedInto = (from: string, into: string): OrgThread[] => [
  thread(from, { closed: closedAt, mergedInto: { id: into, title: `Bed ${into}`, at: AT, by: 'agent' } } as Partial<OrgThread>),
  thread(into, { was: [from] }),
]
const movedTo = (id: string, task: string): OrgThread => thread(id, { closed: closedAt, movedTo: { task, title: 'Orchard', at: AT, by: 'agent' } } as Partial<OrgThread>)
const rows = (marks: SeenMark[]) => marks.map((m) => `${m.thread}/${m.row}`)
const stored = async (): Promise<StoredMark[]> => JSON.parse(await fs.readFile(cardSeenFile(), 'utf8')).marks
const asides = async () => (await fs.readdir(path.dirname(cardSeenFile()))).filter((f) => f.startsWith('card-seen.json.bad-'))

describe('the store of seen marks', () => {
  beforeEach(async () => {
    tasks.known = new Set(['bed-lead', 'orchard-lead', 'herb-lead'])
    await fs.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true })
  })
  afterEach(async () => {
    await fs.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true })
  })

  it('writes compact JSON, version 2, its start and each mark with the node it was written on; a session\'s mark is kept beside his, never in place of it', async () => {
    const threads = [thread(A)]
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, new Date('2026-12-14T10:00:00.000Z'))
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'task:bed-lead', threads, new Date('2026-12-14T10:05:00.000Z'))
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, new Date('2026-12-14T10:06:00.000Z'))
    const text = await fs.readFile(cardSeenFile(), 'utf8')
    expect(text).not.toContain('\n ')
    const his = { thread: A, row: 'msg-1', how: 'acknowledged', at: '2026-12-14T10:06:00.000Z', by: 'human' }
    const its = { thread: A, row: 'msg-1', how: 'acknowledged', at: '2026-12-14T10:05:00.000Z', by: 'task:bed-lead' }
    expect(JSON.parse(text)).toEqual({ v: CARD_SEEN_VERSION, since: '2026-12-14T10:00:00.000Z', marks: [{ ...its, node: 'bed-lead' }, { ...his, node: 'bed-lead' }] })
    const read = await cardSeenOf('bed-lead', threads)
    expect(read).toEqual([its, his])
    expect(seenMarkOf(read, { thread: A, row: 'msg-1' })?.by).toBe(HUMAN_BY)
  })

  it('keeps that a mark was written beside a press that named the reply, till he marks the card alone', async () => {
    const card = { thread: A, row: 'msg-1' }, threads = [thread(A)]
    await markCardSeen('bed-lead', card, 'human', threads, new Date('2026-12-14T10:00:00.000Z'), true)
    expect(await cardSeenOf('bed-lead', threads)).toMatchObject([{ ...card, reply: true }])
    await markCardSeen('bed-lead', card, 'human', threads, new Date('2026-12-14T10:01:00.000Z'))
    expect((await cardSeenOf('bed-lead', threads)).map((m) => m.reply)).toEqual([undefined])
  })

  it('a session\'s Undo takes off only its own mark; his stays (review r2 S1)', async () => {
    const threads = [thread(A)]
    const at = new Date('2026-12-14T10:00:00.000Z')
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, new Date(at.getTime() - SEEN_UNDO_MS * 4))
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'task:bed-lead', threads, at)
    const r = await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'task:bed-lead', threads, at.getTime() + 1000)
    expect('mark' in r && r.mark.by).toBe('task:bed-lead')
    expect((await cardSeenOf('bed-lead', threads)).map((m) => m.by)).toEqual([HUMAN_BY])
    expect(await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'task:bed-lead', threads, at.getTime() + 2000)).toEqual({ refused: 'no_mark' })
  })

  it('a merged id: the mark keeps the thread its card named, read while that id lives in a `was`; two cards of one row stay two (review r2 L3)', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A), thread(B)])
    const after = mergedInto(A, B)
    expect(rows(await cardSeenOf('bed-lead', after))).toEqual([`${A}/msg-1`])
    expect(threadKnownOn(after, A)).toBe(true)
    const r = await markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', after)
    expect('mark' in r && r.mark.thread).toBe(A)
    // The row's other card, of the thread it went into: its own mark, the first one untouched.
    await markCardSeen('bed-lead', { thread: B, row: 'msg-1' }, 'human', after)
    const read = await cardSeenOf('bed-lead', after)
    expect(rows(read).sort()).toEqual([`${A}/msg-1`, `${A}/msg-2`, `${B}/msg-1`])
    expect(replySeenMarkOf(read, after[1]!, { msgId: 'msg-2' })?.thread).toBe(A)
  })

  it('a card of a thread the node does not hold is refused, read inside the lock (a thread made meanwhile is known: review r2 S5)', async () => {
    expect(await markCardSeen('bed-lead', { thread: C, row: 'msg-1' }, 'human', [thread(A)])).toEqual({ refused: 'unknown_thread' })
    let reads = 0
    const r = await markCardSeen('bed-lead', { thread: C, row: 'msg-1' }, 'human', async () => { reads += 1; return [thread(A), thread(C)] })
    expect('mark' in r).toBe(true)
    expect(reads).toBe(1)
  })

  it('a moved thread is read from its new node with the marks written on the old one; the old node reads none', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A)])
    const onBed = [movedTo(A, 'orchard-lead')]
    const onOrchard = [thread(A, { movedFrom: { task: 'bed-lead', title: 'Beds', at: AT, by: 'agent' } } as Partial<OrgThread>)]
    expect(await cardSeenOf('bed-lead', onBed)).toEqual([])
    expect(rows(await cardSeenOf('orchard-lead', onOrchard))).toEqual([`${A}/msg-1`])
    // His Undo from the new node takes it off.
    const r = await unmarkCardSeen('orchard-lead', { thread: A, row: 'msg-1' }, HUMAN_BY, onOrchard)
    expect('mark' in r && r.mark.thread).toBe(A)
    expect(await cardSeenOf('orchard-lead', onOrchard)).toEqual([])
  })

  it('a moved thread\'s marks become its new node\'s at that node\'s write, so the old node sweeping its record keeps them', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A)])
    const onOrchard = [thread(A, { movedFrom: { task: 'bed-lead', title: 'Beds', at: AT, by: 'agent' } } as Partial<OrgThread>), thread(C)]
    await markCardSeen('orchard-lead', { thread: C, row: 'msg-3' }, 'human', onOrchard)
    expect((await stored()).map((s) => `${s.node}:${s.thread}`)).toEqual([`orchard-lead:${A}`, `orchard-lead:${C}`])
    // The beds' moved record is swept, then the beds write: the orchard's marks stay.
    await markCardSeen('bed-lead', { thread: B, row: 'msg-2' }, 'human', [thread(B)])
    expect(rows(await cardSeenOf('orchard-lead', onOrchard)).sort()).toEqual([`${A}/msg-1`, `${C}/msg-3`].sort())
  })

  it('a write on the old node while it holds the moved record gives the moved thread\'s marks to the new node at once (review r2 S3)', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A), thread(B)])
    await markCardSeen('bed-lead', { thread: B, row: 'msg-2' }, 'human', [movedTo(A, 'orchard-lead'), thread(B)])
    expect((await stored()).map((s) => `${s.node}:${s.thread}`)).toEqual([`orchard-lead:${A}`, `bed-lead:${B}`])
    // The beds sweep the moved record a week later and write again: the orchard's mark stays.
    await markCardSeen('bed-lead', { thread: B, row: 'msg-3' }, 'human', [thread(B)])
    const onOrchard = [thread(A, { movedFrom: { task: 'bed-lead', title: 'Beds', at: AT, by: 'agent' } } as Partial<OrgThread>)]
    expect(rows(await cardSeenOf('orchard-lead', onOrchard))).toEqual([`${A}/msg-1`])
  })

  it('a write prunes the written node\'s marks of a thread it no longer holds, and leaves other nodes\' marks', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A), thread(B)])
    await markCardSeen('herb-lead', { thread: C, row: 'msg-3' }, 'human', [thread(C)])
    // A was swept from the beds' file; a merged record's id in a `was` still counts as held.
    await markCardSeen('bed-lead', { thread: B, row: 'msg-2' }, 'human', [thread(B)])
    expect((await stored()).map((s) => `${s.node}:${s.thread}`)).toEqual([`herb-lead:${C}`, `bed-lead:${B}`])
  })

  it('a write prunes the marks of a task that no longer exists', async () => {
    await markCardSeen('herb-lead', { thread: C, row: 'msg-3' }, 'human', [thread(C)])
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A)])
    tasks.known.delete('herb-lead')
    await markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', [thread(A)])
    expect((await stored()).map((s) => s.node)).toEqual(['bed-lead', 'bed-lead'])
  })

  it(`over MAX_MARKS (${MAX_MARKS}) a session's marks go first, even newer than his (review r2 S1)`, async () => {
    const t0 = Date.parse('2026-12-01T00:00:00.000Z')
    const his: StoredMark = { ...mark('msg-his', new Date(t0).toISOString()), node: 'bed-lead' }
    const its: StoredMark[] = Array.from({ length: MAX_MARKS }, (_, i) => ({ ...mark(`msg-${i}`, new Date(t0 + (i + 1) * 1000).toISOString(), 'task:bed-lead'), node: 'bed-lead' }))
    await fs.mkdir(path.dirname(cardSeenFile()), { recursive: true })
    await fs.writeFile(cardSeenFile(), JSON.stringify({ v: CARD_SEEN_VERSION, marks: [his, ...its] }))
    await markCardSeen('bed-lead', { thread: T, row: 'msg-new' }, 'task:bed-lead', [thread(T)])
    const kept = await stored()
    expect(kept).toHaveLength(MAX_MARKS)
    expect(kept.some((m) => m.row === 'msg-his')).toBe(true)
    expect(kept.some((m) => m.row === 'msg-0')).toBe(false)
  })

  it(`keeps at most MAX_MARKS (${MAX_MARKS}) marks, the oldest dropped first`, async () => {
    const t0 = Date.parse('2026-12-01T00:00:00.000Z')
    // Written newest-first, so the cap must go by time, not by place in the file.
    const marks: StoredMark[] = Array.from({ length: MAX_MARKS }, (_, i) => ({ ...mark(`msg-${i}`, new Date(t0 + (MAX_MARKS - i) * 1000).toISOString()), node: 'bed-lead' }))
    await fs.mkdir(path.dirname(cardSeenFile()), { recursive: true })
    await fs.writeFile(cardSeenFile(), JSON.stringify({ v: CARD_SEEN_VERSION, marks }))
    await markCardSeen('bed-lead', { thread: T, row: 'msg-new' }, 'human', [thread(T)])
    const kept = await stored()
    expect(kept).toHaveLength(MAX_MARKS)
    expect(kept.some((m) => m.row === `msg-${MAX_MARKS - 1}`)).toBe(false) // the oldest
    expect(kept.some((m) => m.row === 'msg-0')).toBe(true)
    expect(kept.at(-1)?.row).toBe('msg-new')
  })

  it('his Undo: no mark is no_mark; past SEEN_UNDO_MS refused undo_gone and the mark stays', async () => {
    const threads = [thread(A)]
    expect(await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, HUMAN_BY, threads)).toEqual({ refused: 'no_mark' })
    const at = new Date('2026-12-14T10:00:00.000Z')
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, at)
    expect(await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, HUMAN_BY, threads, at.getTime() + SEEN_UNDO_MS + 1)).toEqual({ refused: 'undo_gone' })
    expect(await cardSeenOf('bed-lead', threads)).toHaveLength(1)
    const r = await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, HUMAN_BY, threads, at.getTime() + SEEN_UNDO_MS)
    expect('mark' in r && r.mark.row).toBe('msg-1')
    expect(await cardSeenOf('bed-lead', threads)).toEqual([])
  })

  it.each([
    ['bad JSON', '{"v":2,"marks":['],
    ['null', 'null'],
    ['a list', '[]'],
    ['a number', '5'],
    ['marks not a list', '{"v":2,"marks":5}'],
    ['no version', '{"marks":[]}'],
    ['the hash-keyed shape', JSON.stringify({ 'bed-lead': [{ thread: A, row: 'msg-1', part: 'pbeans', how: 'acknowledged', at: AT, by: 'human' }] })],
  ])('a file it cannot read (%s): reads answer none, the first write sets it aside once and a fresh store works', async (_name, text) => {
    await fs.mkdir(path.dirname(cardSeenFile()), { recursive: true })
    await fs.writeFile(cardSeenFile(), text)
    const threads = [thread(A)]
    expect(await cardSeenOf('bed-lead', threads)).toEqual([])
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads)
    await markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', threads)
    const aside = await asides()
    expect(aside).toHaveLength(1)
    expect(await fs.readFile(path.join(path.dirname(cardSeenFile()), aside[0]!), 'utf8')).toBe(text)
    expect(rows(await cardSeenOf('bed-lead', threads))).toEqual([`${A}/msg-1`, `${A}/msg-2`])
  })

  it('a file a newer release wrote: reads answer none, writes are refused, the file is left as it was; a mark of a `how` it does not know is kept (review r2 S4)', async () => {
    await fs.mkdir(path.dirname(cardSeenFile()), { recursive: true })
    const newer = JSON.stringify({ v: CARD_SEEN_VERSION + 1, marks: [{ ...mark('msg-1', AT, HUMAN_BY, A), node: 'bed-lead' }] })
    await fs.writeFile(cardSeenFile(), newer)
    expect(await cardSeenOf('bed-lead', [thread(A)])).toEqual([])
    await expect(markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', [thread(A)])).rejects.toBeInstanceOf(CardSeenNewer)
    await expect(unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, HUMAN_BY, [thread(A)])).rejects.toBeInstanceOf(CardSeenNewer)
    expect(await fs.readFile(cardSeenFile(), 'utf8')).toBe(newer)
    expect(await asides()).toEqual([])
    const glanced = { thread: A, row: 'msg-9', how: 'glanced', at: AT, by: 'human', node: 'bed-lead' }
    await fs.writeFile(cardSeenFile(), JSON.stringify({ v: CARD_SEEN_VERSION, since: AT, marks: [glanced] }))
    await markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', [thread(A)])
    expect(JSON.parse(await fs.readFile(cardSeenFile(), 'utf8')).marks).toContainEqual(glanced)
  })

  it('its start: the first read of a node with no store begins it, once; a later read keeps that time', async () => {
    const first = await cardSeenRead('bed-lead', [thread(A)])
    expect(first.since).not.toBeNull()
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A)])
    expect((await cardSeenRead('bed-lead', [thread(A)])).since).toBe(first.since)
    expect(JSON.parse(await fs.readFile(cardSeenFile(), 'utf8')).since).toBe(first.since)
  })

  it(`reads parse the file once per change, and several nodes are read from one parse (${MAX_MARKS} marks measured)`, async () => {
    const marks: StoredMark[] = Array.from({ length: MAX_MARKS }, (_, i) => ({ ...mark(`msg-${i}`, AT, HUMAN_BY, i % 2 ? A : B), node: i % 2 ? 'bed-lead' : 'herb-lead' }))
    await fs.mkdir(path.dirname(cardSeenFile()), { recursive: true })
    await fs.writeFile(cardSeenFile(), JSON.stringify({ v: CARD_SEEN_VERSION, since: AT, marks }))
    const p0 = _cardSeenParsesForTesting()
    const t0 = performance.now()
    const many = await cardSeenOfMany([{ node: 'bed-lead', threads: [thread(A)] }, { node: 'herb-lead', threads: [thread(B)] }])
    const ms = performance.now() - t0
    console.info(`card seen store: one read of ${MAX_MARKS} marks took ${ms.toFixed(1)} ms`)
    expect(many.get('bed-lead')).toHaveLength(MAX_MARKS / 2)
    expect(many.get('herb-lead')).toHaveLength(MAX_MARKS / 2)
    for (let i = 0; i < 5; i++) await cardSeenOf('bed-lead', [thread(A)])
    expect(_cardSeenParsesForTesting() - p0).toBe(1)
    await markCardSeen('bed-lead', { thread: A, row: 'msg-new' }, 'human', [thread(A)])
    const p1 = _cardSeenParsesForTesting()
    expect(await cardSeenOf('bed-lead', [thread(A)])).toHaveLength(MAX_MARKS / 2 + 1)
    expect(_cardSeenParsesForTesting() - p1).toBe(1)
  })
})
