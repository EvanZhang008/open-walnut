/**
 * The thread check never tells a node to merge a pair the merge refuses
 * (src/core/org/thread-audit-rules.ts mergeTakes). 2026-11-30: a node was told three times that two
 * of its cards were one subject and to merge them, and the merge refused it both ways: one card
 * waited on the user's decision, so his words in the other could not join it, and a card that
 * holds a decision could not go under one that does not. The check knew one of the merge's rules
 * (his own question) and none of the others.
 *
 * Held here, for every pair of card shapes and with each switch on and off:
 *   - the merge refuses both ways: the check pairs nothing;
 *   - else the finding names a call the merge takes.
 * The shapes cover what the merge's refusals read today (state, who opened the card, his words,
 * his own question, choices, a letter, a Board choice). The check asks mergeThreads itself, so a
 * refusal added to it later is honoured with no change here; the last case holds that it still does.
 * Invented vineyard data.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { findingLine, mergeTakes, repeatCandidates, repeatFinding, type RepeatSide } from '../../../src/core/org/thread-audit-rules.js'
import { mergeThreads, ThreadError, type OrgThread } from '../../../src/core/org/threads-model.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'

const NODE = 'vineyard-lead'
const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const said = (id: string, text: string, msAgo: number) => ({ id, at: at(msAgo), text, via: 'chat' })

/** One card shape: what the merge's refusals read. The summary is filled in per pair (it names the other card). */
type Shape = (id: string) => OrgThread
const base = (id: string, extra: Partial<OrgThread>): OrgThread => ({
  id, title: `Vineyard trellis wire ${id}`, state: 'answered', messages: [], createdAt: at(10 * H), updatedAt: at(H), ...extra,
} as OrgThread)
const SHAPES: Record<string, Shape> = {
  'the node\'s own card, answered': (id) => base(id, { opener: { from: 'node', at: at(10 * H), text: 'The trellis wire arrived.' } as OrgThread['opener'] }),
  'the node\'s own card, waiting on him with choices': (id) => base(id, { state: 'needs', opener: { from: 'node', at: at(10 * H), text: 'Which wire gauge?' } as OrgThread['opener'], options: [{ id: 'o1', label: 'Use the thick wire' }, { id: 'o2', label: 'Use the thin wire' }] as OrgThread['options'] }),
  'his words, answered': (id) => base(id, { messages: [said(`tm-${id}`, 'the north rows need new wire', 9 * H)] as OrgThread['messages'] }),
  'his words, being worked on': (id) => base(id, { state: 'working', messages: [said(`tm-${id}`, 'the north rows need new wire', 9 * H)] as OrgThread['messages'] }),
  'his own question, not answered yet': (id) => base(id, { state: 'working', messages: [said(`tm-${id}`, 'which wire gauge holds the north rows?', 9 * H)] as OrgThread['messages'] }),
  'his words, now waiting on his decision': (id) => base(id, { state: 'needs', messages: [said(`tm-${id}`, 'the north rows need new wire', 9 * H)] as OrgThread['messages'] }),
  'a card holding a decision letter': (id) => base(id, { state: 'needs', opener: { from: 'letter', at: at(10 * H), text: 'A letter about the wire.' } as OrgThread['opener'], letter: { id: `lt-${id}` } as OrgThread['letter'] }),
  'a card holding a Board choice': (id) => base(id, { opener: { from: 'node', at: at(10 * H), text: 'A choice about the wire.' } as OrgThread['opener'], choice: { id: `ch-${id}` } as OrgThread['choice'] }),
}

/** The real merge, on a file holding only the two cards, as the node would call it. */
function mergeGoes(from: OrgThread, into: OrgThread): boolean {
  try { mergeThreads({ version: 1, taskId: NODE, threads: [from, into] }, from.id, into.id, `task:${NODE}`, at(0)); return true }
  catch (err) { if (err instanceof ThreadError) return false; throw err }
}

afterEach(() => { setOneMatter(false); setEachQuestion(false) })

