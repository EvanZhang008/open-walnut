/**
 * The shared pair rules (src/core/org/thread-audit-rules.ts): the candidate pairs and their caps,
 * what a small model reads of them, and a merge's direction.
 * Invented orchard and fence data.
 */
import { describe, expect, it } from 'vitest'
import {
  cardText, pairRows, readNumbered, repeatCandidates, repeatFinding,
} from '../../../src/core/org/thread-audit-rules.js'
import type { TreeThreads } from '../../../src/core/org/thread-same-subject.js'
import { firstSentence } from '../../../src/core/org/ask-card.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const thread = (id: string, title: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title, state: 'answered', messages: [], createdAt: at(10 * H), updatedAt: at(H),
  reply: 'The east fence is mended with cedar posts and the gate latches again.', ...extra,
} as OrgThread)
const NODE = 'node-1'

const tree = (own: OrgThread[], ...others: Array<{ id: string; threads: OrgThread[]; below?: boolean }>): TreeThreads[] => [
  { task: { id: NODE, title: 'Orchard lead' }, threads: own },
  ...others.map((o) => ({ task: { id: o.id, title: `Task ${o.id}` }, threads: o.threads, ...(o.below ? { below: true } : {}) })),
]

describe('repeat candidates', () => {
  it('pairs two of the node\'s cards sharing telling words, and a card naming the other first', () => {
    const own = [
      thread('th-g1', 'Pear orchard irrigation timer drifts at night'),
      thread('th-g2', 'Irrigation timer drift in the pear orchard'),
      thread('th-g3', 'Barn roof quote'),
      thread('th-g4', 'Hay delivery', { reply: 'Same as th-g3: waiting for the roofer before the hay goes in.' }),
    ]
    const c = repeatCandidates(NODE, tree(own), NOW)
    expect(c[0]).toMatchObject({ key: 'repeat:th-g3+th-g4', why: 'named' })
    expect(c.map((x) => x.key)).toContain('repeat:th-g1+th-g2')
    expect(c.find((x) => x.key === 'repeat:th-g1+th-g2')?.why).toBe('words')
    expect(c.every((x) => x.a.taskId === NODE)).toBe(true)
  })
  it('pairs with a task below or one its card names; never a task above, never two cards of other tasks, never closed', () => {
    const own = [thread('th-h1', 'Apple cider press repair parts', { tasks: ['named-1'] })]
    const below = { id: 'below-1', below: true, threads: [thread('th-h2', 'Cider press repair parts ordered')] }
    const above = { id: 'above-1', threads: [thread('th-h3', 'Cider press repair parts budget')] }
    const named = { id: 'named-1', threads: [thread('th-h4', 'Gasket for the press')] }
    const closed = { id: 'below-2', below: true, threads: [thread('th-h5', 'Cider press repair parts', { closed: { at: at(H), by: 'human', how: 'acked' } as OrgThread['closed'] })] }
    const keys = repeatCandidates(NODE, tree(own, below, above, named, closed), NOW).map((x) => x.key)
    expect(keys).toContain('repeat:th-h1+th-h2')
    // The named task keeps a single open card: its likely copy, whatever its words.
    expect(keys).toContain('repeat:th-h1+th-h4')
    expect(keys).not.toContain('repeat:th-h1+th-h3')
    expect(keys.some((k) => k.includes('th-h5'))).toBe(false)
    expect(keys.some((k) => k.includes('th-h2') && k.includes('th-h4'))).toBe(false)
  })
  it('a node with no open card has no pairs; unrelated titles none', () => {
    expect(repeatCandidates(NODE, tree([]), NOW)).toEqual([])
    expect(repeatCandidates(NODE, tree([thread('th-i1', 'Barn roof quote'), thread('th-i2', 'Goat vaccination dates')]), NOW)).toEqual([])
  })
})

describe('what the model reads', () => {
  const pair = repeatCandidates(NODE, tree([
    thread('th-j1', 'Pear orchard irrigation timer drifts at night', { ask: 'Fix the timer', reply: 'The timer loses ten minutes a night. A new battery is ordered.' }),
    thread('th-j2', 'Irrigation timer drift in the pear orchard'),
  ]), NOW)
  it('reads titles, asks and the first summary sentence only, with the markers stripped from the cards', () => {
    expect(firstSentence('The timer loses ten minutes a night. A new battery is ordered.')).toBe('The timer loses ten minutes a night.')
    expect(firstSentence('\u5b9a\u65f6\u5668\u6bcf\u665a\u6162\u5341\u5206\u949f\u3002\u65b0\u7535\u6c60\u5df2\u8ba2\u3002')).toBe('\u5b9a\u65f6\u5668\u6bcf\u665a\u6162\u5341\u5206\u949f\u3002')
    const text = pairRows(pair, '<<mk>>')
    expect(text).toContain('1. A: Title: ')
    expect(text).toContain('Ask: Fix the timer')
    expect(text).toContain('Summary: The timer loses ten minutes a night.')
    expect(text).not.toContain('A new battery')
    expect(cardText(thread('th-j3', 'Gate <<mk>> latch'), '<<mk>>')).toBe('Title: Gate latch | Summary: The east fence is mended with cedar posts and the gate latches again.')
  })
  it('reads one word per numbered line, first one wins, a missing one is null', () => {
    const v = readNumbered('1 SAME: one timer, told twice\n**2. DIFFERENT** - two gates\n2 SAME: again\nnoise', 3, ['SAME', 'DIFFERENT'])
    expect(v).toEqual([{ word: 'SAME', reason: 'one timer, told twice' }, { word: 'DIFFERENT', reason: 'two gates' }, null])
  })
  it('across tasks the node\'s card merges into the task\'s, unless only the node\'s waits on him: then the task\'s moves', () => {
    const cross = repeatCandidates(NODE, tree([thread('th-k1', 'Cider press repair parts list')], { id: 'below-1', below: true, threads: [thread('th-k2', 'Cider press repair parts list ordered')] }), NOW)[0]
    const plain = repeatFinding(cross, 'one press', NOW)!
    expect(plain).toMatchObject({ thread: { id: 'th-k1' }, other: { id: 'th-k2' } })
    expect(plain.onTask).toBeUndefined()
    const asks = repeatFinding({ ...cross, a: { ...cross.a, thread: { ...cross.a.thread, state: 'needs' } } }, 'one press', NOW)!
    expect(asks).toMatchObject({ thread: { id: 'th-k2' }, other: { id: 'th-k1' }, onTask: 'below-1' })
  })
  it('a repeat merges the node\'s card into a task\'s card, and of two own the one in needs stays', () => {
    const own = repeatFinding(pair[0], 'one timer', NOW)!
    expect(own.kind).toBe('repeat')
    const n = repeatFinding({ ...pair[0], a: { ...pair[0].a, thread: { ...pair[0].a.thread, state: 'needs' } } }, '', NOW)!
    expect(n.other?.id).toBe(pair[0].a.thread.id)
    expect(n.why).toBe('one subject')
  })
})
