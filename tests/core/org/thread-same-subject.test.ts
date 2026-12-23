/**
 * The telling-word index of the threads around a task (org/thread-same-subject.ts), read by the
 * thread check and the card check's model (no write is refused by it:
 * tests/core/org/thread-create-no-word-refusal-guard.test.ts). The first pair is shaped like a duplicate
 * across a task and its own subtask (invented garden data): each opened a thread on one spike, one
 * naming the place, the other its short code, sharing one word.
 * Chinese test data is written with \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { candidatesIn, headWords, subjectIndex, subjectWords, type TreeThreads } from '../../../src/core/org/thread-same-subject.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-23T08:00:00Z')
const thread = (id: string, title: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title, state: 'needs', messages: [], createdAt: '2026-11-22T22:00:00Z', updatedAt: '2026-11-22T22:00:00Z', ...extra,
} as OrgThread)

// A place name plus "irrigation errors spike (11-18)" on the subtask; its short code plus "spike to check: needs your confirmation" on its parent.
const CHILD_TITLE = '\u7801\u5934 Acme \u704c\u6e89\u62a5\u9519\u5c16\u5cf0\uff0811-18\uff09'
const PARENT_TITLE = 'MRN SeedRun \u5c16\u5cf0\u8981\u67e5\uff1a\u9700\u8981\u4f60\u786e\u8ba4'

const candidates = (title: string, tree: TreeThreads[]) => candidatesIn(subjectIndex(tree, NOW), title)

describe('one subject is one thread', () => {
  it('finds the open thread of a subtask that shares a word, and names its task', () => {
    const tree: TreeThreads[] = [
      { task: { id: 'parent-1', title: 'Ticket triage' }, threads: [thread('th-aaa111', 'Weekly report sent')] },
      { task: { id: 'child-1', title: 'Ops review' }, threads: [thread('th-bbb222', CHILD_TITLE)] },
    ]
    const found = candidates(PARENT_TITLE, tree)
    expect(found.map((c) => c.id)).toEqual(['th-bbb222'])
    expect(found[0]).toMatchObject({ taskId: 'child-1', taskTitle: 'Ops review' })
  })

  it('leaves out closed, old and unrelated threads, and words that say nothing', () => {
    const tree: TreeThreads[] = [{ task: { id: 'n', title: 'Node' }, threads: [
      thread('th-c1', CHILD_TITLE, { closed: { at: '2026-11-22T23:00:00Z', by: 'human', how: 'acked' } as OrgThread['closed'] }),
      thread('th-c2', CHILD_TITLE, { updatedAt: '2026-10-01T00:00:00Z' }),
      thread('th-c3', '\u7ad9\u4f1a\u603b\u7ed3\uff1a\u6628\u5929\u548c\u4eca\u5929'),
    ] }]
    expect(candidates(PARENT_TITLE, tree)).toEqual([])
    // Words that say nothing about a subject are no subject words.
    expect([...subjectWords('\u9700\u8981 the and with this')]).toEqual([])
  })

  it('a word in many of the open threads (a date, the product) does not make two subjects one', () => {
    const regions = ['north', 'south', 'east', 'west', 'central']
    const tree: TreeThreads[] = [{ task: { id: 'n', title: 'Node' }, threads: regions.map((r, i) => thread(`th-e${i}`, `Acme latency spike (11-18) in ${r}`)) }]
    const found = candidates('Acme latency spike (11-18) in midtown', tree)
    expect(found).toEqual([])
  })

  it('two titles that each name another item (a review id, a ticket number) are two matters, whatever else they share (the thread monitor, 2026-11-24)', () => {
    // "PR-4821 waiting on your review: orchard new platform plug-in scales with busy slots" and
    // "Orchard new platform dashboard waiting on your review: PR-4977" (Chinese, escaped).
    const a = 'PR-4821 \u7b49\u4f60\u5ba1\uff1aOrchard \u65b0\u5e73\u53f0\u63d2\u4ef6\u6309\u5fd9\u7684\u69fd\u4f4d\u6269\u7f29'
    const b = 'Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1\uff1aPR-4977'
    const tree = (title: string): TreeThreads[] => [{ task: { id: 'n', title: 'Node' }, threads: [thread('th-a', title)] }]
    expect(candidates(b, tree(a))[0]).toBeUndefined()
    // The same item named again is still a repeat, and a title naming none is judged by its words as before.
    expect(candidates(b.replace('PR-4977', 'PR-4821'), tree(a))[0]?.id).toBe('th-a')
    expect(candidates(b.replace('\uff1aPR-4977', ''), tree(a))[0]?.id).toBe('th-a')
    // A long number is an item too; a date or a version is not.
    expect(candidates('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 1002345', tree('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 1002399'))[0]).toBeUndefined()
    expect(candidates('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 v1.35', tree('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 v1.36'))[0]?.id).toBe('th-a')
    expect(candidates('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 20261124', tree('Orchard \u65b0\u5e73\u53f0 dashboard \u7b49\u4f60\u5ba1 20261125'))[0]?.id).toBe('th-a')
  })

  it('a subject named before a colon that the other title does not hold is another matter, whatever state they share (the thread monitor, 2026-11-25)', () => {
    const tree = (title: string): TreeThreads[] => [{ task: { id: 'n', title: 'Node' }, threads: [thread('th-a', title)] }]
    const match = (fresh: string, open: string) => candidates(fresh, tree(open))[0]?.id
    // Two reports whose comments went to two design docs of one person.
    const report = 'Seed storage report: comments posted to Marta\'s design doc'
    const design = 'Marta\'s irrigation design: your two comments are posted to the doc'
    expect(match(report, design)).toBeUndefined()
    expect(match(design, report)).toBeUndefined()
    // The same shape in Chinese: "<report>: comments posted to Marta's design doc", "Marta's Irrigation design: your two comments are posted to the doc".
    expect(match('\u79cd\u5b50\u4ed3\u50a8\u62a5\u544a\uff1a\u8bc4\u8bba\u5df2\u53d1\u5230 Marta \u7684\u8bbe\u8ba1\u6587\u6863', 'Marta \u7684 Irrigation \u8bbe\u8ba1\uff1a\u4f60\u7684\u4e24\u6761\u8bc4\u8bba\u5df2\u53d1\u5230\u6587\u6863')).toBeUndefined()
    // One finding in two places, each named first; one state on two fixes, one title with no colon.
    expect(match('Northgate (plot-7): soil probe read rate fell to 98.5%', 'Southmoor (plot-9): soil probe read rate fell to 98.1%')).toBeUndefined()
    expect(match('Sidebar crash on a side question: fixed and live now', 'Third comment in the file preview cannot be added (fixed and live now)')).toBeUndefined()
    // Control: without the rule each pair above is a candidate (the words after the colon alone).
    expect(match(report.replace(':', ''), design.replace(':', ''))).toBe('th-a')
    // A head the other title holds is still a repeat, in either order and with one colon or two.
    expect(match('North field gamma: failover switch stays off, open it?', 'North field gamma failover switch stays off')).toBe('th-a')
    expect(match('North field gamma failover switch stays off', 'North field gamma: failover switch stays off, open it?')).toBe('th-a')
    expect(match('Soil probe review: read rate chart does not line up', 'Soil probe review: four charts do not line up (health, read rate)')).toBe('th-a')
    // A time or a link is no head.
    expect(headWords('Deploy at 14:05 failed')).toEqual([])
    expect(headWords('See https://example.test/x')).toEqual([])
    expect(headWords('Seed storage report: sent')).toEqual(['seed', 'storage', 'report'])
    expect(headWords('Trailing colon:')).toEqual([])
  })
})
