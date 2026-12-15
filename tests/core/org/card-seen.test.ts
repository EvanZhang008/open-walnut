/**
 * A card's seen mark: the one rule of whether a card is seen (src/core/org/card-seen.ts cardSeen),
 * how a card is named (cardRefOf), a mark kept only whole (normalizeSeenMark) and found
 * (seenMarkOf, replySeenMarkOf); and the store (src/core/org/card-seen-store.ts): a mark read under
 * the thread it lives in now (merged, moved), pruned when its thread or its task is gone, capped
 * oldest first, and a file it cannot read set aside once. Invented garden data.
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
import { HUMAN_BY, SEEN_UNDO_MS, cardRefOf, cardSeen, normalizeSeenMark, replySeenMarkOf, seenKeyOf, seenMarkOf, type SeenMark } from '../../../src/core/org/card-seen.js'
import { CARD_SEEN_VERSION, MAX_MARKS, cardSeenFile, cardSeenOf, markCardSeen, threadKnownOn, unmarkCardSeen, type StoredMark } from '../../../src/core/org/card-seen-store.js'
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
  it('found by thread and row, the newest; another row or thread finds none', () => {
    const a = mark('msg-garden-1', '2026-12-14T10:00:00.000Z')
    const a2 = mark('msg-garden-1', '2026-12-14T11:00:00.000Z', 'task:bed-lead')
    const b = mark('msg-garden-2', '2026-12-14T12:00:00.000Z')
    const all = [a2, a, b]
    expect(seenMarkOf(all, { thread: T, row: 'msg-garden-1' })).toEqual(a2)
    expect(seenMarkOf(all, { thread: T, row: 'msg-garden-9' })).toBeNull()
    expect(seenMarkOf(all, { thread: 'th-00000000ab02', row: 'msg-garden-1' })).toBeNull()
    expect(seenMarkOf(null, { thread: T, row: 'msg-garden-1' })).toBeNull()
    expect(seenKeyOf(a)).toBe(seenKeyOf(a2))
    expect(seenKeyOf(a)).not.toBe(seenKeyOf(b))
  })
  it('a reply finds the mark of the chat row it was drawn on; with no row known, none (never by words)', () => {
    const all = [mark('msg-garden-1'), mark('msg-garden-2')]
    expect(replySeenMarkOf(all, T, { msgId: 'msg-garden-2' })).toEqual(all[1])
    expect(replySeenMarkOf(all, T, { msgId: 'msg-garden-9' })).toBeNull()
    expect(replySeenMarkOf(all, T, {})).toBeNull()
    expect(replySeenMarkOf(all, 'th-00000000ab02', { msgId: 'msg-garden-1' })).toBeNull()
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

  it('writes compact JSON, version 2, each mark with the node it was written on; a card keeps its newest mark', async () => {
    const threads = [thread(A)]
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, new Date('2026-12-14T10:00:00.000Z'))
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'task:bed-lead', threads, new Date('2026-12-14T10:05:00.000Z'))
    const text = await fs.readFile(cardSeenFile(), 'utf8')
    expect(text).not.toContain('\n ')
    expect(JSON.parse(text)).toEqual({ v: CARD_SEEN_VERSION, marks: [{ thread: A, row: 'msg-1', how: 'acknowledged', at: '2026-12-14T10:05:00.000Z', by: 'task:bed-lead', node: 'bed-lead' }] })
    expect(await cardSeenOf('bed-lead', threads)).toEqual([{ thread: A, row: 'msg-1', how: 'acknowledged', at: '2026-12-14T10:05:00.000Z', by: 'task:bed-lead' }])
  })

  it('a merged id: resolved on write, and a mark written before the merge reads under the thread it went into', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A), thread(B)])
    const after = mergedInto(A, B)
    expect(rows(await cardSeenOf('bed-lead', after))).toEqual([`${B}/msg-1`])
    expect(threadKnownOn(after, A)).toBe(true)
    const m = await markCardSeen('bed-lead', { thread: A, row: 'msg-2' }, 'human', after)
    expect(m.thread).toBe(B)
    expect((await stored()).map((s) => s.thread)).toEqual([A, B])
    // The same card marked again under its new id keeps one mark, the newest.
    await markCardSeen('bed-lead', { thread: B, row: 'msg-1' }, 'task:bed-lead', after)
    const read = await cardSeenOf('bed-lead', after)
    expect(rows(read).sort()).toEqual([`${B}/msg-1`, `${B}/msg-2`])
    expect(read.find((r) => r.row === 'msg-1')?.by).toBe('task:bed-lead')
  })

  it('a moved thread is read from its new node with the marks written on the old one; the old node reads none', async () => {
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', [thread(A)])
    const onBed = [movedTo(A, 'orchard-lead')]
    const onOrchard = [thread(A, { movedFrom: { task: 'bed-lead', title: 'Beds', at: AT, by: 'agent' } } as Partial<OrgThread>)]
    expect(await cardSeenOf('bed-lead', onBed)).toEqual([])
    expect(rows(await cardSeenOf('orchard-lead', onOrchard))).toEqual([`${A}/msg-1`])
    // His Undo from the new node takes it off.
    const r = await unmarkCardSeen('orchard-lead', { thread: A, row: 'msg-1' }, onOrchard)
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
    expect(await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, threads)).toEqual({ refused: 'no_mark' })
    const at = new Date('2026-12-14T10:00:00.000Z')
    await markCardSeen('bed-lead', { thread: A, row: 'msg-1' }, 'human', threads, at)
    expect(await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, threads, at.getTime() + SEEN_UNDO_MS + 1)).toEqual({ refused: 'undo_gone' })
    expect(await cardSeenOf('bed-lead', threads)).toHaveLength(1)
    const r = await unmarkCardSeen('bed-lead', { thread: A, row: 'msg-1' }, threads, at.getTime() + SEEN_UNDO_MS)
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
})
