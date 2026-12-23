/**
 * One pass of the re-check clock (src/core/sessions/needs-recheck.ts): a session's "needs you"
 * unconfirmed for NEEDS_RECHECK_MS gets ONE trigger note in its own session, recorded on the task
 * first; a fresh ask and a task with no session are left alone.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { SessionRecord, Task } from '../../src/core/types.js'

const tasks = new Map<string, Task>()
const writes: { id: string; patch: Record<string, unknown> }[] = []
const sends: { sid: string; text: string; source?: string; messageId?: string }[] = []
/** The rows each session still holds (a send of an id still queued collapses onto it, as enqueueMessage does). */
const queues = new Map<string, { id: string; status: string }[]>()

vi.mock('../../src/core/task-manager.js', () => ({
  listTasks: async () => [...tasks.values()],
  updateTaskRaw: async (id: string, patch: Record<string, unknown>) => {
    writes.push({ id, patch })
    tasks.set(id, { ...tasks.get(id)!, ...patch } as Task)
    return { changed: true }
  },
}))
vi.mock('../../src/core/task-wait-until.js', () => ({
  WAIT_UNTIL_SEND_SOURCE: 'wait-until',
}))
/** A slow session lookup, held until a test lets it go (null: answers at once); `arrived` counts the lookups held. */
let held: Promise<void> | null = null
let arrived = 0
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (id: string) => { if (held) { arrived++; await held } return id === 'nosess' ? [] : [{ claudeSessionId: `s-${id}`, taskId: id, process_status: 'stopped' } as SessionRecord] },
}))
vi.mock('../../src/core/routines/session-target.js', () => ({
  pickDeliverySession: (rows: SessionRecord[]) => rows[0] ?? null,
}))
let routines: { id: string; enabled: boolean; state?: Record<string, unknown> }[] = []
vi.mock('../../src/core/routines/routines-core.js', () => ({
  listRoutines: async () => ({ jobs: routines }),
}))
vi.mock('../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sid: string, text: string, o: { source?: string; messageId?: string }) => {
    sends.push({ sid, text, source: o.source, messageId: o.messageId })
    const q = queues.get(sid) ?? []
    if (o.messageId && !q.some((m) => m.id === o.messageId)) q.push({ id: o.messageId, status: 'pending' })
    queues.set(sid, q)
  },
  getQueue: async (sid: string) => queues.get(sid) ?? [],
}))

import { runNeedsRecheck, needsRecheckKey, NEEDS_RECHECK_MS } from '../../src/core/sessions/needs-recheck.js'
import { isEventRowOf } from '../../src/core/sessions/event-rows.js'

const NOW = Date.parse('2026-10-28T18:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const needs = (id: string, checkedAt: string): Task => ({
  id, title: `T ${id}`, phase: 'NEED_ACTION', status: 'in_progress',
  user_status: { state: 'needs', source: 'session', ask: 'Sign in on the Mac', checkedAt },
}) as Task

beforeEach(() => {
  tasks.clear(); writes.length = 0; sends.length = 0; routines = []; queues.clear()
  for (const t of [needs('old', ago(NEEDS_RECHECK_MS + 60_000)), needs('fresh', ago(60_000)), needs('nosess', ago(10 * NEEDS_RECHECK_MS))]) tasks.set(t.id, t)
})

