/**
 * Where dictated words land, and whose the caret is (web/src/utils/dictation-landing.ts).
 *
 * 2026-12-18: a word typed while a take's words landed was split, in three ways (the header of
 * that file). The review of the fix found four more members of the class "a landing while the
 * person is in the box": a prompt the page put in moved a draft's place twice, a draft left the
 * caret at the end of the box, a landing closed the "@" popup of someone typing, and a landing
 * wrote into the text an input method was composing.
 *
 * The review of that found the holes of the new rule for an input method: two of the three ways
 * the box's words leave it went without the words that waited, a send wrote under a composition,
 * a compositionend that was never heard held the words for good, and a refined final was
 * answered as taken and then dropped.
 *
 * Here: a table for each rule, then whole sequences. The sequences run the SAME functions the
 * composer calls (followEdit, arrive, landWords, landRefined, wordsLeave, composingSaid,
 * compositionEnded, boxReplaced, takeSettled): the model below only adds what an engine does to
 * a box (a key goes in at the caret, a value written by script puts the caret at the end, a
 * value written under an open composition leaves its letters in).
 * A seeded run types words a key at a time while drafts, finals and refined finals land, with
 * clicks that move the caret, text the page puts in, compositions (some whose end is never
 * heard) and messages sent. Then the source is read: who places a caret late, who assigns the
 * dictation's state, who writes the box by script, which ways the box's words leave it.
 * The composer's own lines around these functions are run in tests/web/composer-dictation.test.ts.
 *
 * Non-ASCII test data is written as escapes: \u6211\u4eec\u4eca\u5929\u5f00\u4f1a is a Chinese
 * sentence of three two-character words ("we", "today", "meet"), \u4f60\u597d is "hello".
 */
