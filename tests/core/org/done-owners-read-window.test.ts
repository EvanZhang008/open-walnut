/**
 * The status pass reads the threads of completed tasks only inside a window, and a completed task
 * with nothing listable only once per stored version (review F1, 2026-12-12: poppedIndex had begun
 * to read every completed task's threads file about once a second, and to keep each parse alive).
 *
 * N completed owners under one lead: those completed within DONE_LISTED_MS are read, a few of them
 * hold an unread answer to his reply typed in the lead's list (listable), the rest hold nothing
 * listable. Counts come from a spy on the store's reads, never from times.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-done-owners-read-window'))

const spy = vi.hoisted(() => ({ ids: [] as string[], reads: [] as string[], versions: [] as string[] }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return {
    ...m,
    threadTaskIds: async () => [...new Set([...(await m.threadTaskIds()), ...spy.ids])],
    readThreads: async (id: string) => { spy.reads.push(id); return m.readThreads(id) },
    threadsVersion: async (id: string) => { spy.versions.push(id); return m.threadsVersion(id) },
  }
})

import { readCardTags } from '../../../src/lib/card-tag.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { emptyThreads, fileMessage, setAnswers, type OrgThread } from '../../../src/core/org/threads-model.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { threadsJsonFile } from '../../../src/core/org/threads-sync.js'
import { RACY_MS } from '../../../src/utils/json-kept.js'
import { _forgetDoneOwnersForTesting, DONE_LISTED_MS, poppedIndex } from '../../../src/core/org/thread-popup.js'
import { DONE_TASK_REASONS } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import type { Task } from '../../../src/core/types.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 9, min)).toISOString()
const NOW = Date.parse(at(20))
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => { inForce(true); _forgetDoneOwnersForTesting(); spy.ids = []; spy.reads = []; spy.versions = [] })
afterEach(() => { inForce(false); resetReadMarks(); vi.restoreAllMocks() })

const VP = 'vp-orchard', LEAD = 'lead-beds'
const N = 2000, IN_WINDOW = 30, LISTABLE = 3
const sub = (i: number) => `sub-row-${String(i).padStart(4, '0')}`
const task = (id: string, parent?: string, completedAt?: string | null): Task => ({
  id, title: id, threads_on: true, ...(parent ? { parent_task_id: parent } : {}),
  ...(completedAt === undefined ? { phase: 'IN_PROGRESS', status: 'todo' } : { phase: 'COMPLETE', status: 'done', ...(completedAt ? { completed_at: completedAt } : {}) }),
} as unknown as Task)

/** The first IN_WINDOW completed inside the window, the rest before it (every tenth with no completed_at). */
function board(): Task[] {
  const inside = new Date(NOW - DONE_LISTED_MS / 3).toISOString()
  const before = new Date(NOW - DONE_LISTED_MS - 60_000).toISOString()
  const subs = Array.from({ length: N }, (_, i) => task(sub(i), LEAD, i < IN_WINDOW ? inside : i % 10 === 0 ? null : before))
  return [task(VP), task(LEAD, VP), ...subs]
}

/** A thread of `owner`: his Follow up typed in `typedIn`'s list ('': its own), answered, unread. */
function answered(owner: string, typedIn: string): OrgThread {
  let f = fileMessage(emptyThreads(owner), {
    text: 'which bed should the trays go to', images: [], via: 'follow-up', at: at(1), key: `k-${owner}`,
    ...(typedIn ? { delivery: { state: 'delivered', at: at(1), via: typedIn, seen: at(1) } } : {}),
  } as never).file
  const id = f.threads[0]!.id
  const reply = `Moved the trays to the south bed.\n<walnut-card thread="${id}" state="answered" summary="Trays moved."/>`
  f = setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, { after: at(0), upTo: at(2) }, at(2)), { sid: 'S1', host: '__local__' })).file
  return { ...f.threads[0]!, state: 'answered' }
}

