/**
 * The record of judged pairs he reads (src/core/org/thread-dup-record.ts): what came of each pair
 * after a pass (merged by Walnut or by the node, told, or left with why), where each card is now,
 * and an older record with no record fields. Pure; the thread files are handed in. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { droppedInWindow, dupRows, judgedEntry, judgedInWindow, oneThreadNow, outcomeOf, settleOutcomes, type OutcomeContext } from '../../../src/core/org/thread-dup-record.js'
import type { RepeatCandidate } from '../../../src/core/org/thread-audit-rules.js'
import { DUP_WORDS } from '../../../src/core/org/thread-dup-words.js'
import type { JudgedPair, NodeAudit } from '../../../src/core/org/thread-audit-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const H = 3_600_000
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const thread = (id: string, extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title: `Card ${id}`, state: 'answered', createdAt: iso(10 * H), updatedAt: iso(H), messages: [], ...extra } as OrgThread)
const card = (id: string, taskId = 'n1') => ({ id, title: `Card ${id}`, state: 'answered', taskId })
const pair = (x: string, y: string, extra: Partial<JudgedPair> = {}): JudgedPair =>
  ({ verdict: 'same', sig: 's', at: iso(H), reason: 'one gate', cards: [card(x), card(y)], by: 'meaning', ...extra })
const ctx = (over: Partial<OutcomeContext>): OutcomeContext =>
  ({ now: NOW, node: 'n1', current: new Set(), told: {}, merged: new Map(), held: new Map(), files: new Map(), ...over })

describe('a pair just judged', () => {
  it('keeps both cards as they were and what nominated it; a second read on the same cards stays', () => {
    const c: RepeatCandidate = { key: 'repeat:th-a1+th-a2', a: { thread: thread('th-a1'), taskId: 'n1', taskTitle: 'Gate VP' }, b: { thread: thread('th-a2'), taskId: 't2' }, why: 'words', score: 20 }
    const prev = pair('th-a1', 'th-a2', { second: { verdict: 'keep', sig: 's', at: iso(H) } })
    const j = judgedEntry(c, { verdict: 'same', reason: 'one gate' }, 's', iso(0), prev)
    expect(j).toMatchObject({ verdict: 'same', sig: 's', by: 'words', cards: [{ id: 'th-a1', taskId: 'n1', taskTitle: 'Gate VP' }, { id: 'th-a2', taskId: 't2' }], second: { verdict: 'keep' } })
    expect(judgedEntry(c, { verdict: 'same', reason: '' }, 'other', iso(0), prev).second).toBeUndefined()
  })
})

describe('what came of it', () => {
  it('merged by Walnut this pass, or by the node since (one thread holds both ids now)', () => {
    const judged = { 'repeat:th-a1+th-a2': pair('th-a1', 'th-a2'), 'repeat:th-b1+th-b2': pair('th-b1', 'th-b2', { outcome: { how: 'told', at: iso(2 * H) } }) }
    const files = new Map([['n1', { threads: [thread('th-b2', { was: ['th-b1'] }), thread('th-a1'), thread('th-a2')] }]])
    const out = settleOutcomes(judged, ctx({ merged: new Map([['repeat:th-a1+th-a2', 'th-a2']]), files }))
    expect(out['repeat:th-a1+th-a2'].outcome).toMatchObject({ how: 'merged', by: 'walnut', into: 'th-a2' })
    expect(out['repeat:th-b1+th-b2'].outcome).toMatchObject({ how: 'merged', by: 'node', into: 'th-b2' })
    // Once merged, it stays merged.
    expect(settleOutcomes(out, ctx({ files: new Map() }))['repeat:th-a1+th-a2'].outcome).toEqual(out['repeat:th-a1+th-a2'].outcome)
  })
  it('across two tasks: the moved card merged into the other card there', () => {
    const cards = [card('th-c1', 'n1'), card('th-c2', 't2')] as const
    const files = new Map<string, Pick<ThreadsFile, 'threads'>>([
      ['n1', { threads: [thread('th-c1', { closed: { at: iso(H), by: 'agent', how: 'dropped' } as OrgThread['closed'], movedTo: { task: 't2', title: 'Crew', at: iso(H), by: 'agent', kind: 'work', merged: 'th-c2' } as OrgThread['movedTo'] })] }],
      ['t2', { threads: [thread('th-c2', { was: ['th-c1'] })] }],
    ])
    expect(oneThreadNow([cards[0], cards[1]], files)).toBe('th-c2')
    expect(oneThreadNow([cards[0], cards[1]], new Map([['t2', { threads: [thread('th-c2')] }]]))).toBeNull()
  })
  it('a current pair is told (with why Walnut left it), or left with why; a pair not current keeps its outcome', () => {
    const judged = {
      'repeat:th-d1+th-d2': pair('th-d1', 'th-d2'),
      'repeat:th-e1+th-e2': pair('th-e1', 'th-e2'),
      'repeat:th-f1+th-f2': pair('th-f1', 'th-f2', { outcome: { how: 'told', at: iso(5 * H) } }),
      'repeat:th-g1+th-g2': pair('th-g1', 'th-g2', { verdict: 'different' }),
    }
    const out = settleOutcomes(judged, ctx({
      current: new Set(['repeat:th-d1+th-d2', 'repeat:th-e1+th-e2']),
      told: { 'repeat:th-d1+th-d2': { kind: 'repeat', at: iso(0) } },
      held: new Map([['repeat:th-d1+th-d2', { code: 'needs' as const }], ['repeat:th-e1+th-e2', { code: 'refused' as const, detail: 'Thread th-e1 is closed.' }]]),
    }))
    expect(out['repeat:th-d1+th-d2'].outcome).toEqual({ how: 'told', at: iso(0), code: 'needs' })
    expect(out['repeat:th-e1+th-e2'].outcome).toEqual({ how: 'left', at: iso(0), code: 'refused', detail: 'Thread th-e1 is closed.' })
    expect(out['repeat:th-f1+th-f2'].outcome).toEqual({ how: 'told', at: iso(5 * H) })
    expect(out['repeat:th-g1+th-g2'].outcome).toEqual({ how: 'left', at: iso(H), code: 'judged_different' })
    // With nothing held and nothing told: not told yet.
    expect(settleOutcomes({ k: pair('th-h1', 'th-h2') }, ctx({ current: new Set(['k']) })).k.outcome).toMatchObject({ how: 'left', code: 'not_told' })
  })
  it('an older record (no outcome, no cards) reads from the told findings', () => {
    const older: JudgedPair = { verdict: 'same', sig: 's', at: iso(H) }
    expect(outcomeOf('repeat:th-i1+th-i2', older, { 'repeat:th-i1+th-i2': { kind: 'repeat', at: iso(0) } })).toEqual({ how: 'told', at: iso(0) })
    expect(outcomeOf('repeat:th-i1+th-i2', older, {})).toMatchObject({ how: 'left', code: 'not_told', why: 'not told to the agent yet' })
    expect(outcomeOf('k', { ...older, verdict: 'unsure' }, {})).toMatchObject({ how: 'left', code: 'judged_unsure' })
  })
})

describe('the rows he reads', () => {
  const node: NodeAudit = {
    told: {},
    judged: {
      'repeat:th-j1+th-j2': pair('th-j1', 'th-j2', { at: iso(H), outcome: { how: 'merged', at: iso(H), by: 'walnut', into: 'th-j2' } }),
      'repeat:th-k1+th-k2': pair('th-k1', 'th-k2', { at: iso(2 * H), outcome: { how: 'left', at: iso(2 * H), code: 'second_keep', detail: 'two decisions' }, second: { verdict: 'keep', sig: 's', at: iso(2 * H), reason: 'two decisions' } }),
      'repeat:th-l1+th-l2': pair('th-l1', 'th-l2', { at: iso(3 * H), verdict: 'different' }),
      'repeat:th-m1+th-m2': pair('th-m1', 'th-m2', { at: iso(9 * 24 * H) }),
      'repeat:th-n1+th-n2': { verdict: 'same', sig: 's', at: iso(4 * H) },
    },
  }
  const files: Record<string, Pick<ThreadsFile, 'threads'>> = {
    n1: { threads: [thread('th-j2', { was: ['th-j1'] }), thread('th-k1', { title: 'Renamed since it was judged' }), thread('th-k2', { closed: { at: iso(H), by: 'human', how: 'acked' } as OrgThread['closed'] }), thread('th-n1')] },
  }
  const read = async (id: string) => files[id] ?? null

  it('newest first, the last days only, judged the same unless all; each card where it is now', async () => {
    const rows = await dupRows('n1', node, { days: 7 }, NOW, read)
    expect(rows.map((r) => r.key)).toEqual(['repeat:th-j1+th-j2', 'repeat:th-k1+th-k2', 'repeat:th-n1+th-n2'])
    expect(rows[0]).toMatchObject({ nominatedBy: 'meaning', nominated: DUP_WORDS.sources.meaning, verdict: 'same', outcome: { how: 'merged', by: 'walnut', into: 'th-j2' } })
    expect(rows[0].cards.map((c) => [c.id, c.now, c.into?.id])).toEqual([['th-j1', 'merged', 'th-j2'], ['th-j2', 'open', undefined]])
    expect(rows[1].cards.map((c) => c.now)).toEqual(['open', 'closed'])
    expect(rows[1].outcome).toMatchObject({ how: 'left', code: 'second_keep', why: 'a second read said you would lose something as one card: two decisions' })
    expect(rows[1].second).toEqual({ verdict: 'keep', at: iso(2 * H), reason: 'two decisions' })
    // An older record: its cards by id on the node, named as the thread is now while it is still kept.
    expect(rows[2].cards.map((c) => [c.id, c.now])).toEqual([['th-n1', 'open'], ['th-n2', 'gone']])
    expect(rows[2].cards[0]).toMatchObject({ title: files.n1.threads.find((t) => t.id === 'th-n1')!.title, state: 'answered' })
    expect(rows[2].cards[0].title).not.toBe('')
    expect(rows[2].cards[1].title).toBe('')
    // A card on record keeps the title it was judged with, whatever the thread is called now.
    expect(rows[1].cards[0].title).toBe('Card th-k1')
    expect((await dupRows('n1', node, { days: 7, all: true }, NOW, read)).map((r) => r.key)).toContain('repeat:th-l1+th-l2')
    expect((await dupRows('n1', node, { days: 10 }, NOW, read)).map((r) => r.key)).toContain('repeat:th-m1+th-m2')
    expect(await dupRows('n1', undefined, { days: 7 }, NOW, read)).toEqual([])
  })

  // A merge leaves a closed record of the old id beside the thread that holds it now (thread-merged-record.ts): the row
  // reads it as merged into that thread, by its title there, never as a closed card.
  it('a merged card that left its closed record reads merged, into the thread that holds it now', async () => {
    const closed = { at: iso(H), by: 'agent', how: 'dropped', told: true } as OrgThread['closed']
    const merged = (id: string, into: string, task?: string) => thread(id, { closed, mergedInto: { id: into, title: 'Its title at the merge', at: iso(H), by: 'agent', ...(task ? { task } : {}) } as OrgThread['mergedInto'] })
    const withRecords: Record<string, Pick<ThreadsFile, 'threads'>> = {
      // th-p2 went on into th-p3 after th-p1 joined it; th-q1 went to a card of another task.
      n1: { threads: [merged('th-p1', 'th-p2'), merged('th-p2', 'th-p3'), thread('th-p3', { title: 'The gate, as it reads now', was: ['th-p1', 'th-p2'] }), merged('th-q1', 'th-q2', 't2')] },
      t2: { threads: [thread('th-q2', { title: 'The crew card' })] },
    }
    const audit: NodeAudit = { told: {}, judged: {
      'repeat:th-p1+th-p3': pair('th-p1', 'th-p3', { at: iso(H) }),
      'repeat:th-q1+th-q2': { verdict: 'same', sig: 's', at: iso(2 * H), cards: [card('th-q1'), card('th-q2', 't2')], by: 'meaning' },
    } }
    const rows = await dupRows('n1', audit, { days: 7 }, NOW, async (id) => withRecords[id] ?? null)
    expect(rows[0].cards.map((c) => [c.id, c.now, c.into?.id, c.into?.title])).toEqual([['th-p1', 'merged', 'th-p3', 'The gate, as it reads now'], ['th-p3', 'open', undefined, undefined]])
    expect(rows[1].cards[0]).toMatchObject({ id: 'th-q1', now: 'merged', into: { id: 'th-q2', taskId: 't2', title: 'The crew card' } })
  })

  it('a record short of pairs the store dropped inside the window says so; dropped before it, or never, it does not', () => {
    expect(droppedInWindow({ judgedDroppedAt: iso(2 * 24 * H) }, 7, NOW)).toBe(true)
    expect(droppedInWindow({ judgedDroppedAt: iso(9 * 24 * H) }, 7, NOW)).toBe(false)
    expect(droppedInWindow({}, 7, NOW)).toBe(false)
    expect(droppedInWindow(undefined, 7, NOW)).toBe(false)
  })

  it('the window counts every pair before the limit, so a cut answer can say so', async () => {
    expect(judgedInWindow(node, { days: 7 }, NOW).map(([k]) => k)).toEqual(['repeat:th-j1+th-j2', 'repeat:th-k1+th-k2', 'repeat:th-n1+th-n2'])
    expect((await dupRows('n1', node, { days: 7, limit: 2 }, NOW, read)).length).toBe(2)
    expect(judgedInWindow(node, { days: 7, all: true }, NOW)).toHaveLength(4)
    expect(judgedInWindow(undefined, { days: 7 }, NOW)).toEqual([])
  })
})
