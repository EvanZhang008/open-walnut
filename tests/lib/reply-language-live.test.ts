/**
 * A reply held while it streams (src/lib/reply-language-live.ts): the views that cannot take back
 * what they showed or said hold a reply that does not read in the user's language, and let it go
 * once it does, once a tool shows it was no final reply, or at the turn's end; a reply the
 * turn-end check sent back never goes out. Non-ASCII test data is written as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { LiveReplyHold, liveReplyVerdict } from '../../src/lib/reply-language-live.js'

// "The fence is up and the deer stay out now." in the user's script.
const ZH = '\u56f4\u680f\u5df2\u7ecf\u88c5\u597d\u4e86\uff0c\u73b0\u5728\u9e7f\u8fdb\u4e0d\u6765\u4e86\u3002'
/** A reply of two sentences: enough words to be known to read in his language. */
const ZH2 = ZH + ZH
const EN = 'The fence is up on all four sides and the gate closes properly now, so the deer stay out.'

/** Feeds `text` in pieces, as a stream does; returns what went out. */
function stream(h: LiveReplyHold, id: string | undefined, text: string, script: 'han' | 'latin' | null = 'han'): string {
  return (text.match(/[\s\S]{1,7}/g) ?? []).map((piece) => h.text(id, piece, script)).join('')
}

describe('the verdict on a reply so far', () => {
  it('waits for words enough, then reads it by the Stop check\'s rule', () => {
    expect(liveReplyVerdict('The fence', 'han')).toBe('wait')
    expect(liveReplyVerdict(EN, 'han')).toBe('hold')
    // One short sentence in his language is not enough yet: a reply may open so and go on in English.
    expect(liveReplyVerdict(ZH, 'han')).toBe('wait')
    expect(liveReplyVerdict(ZH2, 'han')).toBe('show')
    expect(liveReplyVerdict(`\`git log --oneline\` ${ZH2}`, 'han')).toBe('show')
    // 2026-12-02 review: a few words in his language, then English: never shown.
    expect(liveReplyVerdict(`${ZH.slice(0, 8)} ${EN}`, 'han')).not.toBe('show')
    expect(liveReplyVerdict(EN, null)).toBe('show')
    expect(liveReplyVerdict(`${EN} ${EN}`, 'latin')).toBe('show')
  })
})

describe('a reply held while it streams', () => {
  it('a reply in the user\'s language goes out once its first words show it, then as it comes', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', ZH2)).toBe(ZH2)
    expect(h.holding).toBe(false)
  })

  it('a reply that opens in his language and goes on in another shows none of it', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', `${ZH.slice(0, 8)} ${EN} ${EN}`)).toBe('')
    h.sentBack(['m1'])
    expect(h.next()).toBe('')
  })

  it('a reply in another language is held; a tool after it lets it go, it was no final reply', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN)).toBe('')
    expect(h.holding).toBe(true)
    expect(h.flush()).toBe(EN)
    expect(h.flush()).toBe('')
  })

  it('a reply the check sent back never goes out, nor a late word of it; its rewrite does', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN)).toBe('')
    h.sentBack(['m1'])
    expect(h.text('m1', ' and more words of it', 'han')).toBe('')
    expect(stream(h, 'm2', ZH2)).toBe(ZH2)
    expect(h.next()).toBe('')
  })

  it('a send-back that names no message drops the reply held now', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', EN)
    h.sentBack([])
    expect(h.flush()).toBe('')
    expect(h.text('m1', ' late', 'han')).toBe('')
  })

  it('words with no message id: a send-back drops them, the rewrite is judged on its own', () => {
    const h = new LiveReplyHold()
    expect(stream(h, undefined, EN)).toBe('')
    h.sentBack([])
    expect(stream(h, undefined, ZH2)).toBe(ZH2)
  })

  it('another message after a reply judged missing, with no tool between: the reply was held at the turn end, it is dropped', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', EN)
    expect(h.text('m2', ZH2, 'han')).toBe(ZH2)
    expect(h.isSentBack('m1')).toBe(true)
    expect(h.text('m1', ' late', 'han')).toBe('')
  })

  it('another message after a reply too short to judge lets that one go first', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', 'Checking now.')
    expect(h.text('m2', ZH2, 'han')).toBe(`Checking now.${ZH2}`)
  })

  it('a phone that attaches part way gets only what is known to stay; the rest goes out on the stream', () => {
    const h = new LiveReplyHold()
    expect(h.adopt('m1', EN, 'han')).toBe('')
    expect(h.text('m1', ' More words.', 'han')).toBe('')
    expect(h.flush()).toBe(`${EN} More words.`)
    // A second phone while the stream already holds part of the reply: the shown part only.
    const g = new LiveReplyHold()
    expect(g.text('m2', ZH2, 'han')).toBe(ZH2)
    expect(g.adopt('m2', ZH2, 'han')).toBe(ZH2)
    const k = new LiveReplyHold()
    stream(k, 'm3', EN)
    expect(k.adopt('m3', EN, 'han')).toBe('')
    expect(k.adopt('m4', ZH2, 'han')).toBe(ZH2)
  })

  it('the turn ended without a send-back: the held words go out, and the next turn starts afresh', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', 'Done here.')
    expect(h.next()).toBe('Done here.')
    expect(h.currentId).toBeUndefined()
  })

  it('a reply that turns to another language part way is held from there', () => {
    const h = new LiveReplyHold()
    const shown = stream(h, 'm1', ZH2)
    expect(shown).toBe(ZH2)
    // 30 Chinese characters: past about 120 English words the reply no longer reads in his language.
    const more = ` ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN}`
    const out = stream(h, 'm1', more)
    expect(out.length).toBeLessThan(more.length)
    expect(h.holding).toBe(true)
    expect(out + h.flush()).toBe(more)
  })

  it('with no script nothing is held', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN, null)).toBe(EN)
  })
})
