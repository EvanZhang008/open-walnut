/**
 * Every rule that keeps a card's earlier result reads a card a status line composed by its result,
 * never by the line's progress words (src/core/org/thread-words-over.ts heldResult,
 * thread-one-matter.ts cardSummaryOf / earlierResultOf / withEarlierOf; experiment
 * threads_line_words_current). The card: the line's words above the result he has not read, the
 * result kept as `wordsOver`. The rules:
 *   - a node's thread_update with a new summary over it (threads_card_check): the result is the note;
 *   - Walnut's merge carrying a summary (thread-merge-carry.ts), either way round;
 *   - a decision fold (thread-decision-fold.ts foldable, backWhy).
 * A valid mark is read whatever the switch says (only a line composing needs it, review r1): a card
 * composed while it was on keeps its result after it goes off. With no mark (a user who never turned
 * it on has none), each is today's, byte for byte. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { foldable, foldsKept, foldSuperseded } from '../../../src/core/org/thread-decision-fold.js'
import { forgetDecisionOneCard, setCardCheck, setDecisionOneCard, setJoinLater, withEarlier } from '../../../src/core/org/thread-one-matter.js'
import { setLineWordsCurrent } from '../../../src/core/org/thread-words-over.js'
import { losesNothing } from '../../../src/core/org/thread-audit-merge.js'

const at = (min: number) => new Date(Date.now() - (60 - min) * 60_000).toISOString()
const NODE = 'garden-1'
const BY = `task:${NODE}` as const
const HEAD = '**Earlier on this card:**'
const RESULT = 'The balcony gets six hours of sun: basil and thyme go on the rail, mint stays in the shade.'
const WORDS = 'Waiting on the rail planter, due on Friday.'
const NEWER = 'The rail planter is up; basil and thyme are in it.'

afterEach(() => { setLineWordsCurrent(false); setCardCheck(false); forgetDecisionOneCard(); setJoinLater(false) })

/** His question answered on a card he has not read; `composed`: then a waiting line's words went above the result. */
function card(composed: boolean, text = 'what grows on the balcony?', minute = 0): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads(NODE), { text, via: 'chat', at: at(minute) }).file
  const id = f.threads[f.threads.length - 1].id
  f = setAnswers(f, new Map([[f.threads.find((t) => t.id === id)!.messages[0].id, { text: 'Herbs that like sun.', at: at(minute + 1) }]])).file
  f = updateThread(f, id, { title: `Balcony ${minute}`, state: 'answered', reply: RESULT }, BY, at(minute + 2)).file
  if (composed) f = updateThread(f, id, { state: 'answered', reply: `${WORDS}\n\n${HEAD} ${RESULT}`, words_over: RESULT }, BY, at(minute + 3), undefined, { line: true }).file
  return { f, id }
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

describe('a node\'s thread_update over a composed card', () => {
  it('keeps the true result as the note, never the line\'s words', () => {
    setLineWordsCurrent(true)
    setCardCheck(true)
    const { f, id } = card(true)
    const t = of(updateThread(f, id, { state: 'answered', reply: NEWER }, BY, at(10)).file, id)
    expect(t.reply).toBe(`${NEWER}\n\n${HEAD} ${RESULT}`)
    expect(t.reply).not.toContain(WORDS)
    // The write is the node's, not a line's: the mark goes.
    expect(t.wordsOver).toBeUndefined()
  })

  it('the switch turned off after the card was composed: the mark still reads, the result is kept (review r1)', () => {
    setCardCheck(true)
    const { f, id } = card(true)
    const t = of(updateThread(f, id, { state: 'answered', reply: NEWER }, BY, at(10)).file, id)
    expect(t.reply).toBe(`${NEWER}\n\n${HEAD} ${RESULT}`)
    expect(t.reply).not.toBe(withEarlier(NEWER, WORDS, 2000))
  })

  it('no mark: the same with the switch on or off, byte for byte', () => {
    setCardCheck(true)
    const { f, id } = card(false)
    // One time for both writes: `at` reads the clock.
    const when = at(10)
    const off = updateThread(f, id, { state: 'answered', reply: NEWER }, BY, when).file
    setLineWordsCurrent(true)
    const on = updateThread(f, id, { state: 'answered', reply: NEWER }, BY, when).file
    expect(JSON.stringify(on)).toBe(JSON.stringify(off))
    expect(of(on, id).reply).toBe(`${NEWER}\n\n${HEAD} ${RESULT}`)
  })
})

