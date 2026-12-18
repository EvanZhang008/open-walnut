/**
 * Where dictated words land, and whose the caret is (web/src/utils/dictation-landing.ts).
 *
 * 2026-12-18: a word typed while a take's words landed was split, in three ways (the header of
 * that file). The review of the fix found four more members of the class "a landing while the
 * person is in the box": a prompt the page put in moved a draft's place twice, a draft left the
 * caret at the end of the box, a landing closed the "@" popup of someone typing, and a landing
 * wrote into the text an input method was composing.
 *
 * Here: a table for each rule, then whole sequences. The sequences run the SAME functions the
 * composer calls (followEdit, arrive, landWords, landRefined, compositionEnded): the model below
 * only adds what an engine does to a box (a key goes in at the caret, a value written by script
 * puts the caret at the end, a value written under an open composition leaves its letters in).
 * A seeded run types words a key at a time while drafts, finals and refined finals land, with
 * clicks that move the caret, text the page puts in, and compositions. Then the source is read:
 * who places a caret late, who assigns the dictation's state, who writes the box by script.
 *
 * Non-ASCII test data is written as escapes: \u6211\u4eec\u4eca\u5929\u5f00\u4f1a is a Chinese
 * sentence of three two-character words ("we", "today", "meet"), \u4f60\u597d is "hello".
 */
import { describe, expect, it } from 'vitest'
import {
  arrive, boxReplaced, canRefine, caretIsTheirs, compositionEnded, compositionStarted, editBetween, followEdit, landDictation,
  landRefined, landWords, noDictation, noteTyped, spanAfterEdit, wordCuts, wordEnd, wordSegmenter, wordStart,
  type Arrival, type BoxFocus, type BoxWrite, type ComposerDictation, type TypedInTake,
} from '../../web/src/utils/dictation-landing'
import { assignersOf, bodyOf, dictationFiles, laterCarets, laterCaretsIn, sourceOf, valueWritersOf } from './dictation-caret-scan'

const WE_TODAY_MEET = '\u6211\u4eec\u4eca\u5929\u5f00\u4f1a'
const HELLO = '\u4f60\u597d'
const WORLD = '\u4e16\u754c'
const GRIN = '\ud83d\ude00'

describe('editBetween: the edit that turned one text into another', () => {
  const rows: Array<[string, string, string, number | null, { start: number; removed: number; added: number } | null]> = [
    ['the same text: no edit', 'abc', 'abc', 3, null],
    ['a key at the end', 'abc', 'abcd', 4, { start: 3, removed: 0, added: 1 }],
    ['a key in the middle', 'abc', 'aXbc', 2, { start: 1, removed: 0, added: 1 }],
    ['a paste of several characters', 'ab', 'a123b', 4, { start: 1, removed: 0, added: 3 }],
    ['Backspace', 'abc', 'ac', 1, { start: 1, removed: 1, added: 0 }],
    ['a cut of a stretch', 'abcdef', 'af', 1, { start: 1, removed: 4, added: 0 }],
    ['a selection typed over', 'abcdef', 'aXf', 2, { start: 1, removed: 4, added: 1 }],
    ['an "a" typed in front of an "a": the caret says which', 'a', 'aa', 1, { start: 0, removed: 0, added: 1 }],
    ['an "a" typed behind an "a"', 'a', 'aa', 2, { start: 1, removed: 0, added: 1 }],
    ['no caret known (the page wrote it): read from both ends', 'fix bug', 'P fix bug', null, { start: 0, removed: 0, added: 2 }],
  ]
  it.each(rows)('%s', (_name, prev, next, caret, edit) => {
    expect(editBetween(prev, next, caret)).toEqual(edit)
  })
})

describe('noteTyped: whether the person typed in the box during a take', () => {
  const key = { start: 9, removed: 0, added: 1 }
  const rows: Array<[string, TypedInTake, { start: number; removed: number; added: number } | null, string, boolean, TypedInTake]> = [
    ['a key during a take: typed, from the start of its word', null, key, 'hello w12x', true, { from: 6 }],
    ['a paste during a take counts', null, { start: 6, removed: 0, added: 9 }, 'hello pasted it', true, { from: 6 }],
    ['Backspace during a take counts', null, { start: 8, removed: 1, added: 0 }, 'hello w1', true, { from: 6 }],
    ['a cut during a take counts', null, { start: 0, removed: 5, added: 0 }, ' w12', true, { from: 0 }],
    ['text from an input method during a take counts', null, { start: 6, removed: 5, added: 2 }, `hello ${HELLO}`, true, { from: 6 }],
    ['a later edit moves the record to its own word', { from: 0 }, { start: 14, removed: 0, added: 1 }, 'first then newx', true, { from: 11 }],
    ['a caret moved with no edit: the record stays as it was (nothing typed)', null, null, 'hello w12', true, null],
    ['a caret moved with no edit keeps an older record', { from: 6 }, null, 'hello w12', true, { from: 6 }],
    ['an edit with no take in flight does not count', null, key, 'hello w12x', false, null],
    ['an edit with no take in flight ends an older record', { from: 6 }, key, 'hello w12x', false, null],
  ]
  it.each(rows)('%s', (_name, typed, edit, next, inFlight, want) => {
    expect(noteTyped(typed, edit, next, inFlight)).toEqual(want)
  })
})