describe('a re-check pass', () => {
  it('a re-check of the same ask while the last one is still queued goes onto that row; one after it ran is new (2026-12-14)', async () => {
    const checkedAt = tasks.get('old')!.user_status!.checkedAt
    const key = needsRecheckKey('old', 'Sign in on the Mac', checkedAt)
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
    expect(isEventRowOf(sends[0].messageId!, key)).toBe(true)
    // Its host asleep: nothing took it, and the next period re-checks the same ask onto the same row.
    expect(await runNeedsRecheck(NOW + NEEDS_RECHECK_MS + 60_000)).toContain('old')
    const old = sends.filter((x) => x.sid === 's-old')
    expect(old).toHaveLength(2)
    expect(old[1].messageId).toBe(old[0].messageId)
    expect(queues.get('s-old')).toHaveLength(1)
    // It ran (gone from the queue), the ask unchanged: the next re-check is a new row of the same key.
    queues.set('s-old', [])
    await runNeedsRecheck(NOW + 2 * (NEEDS_RECHECK_MS + 60_000))
    const third = sends.filter((x) => x.sid === 's-old')[2]
    expect(third.messageId).not.toBe(old[0].messageId)
    expect(isEventRowOf(third.messageId!, key)).toBe(true)
    // The session said the ask again (a new check), or another decision: another key.
    expect(needsRecheckKey('old', 'Sign in on the Mac', ago(0))).not.toBe(key)
    expect(needsRecheckKey('old', 'dec-2', checkedAt)).not.toBe(key)
  })

  it('a tick while the last pass still runs does nothing: one note, never two (2026-12-04 review: a slow pass overlapped)', async () => {
    let release!: () => void
    held = new Promise<void>((r) => { release = r })
    arrived = 0
    const first = runNeedsRecheck(NOW)
    // The second tick comes while the first waits before its stamp.
    let secondDone = false
    const second = runNeedsRecheck(NOW + 1_000).then((w) => { secondDone = true; return w })
    // Both passes as far as they go: the second at the same wait, or already done with nothing.
    await vi.waitFor(() => expect(arrived + (secondDone ? 1 : 0)).toBe(2))
    release()
    held = null
    expect(await second).toEqual([])
    expect(await first).toEqual(['old'])
    expect(sends).toHaveLength(1)
  })

  it('wakes only the stale ask with a session, recorded before the send', async () => {
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
    expect(writes).toEqual([{ id: 'old', patch: { needs_recheck: { at: new Date(NOW).toISOString(), count: 1, ask: 'Sign in on the Mac' } } }])
    expect(sends).toHaveLength(1)
    expect(sends[0].sid).toBe('s-old')
    expect(sends[0].source).toBe('wait-until')
    expect(sends[0].text).toContain('kind="trigger"')
    expect(sends[0].text).toContain('"Sign in on the Mac"')
  })

  it('the next pass inside the period asks nothing again; the next period counts up', async () => {
    await runNeedsRecheck(NOW)
    expect(await runNeedsRecheck(NOW + 60_000)).toEqual([])
    // By then the fresh ask is due too, for its first re-check.
    expect(await runNeedsRecheck(NOW + NEEDS_RECHECK_MS + 60_000)).toEqual(['old', 'fresh'])
    expect(tasks.get('fresh')!.needs_recheck!.count).toBe(1)
    expect(tasks.get('old')!.needs_recheck!.count).toBe(2)
  })

  it('a task that no longer asks the user has its count cleared, and the next ask starts at one', async () => {
    await runNeedsRecheck(NOW)
    // Its re-check turn runs as Working: the count stays.
    tasks.set('old', { ...tasks.get('old')!, user_status: { state: 'working' } } as Task)
    await runNeedsRecheck(NOW + 60_000)
    expect(tasks.get('old')!.needs_recheck!.count).toBe(1)
    tasks.set('old', { ...tasks.get('old')!, user_status: { state: 'waiting', kind: 'task', waitingOn: 'The review' } } as Task)
    await runNeedsRecheck(NOW + 2 * 60_000)
    expect(tasks.get('old')!.needs_recheck).toBeNull()
  })
})

