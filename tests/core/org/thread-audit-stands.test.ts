/**
 * Whether a finding of the thread check still stands (src/core/org/thread-audit-stands.ts): every
 * card it names is open as itself now. 2026-11-30, real use: a note built while two cards were open
 * reached the node after it had merged them, and told it to merge a thread into an id that was that
 * same thread. A repeat whose second id is in the first card's `was` (the real merge leaves a closed
 * record under that id) never stands; neither does one whose side was closed or moved since, nor a
 * pair whose two ids name one thread; one still standing does; a file not read leaves it unknown.
 * Pure.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardStands, findingStands, standing } from '../../../src/core/org/thread-audit-stands.js'
import type { AuditFinding } from '../../../src/core/org/thread-audit-rules.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const NODE = 'node-orchard'
const thread = (id: string, title: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title, state: 'answered', messages: [], createdAt: at(3_600_000), updatedAt: at(60_000),
  reply: 'The pear orchard irrigation timer is reset and a new battery is in.', ...extra,
} as OrgThread)
const repeat = (a: string, b: string, taskB = NODE): AuditFinding => ({
  kind: 'repeat', key: `repeat:${[a, b].sort().join('+')}`, why: 'one timer, told twice',
  thread: { id: a, title: 'Pear orchard timer', state: 'answered', taskId: NODE },
  other: { id: b, title: 'Irrigation timer drift', state: 'answered', taskId: taskB },
})
const stale = (id: string): AuditFinding => ({ kind: 'stale', key: `stale:${id}`, why: 'quiet', thread: { id, title: 'Fence', state: 'working', taskId: NODE } })
const files = (byTask: Record<string, OrgThread[]>) => new Map(Object.entries(byTask).map(([k, threads]) => [k, { threads }]))

describe('a finding stands while every card it names is open as itself', () => {
  it('both cards open: the repeat stands, and is told as before', () => {
    const f = files({ [NODE]: [thread('th-aa01', 'Pear orchard timer'), thread('th-aa02', 'Irrigation timer drift')] })
    expect(findingStands(repeat('th-aa01', 'th-aa02'), f)).toBe(true)
    expect(standing([repeat('th-aa01', 'th-aa02')], f).stand.map((x) => x.key)).toEqual(['repeat:th-aa01+th-aa02'])
  })

  it('the second id merged into the first (in its `was`, a closed record under it): the repeat does not stand', () => {
    const file = { taskId: NODE, threads: [thread('th-bb01', 'Pear orchard timer', { opener: { from: 'node', at: at(3_000_000), text: 'Looking at the timer.' } } as Partial<OrgThread>), thread('th-bb02', 'Irrigation timer drift')] } as unknown as ThreadsFile
    // The merge the node made the other way round: th-bb02 went into th-bb01.
    const merged = mergeThreads(file, 'th-bb02', 'th-bb01', 'agent', at(1_000)).file
    expect(merged.threads.find((t) => t.id === 'th-bb01')?.was).toContain('th-bb02')
    const f = files({ [NODE]: [...merged.threads] })
    // Told as the check built it before the merge: th-bb01 into th-bb02, the id th-bb01 is now.
    expect(findingStands(repeat('th-bb01', 'th-bb02'), f)).toBe(false)
    expect(cardStands({ id: 'th-bb02', taskId: NODE }, f)).toBe(false)
    expect(cardStands({ id: 'th-bb01', taskId: NODE }, f)).toBe(true)
    expect(standing([repeat('th-bb01', 'th-bb02'), stale('th-bb01')], f)).toMatchObject({ gone: [{ key: 'repeat:th-bb01+th-bb02' }], unknown: [] })
  })

  it('an open card whose id another open card took in is one thread with it: the pair does not stand', () => {
    const f = files({ [NODE]: [thread('th-cc01', 'Pear orchard timer', { was: ['th-cc02'] }), thread('th-cc02', 'Irrigation timer drift')] })
    expect(findingStands(repeat('th-cc01', 'th-cc02'), f)).toBe(false)
  })

  it('a side closed, or moved to another task, since the finding was made: it does not stand', () => {
    const closed = files({ [NODE]: [thread('th-dd01', 'Pear orchard timer'), thread('th-dd02', 'Irrigation timer drift', { closed: { how: 'done', at: at(1_000), by: 'agent' } } as Partial<OrgThread>)] })
    expect(findingStands(repeat('th-dd01', 'th-dd02'), closed)).toBe(false)
    const moved = files({ [NODE]: [thread('th-dd01', 'Pear orchard timer'), thread('th-dd02', 'Irrigation timer drift', { movedTo: { task: 'task-cellar', at: at(1_000) } } as Partial<OrgThread>)] })
    expect(findingStands(repeat('th-dd01', 'th-dd02'), moved)).toBe(false)
    // Gone from its file altogether.
    expect(findingStands(stale('th-dd09'), closed)).toBe(false)
  })

  it('a repeat that names one id twice never stands', () => {
    const f = files({ [NODE]: [thread('th-ee01', 'Pear orchard timer')] })
    expect(findingStands({ ...repeat('th-ee01', 'th-ee01') }, f)).toBe(false)
  })

  it('a card of a task whose file was not read leaves the finding unknown: neither told nor dropped', () => {
    const f = files({ [NODE]: [thread('th-ff01', 'Pear orchard timer')] })
    expect(findingStands(repeat('th-ff01', 'th-ff02', 'task-cellar'), f)).toBeNull()
    expect(standing([repeat('th-ff01', 'th-ff02', 'task-cellar')], f)).toMatchObject({ stand: [], gone: [], unknown: [{ key: 'repeat:th-ff01+th-ff02' }] })
    // Read now, and the other card is open there: it stands.
    const both = files({ [NODE]: [thread('th-ff01', 'Pear orchard timer')], 'task-cellar': [thread('th-ff02', 'Irrigation timer drift')] })
    expect(findingStands(repeat('th-ff01', 'th-ff02', 'task-cellar'), both)).toBe(true)
  })
})