describe('a word: where it starts and ends', () => {
  const COMMA = '\uff0c'
  const rows: Array<[string, string, number, number, number]> = [
    ['a caret inside a word', 'so go on', 4, 3, 5],
    ['at the end of a word', 'so go', 5, 3, 5],
    ['at the start of a word: its edge', 'so go', 3, 3, 3],
    ['in white space', 'so  go', 3, 3, 3],
    ['a tab and a line break end a word', 'a\tbc\nd', 3, 2, 4],
    ['a no-break space ends a word', 'a\u00a0bc', 3, 2, 4],
    ['the ideographic space ends a word', 'a\u3000bc', 3, 2, 4],
    ['a full stop belongs to its word', 'go. on', 2, 0, 3],
    ['a hyphen does not end a word', 'foo-bar', 2, 0, 7],
    ['a path is one word', 'src/foo.ts', 5, 0, 10],
    ['a command is one word', '/review', 3, 0, 7],
    ['an apostrophe does not end a word', "don't", 3, 0, 5],
    ['an emoji of two code units is not cut', `a${GRIN}b`, 2, 0, 4],
    ['a letter with a combining mark is not cut', 'e\u0301x', 1, 0, 3],
    ['Chinese with no spaces: inside its second word', WE_TODAY_MEET, 3, 2, 4],
    ['Chinese: between two words is the edge of both', WE_TODAY_MEET, 2, 0, 2],
    ['Chinese: at the end of its second word', WE_TODAY_MEET, 4, 2, 4],
    ['Chinese: a comma belongs to the word in front of it', `${WE_TODAY_MEET}${COMMA}${HELLO}`, 5, 4, 7],
    ['a Latin word inside Chinese is a word of its own', `\u7528React\u5199`, 3, 1, 6],
    ['Chinese behind a Latin word starts a word', `abc${HELLO}`, 4, 3, 5],
    ['a path inside Chinese stays one word', '\u7528src/foo.ts\u5199', 6, 1, 11],
    ['an opening bracket belongs to the word behind it', `${HELLO}\uff08${WORLD}\uff09`, 4, 2, 6],
    ['a closing bracket belongs to the word in front of it', `\uff08${HELLO}\uff09`, 2, 0, 4],
    ['an emoji in Chinese belongs to the word in front, and is not cut', `${HELLO}${GRIN}${WORLD}`, 3, 0, 4],
    ['Japanese with no spaces', '\u3053\u3093\u306b\u3061\u306f\u4e16\u754c', 2, 0, 5],
    ['a line break in Chinese ends a word', `${HELLO}\n${WORLD}`, 1, 0, 2],
  ]
  it.each(rows)('%s', (_name, text, pos, start, end) => {
    expect([wordStart(text, pos), wordEnd(text, pos)]).toEqual([start, end])
  })

  it('this runtime has a word segmenter, so the rows above read it', () => {
    expect(wordSegmenter()).not.toBeNull()
    expect(wordCuts(WE_TODAY_MEET)).toEqual([2, 4])
  })

  it('with no segmenter, text with no spaces is one word to the next white space', () => {
    expect(wordCuts(WE_TODAY_MEET, null)).toEqual([])
    expect([wordStart(WE_TODAY_MEET, 3, null), wordEnd(WE_TODAY_MEET, 3, null)]).toEqual([0, 6])
    expect([wordStart(`${HELLO} ${WORLD}`, 4, null), wordEnd(`${HELLO} ${WORLD}`, 4, null)]).toEqual([3, 5])
  })

  it('no word starts or ends inside a character of two code units', () => {
    const texts = [`${HELLO}${GRIN}${WORLD}`, `a${GRIN}${GRIN}b ${GRIN}`, `\ud840\udc00${HELLO}\ud840\udc0b`, `${GRIN}${WE_TODAY_MEET}${GRIN}x`]
    const inside = (text: string, at: number) => at > 0 && at < text.length && /[\udc00-\udfff]/.test(text[at]!) && /[\ud800-\udbff]/.test(text[at - 1]!)
    for (const text of texts) {
      for (let pos = 0; pos <= text.length; pos++) {
        expect(inside(text, wordStart(text, pos)), `the start of the word at ${pos} of ${JSON.stringify(text)}`).toBe(false)
        // A caret can only be between characters: asked from inside one, the end is where it was asked.
        if (!inside(text, pos)) expect(inside(text, wordEnd(text, pos)), `the end of the word at ${pos} of ${JSON.stringify(text)}`).toBe(false)
      }
    }
  })
})

describe('caretIsTheirs: whose the caret is when the final words land (R2)', () => {
  it('nobody typed: not theirs', () => { expect(caretIsTheirs(null, 3, 3, 9)).toBe(false) })
  it('typed, the caret elsewhere: theirs', () => { expect(caretIsTheirs({ from: 0 }, 3, 3, 9)).toBe(true) })
  it('typed, a bare caret on the dictation\'s point: it rides to the end of the words', () => { expect(caretIsTheirs({ from: 0 }, 9, 9, 9)).toBe(false) })
  it('typed, a selection that starts on the point: theirs', () => { expect(caretIsTheirs({ from: 0 }, 9, 12, 9)).toBe(true) })
})

describe('spanAfterEdit: a dictation\'s place after an edit that was not its own', () => {
  const span = { start: 6, length: 3 }
  const rows: Array<[string, { start: number; removed: number; added: number }, { start: number; length: number }]> = [
    ['text put in in front of it moves it', { start: 2, removed: 0, added: 4 }, { start: 10, length: 3 }],
    ['text taken out in front of it moves it back', { start: 1, removed: 2, added: 0 }, { start: 4, length: 3 }],
    ['text put in right in front of it moves it', { start: 6, removed: 0, added: 1 }, { start: 7, length: 3 }],
    ['text put in right behind it leaves it', { start: 9, removed: 0, added: 1 }, span],
    ['text put in behind it leaves it', { start: 12, removed: 0, added: 5 }, span],
    ['an edit inside its words is not followed', { start: 7, removed: 0, added: 1 }, span],
    ['an edit that reaches into its words is not followed', { start: 4, removed: 3, added: 0 }, span],
  ]
  it.each(rows)('%s', (_name, edit, want) => {
    expect(spanAfterEdit(span, span.length, edit)).toEqual(want)
  })
  it('an empty place (the point of a take with no words yet) stays in front of text typed at it', () => {
    expect(spanAfterEdit({ start: 6 }, 0, { start: 6, removed: 0, added: 1 })).toEqual({ start: 6 })
  })
})