async function seed(): Promise<Task[]> {
  const all = board()
  spy.ids = all.filter((t) => t.parent_task_id === LEAD).map((t) => t.id)
  for (let i = 0; i < IN_WINDOW; i++) {
    const t = answered(sub(i), i < LISTABLE ? LEAD : '')
    await writeThreadsFor(sub(i), (cur) => ({ file: { ...cur, threads: [t] }, out: undefined }))
  }
  // The passes come a moment after the writes: a file changed within RACY_MS has no version yet
  // (json-kept.ts) and is read every time, as it must be.
  const real = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => real() + RACY_MS)
  spy.reads = []; spy.versions = []
  return all
}

const outside = (ids: readonly string[]) => ids.filter((id) => id.startsWith('sub-row-') && Number(id.slice(8)) >= IN_WINDOW)

describe('the status pass reads completed tasks inside the window only', () => {
  it(`of ${N} completed owners, ${IN_WINDOW} in the window and ${LISTABLE} listable: the second pass reads ${LISTABLE} files, and none outside the window at all`, async () => {
    const all = await seed()
    const first = await poppedIndex({ all, now: NOW })
    expect(new Set(spy.reads).size).toBe(IN_WINDOW)
    const lead = first.byViewer.get(LEAD) ?? []
    expect(lead.map((r) => r.owner.task_id).sort()).toEqual([sub(0), sub(1), sub(2)])
    // The one fact its readers judge it by (thread-view.ts aboveReasonsOf).
    for (const r of lead) expect(r.above).toEqual([...DONE_TASK_REASONS])
    expect(first.byViewer.get(VP) ?? []).toEqual([])

    spy.reads = []; spy.versions = []
    const second = await poppedIndex({ all, now: NOW })
    expect(spy.reads.length).toBe(LISTABLE)
    expect(new Set(spy.versions).size).toBe(IN_WINDOW)
    expect((second.byViewer.get(LEAD) ?? []).length).toBe(LISTABLE)

    // The route's read of one viewer: the same owners, the same verdicts.
    spy.reads = []
    const route = await poppedIndex({ all, onlyViewer: LEAD, now: NOW })
    expect(spy.reads.length).toBe(LISTABLE)
    expect((route.byViewer.get(LEAD) ?? []).map((r) => r.id).sort()).toEqual(lead.map((r) => r.id).sort())
    expect(outside([...spy.reads, ...spy.versions])).toEqual([])
  })

  it('a completed owner whose file changed is read again; past the window it is not read at all', async () => {
    const all = await seed()
    await poppedIndex({ all, now: NOW })
    // Owner 5 (nothing listable) gets a reply he typed in the lead's list: a new version.
    const t = answered(sub(5), LEAD)
    await writeThreadsFor(sub(5), (cur) => ({ file: { ...cur, threads: [t] }, out: undefined }))
    spy.reads = []
    const after = await poppedIndex({ all, now: NOW })
    expect(spy.reads).toContain(sub(5))
    expect((after.byViewer.get(LEAD) ?? []).map((r) => r.owner.task_id)).toContain(sub(5))
    // A day past the window, nothing of them is read.
    spy.reads = []; spy.versions = []
    const later = await poppedIndex({ all, now: NOW + DONE_LISTED_MS })
    expect([...spy.reads, ...spy.versions].filter((id) => id.startsWith('sub-row-'))).toEqual([])
    expect(later.byViewer.get(LEAD) ?? []).toEqual([])
  })

  it('a completed owner whose file fails to read is left out; the lead\'s list and the status pass still answer', async () => {
    const all = await seed()
    fs.writeFileSync(threadsJsonFile(sub(1)), '{ not json')
    const every = await poppedIndex({ all, now: NOW })
    expect((every.byViewer.get(LEAD) ?? []).map((r) => r.owner.task_id).sort()).toEqual([sub(0), sub(2)])
    const route = await poppedIndex({ all, onlyViewer: LEAD, now: NOW })
    expect((route.byViewer.get(LEAD) ?? []).length).toBe(2)
    // An OPEN owner's failed read still fails the read, as before.
    const open = all.map((t) => (t.id === sub(1) ? task(sub(1), LEAD) : t))
    await expect(poppedIndex({ all: open, now: NOW })).rejects.toThrow()
  })
})
