/**
 * Guard: rule 1 of Organize ("nothing is marked seen", src/core/org/organize/guards.ts) holds for the
 * node's OWN words too, not only for a reply under a message of his. A card's summary and a node's
 * first post have no message id: a merge that drops them, or lands them on a card he read later, would
 * make words he never saw read as seen while every per-message mark stays the same.
 *
 * The oracle is the page's one rule for unseen words (thread-sweep.ts sweepUnseen), read by this test
 * itself from the card's entries, never the guard's reading:
 *
 *   - a source whose only unseen words are its summary (written after his last reaction), a target he
 *     reacted to after that: Organize either refuses the pair, or the target holds those words as
 *     unseen after the merge;
 *   - the same with a first post of the node as the only unseen words;
 *   - the guard refuses a merge that drops such words, and one that lands them as seen.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-unseen-words'))

import { cardView, exchangesOf, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers, unreadReplyOf } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { guardWrite, OrganizeGuardError } from '../../../src/core/org/organize/guards.js'
import { mergeRefusal } from '../../../src/core/org/organize/merge.action.js'

const NODE = 'node-garden'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const CTX = { now: NOW }
const AT = new Date(NOW).toISOString()
const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

let seq = 0
const hex = (n: number) => n.toString(16).padStart(8, '0')
/** His message asked `min` minutes ago with the node's answer a minute later; `seen`: he read it then. */
const q = (min: number, asked: string, said: string, seen = true) => ({
  id: `tm-${hex(++seq)}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}),
})
const thread = (title: string, messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({
  id: `th-${hex(++seq)}`, title, titled: true, state: 'answered', createdAt: ago(900), updatedAt: ago(60), by: `task:${NODE}`, messages, ...extra,
}) as unknown as OrgThread
const fileOf = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })

const SUMMARY = 'The fuse was swapped for a 16 amp one and the heater has held since Friday.'
const POST = 'The frost came two weeks early: the dahlias were lifted on Sunday.'

/** The words on `t` he has not seen, as its card draws them: each entry the sweep names, with the note it keeps. */
function unseenWords(t: OrgThread, all: readonly OrgThread[]): string[] {
  const shared = sharedAnswers(all)
  const open = { ...t, closed: undefined } as OrgThread
  const named = sweepUnseen(open, NOW, shared)
  const entries = cardView(open, shared, { reply: true }).entries ?? []
  return named.map((u) => {
    const e = entries.find((x) => (x.ackId ?? x.kind) === u.id && x.at === u.at)
    if (e) return flat(`${e.text} ${e.earlier ?? ''}`)
    const before = entries.find((x) => u.id === 'description' && x.previous?.at === u.at)
    return flat(before?.previous?.text)
  })
}
const holdsUnseen = (t: OrgThread, all: readonly OrgThread[], words: string): boolean => unseenWords(t, all).some((w) => w.includes(flat(words)))
const unreadReplies = (t: OrgThread): number => exchangesOf({ ...t, closed: undefined } as OrgThread).filter(unreadReplyOf).length

/** A source whose only unseen words are its summary, written after his last reaction there. */
const summarySource = () => thread('Greenhouse heater fuse again', [q(300, 'Does the heater fuse hold?', 'It held last night.')], { reply: SUMMARY, replyAt: ago(100), reactedAt: ago(200) })
/** A target he reacted to after the source's summary was written. `inSight`: it also holds a reply he has not read. */
const summaryTarget = (inSight: boolean) => thread('Greenhouse heater fuse at night', [
  q(400, 'Why does the fuse blow?', 'The breaker is too small.'),
  ...(inSight ? [q(40, 'Is the breaker ordered?', 'A bigger breaker is ordered for Monday.', false)] : []),
], { reply: 'The fuse blows at night because the breaker is too small.', replyAt: ago(398), reactedAt: ago(50) })
/** Two threads the node opened: the source's first post unseen, the target's read after that. */
const postSource = () => thread('Early frost in the dahlia bed', [], { opener: { text: POST, at: ago(100), from: 'node', by: `task:${NODE}` } })
const postTarget = () => thread('Early frost in the beds', [], { opener: { text: 'The frost came early this year.', at: ago(400), from: 'node', by: `task:${NODE}` }, entriesRead: { opener: ago(400) }, reactedAt: ago(50) })

const CASES: Array<[string, () => [OrgThread, OrgThread], string]> = [
  ['an unseen summary, the target out of his sight', () => [summarySource(), summaryTarget(false)], SUMMARY],
  ['an unseen summary, the target in his sight', () => [summarySource(), summaryTarget(true)], SUMMARY],
  ['an unseen first post of the node', () => [postSource(), postTarget()], POST],
]

/** What Apply does with the pair: the check before it, the store's merge with the summary carried, the guard on it. */
function outcomeOf(make: () => [OrgThread, OrgThread], words: string): string {
  const [from, into] = make()
  const before = fileOf([from, into])
  const refusal = mergeRefusal(from, into, before, CTX)
  if (refusal) return `refused before the merge (${refusal.rule})`
  let after: ThreadsFile
  try { after = mergeThreads(before, from.id, into.id, 'human', AT, { carry: true }).file } catch { return 'refused by the merge itself' }
  try { guardWrite(before, after, CTX) } catch { return 'refused by the guard' }
  return holdsUnseen(after.threads.find((t) => t.id === into.id)!, after.threads, words) ? 'merged, the words still unseen' : 'merged, the words read as seen'
}

describe('the node\'s own words he has not seen, across a merge', () => {
  it('what Apply does with each pair today: none is merged with the words read as seen', () => {
    // Read from a run of this test before the guard compared the sweep's words (2026-12-15): the
    // pair check, or the per-message marks, already refused all three. The guard's own hole was
    // below it (the two "the guard refuses" tests failed then).
    expect(Object.fromEntries(CASES.map(([name, make, words]) => [name, outcomeOf(make, words)]))).toEqual({
      'an unseen summary, the target out of his sight': 'refused before the merge (refused)',
      'an unseen summary, the target in his sight': 'refused by the guard',
      'an unseen first post of the node': 'refused before the merge (refused)',
    })
  })

  for (const [name, make, words] of CASES) {
    it(`${name}: the source's only unseen words are the node's own, and the target shows none of them`, () => {
      const [from, into] = make()
      expect(holdsUnseen(from, [from, into], words)).toBe(true)
      expect(unreadReplies(from)).toBe(0)
      expect(holdsUnseen(into, [from, into], words)).toBe(false)
    })

    it(`${name}: Organize refuses the pair, or the kept card holds those words as unseen`, () => {
      expect(outcomeOf(make, words)).not.toBe('merged, the words read as seen')
    })

    it(`${name}: the guard refuses a merge that drops those words`, () => {
      const [from, into] = make()
      const before = fileOf([from, into])
      // The store's merge with nothing carried: the moving card's own words are on no card after it.
      let after: ThreadsFile
      try { after = mergeThreads(before, from.id, into.id, 'human', AT, { carry: false }).file } catch { return }
      const kept = after.threads.find((t) => t.id === into.id)!
      if (holdsUnseen(kept, after.threads, words)) return
      expect(() => guardWrite(before, after, CTX)).toThrow(OrganizeGuardError)
    })
  }

  it('the guard refuses a write that changes no mark and takes a summary he has not seen off its card', () => {
    const from = summarySource()
    const before = fileOf([from])
    const after = fileOf([{ ...from, reply: 'Nothing new.', replyAt: from.replyAt } as OrgThread])
    expect(holdsUnseen(after.threads[0]!, after.threads, SUMMARY)).toBe(false)
    let err: unknown
    try { guardWrite(before, after, CTX) } catch (e) { err = e }
    expect(err).toBeInstanceOf(OrganizeGuardError)
    expect((err as OrganizeGuardError).rule).toBe('seen')
  })

  it('a write that leaves the unseen words where they are passes, a close of that card does not', () => {
    const from = summarySource()
    const before = fileOf([from])
    expect(() => guardWrite(before, fileOf([{ ...from, title: 'Greenhouse heater fuse' } as OrgThread]), CTX)).not.toThrow()
    const closed = fileOf([{ ...from, closed: { how: 'acked', at: AT, by: 'agent', settled: 'organize' } } as OrgThread])
    expect(() => guardWrite(before, closed, CTX)).toThrow(/have not seen/)
  })
})