describe('landDictation: where the words go, and where the caret is after (R2, R3)', () => {
  type Row = [string, { text: string; from: number; to?: number; span?: { start: number; length: number }; typed?: TypedInTake; draft?: boolean }, string, string, [number, number], TypedInTake]
  const rows: Row[] = [
    ['the final words, nobody typing: at the caret, and the caret behind them',
      { text: 'Ask now', from: 4 }, 'why so', 'Ask why so now', [10, 10], null],
    ['the final words in a word half typed: behind the word, and the caret stays in it (R3)',
      { text: 'hello w12', from: 9, typed: { from: 6 } }, 'why so', 'hello w12 why so', [9, 9], { from: 6 }],
    ['the same in the middle of the box',
      { text: 'hello w12 tail', from: 9, typed: { from: 6 } }, 'why so', 'hello w12 why so tail', [9, 9], { from: 6 }],
    ['a caret inside the word being typed: the words go behind the whole word',
      { text: 'hello w1234', from: 8, typed: { from: 6 } }, 'why so', 'hello w1234 why so', [8, 8], { from: 6 }],
    ['a word typed before the take is not "the word being typed": the words go in at the caret',
      { text: 'old w12 new', from: 7, typed: { from: 8 } }, 'why so', 'old w12 why so new', [14, 14], { from: 15 }],
    ['the final words over a draft, the person typing behind it: their caret is carried (R2)',
      { text: 'A draft w12', from: 11, span: { start: 2, length: 5 }, typed: { from: 8 } }, 'final words', 'A final words w12', [17, 17], { from: 14 }],
    ['the final words over a draft, a bare caret at the draft\'s end: it rides to the end of the words',
      { text: 'A draft', from: 7, span: { start: 2, length: 5 }, typed: { from: 0 } }, 'final words', 'A final words', [13, 13], { from: 0 }],
    ['a draft, nobody typing, text behind the caret: the caret is behind the draft, not at the end of the box',
      { text: 'Hi\nBye', from: 2, draft: true }, 'ok', 'Hi ok\nBye', [5, 5], null],
    ['a draft after a space typed in the take: the same',
      { text: 'Hi \nBye', from: 3, typed: { from: 0 }, draft: true }, 'ok', 'Hi ok\nBye', [5, 5], { from: 0 }],
    ['a later draft, the caret clicked elsewhere with nothing typed: carried, not moved to the words',
      { text: 'A draft tail', from: 12, span: { start: 2, length: 5 }, draft: true }, 'draft two', 'A draft two tail', [16, 16], null],
    ['a draft carries a selection in front of it',
      { text: 'A draft tail', from: 0, to: 1, span: { start: 2, length: 5 }, draft: true }, 'draft two', 'A draft two tail', [0, 1], null],
    ['the final words, the caret clicked elsewhere with nothing typed: they take it to their end',
      { text: 'A draft tail', from: 12, span: { start: 2, length: 5 } }, 'final words', 'A final words tail', [13, 13], null],
    ['Chinese just typed: the words go behind it, the caret stays (R3)',
      { text: `before ${HELLO}`, from: 9, typed: { from: 7 } }, 'why so', `before ${HELLO} why so`, [9, 9], { from: 7 }],
    ['inside a Chinese sentence being typed: behind the word at the caret, not behind the sentence',
      { text: WE_TODAY_MEET, from: 3, typed: { from: 2 } }, 'why so', '\u6211\u4eec\u4eca\u5929 why so \u5f00\u4f1a', [3, 3], { from: 2 }],
  ]
  it.each(rows)('%s', (_name, box, words, text, caret, typed) => {
    const landed = landDictation({ text: box.text, from: box.from, to: box.to ?? box.from }, box.span ?? null, words, box.typed ?? null, box.draft ?? false)
    expect([landed.text, [landed.caret.from, landed.caret.to], landed.typed]).toEqual([text, caret, typed])
  })
})

