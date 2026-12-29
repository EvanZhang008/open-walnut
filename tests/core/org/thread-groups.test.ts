/**
 * The groups of a node's Threads (src/core/org/thread-groups.ts; decided 2026-11-20): Need you,
 * Done, Waiting / Snoozed, Acknowledged, Closed, Archived. An acknowledged thread stays in
 * Acknowledged; having the AI sort it into closed, waiting or in progress was considered, and
 * keeping the group was chosen as simpler.
 *
 *  - The groups are exactly Needs you (to decide, to read), Working, Waiting, Acknowledged, Done, Closed,
 *    Archived, plus All, which shows every group but Archived.
 *  - Every thread shape the model can hold (each state, closed or not and how long ago, snoozed,
 *    asked in a task, acknowledged and not placed yet or placed in each place, listed or not) is in
 *    exactly one group, and the old groups map without a loss: To read to Needs you, Known to
 *    Acknowledged, Working or Waiting, Done to Closed (or Archived once a day old). A thread of a task below
 *    (`owner`) is left out of the mapping check: its line is another change's (thread-groups.ts).
 */
import { describe, expect, it } from 'vitest'
import { THREAD_STATES, type OrgThread } from '../../../src/core/org/threads-model.js'
import { ARCHIVE_AFTER_MS, FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS, THREAD_GROUP_LABELS, groupThreads, threadGroupOf, threadStateOf, type ThreadGroup } from '../../../src/core/org/thread-groups.js'
import { isKnown } from '../../../src/core/org/thread-known.js'
import { snoozedNow } from '../../../src/core/org/thread-view.js'
import { NOW, ago, threadShapes as shapes } from './thread-shapes'


/** The groups as they were before 2026-11-20 (needs, read, known, working, waiting, done), owner line aside. */
function oldGroupOf(t: OrgThread, listed: boolean): string {
  if (t.closed) return 'done'
  if (snoozedNow(t, NOW)) return 'waiting'
  if (t.askedIn && !t.askedIn.answered) return 'waiting'
  if (t.state === 'needs') return 'needs'
  const asked = t.messages.some((m) => !m.answer)
  if (t.state === 'answered') return listed ? 'read' : asked ? 'asked' : 'over'
  if (isKnown(t)) return 'known'
  if (t.state === 'pending') return 'waiting'
  return 'working'
}

/** Where each old group may land now. */
const OLD_TO_NEW: Record<string, readonly ThreadGroup[]> = {
  needs: ['needs'], read: ['read'], known: ['known', 'working', 'waiting'], working: ['working'], waiting: ['waiting'], done: ['done', 'archived'],
  // A result he has read: over for him (the finished group's place while that one is not drawn).
  over: ['known', 'waiting'],
  // One that holds a question nobody answered stays open (2026-12-25: his Acknowledge of the rest put it in Done).
  asked: ['working', 'waiting'],
}

describe('the groups of his Threads', () => {
  it('are exactly Needs you (to decide, and to read), Working, Waiting, Acknowledged, Done (the finished kind), Closed and Archived, in that order', () => {
    expect(THREAD_GROUPS).toEqual(['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived'])
    expect(THREAD_GROUPS.map((g) => THREAD_GROUP_LABELS[g])).toEqual(['Needs you', 'Needs you', 'WIP', 'Snoozed', 'Acknowledged', 'Done', 'Closed', 'Archived'])
    // Needs you open, the rest folded below them, in that order.
    expect([...FOR_HIM_GROUPS, ...FOLDED_GROUPS]).toEqual(THREAD_GROUPS)
  })

  it('every thread shape is in exactly one group, and the old groups map without a loss', () => {
    const all = shapes()
    expect(all.length).toBe(THREAD_STATES.length * 3 * 2 * 3 * (5 + 4) * 2)
    for (const { t, listed, name } of all) {
      const g = threadGroupOf(t, listed, NOW)
      expect(THREAD_GROUPS, name).toContain(g)
      expect(OLD_TO_NEW[oldGroupOf(t, listed)], `${name}: was ${oldGroupOf(t, listed)}, now ${g}`).toContain(g)
    }
    // groupThreads puts each in one group, none lost.
    const ts = all.filter((x) => !x.listed).map((x) => x.t)
    const groups = groupThreads(ts, NOW)
    expect(Object.values(groups).flat()).toHaveLength(ts.length)
    expect(new Set(Object.values(groups).flat().map((t) => t.id)).size).toBe(ts.length)
  })

  it('a result he acknowledged is over at once (the place of the finished group), then where the node placed it', () => {
    const held = (to?: 'working' | 'waiting', at = ago(5e5)) => ({ id: 'th-bbbbbbbbbbbb', title: 'Trays', state: 'pending', createdAt: ago(9e6), updatedAt: ago(1e6), messages: [], ackedAt: ago(1e6), ...(to ? { ackPlaced: { to, by: 'node', at } } : {}) }) as OrgThread
    expect(threadGroupOf(held(), false, NOW)).toBe('known')
    expect(threadGroupOf(held('working'), false, NOW)).toBe('working')
    expect(threadGroupOf(held('waiting'), false, NOW)).toBe('waiting')
    // A placement from before this Acknowledge does not count: it is deciding again.
    expect(threadGroupOf(held('waiting', ago(2e6)), false, NOW)).toBe('known')
    // It is Done, so it gives its task's Board card no state: the card says the task's own.
    expect(threadStateOf([held()], NOW)).toBeNull()
  })

  it('a closed thread is Closed for a day, then Archived', () => {
    const closed = (at: string) => ({ id: 'th-cccccccccccc', title: 'Trays', state: 'answered', createdAt: ago(9e7), updatedAt: at, messages: [], closed: { how: 'acked', at, by: 'human' } }) as OrgThread
    expect(threadGroupOf(closed(ago(ARCHIVE_AFTER_MS - 1)), false, NOW)).toBe('done')
    expect(threadGroupOf(closed(ago(ARCHIVE_AFTER_MS)), false, NOW)).toBe('archived')
  })

  it('a task reads its first open group: needs > read > working > waiting, never a closed one', () => {
    const th = (id: string, state: string, extra: Partial<OrgThread> = {}) => ({ id, title: id, state, createdAt: ago(9e6), updatedAt: ago(1e6), messages: [], ...extra }) as OrgThread
    expect(threadStateOf([th('w', 'pending'), th('k', 'working')], NOW)?.state).toBe('working')
    expect(threadStateOf([th('w', 'pending')], NOW)?.state).toBe('waiting')
    expect(threadStateOf([th('c', 'answered', { closed: { how: 'acked', at: ago(1e5), by: 'human' } as never })], NOW)).toBeNull()
  })
})