describe('a merge that carries a composed card', () => {
  /** One file holding a plain card (older) and a composed one (newer). */
  function pair(): { f: ThreadsFile; plain: string; composed: string } {
    const a = card(false, 'which pots for the herbs?', 0)
    const b = card(true, 'what grows on the balcony?', 10)
    const plainCard = { ...of(a.f, a.id), reply: 'Clay pots with a drain hole.' }
    return { f: { ...b.f, threads: [plainCard, ...b.f.threads] }, plain: a.id, composed: b.id }
  }

  it('the composed card moving (newer): its result on top, never its line\'s words', () => {
    setLineWordsCurrent(true)
    const { f, plain, composed } = pair()
    const t = mergeThreads(f, composed, plain, 'agent', at(20), { carry: true }).thread
    expect(t.reply).toBe(`${RESULT}\n\n${HEAD} Clay pots with a drain hole.`)
    expect(t.reply).not.toContain(WORDS)
  })

  it('merged INTO the composed card (it stays newer on top): its result, the mark gone', () => {
    setLineWordsCurrent(true)
    const { f, plain, composed } = pair()
    const t = mergeThreads(f, plain, composed, 'agent', at(20), { carry: true }).thread
    expect(t.reply).toBe(`${RESULT}\n\n${HEAD} Clay pots with a drain hole.`)
    expect(t.wordsOver).toBeUndefined()
    // Walnut's own lossless merge never takes the line's words off unread: it asks its second read.
    expect(losesNothing(of(f, plain), of(f, composed), Date.parse(at(20)), false)).toBe(false)
  })

  it('the switch turned off after the card was composed: the merge carries its result, never its line\'s words (review r1)', () => {
    const { f, plain, composed } = pair()
    const t = mergeThreads(f, composed, plain, 'agent', at(20), { carry: true }).thread
    expect(t.reply).toBe(`${RESULT}\n\n${HEAD} Clay pots with a drain hole.`)
    expect(mergeThreads(f, plain, composed, 'agent', at(20), { carry: true }).thread.reply).toBe(`${RESULT}\n\n${HEAD} Clay pots with a drain hole.`)
  })

  it('no mark: a merge is the same with the switch on or off, byte for byte', () => {
    const a = card(false, 'which pots for the herbs?', 0)
    const b = card(false, 'what grows on the balcony?', 10)
    const f = { ...b.f, threads: [{ ...of(a.f, a.id), reply: 'Clay pots with a drain hole.' }, ...b.f.threads] }
    const when = at(20)
    const off = mergeThreads(f, b.id, a.id, 'agent', when, { carry: true })
    setLineWordsCurrent(true)
    const on = mergeThreads(f, b.id, a.id, 'agent', when, { carry: true })
    expect(JSON.stringify(on)).toBe(JSON.stringify(off))
  })

  it('a merge without carry keeps the kept card and its mark as they are: still its own write', () => {
    setLineWordsCurrent(true)
    const { f, plain, composed } = pair()
    const t = mergeThreads(f, plain, composed, 'agent', at(20), { carry: false }).thread
    expect(t.reply).toBe(`${WORDS}\n\n${HEAD} ${RESULT}`)
    expect(t.wordsOver).toEqual(of(f, composed).wordsOver)
  })
})

describe('a decision fold of a composed card', () => {
  const SPOT = 'Windowsill or balcony rail for the basil?'
  const SUMMARY = 'Both spots were measured this week: the rail gets six hours of sun, the sill three.'
  /** The composed card and a new decision on its matter, as the store's open wrote it. */
  function withDecision(): { f: ThreadsFile; id: string; opened: string } {
    const { f, id } = card(true)
    const now = new Date().toISOString()
    const opened: OrgThread = {
      id: 'th-0c0c0c0c0c0c', title: 'Basil spot', titled: true, state: 'needs', ask: SPOT, reply: SUMMARY, replyAt: now, reply_by: BY,
      options: [{ id: 'o1', label: 'Balcony rail', recommended: true }, { id: 'o2', label: 'Windowsill' }],
      messages: [], createdAt: now, updatedAt: now, by: BY, needsAt: now, opener: { text: SPOT, at: now, from: 'node', by: BY },
    } as OrgThread
    return { f: { ...f, threads: [...f.threads, opened] }, id, opened: opened.id }
  }

  it('folds with the true result under the new question, and stays folded while that card shows it', () => {
    setLineWordsCurrent(true)
    setDecisionOneCard(true)
    setJoinLater(true)
    const { f, id, opened } = withDecision()
    expect(foldable(of(f, id), NODE, BY, Date.now())).toBe(RESULT)
    const r = foldSuperseded(f, opened, [id], BY, new Date().toISOString())
    expect(r.folded).toEqual({ from: id, into: opened })
    expect(of(r.file, opened).reply).toBe(`${SUMMARY}\n\n${HEAD} ${RESULT}`)
    expect(of(r.file, opened).reply).not.toContain(WORDS)
    expect(foldsKept(r.file, new Date().toISOString())).toBeNull()
  })

  it('the switch turned off after the card was composed: it folds with its result, never its line\'s words (review r1)', () => {
    setDecisionOneCard(true)
    setJoinLater(true)
    const { f, id, opened } = withDecision()
    expect(foldable(of(f, id), NODE, BY, Date.now())).toBe(RESULT)
    const r = foldSuperseded(f, opened, [id], BY, new Date().toISOString())
    expect(of(r.file, opened).reply).toBe(`${SUMMARY}\n\n${HEAD} ${RESULT}`)
  })

  it('no mark: a card with an earlier note does not fold, switch on or off', () => {
    setDecisionOneCard(true)
    setJoinLater(true)
    const { f, id } = withDecision()
    const noted = { ...of(f, id), wordsOver: undefined }
    expect(foldable(noted, NODE, BY, Date.now())).toBeNull()
    setLineWordsCurrent(true)
    expect(foldable(noted, NODE, BY, Date.now())).toBeNull()
  })
})

describe('a mark on a card it no longer describes is harmless', () => {
  it('a card merged into another leaves its mark on its closed record only; a moved copy keeps a card that still shows the result', () => {
    setLineWordsCurrent(true)
    const { f, id } = card(true)
    const t = of(f, id)
    // Another card carrying a copied mark whose time is not its summary's: no result is read off it.
    const other = { ...t, id: 'th-0d0d0d0d0d0d', reply: 'Clay pots with a drain hole.', replyAt: at(30) }
    expect(foldable(other, NODE, BY, Date.now())).toBe('Clay pots with a drain hole.')
    // The same time but a summary that no longer shows the result: none either.
    const reworded = { ...t, reply: 'Clay pots with a drain hole.' }
    expect(foldable(reworded, NODE, BY, Date.now())).toBe('Clay pots with a drain hole.')
  })
})
