/**
 * A card a status line composed before 2026-12-26 (its words above the result he has not read, the
 * result kept as `wordsOver`) is read by its result, never by the line's progress words
 * (src/core/org/thread-words-over.ts heldResult, thread-one-matter.ts cardSummaryOf), whatever the
 * switch says: a merge carrying it (thread-merge-carry.ts) either way round. A node's thread_update
 * over it writes its own words alone. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardSummaryOf } from '../../../src/core/org/thread-one-matter.js'
import { setLineWordsCurrent } from '../../../src/core/org/thread-words-over.js'
import { losesNothing } from '../../../src/core/org/thread-audit-merge.js'

const at = (min: number) => new Date(Date.now() - (60 - min) * 60_000).toISOString()
const NODE = 'garden-1'
const BY = `task:${NODE}` as const
const HEAD = '**Earlier on this card:**'
const RESULT = 'The balcony gets six hours of sun: basil and thyme go on the rail, mint stays in the shade.'
const WORDS = 'Waiting on the rail planter, due on Friday.'
const NEWER = 'The rail planter is up; basil and thyme are in it.'

afterEach(() => setLineWordsCurrent(false))

/** His question answered on a card he has not read; `composed`: then a waiting line's words went above the result. */
function card(composed: boolean, text = 'what grows on the balcony?', minute = 0): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads(NODE), { text, via: 'chat', at: at(minute) }).file
  const id = f.threads[f.threads.length - 1].id
  f = setAnswers(f, new Map([[f.threads.find((t) => t.id === id)!.messages[0].id, { text: 'Herbs that like sun.', at: at(minute + 1) }]])).file
  f = updateThread(f, id, { title: `Balcony ${minute}`, state: 'answered', reply: RESULT }, BY, at(minute + 2)).file
  if (composed) {
    const when = at(minute + 3)
    f = updateThread(f, id, { state: 'answered', reply: `${WORDS}\n\n${HEAD} ${RESULT}`, words_over: true }, BY, when, undefined, { line: true }).file
    f = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, wordsOver: { ...t.wordsOver!, result: RESULT } } : t)) }
  }
  return { f, id }
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

describe('a node\'s thread_update over a composed card', () => {
  it('writes its own words alone, and the mark goes: the write is the node\'s, not a line\'s', () => {
    const { f, id } = card(true)
    const t = of(updateThread(f, id, { state: 'answered', reply: NEWER }, BY, at(10)).file, id)
    expect(t.reply).toBe(NEWER)
    expect(t.wordsOver).toBeUndefined()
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

describe('a mark on a card it no longer describes is harmless', () => {
  it('a card merged into another leaves its mark on its closed record only; a moved copy keeps a card that still shows the result', () => {
    setLineWordsCurrent(true)
    const { f, id } = card(true)
    const t = of(f, id)
    // Another card carrying a copied mark whose time is not its summary's: no result is read off it.
    const other = { ...t, id: 'th-0d0d0d0d0d0d', reply: 'Clay pots with a drain hole.', replyAt: at(30) }
    expect(cardSummaryOf(other)).toBe('Clay pots with a drain hole.')
    // The same time but a summary that no longer shows the result: none either.
    const reworded = { ...t, reply: 'Clay pots with a drain hole.' }
    expect(cardSummaryOf(reworded)).toBe('Clay pots with a drain hole.')
  })
})
