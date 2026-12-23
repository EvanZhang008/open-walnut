/**
 * When a thread entered its group (experiment threads_feed_stable; src/core/org/thread-entered.ts
 * entryAt and stampEntered, thread-groups.ts inEntryOrder, task-lines.ts withLineSince): the order of
 * a Threads list's groups. A card entering a group goes last, an update never moves one, a thread new
 * to a node (a move from another node too) enters there at that write, a move with no write takes the
 * clock's own time or the moment first seen (never the old stamp, never a task's status time), a
 * thread placed out of Pending triage (by a write, or by its clock) enters its group then, a line
 * keeps the time stored with it, and ties break on the thread id. The store runs on a temp home.
 * The class guard over every group branch is thread-entry-stable-guard.test.ts. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-entered'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { entryAt, stampEntered } from '../../../src/core/org/thread-entered.js'
import { ARCHIVE_AFTER_MS, groupThreads, inEntryOrder, legacyEnteredAt, TRIAGE_MAX_MS } from '../../../src/core/org/thread-groups.js'
import { withLineSince, type TaskLine } from '../../../src/core/task-lines.js'
import { setFeedStableSwitch } from '../../../src/core/org/thread-feed-switch.js'

const NODE = 'node-thread-entered'
const T0 = Date.parse('2026-12-06T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const DAY = 24 * 60
let n = 0
const thread = (min: number, extra: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-${(++n).toString(16).padStart(12, '0')}`, title: `Row ${n}`, titled: true, createdAt: at(min), updatedAt: at(min), state: 'answered',
  reply: `Row ${n} is netted.`, replyAt: at(min),
  messages: [{ id: `tm-${n.toString(16).padStart(6, '0')}`, at: at(min - 1), text: `Net row ${n}?`, via: 'chat', answer: { text: 'Done.', at: at(min) } }],
  ...extra,
} as OrgThread)
const ids = (l: readonly { id: string }[]) => l.map((t) => t.id)
const file = (threads: OrgThread[]) => ({ version: 1 as const, taskId: NODE, threads })
const entered = (group: 'read' | 'needs' | 'waiting' | 'working' | 'done', min: number) => ({ entered: { group, at: at(min) } })

describe('the order of a list (inEntryOrder, by the entry a read served)', () => {
  it('oldest entry first, a card entering last, new words on a card that stays moving none', () => {
    const a = { ...thread(10), ...entered('read', 10) }
    const b = { ...thread(20), ...entered('read', 20) }
    const a2 = { ...a, reply: 'Row netted twice.', replyAt: at(90), updatedAt: at(90) }
    const c = { ...thread(95), ...entered('read', 95) }
    expect(ids(inEntryOrder([a2, b, c], ['read']))).toEqual([a.id, b.id, c.id])
    // The groups his Threads draw are newest change first (2026-12-23), whatever the entries say.
    expect(ids(groupThreads([a2, b, c], NOW).read)).toEqual([c.id, a.id, b.id])
  })

  it('a card the page draws in another group than its served entry (it saw the move first) goes last; a plain list takes each entry', () => {
    const a = { ...thread(10), ...entered('read', 10) }
    const moved = { ...thread(5), ...entered('waiting', 5) }
    const b = { ...thread(20), ...entered('read', 20) }
    expect(ids(inEntryOrder([moved, b, a], ['read']))).toEqual([a.id, b.id, moved.id])
    expect(ids(inEntryOrder([b, a, moved], null))).toEqual([moved.id, a.id, b.id])
  })

  it('two entries in one millisecond break on the thread id, whatever order they came in', () => {
    const x = { ...thread(30), id: 'th-0000000000bb', ...entered('read', 30) }
    const y = { ...thread(30), id: 'th-0000000000aa', ...entered('read', 30) }
    expect(ids(inEntryOrder([x, y], ['read']))).toEqual([y.id, x.id])
    expect(ids(inEntryOrder([y, x], ['read']))).toEqual([y.id, x.id])
  })
})

describe('the entry a read serves for a move with no write (entryAt)', () => {
  const FLIP = at(110)
  it('a close archived a day later, a snooze that ended: the clock\'s own time', () => {
    const closed = { ...thread(0), closed: { how: 'acked' as const, at: at(0), by: 'human' }, ...entered('done', 0) }
    expect(entryAt(closed, 'archived', T0 + ARCHIVE_AFTER_MS + 1, FLIP)).toBe(new Date(T0 + ARCHIVE_AFTER_MS).toISOString())
    const snoozed = { ...thread(0), snoozed: { until: at(60), at: at(1) }, ...entered('waiting', 1) }
    expect(entryAt(snoozed, 'read', NOW, FLIP)).toBe(at(60))
  })

  it('moved by a task starting or stopping, or an ask answered elsewhere: the moment first seen, never a task\'s status time', () => {
    const placed = { ...thread(0), tasks: ['task-hedge'], ...entered('waiting', 3) }
    expect(entryAt(placed, 'working', NOW, FLIP)).toBe(FLIP)
    const asked = { ...thread(0), askedIn: { task: 'task-shed', title: 'Shed', ask: 'Paint it?', via: 'owner' as const, answered: true }, ...entered('waiting', 2) }
    expect(entryAt(asked, 'read', NOW, FLIP)).toBe(FLIP)
  })

  it('the review\'s case: a pending thread whose task works stays at its place in Working through every status update of that task', () => {
    // Stamped in Working by the write that saw the task work (the read's own inputs), then read twice:
    // nothing of the task's status is an input of the time.
    const a = { ...thread(0, { state: 'pending', tasks: ['task-x'] }), id: 'th-00000000000a', ...entered('working', 0) }
    const b = { ...thread(0, { state: 'pending', tasks: ['task-y'] }), id: 'th-00000000000b', ...entered('working', 2 * DAY) }
    for (const later of [NOW, NOW + 5 * DAY * 60_000]) {
      const served = [a, b].map((t) => ({ ...t, entered: { group: 'working' as const, at: entryAt(t, 'working', later, new Date(later).toISOString()) } }))
      expect(ids(inEntryOrder(served, ['working']))).toEqual([a.id, b.id])
    }
  })

  it('a thread never stamped keeps the old order (newest change first), ahead of every stamp', () => {
    const old = [thread(10), thread(30), thread(20)]
    expect(legacyEnteredAt(old[1]!) < legacyEnteredAt(old[0]!)).toBe(true)
    expect(legacyEnteredAt(old[0]!) < at(0)).toBe(true)
    expect(entryAt(old[0]!, 'read', NOW, FLIP)).toBe(legacyEnteredAt(old[0]!))
  })
})

describe('the stamp (stampEntered)', () => {
  it('a new thread and one this write moved enter now; one that stays keeps its time; an old one gets the time it was read by', () => {
    const old = thread(10)
    const stays = { ...thread(20), ...entered('read', 20) }
    const moves = { ...thread(30), ...entered('read', 30) }
    const cur = file([old, stays, moves])
    const fresh = thread(110, { state: 'needs' })
    const next = file([{ ...old, title: 'Row renamed' }, { ...stays, reply: 'Still netted.', replyAt: at(115) }, { ...moves, state: 'pending' }, fresh])
    const by = new Map(stampEntered(cur, next, NOW).threads.map((t) => [t.id, t.entered]))
    expect(by.get(old.id)).toEqual({ group: 'read', at: legacyEnteredAt(old) })
    expect(by.get(stays.id)).toEqual({ group: 'read', at: at(20) })
    expect(by.get(moves.id)).toEqual({ group: 'waiting', at: new Date(NOW).toISOString() })
    expect(by.get(fresh.id)).toEqual({ group: 'needs', at: new Date(NOW).toISOString() })
  })

  it('a thread that entered Needs you on node A on day 1 and moves to node B on day 6 sorts last in B\'s Needs you', () => {
    const onA = { ...thread(0, { state: 'needs' }), ...entered('needs', 0) }
    const b1 = { ...thread(DAY, { state: 'needs' }), ...entered('needs', DAY) }
    const b2 = { ...thread(2 * DAY, { state: 'needs' }), ...entered('needs', 2 * DAY) }
    const day6 = T0 + 6 * DAY * 60_000
    // The move brings its entry along (moveThreadIn keeps every field): new to B's file, it enters there now.
    const out = stampEntered(file([b1, b2]), file([b1, b2, onA]), day6).threads
    expect(out.find((t) => t.id === onA.id)!.entered).toEqual({ group: 'needs', at: new Date(day6).toISOString() })
    expect(ids(inEntryOrder(out, ['needs']))).toEqual([b1.id, b2.id, onA.id])
  })

  it('placed out of Pending triage (its mark cleared, the group the server counts unchanged) it enters its group then', () => {
    const triaged = { ...thread(0, { state: 'working', forNow: at(100), replyAt: undefined, messages: [] }), ...entered('working', 100) }
    const other = { ...thread(0, { state: 'working', messages: [] }), ...entered('working', 105) }
    const placed = { ...triaged, forNow: undefined }
    const out = stampEntered(file([triaged, other]), file([placed, other]), NOW).threads
    expect(out.find((t) => t.id === triaged.id)!.entered).toEqual({ group: 'working', at: new Date(NOW).toISOString() })
    expect(ids(inEntryOrder(out, ['working']))).toEqual([other.id, triaged.id])
  })

  it('left in Pending triage until its clock ran out (no write placed it), it entered its group then; a later write that places it keeps that time', () => {
    const marked = { ...thread(0, { state: 'working', forNow: at(0), replyAt: undefined, messages: [] }), ...entered('working', 0) }
    const other = { ...thread(0, { state: 'working', messages: [] }), ...entered('working', 10) }
    const ends = new Date(T0 + TRIAGE_MAX_MS).toISOString()
    // Still in triage by its clock: its stamp; the clock over: the clock's end, after the card that entered meanwhile.
    expect(entryAt(marked, 'working', T0 + 20 * 60_000, at(20))).toBe(at(0))
    expect(entryAt(marked, 'working', NOW, at(120))).toBe(ends)
    expect(ids(inEntryOrder([marked, other].map((t) => ({ ...t, entered: { group: 'working' as const, at: entryAt(t, 'working', NOW, at(120)) } })), ['working']))).toEqual([other.id, marked.id])
    const out = stampEntered(file([marked, other]), file([{ ...marked, forNow: undefined }, other]), NOW).threads
    expect(out.find((t) => t.id === marked.id)!.entered).toEqual({ group: 'working', at: ends })
  })

  it('a write that changes no group leaves the file as it is', () => {
    const t = { ...thread(20), ...entered('read', 20) }
    const next = file([{ ...t, title: 'Row two' }])
    expect(stampEntered(file([t]), next, NOW)).toBe(next)
  })
})

describe('a line\'s own time, stored with its status (withLineSince)', () => {
  const line = (id: string, state: TaskLine['state'], item?: string): TaskLine => ({ id, kind: item ? 'ask' : 'watch', state, what: `Line ${id}`, ...(item ? { item } : {}) })
  it('an ask line takes the time it was asked; any other line the pass that first derived it; kept while it keeps its id and state; a new state is a new time', () => {
    const first = withLineSince([line('action:apr-1', 'needs', 'apr-1'), line('watch:frost', 'waiting')], undefined, (item) => (item === 'apr-1' ? at(5) : undefined), T0)
    expect(first.map((l) => l.since)).toEqual([at(5), at(0)])
    const again = withLineSince([line('action:apr-1', 'needs', 'apr-1'), line('watch:frost', 'waiting')], first, () => undefined, NOW)
    expect(again.map((l) => l.since)).toEqual([at(5), at(0)])
    const moved = withLineSince([line('watch:frost', 'working')], again, () => undefined, NOW)
    expect(moved[0]!.since).toBe(new Date(NOW).toISOString())
  })
})

describe('the store stamps every write, the switch on', () => {
  beforeEach(async () => {
    setFeedStableSwitch(true)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  })
  afterAll(async () => {
    setFeedStableSwitch(false)
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('a thread written before the stamp keeps its place on its first write, and a move to another group goes last there', async () => {
    const a = thread(10)
    const b = thread(20)
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [a, b] }))
    // A rename (no group change): every thread stamped with the time a read served it by, nothing moves.
    await store.patchThread(NODE, a.id, { title: 'Row one, netted' }, 'node')
    const read = (await store.readThreads(NODE)).threads
    expect(read.every((t) => !!t.entered)).toBe(true)
    expect(read.find((t) => t.id === a.id)!.entered).toEqual({ group: 'read', at: legacyEnteredAt(a) })
    expect(ids(inEntryOrder(groupThreads(read, Date.now()).read, ['read']))).toEqual([b.id, a.id])
    // Moved to Waiting by the node: it entered Waiting now.
    const t0 = Date.now()
    await store.patchThread(NODE, b.id, { state: 'pending' }, 'node')
    const moved = (await store.readThreads(NODE)).threads.find((t) => t.id === b.id)!
    expect(moved.entered?.group).toBe('waiting')
    expect(Date.parse(moved.entered!.at)).toBeGreaterThanOrEqual(t0 - 1000)
  })

  it('off, a write stamps nothing: it costs what it did before the experiment', async () => {
    setFeedStableSwitch(false)
    const a = thread(10)
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [a] }))
    await store.patchThread(NODE, a.id, { state: 'pending' }, 'node')
    expect((await store.readThreads(NODE)).threads.find((t) => t.id === a.id)!.entered).toBeUndefined()
  })
})