import { describe, expect, it, vi } from 'vitest'
import {
  REACH, arrive, boxReplaced, canRefine, caretIsTheirs, composingSaid, compositionEnded, compositionStarted, editBetween, followEdit,
  landDictation, landRefined, landWords, noDictation, noteTyped, shiftCaret, spanAfterEdit, takeSettled, waitsForComposition, wordCuts, wordEnd,
  wordSegmenter, wordStart, wordsLeave,
  type Arrival, type BoxFocus, type BoxWrite, type ComposerDictation, type Leaving, type TypedInTake, type WordSegmenter,
} from '../../web/src/utils/dictation-landing'
import { assignersOf, bodyOf, callersOf, dictationFiles, laterCarets, laterCaretsIn, sourceOf, valueWritersOf } from './dictation-caret-scan'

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

  it('a word is looked for near the place only: a key in a long paragraph with no spaces costs no pass over all of it', () => {
    // 10,000 characters of Chinese with no white space (the three words, again and again).
    const paragraph = WE_TODAY_MEET.repeat(1667).slice(0, 10_000)
    const handed: number[] = []
    const real = wordSegmenter()!
    const counting: WordSegmenter = { segment: (text) => { handed.push(text.length); return real.segment(text) } }
    // 5000 is where the second of the three words starts; the places are those of the whole text.
    expect([wordStart(paragraph, 5001, counting), wordEnd(paragraph, 5001, counting)]).toEqual([5000, 5002])
    expect([wordStart(paragraph, 5002, counting), wordEnd(paragraph, 5002, counting)]).toEqual([5000, 5002])
    expect([wordStart(paragraph, 10_000, counting), wordEnd(paragraph, 10_000, counting)]).toEqual([9998, 10_000])
    expect(handed.length).toBeGreaterThan(0)
    expect(Math.max(...handed), 'the longest text handed to the segmenter').toBeLessThanOrEqual(2 * REACH)
    // And what the composer does with every key during a take (followEdit) hands the engine's
    // own segmenter no more than that either.
    const segmenter = (Intl as unknown as { Segmenter: { prototype: { segment: (text: string) => unknown } } }).Segmenter.prototype
    const seen = vi.spyOn(segmenter, 'segment')
    const d = followEdit(noDictation(), paragraph, `${paragraph.slice(0, 5001)}x${paragraph.slice(5001)}`, 5002, true)
    const lengths = seen.mock.calls.map(([text]) => text.length)
    seen.mockRestore()
    expect(d.typed).toEqual({ from: 5000 })
    expect(lengths.length).toBeGreaterThan(0)
    expect(Math.max(...lengths), 'the longest text a key handed to the segmenter').toBeLessThanOrEqual(2 * REACH)
  })

  it('a run with no white space longer than the reach: its word starts and ends that far from the place', () => {
    const run = 'a'.repeat(1000)
    expect([wordStart(run, 500), wordEnd(run, 500)]).toEqual([500 - REACH, 500 + REACH])
    // A word people type is never that long: within the reach nothing changes.
    const text = `${'a'.repeat(REACH - 1)} go on`
    expect([wordStart(text, REACH - 1), wordEnd(text, 4)]).toEqual([0, REACH - 1])
    // The reach never ends between the two halves of one character.
    const grins = GRIN.repeat(400)
    const inside = (at: number) => /[\udc00-\udfff]/.test(grins[at] ?? '') && /[\ud800-\udbff]/.test(grins[at - 1] ?? '')
    for (const pos of [400, 401]) expect([inside(wordStart(grins, pos, null)), inside(wordEnd(grins, pos, null))], `at ${pos}`).toEqual([false, false])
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

  it('a box replaced by another text keeps no place, no typed record, no composition and no leaving, and still holds the words that wait', () => {
    const held: Arrival[] = [{ kind: 'final', words: 'why so' }]
    const d = boxReplaced({ span: { start: 1, length: 2 }, last: { start: 0, text: 'x' }, typed: { from: 0 }, composing: true, held, leaving: 'send' })
    expect(d).toEqual({ span: null, last: null, typed: null, composing: false, held, leaving: null })
    // Kept on purpose, and not for good: they still wait, so the composer lands them in its next task.
    expect(waitsForComposition(d)).toBe(true)
    expect(waitsForComposition(boxReplaced({ ...noDictation(), composing: true }))).toBe(false)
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

  it('composing: a refined final that arrives while another take\'s final words wait is not taken (they will be the box\'s last words)', () => {
    // 2026-12-18 review: take A's words are in the box, take B's wait. A's refined words were
    // held and answered as taken; B's landed first, and A's could not replace their own then.
    const d = compositionStarted({ ...noDictation(), last: { start: 0, text: 'take a' }, held: [{ kind: 'final', words: 'take b' }] })
    const refined = arrive(d, { kind: 'refine', words: 'take a, refined', provisional: 'take a' }, 'take a nihao')
    expect([refined.now, refined.taken, refined.d.held]).toEqual([false, false, [{ kind: 'final', words: 'take b' }]])
    // With no final words waiting it is held, as before.
    expect(arrive({ ...d, held: [] }, { kind: 'refine', words: 'take a, refined', provisional: 'take a' }, 'take a nihao')).toMatchObject({ taken: true })
  })

  it('composing: words refined a second time while the first refined ones still wait take their place', () => {
    const waiting: Arrival = { kind: 'refine', words: 'why is it so', provisional: 'why so' }
    const d = compositionStarted({ ...noDictation(), last: { start: 0, text: 'why so' }, held: [waiting] })
    const again = arrive(d, { kind: 'refine', words: 'why is it so?', provisional: 'why is it so' }, 'why so nihao')
    expect([again.taken, again.d.held]).toEqual([true, [{ kind: 'refine', words: 'why is it so?', provisional: 'why so' }]])
  })

  it('the box\'s words leave it: at once with the words that waited, or after the composition', () => {
    const held: Arrival[] = [{ kind: 'final', words: 'why so' }]
    // No input method composing: the words that wait are due first, and they go.
    expect(wordsLeave({ ...noDictation(), held }, 'interrupt')).toEqual({ d: noDictation(), now: true, due: held })
    expect(wordsLeave(noDictation(), 'save')).toEqual({ d: noDictation(), now: true, due: [] })
    // Composing with nothing waiting: they go as they are, as before this rule.
    expect(wordsLeave(compositionStarted(noDictation()), 'send')).toMatchObject({ now: true, due: [] })
    // Composing while words wait: nothing is due, nothing goes, and the leaving waits.
    const composing = compositionStarted({ ...noDictation(), held })
    const waits = wordsLeave(composing, 'send')
    expect(waits).toEqual({ d: { ...composing, leaving: 'send' }, now: false, due: [] })
    // The end of the composition hands it back with the words.
    expect(compositionEnded(waits.d)).toEqual({ d: noDictation(), due: held, leaving: 'send' })
    expect(compositionEnded(composing).leaving).toBeNull()
  })

  it('a leaving that waits never waits for good: every way it ends takes the waiting words along or leaves them in the box', () => {
    const held: Arrival[] = [{ kind: 'final', words: 'why so' }]
    const waits = wordsLeave(compositionStarted({ ...noDictation(), held }), 'send').d
    expect(waits.leaving).toBe('send')
    const rows: Array<[string, { due: Arrival[]; goes: boolean; left: Arrival[] }]> = [
      // The composition is over, however the composer came to know: the words land, the leaving goes.
      ['the composition ended', (() => { const e = compositionEnded(waits); return { due: e.due, goes: e.leaving === 'send', left: e.d.held } })()],
      ['a key or an input event said "not composing"', (() => { const e = compositionEnded(composingSaid(waits, false).d); return { due: e.due, goes: composingSaid(waits, false).over && e.leaving === 'send', left: e.d.held } })()],
      // Asked a second time while it waits: it goes at once, whichever way out is pressed, with the words.
      ['the same way out pressed again', (() => { const l = wordsLeave(waits, 'send'); return { due: l.due, goes: l.now, left: l.d.held } })()],
      ['another way out pressed', (() => { const l = wordsLeave(waits, 'interrupt'); return { due: l.due, goes: l.now, left: l.d.held } })()],
    ]
    for (const [name, end] of rows) expect(end, name).toEqual({ due: held, goes: true, left: [] })
    // The box losing the focus: the composer asks waitsForComposition and ends the composition.
    expect(waitsForComposition({ ...waits, composing: false })).toBe(true)
    // The whole box replaced: the leaving is dropped with the words it was to take; the waiting words stay and land.
    const replaced = boxReplaced(waits)
    expect([replaced.leaving, replaced.held, waitsForComposition(replaced)]).toEqual([null, held, true])
    // After any of them nothing waits any more, and the next way out goes at once.
    expect(wordsLeave(compositionEnded(waits).d, 'send')).toMatchObject({ now: true, due: [] })
    expect(wordsLeave(wordsLeave(waits, 'send').d, 'send')).toMatchObject({ now: true, due: [] })
  })

  it('a key or an input event says whether an input method composes: an end or a start that was never heard is made up for', () => {
    const held: Arrival[] = [{ kind: 'final', words: 'why so' }]
    const composing = compositionStarted({ ...noDictation(), held })
    // It says nothing (an event the page made itself): nothing changes.
    expect(composingSaid(composing, undefined)).toEqual({ d: composing, over: false })
    // It says composing: nothing is over.
    expect(composingSaid(composing, true)).toEqual({ d: composing, over: false })
    // It says not composing while the composer still waits: the composition is over.
    expect(composingSaid(composing, false)).toEqual({ d: composing, over: true })
    expect(composingSaid({ ...noDictation(), held }, false).over).toBe(true)
    expect(composingSaid({ ...noDictation(), leaving: 'send' }, false).over).toBe(true)
    // Nothing waits: an ordinary key is no end of anything.
    expect(composingSaid(noDictation(), false)).toEqual({ d: noDictation(), over: false })
    // It says composing and the composer had not heard a start: it is composing now.
    expect(composingSaid(noDictation(), true)).toEqual({ d: { ...noDictation(), composing: true }, over: false })
  })

  it('the take is over for the mic: its typed record ends, unless its words still wait for a composition', () => {
    expect(takeSettled({ ...noDictation(), typed: { from: 3 } }).typed).toBeNull()
    const waiting: ComposerDictation = { ...noDictation(), typed: { from: 3 }, composing: true, held: [{ kind: 'final', words: 'why so' }] }
    expect(takeSettled(waiting)).toBe(waiting)
    // Once they have landed (the final words end the record themselves; a refined final does not).
    expect(takeSettled({ ...waiting, held: [] }).typed).toBeNull()
  })

  it('a draft writes a caret only into a box the person is in; the final words always do, and take the focus', () => {
    expect(landWords(noDictation(), box('Hi\nBye', 2, false), 'ok', true).write).toEqual({ text: 'Hi ok\nBye', caret: null, focus: false })
    expect(landWords(noDictation(), box('Hi\nBye', 2, true), 'ok', true).write).toEqual({ text: 'Hi ok\nBye', caret: { from: 5, to: 5 }, focus: false })
    expect(landWords(noDictation(), box('Hi\nBye', 2, false), 'ok', false).write).toEqual({ text: 'Hi ok\nBye', caret: { from: 5, to: 5 }, focus: true })
  })

  it('the final words end the typed record and leave their place for a refined final', () => {
    const landed = landWords({ ...noDictation(), typed: { from: 6 } }, box('hello w12', 9), 'why so', false)
    expect(landed.d).toMatchObject({ span: null, last: { start: 10, text: 'why so', caret: 9 }, typed: null })
  })

  it('two takes spoken while one word is typed stand in the order they were spoken: the caret the first left in the word is no place for the second (R3)', () => {
    // 2026-12-18 review: "hello w12" typed during take 1, whose words went in behind the word
    // and left the caret in it. Take 2 landed at that caret: "hello w12 T2 T1".
    const first = landWords({ ...noDictation(), typed: { from: 6 } }, box('hello w12', 9), 'T1', false)
    expect([first.write.text, first.write.caret, first.d.last]).toEqual(['hello w12 T1', { from: 9, to: 9 }, { start: 10, text: 'T1', caret: 9 }])
    // Take 2, nothing typed during it: behind take 1's words, and the caret rides to the end
    // of the words, as for anyone who did not type during a take.
    const second = landWords(first.d, box('hello w12 T1', 9), 'T2', false)
    expect([second.write.text, second.write.caret, second.d.last]).toEqual(['hello w12 T1 T2', { from: 15, to: 15 }, { start: 13, text: 'T2' }])
    // Take 2 with "34" typed in the word: the typing carries the caret (a letter put in at
    // the remembered caret takes it behind the letter), the words go behind take 1's, and the
    // caret stays in the word.
    expect(shiftCaret(9, 9, 0, 1)).toBe(10)
    let d = followEdit(first.d, 'hello w12 T1', 'hello w123 T1', 10, true)
    d = followEdit(d, 'hello w123 T1', 'hello w1234 T1', 11, true)
    expect(d.last).toEqual({ start: 12, text: 'T1', caret: 11 })
    const typing = landWords(d, box('hello w1234 T1', 11), 'T2', false)
    expect([typing.write.text, typing.write.caret, typing.d.last]).toEqual(['hello w1234 T1 T2', { from: 11, to: 11 }, { start: 15, text: 'T2', caret: 11 }])
    // A third take goes behind the second.
    expect(landWords(typing.d, box('hello w1234 T1 T2', 11), 'T3', false).write.text).toBe('hello w1234 T1 T2 T3')
    // A live draft goes there too, and leaves the caret in the word.
    const draft = landWords(first.d, box('hello w12 T1', 9), 'dra', true)
    expect([draft.write.text, draft.write.caret, draft.d.span]).toEqual(['hello w12 T1 dra', { from: 9, to: 9 }, { start: 13, length: 3 }])
    // A space typed behind the word: the caret is still the one the landing left, and the words go behind take 1's.
    const spaced = followEdit(first.d, 'hello w12 T1', 'hello w12  T1', 10, false)
    expect(landWords(spaced, box('hello w12  T1', 10), 'T2', false).write.text).toBe('hello w12  T1 T2')
  })

  it('a caret the person put somewhere else is theirs to dictate at, and words that were changed are nothing to go behind', () => {
    const first = landWords({ ...noDictation(), typed: { from: 6 } }, box('hello w12', 9), 'T1', false)
    // Clicked to the start of the box, or right in front of take 1's words: the words go in there.
    expect(landWords(first.d, box('hello w12 T1', 0), 'T2', false).write.text).toBe('T2 hello w12 T1')
    expect(landWords(first.d, box('hello w12 T1', 10), 'T2', false).write.text).toBe('hello w12 T2 T1')
    // A selection is no caret a landing left.
    expect(landWords(first.d, { text: 'hello w12 T1', from: 9, to: 12, focused: true }, 'T2', false).write.text).toBe('hello w12 T2 T1')
    // Take 1's words were changed since (an edit inside them is not followed): at the caret.
    expect(landWords(first.d, box('hello w12 TX', 9), 'T2', false).write.text).toBe('hello w12 T2 TX')
    // The same as the person does it: a letter typed into take 1's words, then the caret back
    // at the place the landing left it.
    const changed = followEdit(first.d, 'hello w12 T1', 'hello w12 TX1', 12, false)
    expect(changed.last).toEqual({ start: 10, text: 'T1', caret: 9 })
    expect(landWords(changed, box('hello w12 TX1', 9), 'T2', false).write.text).toBe('hello w12 T2 TX1')
    // A take nobody typed during leaves the caret behind its words and remembers none: a
    // caret put in front of them later is the person's.
    const plain = landWords(noDictation(), box('hello w12', 9), 'T1', false)
    expect(plain.d.last).toEqual({ start: 10, text: 'T1' })
    expect(landWords(plain.d, box('hello w12 T1', 9), 'T2', false).write.text).toBe('hello w12 T2 T1')
  })

  it('typed in front of a take\'s live draft: the caret its final words leave there sends the next take behind them', () => {
    // "hello " and a draft; the person clicks behind "hello" and types "x".
    let d: ComposerDictation = { ...noDictation(), span: { start: 6, length: 3 } }
    d = followEdit(d, 'hello dra', 'hellox dra', 6, true)
    const first = landWords(d, box('hellox dra', 6), 'T1', false)
    expect([first.write.text, first.write.caret, first.d.last]).toEqual(['hellox T1', { from: 6, to: 6 }, { start: 7, text: 'T1', caret: 6 }])
    expect(landWords(first.d, box('hellox T1', 6), 'T2', false).write.text).toBe('hellox T1 T2')
  })

  it('refined words, longer or shorter, keep the caret their take left: the next take goes behind the refined words', () => {
    const first = landWords({ ...noDictation(), typed: { from: 6 } }, box('hello w12', 9), 'take one', false)
    for (const [words, text] of [['take one, refined', 'hello w12 take one, refined'], ['one', 'hello w12 one']] as const) {
      const refined = landRefined(first.d, box('hello w12 take one', 9), words, 'take one')!
      expect([refined.write?.text, refined.write?.caret, refined.d.last], words).toEqual([text, { from: 9, to: 9 }, { start: 10, text: words, caret: 9 }])
      expect(landWords(refined.d, box(text, 9), 'T2', false).write.text, words).toBe(`${text} T2`)
    }
    // The second of three takes is refined: the third goes behind the refined words.
    const d = followEdit(first.d, 'hello w12 take one', 'hello w123 take one', 10, true)
    const second = landWords(d, box('hello w123 take one', 10), 'take two', false)
    expect(second.d.last).toEqual({ start: 20, text: 'take two', caret: 10 })
    for (const words of ['take two, refined', 'two']) {
      const refined = landRefined(second.d, box('hello w123 take one take two', 10), words, 'take two')!
      expect(refined.d.last, words).toEqual({ start: 20, text: words, caret: 10 })
      expect(landWords(refined.d, box(`hello w123 take one ${words}`, 10), 'T3', false).write.text, words).toBe(`hello w123 take one ${words} T3`)
    }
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
interface Fault {
  followTwice?: boolean
  landWhileComposing?: boolean
  draftLeavesCaret?: boolean
  /** Nobody is ever counted as typing during a take: R2 and R3 never apply. */
  typedNeverCounts?: boolean
  /** A way out that asks nothing: the box's text goes as it is (Interrupt & send and Save for later before 2026-12-18). */
  leaveAsItIs?: boolean
  /** A way out that lands what waits whatever the input method does (Send before 2026-12-18). */
  leaveLandsUnderComposition?: boolean
  /** Only a compositionend that is heard ends a composition. */
  onlyAHeardEndEnds?: boolean
  /** Every take's words go in at the caret, wherever the last landing left it (before 2026-12-18's last review). */
  takesAtTheCaret?: boolean
}

/**
 * The composer, as far as dictation goes: the real functions, and an engine's box.
 * The few lines between them are the composer's own (landArrival, takeArrival, landHeld,
 * wordsLeaveBox, inputSaid, putDictation in ChatInput.tsx); tests/web/composer-dictation.test.ts
 * and the browser scenarios run those. What the composer does "in a task of its own" the model
 * does at once: its events come one at a time.
 */
class Composer {
  text = ''
  from = 0
  to = 0
  focused = true
  /** A take is recording or its words are on their way (the mic is busy). */
  busy = false
  d = noDictation()
  /** The messages that left the box, in the order they went. */
  sent: string[] = []
  /** The text after the box's last change (the composer's shownTextRef). */
  private shown = ''
  /** The letters an input method is composing, and where: [start, end). */
  private composing: { start: number; end: number } | null = null
  /** How often the caret was put somewhere: a click of the person, a text the page put in. */
  puts = 0
  /** Every draft and final words that went into the box, with `puts` as it was then. */
  landings: Array<{ words: string; puts: number }> = []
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
    const from = this.fault.takesAtTheCaret && this.d.last ? { ...this.d, last: { start: this.d.last.start, text: this.d.last.text } } : this.d
    const landed = landWords(from, this.box(), arrival.words, arrival.kind === 'draft')
    this.d = landed.d
    this.put(arrival.kind === 'draft' && this.fault.draftLeavesCaret ? { ...landed.write, caret: null } : landed.write)
    this.landings.push({ words: arrival.words, puts: this.puts })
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
  settled(): void { this.busy = false; this.d = takeSettled(this.d) }

  /** The composition is over (landHeld): what waited lands, and a leaving that waited goes. */
  private over(): void {
    const ended = compositionEnded(this.d)
    this.d = ended.d
    for (const arrival of ended.due) this.land(arrival)
    if (ended.due.length > 0 && !this.busy) this.d = takeSettled(this.d)
    if (ended.leaving) this.leave(ended.leaving)
  }

  /** What a key or an input event says of the input method (inputSaid). */
  private said(composing: boolean | undefined): void {
    if (this.fault.onlyAHeardEndEnds) return
    const said = composingSaid(this.d, composing)
    this.d = said.d
    if (said.over) this.over()
  }

  private follow(caret: number | null, composing?: boolean): void {
    this.d = followEdit(this.d, this.shown, this.text, caret, this.busy)
    if (this.fault.typedNeverCounts) this.d = { ...this.d, typed: null }
    this.shown = this.text
    this.said(composing)
  }

  /** The person's key: `letters` go in at the caret, over the selection. `composing`: what its events say of the input method. */
  type(letters: string, composing = !!this.composing): void {
    this.text = this.text.slice(0, this.from) + letters + this.text.slice(this.to)
    this.from = this.to = this.from + letters.length
    if (this.composing) this.composing.end = this.from
    this.follow(this.from, composing)
  }

  /** A click in the box. */
  click(pos: number): void { this.from = this.to = pos; this.puts++ }

  /** The box loses the focus (boxLeft). */
  blur(): void {
    this.focused = false
    if (!this.fault.onlyAHeardEndEnds && waitsForComposition(this.d)) this.over()
  }

  /** The page puts text in for the person (setRangeText, then an input event of its own, which says nothing of an input method), the caret behind it. */
  pageInsert(at: number, text: string): void {
    const before = this.text
    this.text = this.text.slice(0, at) + text + this.text.slice(at)
    this.from = this.to = at + text.length
    this.puts++
    this.follow(null)
    if (this.fault.followTwice) this.d = followEdit(this.d, before, this.text, null, this.busy)
  }

  /** An input method starts composing at the caret. */
  composeStart(): void {
    this.composing = { start: this.from, end: this.from }
    this.d = compositionStarted(this.d)
  }

  /**
   * It commits `characters` for its letters. `heard`: the composer hears the compositionend.
   * `endFirst`: the engine sends the end before its last input event, which then says "not
   * composing" (WebKit, Firefox); else that event says "composing" and the end follows (Chromium).
   */
  composeEnd(characters: string, heard = true, endFirst = false): void {
    const run = this.composing
    this.composing = null
    if (run) { this.from = run.start; this.to = run.end }
    // A composition a script write cut: the characters go in where the caret is now.
    this.type(characters, !endFirst)
    if (heard) this.over()
  }

  /**
   * A way out goes by itself (sendNow, interruptNow, saveNow, from a send that waited for the
   * mic or for its uploads): at any moment, also while an input method composes. Whether the
   * words went.
   */
  leave(how: Leaving): boolean {
    if (this.fault.leaveLandsUnderComposition) {
      const ended = compositionEnded(this.d)
      this.d = ended.d
      for (const arrival of ended.due) this.land(arrival)
    } else if (!this.fault.leaveAsItIs) {
      const left = wordsLeave(this.d, how)
      this.d = left.d
      for (const arrival of left.due) this.land(arrival)
      if (!left.now) return false
    }
    this.sent.push(this.text)
    // resetInput: the box is emptied (replaceBox), and words that still wait land in the next task.
    this.text = ''
    this.from = this.to = 0
    this.composing = null
    this.shown = ''
    this.d = boxReplaced(this.d)
    if (waitsForComposition(this.d)) this.over()
    return true
  }

  /**
   * The person presses a way out: Enter, or a click on its button. No input method is composing
   * then (it takes Enter for itself, and a click elsewhere ends it), and the key, or the box
   * losing the focus, says so.
   */
  press(how: Leaving): boolean {
    this.said(false)
    return this.leave(how)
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

  /**
   * `text`: every message that went and then the box, a line each. `strays`: takes that arrived
   * before a message went and are not in it. `firstPuts`: for each take whose words went into
   * the box, how often the caret had been put somewhere by then (Composer.puts).
   */
  interface Told { text: string; trace: string[]; words: string[]; takes: number; prompts: string[]; compositions: number; strays: string[]; firstPuts: Map<number, number> }
  const WAYS_OUT: Leaving[] = ['send', 'interrupt', 'save']

  /**
   * One sequence: words typed a key at a time; takes whose drafts, final words and refined
   * words land between any two keys; between two words, a click to another place, a text the
   * page puts in, or a composition (whose letters are typed a key at a time too, and whose end
   * the composer sometimes never hears); and the box's words leaving it: pressed by the person
   * between two words, or going by itself in the middle of a composition.
   * `midBox`: clicks, page texts, compositions and messages are in. Without it the person only
   * types at the caret they have, as the first version of this run did.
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
    /** The takes whose final words arrived since the last message went: they belong to the next one. */
    let arrived: number[] = []
    let went = 0
    const strays: string[] = []
    const noteSent = (): void => {
      for (; went < c.sent.length; went++) {
        const message = c.sent[went]!
        for (const n of arrived) if (!message.includes(`d${id(n)}a`) && !message.includes(`r${id(n)}a`)) strays.push(`take ${n} arrived before message ${went + 1} went, and is not in it`)
        arrived = []
      }
    }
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
        arrived.push(take)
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
      noteSent()
      if (dictationStep()) continue
      // The box's words leave it. A send waits for the mic, so never during a take; the person
      // presses it between two words, and one that waited for the mic goes by itself during a
      // composition, when the take's words wait there.
      // Once in a composition: asked again while it waits, a leaving goes at once (the person's second press).
      const waitedForTheMic = !!composingLeft && c.d.held.length > 0 && c.d.leaving === null
      if (midBox && !c.busy && !pending && c.text.trim() && (waitedForTheMic ? pick(3) === 0 : !composingLeft && pick(14) === 0)) {
        const how = WAYS_OUT[pick(3)]!
        if (waitedForTheMic) c.leave(how); else c.press(how)
        trace.push(waitedForTheMic ? `${how} by itself` : how)
        continue
      }
      if (composingLeft) {
        c.type(composingLeft[0]!)
        composingLeft = composingLeft.slice(1)
        if (!composingLeft) {
          // One end in six is never heard; the engines send the end before or behind the last input event.
          const heard = pick(6) !== 0
          c.composeEnd(HELLO, heard, pick(2) === 0)
          c.type(' ')
          trace.push(heard ? 'composed' : 'composed, its end not heard')
        }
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
    noteSent()
    if (drafts >= 0) { c.arrival({ kind: 'final', words: finalOf(take) }); arrived.push(take); c.settled() }
    // The person leaves the box: nothing waits for a composition after that.
    c.blur()
    noteSent()
    const firstPuts = new Map<number, number>()
    for (const landing of c.landings) {
      const n = Number(landing.words.slice(1, 3))
      if (!firstPuts.has(n)) firstPuts.set(n, landing.puts)
    }
    return { text: [...c.sent, c.text].join('\n'), trace, words, takes: take, prompts, compositions, strays, firstPuts }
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
    // The takes of one message stand in the order they were spoken, unless the caret was put
    // somewhere between the two (a click, a text of the page): then the later one went there.
    const lines = told.text.split('\n')
    const place = (n: number): [number, number] | null => {
      for (let line = 0; line < lines.length; line++) {
        const at = Math.max(lines[line]!.indexOf(`d${id(n)}a`), lines[line]!.indexOf(`r${id(n)}a`))
        if (at >= 0) return [line, at]
      }
      return null
    }
    for (let n = 1; n < told.takes; n++) {
      const [one, next] = [place(n), place(n + 1)]
      if (!one || !next || one[0] !== next[0] || told.firstPuts.get(n) !== told.firstPuts.get(n + 1)) continue
      if (next[1] < one[1]) bad.push(`the words of take ${n + 1} stand in front of those of take ${n}, and the caret was put nowhere between the two`)
    }
    return [...bad, ...told.strays]
  }
  const SEEDS = Array.from({ length: 400 }, (_, i) => 5000 + i)
  const failing = (fault: Fault, midBox: boolean) => SEEDS.filter((seed) => wrong(run(seed, fault, midBox)).length > 0)

  it('400 seeds, typing where the caret is: every typed word and every take is in the box once, and the takes stand in the order they were spoken', () => {
    for (const seed of SEEDS) {
      const told = run(seed, {}, false)
      expect(wrong(told), `seed ${seed}: ${told.trace.join(' | ')}\n${JSON.stringify(told.text)}`).toEqual([])
    }
  })

  it('400 seeds with clicks, texts the page puts in, compositions and messages sent: the same (a take goes in front of the one before it only where the caret was put there), no letter of a composition is left, and a take\'s words go with the message they arrived for', () => {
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

  it('the run can see each fault it is there for', () => {
    const seen = {
      followTwice: failing({ followTwice: true }, true).length,
      landWhileComposing: failing({ landWhileComposing: true }, true).length,
      draftLeavesCaret: failing({ draftLeavesCaret: true }, true).length,
      typedNeverCounts: failing({ typedNeverCounts: true }, true).length,
      typedNeverCountsAtTheCaret: failing({ typedNeverCounts: true }, false).length,
      leaveAsItIs: failing({ leaveAsItIs: true }, true).length,
      leaveLandsUnderComposition: failing({ leaveLandsUnderComposition: true }, true).length,
      onlyAHeardEndEnds: failing({ onlyAHeardEndEnds: true }, true).length,
      takesAtTheCaret: failing({ takesAtTheCaret: true }, true).length,
      takesAtTheCaretOnly: failing({ takesAtTheCaret: true }, false).length,
    }
    // Of 400 seeds, on the day this was written: a place moved twice broke 29 (it shows only when
    // a later draft or refined final uses the place), a landing under a composition 304, a draft
    // that leaves the caret at the end of the box 166.
    expect(seen.followTwice, JSON.stringify(seen)).toBeGreaterThan(10)
    expect(seen.landWhileComposing, JSON.stringify(seen)).toBeGreaterThan(100)
    expect(seen.draftLeavesCaret, JSON.stringify(seen)).toBeGreaterThan(50)
    // Nobody counted as typing during a take (R2 and R3 gone): a word half typed is split by the
    // words that land in it. It broke 355, and 374 of the run that only types at the caret.
    expect(seen.typedNeverCounts, JSON.stringify(seen)).toBeGreaterThan(200)
    expect(seen.typedNeverCountsAtTheCaret, JSON.stringify(seen)).toBeGreaterThan(200)
    // A way out that asks nothing broke 234, one that lands under a composition 195; an end that
    // is never heard shows only where one is lost, one in six: 32.
    expect(seen.leaveAsItIs, JSON.stringify(seen)).toBeGreaterThan(100)
    expect(seen.leaveLandsUnderComposition, JSON.stringify(seen)).toBeGreaterThan(100)
    expect(seen.onlyAHeardEndEnds, JSON.stringify(seen)).toBeGreaterThan(15)
    // Every take at the caret, wherever the last landing left it: a take spoken while a word
    // is typed stands in front of the one before it. It broke 317, and 266 of the run that
    // only types at the caret.
    expect(seen.takesAtTheCaret, JSON.stringify(seen)).toBeGreaterThan(150)
    expect(seen.takesAtTheCaretOnly, JSON.stringify(seen)).toBeGreaterThan(150)
    // The run that only types at the caret it has holds no text of the page, no composition and
    // no message, so it cannot see those: why it was not enough.
    expect(failing({ followTwice: true }, false)).toEqual([])
    expect(failing({ landWhileComposing: true }, false)).toEqual([])
    expect(failing({ leaveAsItIs: true }, false)).toEqual([])
    expect(failing({ onlyAHeardEndEnds: true }, false)).toEqual([])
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

  for (const how of ['send', 'interrupt', 'save'] as const) {
    it(`named: "${how}" goes by itself while a take's words wait for pinyin: it goes at the end of the composition, with the characters and the words`, () => {
      // 2026-12-18 review: Interrupt & send and Save for later went at once, with the letters and
      // without the words, which then landed in the emptied box; Send wrote under the composition.
      const c = new Composer()
      c.type('before ')
      c.busy = true
      c.composeStart()
      for (const letter of LETTERS.slice(0, 2)) c.type(letter)
      c.arrival({ kind: 'final', words: 'why so' })
      c.settled()
      expect(c.leave(how), 'not while the input method composes').toBe(false)
      expect([c.sent, c.text], 'nothing went, nothing was written under the composition').toEqual([[], 'before ni'])
      c.composeEnd(HELLO)
      expect(c.sent, 'the message, once').toEqual([`before ${HELLO} why so`])
      expect(c.text, 'and nothing of it lands in the emptied box').toBe('')
      expect(c.d).toEqual(noDictation())
    })
  }

  it('named: a way out pressed again while it waits for a composition that does not end: it goes at once, with the words', () => {
    const c = new Composer()
    c.type('before ')
    c.busy = true
    c.composeStart()
    c.type('n'); c.type('i')
    c.arrival({ kind: 'final', words: 'why so' })
    c.settled()
    expect(c.leave('send')).toBe(false)
    expect(c.leave('send'), 'the second time it does not wait').toBe(true)
    expect([c.sent, c.text], 'the letters go as the person saw them, the words with them, and none is left').toEqual([['before ni why so'], ''])
    expect(c.d).toEqual(noDictation())
  })

  it('named: a way out during a composition with no words waiting goes at once, as it always did', () => {
    const c = new Composer()
    c.type('before ')
    c.composeStart()
    c.type('n')
    expect(c.leave('send')).toBe(true)
    expect([c.sent, c.text]).toEqual([['before n'], ''])
  })

  it('named: the words wait though no input method composes any more, and a way out is pressed: they go with the message', () => {
    const c = new Composer()
    c.type('before ')
    c.busy = true
    c.composeStart()
    c.type('n')
    c.arrival({ kind: 'final', words: 'why so' })
    c.settled()
    // The end is never heard (Chromium's order: the last input event still says "composing").
    c.composeEnd(HELLO, false)
    expect([c.text, c.d.composing, c.d.held.length], 'the composer still waits').toEqual([`before ${HELLO}`, true, 1])
    expect(c.press('interrupt')).toBe(true)
    expect([c.sent, c.text]).toEqual([[`before ${HELLO} why so`], ''])
  })

  it('named: a compositionend that is never heard: the next key lands the words that waited, and so does leaving the box', () => {
    const lost = (): Composer => {
      const c = new Composer()
      c.type('before ')
      c.busy = true
      c.composeStart()
      c.type('n')
      c.arrival({ kind: 'final', words: 'why so' })
      c.settled()
      c.composeEnd(HELLO, false)
      return c
    }
    const typed = lost()
    typed.type('x')
    expect([typed.text, typed.from, typed.d.composing]).toEqual([`before ${HELLO}x why so`, 10, false])
    // And the take after it has its live drafts again.
    typed.busy = true
    expect(typed.arrival({ kind: 'draft', words: 'next' })).toBe(true)
    const left = lost()
    left.blur()
    expect([left.text, left.d.composing]).toEqual([`before ${HELLO} why so`, false])
    // WebKit's order: the last input event comes behind the end and says "not composing" itself.
    const c = new Composer()
    c.type('before ')
    c.busy = true
    c.composeStart()
    c.type('n')
    c.arrival({ kind: 'final', words: 'why so' })
    c.composeEnd(HELLO, false, true)
    expect(c.text).toBe(`before ${HELLO} why so`)
  })

  it('named: an input method that goes on composing in a box that was replaced under it is composing again at its next letter', () => {
    const c = new Composer()
    c.composeStart()
    c.type('n')
    c.d = boxReplaced(c.d)
    expect(c.d.composing).toBe(false)
    c.type('i', true)
    expect(c.d.composing).toBe(true)
    expect(c.arrival({ kind: 'draft', words: 'why' }), 'a draft is dropped again').toBe(false)
  })

  it('named: take A\'s refined words arrive while take B\'s words wait: not taken, so the caller puts them in, and nothing is dropped unseen', () => {
    const c = new Composer()
    c.busy = true
    c.arrival({ kind: 'final', words: 'take a' })
    c.type(' ')
    c.composeStart()
    c.type('n')
    c.arrival({ kind: 'final', words: 'take b' })
    expect(c.arrival({ kind: 'refine', words: 'all of take a', provisional: 'take a' }), 'the caller is told it did not land').toBe(false)
    // What a Retry does with that answer (useSpeechToText.ts): the complete words go in as words of their own.
    expect(c.arrival({ kind: 'final', words: 'all of take a' })).toBe(true)
    c.settled()
    c.composeEnd(HELLO)
    // Both are in the box, once each, in the order they came: the first went in behind the
    // characters and left the caret there, and the second went in behind the first.
    expect(c.text).toBe(`take a ${HELLO} take b all of take a`)
    expect(c.d.held).toEqual([])
  })

  it('named: two takes while one word is typed, with and without a live draft: the second stands behind the first', () => {
    // 2026-12-18 review: the second take landed at the caret the first had left in the word.
    const c = new Composer()
    c.type('hello ')
    c.busy = true
    c.type('w12')
    c.arrival({ kind: 'final', words: 'take one' })
    c.settled()
    expect([c.text, c.from]).toEqual(['hello w12 take one', 9])
    c.busy = true
    c.arrival({ kind: 'draft', words: 'take' })
    expect([c.text, c.from], 'the draft is behind the first take, the caret still in the word').toEqual(['hello w12 take one take', 9])
    c.type('3')
    c.arrival({ kind: 'final', words: 'take two' })
    c.settled()
    expect([c.text, c.from]).toEqual(['hello w123 take one take two', 10])
    // The person clicks behind everything: the caret is theirs again, and the words go in there.
    c.click(c.text.length)
    c.type(' and')
    c.busy = true
    c.arrival({ kind: 'final', words: 'take three' })
    expect(c.text).toBe('hello w123 take one take two and take three')
  })

  it('named: the mic settles while the words wait for a composition that commits its own letters: the person is still in their word', () => {
    // The commit leaves the text as it was, so no edit records the typing again: the record
    // of the take has to be kept until its words have landed.
    const c = new Composer()
    c.busy = true
    c.type('ab')
    c.composeStart()
    c.type('n'); c.type('i')
    c.arrival({ kind: 'final', words: 'why so' })
    c.settled()
    expect(c.d.typed).toEqual({ from: 0 })
    c.composeEnd('ni')
    expect([c.text, c.from], 'the words are behind the word, the caret still in it').toEqual(['abni why so', 4])
    expect(c.d.typed, 'and the record ends with the landing').toBeNull()
    c.type('x')
    expect(c.text).toBe('abnix why so')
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
      ...laterCarets(COMPOSER, [
        'putDictation', 'landArrival', 'takeArrival', 'landHeld', 'writeDictation', 'refineDictation', 'followBox', 'compositionEnd',
        'landAfterComposition', 'replaceBox', 'wordsLeaveBox', 'inputSaid', 'boxLeft',
      ]),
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
      'compositionStart',
      'followBox',
      'inputSaid', // a key or an input event says an input method composes
      'landArrival',
      'landHeld',
      'micSettled',
      'replaceBox', // the whole box replaced (applyText for another text, resetInput): boxReplaced
      'takeArrival',
      'wordsLeaveBox', // the box's words leave it: what waited is due, or the leaving waits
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
    expect(sourceOf(COMPOSER)).toMatch(/onChange=\{\(e\) => \{\s*followBox\(dictationRef, shownTextRef, e\.target\.value, e\.target\.selectionStart \?\? null, [^;]*\);\s*inputSaid\([^;]*isComposing\);\s*handleChange\(e\.target\.value\);\s*\}\}/)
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
    expect(bodyOf(COMPOSER, source, 'compositionEnd')).toMatch(/^landAfterComposition\(/)
    expect(bodyOf(COMPOSER, source, 'landAfterComposition')).toMatch(/setTimeout\(/)
    // One place lands what waited, and it is reached only through that later task.
    expect(callersOf(COMPOSER, source, 'compositionEnded')).toEqual(['landHeld'])
    expect(callersOf(COMPOSER, source, 'landHeld')).toEqual(['ChatInputBody'])
    expect(source).toMatch(/compositionEndRef\.current\.land = \(\) => \{ if \(textareaRef\.current\) landHeld\(\); \};/)
  })

  it('a composition is over in more ways than its end: a key, an input event, the box losing the focus, the box replaced', () => {
    // 2026-12-18 review: only a compositionend that was heard ended it, so one that was missed
    // left every later draft dropped and every final words waiting until a send.
    const source = sourceOf(COMPOSER)
    expect(callersOf(COMPOSER, source, 'landAfterComposition')).toEqual(['boxLeft', 'compositionEnd', 'inputSaid', 'replaceBox'])
    expect(source).toMatch(/onBlur=\{\(e\) => \{[^}]*boxLeft\(\);\s*\}\}/)
    expect(bodyOf(COMPOSER, source, 'handleKeyDown')).toMatch(/^\{\s*(\/\/[^\n]*\n\s*)*if \(!e\.nativeEvent\.isComposing && e\.keyCode !== 229\) inputSaid\(false\);/)
    // The box replaced by another text: one function, reached from the two that replace it.
    expect(callersOf(COMPOSER, source, 'boxReplaced')).toEqual(['replaceBox'])
    expect(callersOf(COMPOSER, source, 'replaceBox')).toEqual(['applyText', 'resetInput'])
  })

  it('every way the box\'s words leave it asks first: the words that wait go with them, and nothing goes during a composition', () => {
    // 2026-12-18 review: Send landed what waited; Interrupt & send and Save for later did not.
    // The class: a function that hands the box's words on (dispatchSend) or empties the box
    // (resetInput). A new one fails here until it asks wordsLeaveBox first, or is listed with
    // why it need not.
    const source = sourceOf(COMPOSER)
    const WAYS_OUT: Record<string, string> = { sendNow: 'send', interruptNow: 'interrupt', saveNow: 'save' }
    expect(callersOf(COMPOSER, source, 'dispatchSend')).toEqual(Object.keys(WAYS_OUT).sort())
    for (const [name, how] of Object.entries(WAYS_OUT)) {
      expect(bodyOf(COMPOSER, source, name), name).toMatch(new RegExp(`^\\{\\s*(//[^\\n]*\\n\\s*)*if \\(!wordsLeaveBox\\('${how}'\\)\\) return;`))
    }
    expect(callersOf(COMPOSER, source, 'wordsLeaveBox')).toEqual(Object.keys(WAYS_OUT).sort())
    expect(callersOf(COMPOSER, source, 'wordsLeave')).toEqual(['wordsLeaveBox'])
    // Each goes through a gate that waits for the mic, and a leaving that waited goes through its gate again.
    for (const name of Object.keys(WAYS_OUT)) expect(source, name).toMatch(new RegExp(`useSendAfterDictation\\(\\[micControlRef\\], ${name}, draftKey\\)`))
    expect(source).toMatch(/leaveGatesRef\.current = \{ send: sendGate, interrupt: interruptGate, save: saveGate \};/)
    // The box emptied: by a way out (above), or by a command picked from the palette, which sends no words.
    expect(callersOf(COMPOSER, source, 'resetInput')).toEqual([
      'dispatchSend', // reached through the three ways out only
      'handleSelectCommand', // a control or an app command picked from the popup: the box holds its "/name", no message
      'sendNow', // a command the box runs itself, after it asked
    ])
    expect(callersOf('sample.ts', 'const go = () => { dispatchSend(a) }; function other() { return dispatchSend(b) }', 'dispatchSend')).toEqual(['go', 'other'])
  })
})