describe('the composer\'s state: what follows an edit, what waits for an input method, what a landing writes', () => {
  const box = (text: string, from: number, focused = true): BoxFocus => ({ text, from, to: from, focused })

  it('a prompt the page puts in front moves a live draft once, and the next draft replaces only the draft', () => {
    // 2026-12-18: moved twice, the next draft landed past the end: "...fix bug hellohello world".
    let d: ComposerDictation = { ...noDictation(), span: { start: 8, length: 5 } }
    const prompt = 'Set up a trigger: '
    d = followEdit(d, 'fix bug hello', `${prompt}fix bug hello`, null, true)
    expect(d.span).toEqual({ start: 8 + prompt.length, length: 5 })
    // The same change seen a second time (its input event, then applyText) is no change.
    d = followEdit(d, `${prompt}fix bug hello`, `${prompt}fix bug hello`, null, true)
    expect(d.span).toEqual({ start: 8 + prompt.length, length: 5 })
    const landed = landWords(d, box(`${prompt}fix bug hello`, prompt.length + 13), 'hello world', true)
    expect(landed.write.text).toBe(`${prompt}fix bug hello world`)
  })

  it('the last final words move with a prompt put in front, so their refined words still find them', () => {
    let d: ComposerDictation = { ...noDictation(), last: { start: 8, text: 'hello' } }
    d = followEdit(d, 'fix bug hello', 'P fix bug hello', null, false)
    expect(landRefined(d, box('P fix bug hello', 15), 'hello there', 'hello')?.write?.text).toBe('P fix bug hello there')
  })

  it('a box replaced by another text keeps no place and no typed record, and still holds what waits', () => {
    const held: Arrival[] = [{ kind: 'final', words: 'why so' }]
    const d = boxReplaced({ span: { start: 1, length: 2 }, last: { start: 0, text: 'x' }, typed: { from: 0 }, composing: true, held })
    expect(d).toEqual({ span: null, last: null, typed: null, composing: true, held })
  })

  it('an edit while words wait for a composition counts as typed during the take', () => {
    const d = followEdit({ ...noDictation(), held: [{ kind: 'final', words: 'why so' }] }, 'before ', `before ${HELLO}`, 9, false)
    expect(d.typed).toEqual({ from: 7 })
  })

  it('no composition: words land at once', () => {
    expect(arrive(noDictation(), { kind: 'draft', words: 'why' }, '')).toMatchObject({ now: true, taken: true })
  })

  it('composing: a draft is dropped, the final words wait, and what comes behind them waits too (R4)', () => {
    let d = compositionStarted(noDictation())
    const draft = arrive(d, { kind: 'draft', words: 'why' }, 'nihao')
    expect([draft.now, draft.taken, draft.d.held]).toEqual([false, false, []])
    const final = arrive(d, { kind: 'final', words: 'why so' }, 'nihao')
    expect([final.now, final.taken, final.d.held]).toEqual([false, true, [{ kind: 'final', words: 'why so' }]])
    d = final.d
    // The refined words of what still waits take its place.
    const refined = arrive(d, { kind: 'refine', words: 'why is it so', provisional: 'why so' }, 'nihao')
    expect([refined.now, refined.taken, refined.d.held]).toEqual([false, true, [{ kind: 'final', words: 'why is it so' }]])
    const ended = compositionEnded(refined.d)
    expect(ended.due).toEqual([{ kind: 'final', words: 'why is it so' }])
    expect(ended.d).toMatchObject({ composing: false, held: [] })
  })

  it('composing: a refined final whose words are in the box waits; one whose words are gone is not taken', () => {
    const d = compositionStarted({ ...noDictation(), last: { start: 0, text: 'why so' } })
    expect(arrive(d, { kind: 'refine', words: 'why is it so', provisional: 'why so' }, 'why so nihao')).toMatchObject({ now: false, taken: true })
    expect(arrive(d, { kind: 'refine', words: 'why is it so', provisional: 'why so' }, 'why not nihao')).toMatchObject({ now: false, taken: false })
  })

  it('words that arrive behind waiting ones wait, though the composition is over', () => {
    const d: ComposerDictation = { ...noDictation(), held: [{ kind: 'final', words: 'one' }] }
    expect(arrive(d, { kind: 'final', words: 'two' }, '').d.held).toEqual([{ kind: 'final', words: 'one' }, { kind: 'final', words: 'two' }])
  })

  it('a draft writes a caret only into a box the person is in; the final words always do, and take the focus', () => {
    expect(landWords(noDictation(), box('Hi\nBye', 2, false), 'ok', true).write).toEqual({ text: 'Hi ok\nBye', caret: null, focus: false })
    expect(landWords(noDictation(), box('Hi\nBye', 2, true), 'ok', true).write).toEqual({ text: 'Hi ok\nBye', caret: { from: 5, to: 5 }, focus: false })
    expect(landWords(noDictation(), box('Hi\nBye', 2, false), 'ok', false).write).toEqual({ text: 'Hi ok\nBye', caret: { from: 5, to: 5 }, focus: true })
  })

  it('the final words end the typed record and leave their place for a refined final', () => {
    const landed = landWords({ ...noDictation(), typed: { from: 6 } }, box('hello w12', 9), 'why so', false)
    expect(landed.d).toMatchObject({ span: null, last: { start: 10, text: 'why so' }, typed: null })
  })

  it('a refined final: the caret of the person in the box is carried, at the words\' end it rides along', () => {
    const d: ComposerDictation = { ...noDictation(), last: { start: 4, text: 'why so' }, typed: { from: 11 } }
    const text = 'Ask why so w12'
    expect(canRefine(d, text, 'why so')).toBe(true)
    expect(landRefined(d, box(text, 14), 'why is it so', 'why so')).toEqual({
      d: { ...d, last: { start: 4, text: 'why is it so' }, typed: { from: 17 } },
      write: { text: 'Ask why is it so w12', caret: { from: 20, to: 20 }, focus: false },
    })
    expect(landRefined(d, box(text, 10), 'why is it so', 'why so')?.write?.caret).toEqual({ from: 16, to: 16 })
    expect(landRefined(d, box(text, 2), 'why is it so', 'why so')?.write?.caret).toEqual({ from: 2, to: 2 })
  })

  it('a refined final into a box the person is not in: a caret only when it sat at the words\' end', () => {
    const d: ComposerDictation = { ...noDictation(), last: { start: 4, text: 'why so' } }
    expect(landRefined(d, box('Ask why so', 10, false), 'why is it so', 'why so')?.write?.caret).toEqual({ from: 16, to: 16 })
    expect(landRefined(d, box('Ask why so', 2, false), 'why is it so', 'why so')?.write?.caret).toBeNull()
  })

  it('a refined final is not taken when its words were edited, another dictation owns the box, or they are not the last', () => {
    const d: ComposerDictation = { ...noDictation(), last: { start: 4, text: 'why so' } }
    expect(landRefined(d, box('Ask why not', 11), 'why is it so', 'why so')).toBeNull()
    expect(landRefined({ ...d, span: { start: 0, length: 3 } }, box('Ask why so', 10), 'why is it so', 'why so')).toBeNull()
    expect(landRefined(d, box('Ask why so', 10), 'why is it so', 'something else')).toBeNull()
    expect(landRefined(d, box('Ask why so', 10), 'why so', 'why so')).toEqual({ d, write: null })
  })
})