describe('the check asks for a merge only where the merge goes', () => {
  const names = Object.keys(SHAPES)
  for (const [oneMatter, eachQuestion] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    it(`every pair of card shapes (his-words-stay-apart ${oneMatter ? 'on' : 'off'}, each-question ${eachQuestion ? 'on' : 'off'})`, () => {
      let refusedBothWays = 0
      let told = 0
      for (const x of names) for (const y of names) {
        setOneMatter(oneMatter)
        setEachQuestion(eachQuestion)
        // One card names the other: the strongest reason the check has to pair them.
        const a = { ...SHAPES[x]!('th-a0000001'), reply: 'The trellis wire is the same matter as th-b0000002.', replyAt: at(H) } as OrgThread
        const b = { ...SHAPES[y]!('th-b0000002'), reply: 'The north rows are wired and the posts are set.', replyAt: at(H) } as OrgThread
        const pairs = repeatCandidates(NODE, [{ task: { id: NODE, title: 'Vineyard' }, threads: [a, b] }], NOW)
        const eitherWay = mergeGoes(a, b) || mergeGoes(b, a)
        if (!eitherWay) {
          refusedBothWays += 1
          expect(pairs, `${x} + ${y}: the merge refuses both ways, so the check must not pair them`).toEqual([])
          continue
        }
        // The check may keep a pair apart that the merge would take (his own question, still unanswered).
        if (!pairs.length) continue
        expect(pairs, `${x} + ${y}`).toHaveLength(1)
        const f = repeatFinding(pairs[0]!, 'one wire order', NOW)
        expect(f, `${x} + ${y}`).not.toBeNull()
        const [from, into] = f!.thread.id === a.id ? [a, b] : [b, a]
        expect(mergeGoes(from, into), `${x} + ${y}: the check names ${from.id} into ${into.id}, which the merge refuses`).toBe(true)
        expect(findingLine(f!, false)).toContain(`"id":"${from.id}","merge_into":"${into.id}"`)
        told += 1
      }
      // The matrix holds both kinds, or it proves nothing.
      expect(told).toBeGreaterThan(5)
      if (oneMatter || eachQuestion) expect(refusedBothWays).toBeGreaterThan(0)
    })
  }

  it('the reported pair: a card with his words beside one waiting on his decision is not told', () => {
    setOneMatter(true)
    const series = { ...SHAPES['his words, being worked on']!('th-a0000001'), reply: 'Three of the five rows are wired; see th-b0000002 for the gate.', replyAt: at(H) } as OrgThread
    const login = { ...SHAPES['the node\'s own card, waiting on him with choices']!('th-b0000002'), reply: 'Should the gate stay locked this week? I recommend yes.', replyAt: at(H) } as OrgThread
    expect(mergeGoes(series, login)).toBe(false)
    expect(mergeGoes(login, series)).toBe(false)
    expect(repeatCandidates(NODE, [{ task: { id: NODE, title: 'Vineyard' }, threads: [series, login] }], NOW)).toEqual([])
    // A verdict kept from before one card began to wait on him gives no finding either.
    const sides: [RepeatSide, RepeatSide] = [{ thread: series, taskId: NODE }, { thread: login, taskId: NODE }]
    expect(repeatFinding({ key: 'repeat:th-a0000001+th-b0000002', a: sides[0], b: sides[1], why: 'named', score: 100 }, 'one matter', NOW)).toBeNull()
    expect(mergeTakes(sides[0], sides[1], at(0))).toBe(false)
  })

  // Two cards on two tasks merge by moving one to the other's task first (thread-tree-merge.ts).
  it('cards on two tasks: the same rules after the move, and a task the merge does not reach is no pair', () => {
    setOneMatter(true)
    const BELOW = 'vineyard-pruning'
    const mine = (shape: string) => ({ ...SHAPES[shape]!('th-a0000001'), reply: 'The trellis wire is the same matter as th-b0000002.', replyAt: at(H) } as OrgThread)
    const theirs = (shape: string) => ({ ...SHAPES[shape]!('th-b0000002'), reply: 'The north rows are wired and the posts are set.', replyAt: at(H) } as OrgThread)
    const tree = (a: OrgThread, b: OrgThread) => [{ task: { id: NODE, title: 'Vineyard' }, threads: [a] }, { task: { id: BELOW, title: 'Pruning' }, threads: [b], below: true }]
    // Two answered cards: told, with a call the cross-task merge takes.
    const plain = repeatCandidates(NODE, tree(mine('the node\'s own card, answered'), theirs('the node\'s own card, answered')), NOW, [], new Set([BELOW]))
    expect(plain).toHaveLength(1)
    const f = repeatFinding(plain[0]!, 'one wire order', NOW)!
    const [from, into] = f.thread.id === plain[0]!.a.thread.id ? [plain[0]!.a, plain[0]!.b] : [plain[0]!.b, plain[0]!.a]
    expect(mergeTakes(from, into, at(0))).toBe(true)
    // His words on the node's card, a decision on the task's card: refused both ways there too.
    expect(repeatCandidates(NODE, tree(mine('his words, being worked on'), theirs('the node\'s own card, waiting on him with choices')), NOW, [], new Set([BELOW]))).toEqual([])
    // The task is outside what the node's merge_into reaches (a teammate): the call would answer no_thread.
    expect(repeatCandidates(NODE, tree(mine('the node\'s own card, answered'), theirs('the node\'s own card, answered')), NOW, [], new Set())).toEqual([])
    // With no reach given (a caller that has none), the tree's tasks count as reached.
    expect(repeatCandidates(NODE, tree(mine('the node\'s own card, answered'), theirs('the node\'s own card, answered')), NOW)).toHaveLength(1)
  })

  it('the check asks the merge itself, and keeps no copy of its rules', () => {
    const source = readFileSync(new URL('../../../src/core/org/thread-audit-rules.ts', import.meta.url), 'utf8')
    const body = /export function mergeTakes\([^)]*\): boolean \{([\s\S]*?)\n\}/.exec(source)![1]!
    // One node: the merge. Two nodes: the cross-task merge's own steps, then the merge.
    for (const call of ['checkMovable(', 'moveThreadIn(', 'mergeThreads(']) expect(body, call).toContain(call)
    // The pass hands the merge's own reach to the pairing.
    const src = (name: string) => readFileSync(new URL(`../../../src/core/org/${name}`, import.meta.url), 'utf8')
    expect(src('thread-audit.ts')).toMatch(/reach = tree \? await mergeReach\(taskId\)[\s\S]{0,200}repeatCandidates\(taskId, tree, now, meaning\?\.pairs, reach\)/)
    // And that reach is the tree the cross-task merge looks for its target in.
    const merge = src('thread-tree-merge.ts')
    expect(/export async function mergeReach\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(merge)![1]).toContain('threadTreeOf(taskId)')
    expect(/export async function mergeAcrossTree\(([\s\S]*)/.exec(merge)![1]).toContain('threadTreeOf(from.id')
    // Both doors go through it: the pairs it reads and the finding it tells.
    expect(source.match(/mergeTakes\(/g)!.length).toBeGreaterThanOrEqual(5)
  })
})
