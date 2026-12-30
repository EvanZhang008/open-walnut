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
import { asStored } from '../../../src/core/org/thread-merge-keeps.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { guardWrite, OrganizeGuardError } from '../../../src/core/org/organize/guards.js'
import { mergeStored } from '../../helpers/numbered-threads.js'

const NODE = 'node-garden'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const CTX = { now: NOW }
const AT = new Date(NOW).toISOString()
const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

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
], { reply: 'The greenhouse beds are warm at night.', replyAt: ago(398), reactedAt: ago(50), entriesRead: { description: ago(398) } })
/** Two threads the node opened: the source's first post unseen, the target's read after that. */
const postSource = () => thread('Early frost in the dahlia bed', [], { opener: { text: POST, at: ago(100), from: 'node', by: `task:${NODE}` } })
const postTarget = () => thread('Early frost in the beds', [], { opener: { text: 'The frost came early this year.', at: ago(400), from: 'node', by: `task:${NODE}` }, entriesRead: { opener: ago(400) }, reactedAt: ago(50) })

const CASES: Array<[string, () => [OrgThread, OrgThread], string]> = [
  ['an unseen summary, the target out of his sight', () => [summarySource(), summaryTarget(false)], SUMMARY],
  ['an unseen summary, the target in his sight', () => [summarySource(), summaryTarget(true)], SUMMARY],
  ['an unseen first post of the node', () => [postSource(), postTarget()], POST],
]

/** What a merge of the pair does: the store's, with the summary carried, and the guard on it. */
function outcomeOf(make: () => [OrgThread, OrgThread], words: string): string {
  const [from, into] = make()
  const before = fileOf([from, into])
  let after: ThreadsFile
  try { after = mergeThreads(before, from.id, into.id, 'human', AT, { carry: true }).file } catch { return 'refused by the merge itself' }
  try { guardWrite(before, after, CTX) } catch { return 'refused by the guard' }
  return holdsUnseen(after.threads.find((t) => t.id === into.id)!, after.threads, words) ? 'merged, the words still unseen' : 'merged, the words read as seen'
}

describe('the node\'s own words he has not seen, across a merge', () => {
  it('no pair is merged with the words read as seen, by the store or by the node itself', () => {
    expect(Object.fromEntries(CASES.map(([name, make, words]) => [name, outcomeOf(make, words)]))).toEqual({
      'an unseen summary, the target out of his sight': 'merged, the words still unseen',
      'an unseen summary, the target in his sight': 'merged, the words still unseen',
      'an unseen first post of the node': 'merged, the words still unseen',
    })
    // The node's own merge_into, as the store writes it (every reply filed on its own message).
    for (const [name, make, words] of CASES) {
      const [from, into] = make()
      const after = mergeStored(fileOf([from, into]), from.id, into.id, `task:${NODE}`, AT, {}).file
      expect(holdsUnseen(after.threads.find((t) => t.id === into.id)!, after.threads, words), name).toBe(true)
    }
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
      // As the store files the write: each of the moving card's words on its own message there.
      const stored = asStored(before, after, NOW)
      const to = stored.threads.find((t) => t.id === into.id)!, said = [to.opener, ...to.messages].flatMap((m) => m?.replies ?? []).find((r) => flat(r.text) === flat(words))
      if (said && !said.acted) return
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