/** What one faulty rule does, so that a run of the model can show it is able to see that fault. */
interface Fault { followTwice?: boolean; landWhileComposing?: boolean; draftLeavesCaret?: boolean }

/**
 * The composer, as far as dictation goes: the real functions, and an engine's box.
 * The few lines between them are the composer's own (landArrival, takeArrival, landHeld,
 * putDictation in ChatInput.tsx); the browser scenarios run those.
 */
class Composer {
  text = ''
  from = 0
  to = 0
  focused = true
  /** A take is recording or its words are on their way (the mic is busy). */
  busy = false
  d = noDictation()
  /** The text after the box's last change (the composer's shownTextRef). */
  private shown = ''
  /** The letters an input method is composing, and where: [start, end). */
  private composing: { start: number; end: number } | null = null
  constructor(private readonly fault: Fault = {}) {}

  private box(): BoxFocus { return { text: this.text, from: this.from, to: this.to, focused: this.focused } }

  /** putDictation, into an engine's box. */
  private put(write: BoxWrite): void {
    if (this.text !== write.text) {
      this.text = write.text
      // The engine: a value written by script puts the caret at the end of the box.
      this.from = this.to = write.text.length
      // And one written under an open composition cuts it. Engines differ in what is left; the
      // model takes the plain reading: the letters stay in as text.
      this.composing = null
    }
    if (write.caret) { this.from = write.caret.from; this.to = write.caret.to }
    if (write.focus) this.focused = true
    this.shown = write.text
  }

  private land(arrival: Arrival): boolean {
    if (arrival.kind === 'refine') {
      const refined = landRefined(this.d, this.box(), arrival.words, arrival.provisional)
      if (!refined) return false
      this.d = refined.d
      if (refined.write) this.put(refined.write)
      return true
    }
    const landed = landWords(this.d, this.box(), arrival.words, arrival.kind === 'draft')
    this.d = landed.d
    this.put(arrival.kind === 'draft' && this.fault.draftLeavesCaret ? { ...landed.write, caret: null } : landed.write)
    return true
  }

  /** Words arrive (takeArrival). */
  arrival(arrival: Arrival): boolean {
    if (this.fault.landWhileComposing) return this.land(arrival)
    const taken = arrive(this.d, arrival, this.text)
    this.d = taken.d
    return taken.now ? this.land(arrival) : taken.taken
  }

  /** The mic is idle again (micSettled). */
  settled(): void { this.busy = false; this.d = { ...this.d, typed: null } }

  private follow(caret: number | null): void {
    this.d = followEdit(this.d, this.shown, this.text, caret, this.busy)
    this.shown = this.text
  }

  /** The person's key: `letters` go in at the caret, over the selection. */
  type(letters: string): void {
    this.text = this.text.slice(0, this.from) + letters + this.text.slice(this.to)
    this.from = this.to = this.from + letters.length
    if (this.composing) this.composing.end = this.from
    this.follow(this.from)
  }

  /** A click in the box. */
  click(pos: number): void { this.from = this.to = pos }

  /** The page puts text in for the person (setRangeText, then an input event), the caret behind it. */
  pageInsert(at: number, text: string): void {
    const before = this.text
    this.text = this.text.slice(0, at) + text + this.text.slice(at)
    this.from = this.to = at + text.length
    this.follow(null)
    if (this.fault.followTwice) this.d = followEdit(this.d, before, this.text, null, this.busy)
  }

  /** An input method starts composing at the caret. */
  composeStart(): void {
    this.composing = { start: this.from, end: this.from }
    this.d = compositionStarted(this.d)
  }

  /** It commits `characters` for its letters, and what waited lands (landHeld, a task later). */
  composeEnd(characters: string): void {
    const run = this.composing
    this.composing = null
    if (run) { this.from = run.start; this.to = run.end }
    // A composition a script write cut: the characters go in where the caret is now.
    this.type(characters)
    const ended = compositionEnded(this.d)
    this.d = ended.d
    for (const arrival of ended.due) this.land(arrival)
  }
}