describe('a trigger armed to watch the ask (trigger_create watches:"ask")', () => {
  it('keeps the re-check quiet by checking: each run is the ask\'s check; armed but not checking, the re-check comes', async () => {
    const old = tasks.get('old')!
    tasks.set('old', { ...old, recheck_watch: [{ trigger: 'tr-1', watches: 'ask', at: ago(1000) }] })
    routines = [{ id: 'tr-1', enabled: true }]
    // Armed, but its runs never stamped the ask (2026-11-04: such asks read NOT VERIFIED for days): due.
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
    // Its run 10 minutes ago is the ask's last check (the sync's stampChecked): quiet.
    tasks.set('old', { ...old, needs_recheck: null, recheck_watch: [{ trigger: 'tr-1', watches: 'ask', at: ago(1000) }], user_status: { ...old.user_status!, checkedAt: ago(10 * 60_000), checkedBy: 'check' } })
    expect(await runNeedsRecheck(NOW)).toEqual([])
  })

  it('a watch of a letter does not cover the ask, and the note offers agent-ack for no change', async () => {
    tasks.set('old', { ...tasks.get('old')!, recheck_watch: [{ trigger: 'tr-1', watches: 'lt-abcd-1234', at: ago(1000) }] })
    routines = [{ id: 'tr-1', enabled: true }]
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
    expect(sends[0].text).toContain('<walnut-turn status="agent-ack"/>')
    expect(sends[0].text).toContain('watches:"ask"')
  })
})

describe('a decision letter of the task', () => {
  it('gets the same note, unless a live trigger of the task watches that letter', async () => {
    const letter = { ...tasks.get('old')!, recheck_watch: [{ trigger: 'tr-1', watches: 'lt-abcd-1234', at: ago(1000) }],
      user_status: { state: 'needs', source: 'letter', ask: 'Approve the bump', at: ago(5 * 3_600_000), actions: [{ id: 'lt-abcd-1234', kind: 'letter' }] } } as unknown as Task
    tasks.set('old', letter)
    routines = [{ id: 'tr-1', enabled: true }]
    expect(await runNeedsRecheck(NOW)).toEqual([])
    routines = [{ id: 'tr-1', enabled: false }]
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
    expect(sends[0].text).toContain('"Approve the bump"')
  })
})

describe('a team stopped or quieted in one step', () => {
  it('is not woken by the re-check until it is resumed', async () => {
    tasks.set('lead', { id: 'lead', title: 'Lead', phase: 'IN_PROGRESS', status: 'in_progress', team_stop: { at: ago(1000), by: 'human', when: 'now', keptSessions: true, members: [{ id: 'old', title: 'T old' }] } } as Task)
    expect(await runNeedsRecheck(NOW)).toEqual([])
    tasks.set('lead', { ...tasks.get('lead')!, team_stop: null })
    expect(await runNeedsRecheck(NOW)).toEqual(['old'])
  })
})

describe('a Board choice that asks the user about a task', () => {
  it("wakes the Board owner's session, never the task's, and never a COMPLETE owner", async () => {
    tasks.clear()
    tasks.set('own1', { id: 'own1', title: 'Leader', phase: 'WAITING', status: 'in_progress' } as Task)
    tasks.set('w1', { id: 'w1', title: 'Receivers', phase: 'NEED_ACTION', status: 'in_progress',
      user_status: { state: 'needs', source: 'choice', ask: 'When do we delete them?', choice: { board: 'own1', id: 'ask-stacks' }, checkedAt: new Date(NOW - 5 * 3_600_000).toISOString(), unverified: true } } as Task)
    expect(await runNeedsRecheck(NOW)).toEqual(['w1'])
    expect(sends).toHaveLength(1)
    expect(sends[0].sid).toBe('s-own1')
    // Only words are asked of the owner: its own wait comes back at that turn's end.
    expect(sends[0].source).toBe('choice-recheck')
    expect(sends[0].text).toContain('<walnut-choice id="ask-stacks">')
    expect(tasks.get('w1')!.needs_recheck!.count).toBe(1)
    tasks.set('own1', { ...tasks.get('own1')!, phase: 'COMPLETE' })
    tasks.set('w1', { ...tasks.get('w1')!, needs_recheck: null })
    expect(await runNeedsRecheck(NOW)).toEqual([])
  })
})