describe('whole sequences: words typed while drafts, finals and refined finals land', () => {
  /** A small seeded generator (mulberry32). */
  const seeded = (seed: number) => {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const id = (n: number) => String(n).padStart(2, '0')
  const count = (text: string, part: string) => text.split(part).length - 1
  const LETTERS = 'nihao'

  interface Told { text: string; trace: string[]; words: string[]; takes: number; prompts: string[]; compositions: number }

  /**
   * One sequence: words typed a key at a time; takes whose drafts, final words and refined
   * words land between any two keys; between two words, a click to another place, a text the
   * page puts in, or a composition (whose letters are typed a key at a time too).
   * `midBox`: clicks, page texts and compositions are in. Without it the person only types at
   * the caret they have, as the first version of this run did.
   */
  function run(seed: number, fault: Fault, midBox: boolean): Told {
    const rand = seeded(seed)
    const pick = (n: number) => Math.floor(rand() * n)
    const c = new Composer(fault)
    const trace: string[] = []
    const words: string[] = []
    const prompts: string[] = []
    let take = 0
    /** The take in flight: how many drafts it gave; -1: none. After the stop: its final words wait to be refined. */
    let drafts = -1
    let toRefine: string | null = null
    let compositions = 0
    let pending = ''
    /** A word is half typed: some of its letters are in the box, some are still to come. */
    let midWord = false
    let composingLeft = ''
    const finalOf = (n: number) => `d${id(n)}a d${id(n)}b d${id(n)}c`

    const dictationStep = (): boolean => {
      const roll = pick(10)
      // A take starts between two words. One that starts in the middle of a word and lands before
      // the next key finds a person who did not type during it: its words go in at the caret,
      // which is what someone who stops in a word to dictate asked for, and is no split.
      if (drafts < 0 && toRefine === null && !midWord && roll < 3) { take++; drafts = 0; c.busy = true; trace.push('take'); return true }
      if (drafts >= 0 && roll < 5) { drafts++; c.arrival({ kind: 'draft', words: drafts === 1 ? `d${id(take)}a` : `d${id(take)}a d${id(take)}b` }); trace.push('draft'); return true }
      if (drafts >= 0 && roll < 8) {
        // The stop hands over the words as they stand; the refined ones come later, or never.
        drafts = -1
        c.arrival({ kind: 'final', words: finalOf(take) })
        toRefine = pick(3) > 0 ? finalOf(take) : null
        if (toRefine === null) c.settled()
        trace.push('final')
        return true
      }
      if (toRefine !== null && roll < 6) {
        c.arrival({ kind: 'refine', words: `r${id(take)}a r${id(take)}b`, provisional: toRefine })
        toRefine = null
        c.settled()
        trace.push('refine')
        return true
      }
      return false
    }
    /** A place a click may go: at an edge of a word, and not inside the live draft (an edit there is not followed). */
    const clickable = (): number[] => {
      const span = c.d.span
      const at: number[] = []
      for (let pos = 0; pos <= c.text.length; pos++) {
        const edge = pos === 0 || pos === c.text.length || /\s/.test(c.text[pos - 1]!) || /\s/.test(c.text[pos]!)
        const inDraft = !!span && pos > span.start && pos < span.start + span.length
        const inLast = !!c.d.last && pos > c.d.last.start && pos < c.d.last.start + c.d.last.text.length
        if (edge && !inDraft && !inLast) at.push(pos)
      }
      return at
    }

    for (let step = 0; step < 140; step++) {
      if (dictationStep()) continue
      if (composingLeft) {
        c.type(composingLeft[0]!)
        composingLeft = composingLeft.slice(1)
        if (!composingLeft) { c.composeEnd(HELLO); c.type(' '); trace.push('composed') }
        continue
      }
      if (pending) { c.type(pending[0]!); pending = pending.slice(1); midWord = pending.length > 0; continue }
      const roll = midBox ? pick(10) : 9
      if (roll === 0) { const at = clickable(); c.click(at[pick(at.length)]!); trace.push(`click ${c.from}`); continue }
      if (roll === 1) {
        const prompt = `P${id(prompts.length)}x `
        prompts.push(prompt.trim())
        // In front of everything (the Schedule prompt), or at the caret (a shortcut).
        c.pageInsert(pick(2) ? 0 : c.from, prompt)
        trace.push(`page ${prompt.trim()}`)
        continue
      }
      if (roll === 2) { c.composeStart(); composingLeft = LETTERS; compositions++; trace.push('compose'); continue }
      if (words.length < 12) { const word = `w${id(words.length)}x`; words.push(word); pending = `${word} `; trace.push(word) }
    }
    // Everything still on its way arrives, and what is half typed is typed out.
    while (composingLeft) { c.type(composingLeft[0]!); composingLeft = composingLeft.slice(1); if (!composingLeft) { c.composeEnd(HELLO); c.type(' ') } }
    while (pending) { c.type(pending[0]!); pending = pending.slice(1) }
    if (drafts >= 0) { c.arrival({ kind: 'final', words: finalOf(take) }); c.settled() }
    return { text: c.text, trace, words, takes: take, prompts, compositions }
  }

  /** What is wrong with the box at the end of a sequence; empty: nothing. */
  function wrong(told: Told): string[] {
    const bad: string[] = []
    for (const word of told.words) if (count(told.text, word) !== 1) bad.push(`the typed word ${word} is in the box ${count(told.text, word)} times`)
    for (let n = 1; n <= told.takes; n++) {
      const times = count(told.text, `d${id(n)}a`) + count(told.text, `r${id(n)}a`)
      if (times !== 1) bad.push(`the words of take ${n} are in the box ${times} times`)
    }
    for (const prompt of told.prompts) if (count(told.text, prompt) !== 1) bad.push(`the page's text ${prompt} is in the box ${count(told.text, prompt)} times`)
    if (told.text.includes(LETTERS[0]! + LETTERS[1]!)) bad.push('letters of a composition are left in the box')
    if (count(told.text, HELLO) !== told.compositions) bad.push(`${told.compositions} compositions, ${count(told.text, HELLO)} times their characters`)
    return bad
  }
  const SEEDS = Array.from({ length: 400 }, (_, i) => 5000 + i)
  const failing = (fault: Fault, midBox: boolean) => SEEDS.filter((seed) => wrong(run(seed, fault, midBox)).length > 0)

  it('400 seeds, typing where the caret is: every typed word and every take is in the box once', () => {
    for (const seed of SEEDS) {
      const told = run(seed, {}, false)
      expect(wrong(told), `seed ${seed}: ${told.trace.join(' | ')}\n${JSON.stringify(told.text)}`).toEqual([])
    }
  })

  it('400 seeds with clicks, texts the page puts in and compositions: the same, and no letter of a composition is left', () => {
    for (const seed of SEEDS) {
      const told = run(seed, {}, true)
      expect(wrong(told), `seed ${seed}: ${told.trace.join(' | ')}\n${JSON.stringify(told.text)}`).toEqual([])
    }
  })

  it('typing where the caret is, in order: the typed words follow each other as they were typed', () => {
    for (const seed of SEEDS) {
      const told = run(seed, {}, false)
      const at = told.words.map((word) => told.text.indexOf(word))
      expect(at, `seed ${seed}: ${JSON.stringify(told.text)}`).toEqual([...at].sort((a, b) => a - b))
    }
  })

  it('the run can see each fault it is there for: a place moved twice, a landing under a composition, a draft that leaves the caret', () => {
    const seen = {
      followTwice: failing({ followTwice: true }, true).length,
      landWhileComposing: failing({ landWhileComposing: true }, true).length,
      draftLeavesCaret: failing({ draftLeavesCaret: true }, true).length,
    }
    // Of 400 seeds, on the day this was written: a place moved twice broke 20 (it shows only when a
    // later draft or refined final uses the place), a landing under a composition 306, a draft
    // that leaves the caret at the end of the box 173.
    expect(seen.followTwice, JSON.stringify(seen)).toBeGreaterThan(10)
    expect(seen.landWhileComposing, JSON.stringify(seen)).toBeGreaterThan(100)
    expect(seen.draftLeavesCaret, JSON.stringify(seen)).toBeGreaterThan(50)
    // The run that only types at the caret it has holds no text of the page and no composition,
    // so it cannot see those two: why it was not enough.
    expect(failing({ followTwice: true }, false)).toEqual([])
    expect(failing({ landWhileComposing: true }, false)).toEqual([])
  })

  it('named: a space typed in the middle of the box, a draft, then a letter (the caret is behind the draft)', () => {
    const c = new Composer()
    c.type('Hi\nBye'); c.click(2)
    c.busy = true
    c.type(' ')
    c.arrival({ kind: 'draft', words: 'ok' })
    expect([c.text, c.from]).toEqual(['Hi ok\nBye', 5])
    c.type('x')
    expect(c.text).toBe('Hi okx\nBye')
  })

  it('named: the Schedule prompt during a live draft, then the next draft and the final words', () => {
    const c = new Composer()
    c.type('fix bug')
    c.busy = true
    c.arrival({ kind: 'draft', words: 'hello' })
    c.pageInsert(0, 'Set up a trigger or cron job: ')
    c.arrival({ kind: 'draft', words: 'hello world' })
    expect(c.text).toBe('Set up a trigger or cron job: fix bug hello world')
    c.arrival({ kind: 'final', words: 'hello world now' })
    expect(c.text).toBe('Set up a trigger or cron job: fix bug hello world now')
    expect(c.arrival({ kind: 'refine', words: 'hello, world, now', provisional: 'hello world now' })).toBe(true)
    expect(c.text).toBe('Set up a trigger or cron job: fix bug hello, world, now')
  })

  it('named: the final words and their refined words arrive while pinyin is being composed', () => {
    const c = new Composer()
    c.type('before ')
    c.busy = true
    c.composeStart()
    for (const letter of LETTERS) c.type(letter)
    c.arrival({ kind: 'draft', words: 'why' })
    expect(c.arrival({ kind: 'final', words: 'why so' })).toBe(true)
    expect(c.arrival({ kind: 'refine', words: 'why is it so', provisional: 'why so' })).toBe(true)
    expect(c.text, 'nothing is written under the composition').toBe(`before ${LETTERS}`)
    c.composeEnd(HELLO)
    expect([c.text, c.from], 'the characters are whole, the words behind them, the caret where the person is').toEqual([`before ${HELLO} why is it so`, 9])
    c.type(WORLD)
    expect(c.text).toBe(`before ${HELLO}${WORLD} why is it so`)
  })
})

describe('the source: no caret placed late, the dictation\'s state moved in one place, the box written in listed places', () => {
  const COMPOSER = 'web/src/components/chat/ChatInput.tsx'
  /** Handed dictated words, with how each places its caret. */
  const WRITERS: Record<string, string> = {
    [COMPOSER]: 'the composer: putDictation writes the text, the selection and the focus in one task',
    'web/src/components/common/BoxMic.tsx': 'a plain box: useBoxDictation, in the commit that shows the text',
    'web/src/components/common/EditorMic.tsx': 'the notes editor: useEditorDictation sets the selection in the transaction that writes the words',
    'web/src/components/quickbar/useQuickTake.ts': 'the quick bar: useBoxDictation',
    'web/src/components/sessions/SessionNotes.tsx': 'the session note: the words go to the end of the note and no caret is placed',
  }
  /** Hands the words on and writes them nowhere. */
  const PLUMBING = [
    'web/src/components/common/MicButton.tsx',
    'web/src/hooks/useBoxDictation.ts',
    'web/src/hooks/useEditorDictation.ts',
    'web/src/hooks/useSpeechToText.ts',
    'web/src/utils/stt-final-text.ts',
  ]

  it('every file handed dictated words is listed: a new one says how it places its caret', () => {
    expect(dictationFiles()).toEqual([...Object.keys(WRITERS), ...PLUMBING].sort())
  })

  it('the code that writes the words places no caret in a later frame, timer or promise (R1)', () => {
    const found = [
      ...laterCarets(COMPOSER, ['putDictation', 'landArrival', 'takeArrival', 'landHeld', 'writeDictation', 'refineDictation', 'followBox', 'compositionEnd']),
      ...laterCarets('web/src/hooks/useBoxDictation.ts'),
      ...laterCarets('web/src/hooks/useEditorDictation.ts'),
      ...laterCarets('web/src/utils/dictation-landing.ts'),
    ]
    expect(found, 'place the caret in the task of the write, or in the commit that shows the text (web/src/utils/dictation-landing.ts, R1)').toEqual([])
  })

  it('reads the shape it guards against, and what is beside it', () => {
    const at = (source: string) => laterCaretsIn('sample.ts', source).map((c) => `${c.inside}: ${c.method} in ${c.later}`)
    // The composer's old line, and the same through a timer, a microtask and a promise.
    expect(at('const writeDictation = () => { requestAnimationFrame(() => { el?.setSelectionRange(caret, caret); el?.focus(); }); }')).toEqual(['writeDictation: setSelectionRange in requestAnimationFrame'])
    expect(at('function refine() { window.setTimeout(function () { el.setSelectionRange(a, b) }, 0) }')).toEqual(['refine: setSelectionRange in setTimeout'])
    expect(at('const write = () => { queueMicrotask(() => { view.dispatch(tr.setSelection(sel)) }) }')).toEqual(['write: setSelection in queueMicrotask'])
    expect(at('const write = () => { saved.then(() => { editor.commands.setTextSelection(3) }) }')).toEqual(['write: setTextSelection in then'])
    // A caret inside a nested callback that itself runs at once is still later.
    expect(at('const write = () => { requestAnimationFrame(() => { boxes.forEach((el) => el.setSelectionRange(0, 0)) }) }')).toEqual(['write: setSelectionRange in requestAnimationFrame'])
    // At once: in the task of the write, or in a callback that runs before the call returns.
    expect(at('const write = () => { el.value = next; el.setSelectionRange(caret, caret); el.focus() }')).toEqual([])
    expect(at('const write = () => { boxes.forEach((el) => el.setSelectionRange(0, 0)) }')).toEqual([])
    // A focus alone places no caret.
    expect(at('const write = () => { requestAnimationFrame(() => { editor.view.focus() }) }')).toEqual([])
  })

  it('the composer\'s dictation state is assigned in the listed functions only: nothing else moves a place by hand', () => {
    // followBox is the one that moves the places with the text. The others set what a landing,
    // a composition or a reset makes of the state; none of them shifts a place by a length.
    expect(assignersOf(COMPOSER, sourceOf(COMPOSER), 'dictationRef')).toEqual([
      'ChatInputBody', // an effect of the component: the voice conversation's words are taken out again, its span ends
      'applyText', // the whole box replaced: boxReplaced
      'compositionStart',
      'followBox',
      'landArrival',
      'landHeld',
      'micSettled',
      'resetInput',
      'sendNow', // the box was sent: boxReplaced
      'takeArrival',
    ])
    const sample = 'const insertPrompt = () => { const span = dictationRef.current.span; dictationRef.current = { ...dictationRef.current, span: { ...span, start: span.start + 30 } }; el.setRangeText(next, 0, 0); }'
    expect(assignersOf('sample.ts', sample, 'dictationRef')).toEqual(['insertPrompt'])
    expect(assignersOf('sample.ts', 'const f = () => { dictationRef.current.typed = null }', 'dictationRef')).toEqual(['f'])
  })

  it('the composer\'s box is written by script in the listed functions only: each reaches followBox or is the dictation\'s own write', () => {
    expect(valueWritersOf(COMPOSER, sourceOf(COMPOSER))).toEqual([
      'applyText', // every text the page writes: calls followBox, or boxReplaced for another text
      'handleFileChange', // the file input's own value, not the box
      'insertSchedulePrompt', // setRangeText, then an input event: onChange calls followBox
      'insertShortcut', // the same
      'putDictation', // the dictation's own write
      'resetInput', // the box emptied: boxReplaced
    ])
    expect(valueWritersOf('sample.ts', 'const paste = () => { el.value = next }; const put = () => { ta.setRangeText(a, 0, 0) }')).toEqual(['paste', 'put'])
    // The two that write and then send an input event do send it, and the box's onChange follows it.
    for (const name of ['insertSchedulePrompt', 'insertShortcut']) {
      expect(bodyOf(COMPOSER, sourceOf(COMPOSER), name), name).toMatch(/dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/)
    }
    expect(sourceOf(COMPOSER)).toMatch(/onChange=\{\(e\) => \{ followBox\(dictationRef, shownTextRef, e\.target\.value, e\.target\.selectionStart \?\? null, [^;]*\); handleChange\(e\.target\.value\); \}\}/)
  })

  it('a dictation writes the text and the caret before the text is taken in, so "@" and "/" read the person\'s caret', () => {
    const body = bodyOf(COMPOSER, sourceOf(COMPOSER), 'putDictation')
    const order = ['el.value = write.text', 'el.setSelectionRange(', 'el.focus()', 'handleChange(write.text)'].map((part) => body.indexOf(part))
    expect(order.every((at) => at >= 0), body).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // And nothing else of the landing takes the text in: putDictation is the one place.
    for (const name of ['landArrival', 'takeArrival', 'landHeld']) expect(bodyOf(COMPOSER, sourceOf(COMPOSER), name), name).not.toMatch(/handleChange\(|applyText\(/)
  })

  it('the composer hears an input method start and end, and lands what waited in a task after the end', () => {
    const source = sourceOf(COMPOSER)
    expect(source).toMatch(/onCompositionStart=\{compositionStart\}/)
    expect(source).toMatch(/onCompositionEnd=\{compositionEnd\}/)
    expect(bodyOf(COMPOSER, source, 'compositionEnd')).toMatch(/setTimeout\(/)
    expect(bodyOf(COMPOSER, source, 'sendNow')).toMatch(/^\{\s*(\/\/[^\n]*\n\s*)*landHeld\(\);/)
  })
})
