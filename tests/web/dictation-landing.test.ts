/**
 * Where dictated words land in a box someone is typing in (web/src/utils/dictation-landing.ts).
 *
 * 2026-12-18: a word typed while a take's words landed was split, three ways (that file's
 * header). The tables below hold its rules one cell at a time; the sequences at the end run a
 * model of the composer's glue over them, and the same sequences with nobody counted as typing
 * show the split; the last block reads the source for a caret placed later than its write.
 */
import { describe, expect, it } from 'vitest'
import {
  caretIsTheirs, editBetween, landDictation, noteTyped, shiftCaret, spanAfterEdit, wordEnd, wordStart,
  type DictationSpan, type TextEdit, type TypedInTake,
} from '../../web/src/utils/dictation-landing'
import { dictationFiles, laterCarets, laterCaretsIn } from './dictation-caret-scan'

const WORDS = 'why so'

describe('editBetween: the edit a person made, read from the text before and after it', () => {
  const cases: Array<[string, string, string, number | null, TextEdit | null]> = [
    ['a key at the end', 'hello', 'hellow', 6, { start: 5, removed: 0, added: 1 }],
    ['a key in the middle', 'helo', 'hello', 4, { start: 3, removed: 0, added: 1 }],
    ['a key behind an equal letter: the caret is behind the one typed', 'ba', 'baa', 3, { start: 2, removed: 0, added: 1 }],
    ['a key in front of an equal letter: the caret settles it', 'ba', 'baa', 2, { start: 1, removed: 0, added: 1 }],
    ['a paste', 'a b', 'a foo bar b', 10, { start: 2, removed: 0, added: 8 }],
    ['Backspace', 'hello', 'hell', 4, { start: 4, removed: 1, added: 0 }],
    ['Delete, the letter behind the caret', 'hello', 'helo', 3, { start: 3, removed: 1, added: 0 }],
    ['a cut of a stretch', 'one two three', 'one three', 4, { start: 4, removed: 4, added: 0 }],
    ['a key over a selection', 'hello world', 'hey world', 3, { start: 2, removed: 3, added: 1 }],
    ['no caret known: read from both ends', 'hello', 'hellow', null, { start: 5, removed: 0, added: 1 }],
    ['the same text: no edit', 'hello', 'hello', 5, null],
  ]
  it.each(cases)('%s', (_name, prev, next, caret, edit) => {
    expect(editBetween(prev, next, caret)).toEqual(edit)
  })
})

describe('noteTyped: whether the person typed in the box during a take', () => {
  const key: TextEdit = { start: 8, removed: 0, added: 1 }
  const cases: Array<[string, TypedInTake, TextEdit | null, string, boolean, TypedInTake]> = [
    // Counts: any edit of theirs while a take is in flight.
    ['a key, a take in flight: counts, from the start of the word it is in', null, key, 'hello w12', true, { from: 6 }],
    ['a paste, a take in flight: counts, from where it went in', null, { start: 6, removed: 0, added: 7 }, 'hello foo bar', true, { from: 6 }],
    ['Backspace, a take in flight: counts, from the start of the word it shortened', null, { start: 8, removed: 1, added: 0 }, 'hello w1', true, { from: 6 }],
    ['a cut, a take in flight: counts', null, { start: 4, removed: 4, added: 0 }, 'one three', true, { from: 4 }],
    // Test data: two Chinese characters (4f60 597d), as an input method puts them in.
    ['text from an input method, a take in flight: counts like a key', null, { start: 6, removed: 0, added: 2 }, 'hello \u4f60\u597d', true, { from: 6 }],
    ['a later edit: the record follows the word it touched', { from: 6 }, { start: 14, removed: 0, added: 1 }, 'hello w12 abc x', true, { from: 14 }],
    // Does not count.
    ['a caret moved with no edit: the record stays as it was (nothing typed)', null, null, 'hello w12', true, null],
    ['a caret moved with no edit, after typing: the record stays', { from: 6 }, null, 'hello w12', true, { from: 6 }],
    ['a key with no take in flight: does not count', null, key, 'hello w12', false, null],
    ['a key with no take in flight ends an older record', { from: 6 }, key, 'hello w12', false, null],
  ]
  it.each(cases)('%s', (_name, typed, edit, next, inFlight, want) => {
    expect(noteTyped(typed, edit, next, inFlight)).toEqual(want)
  })
})

describe('a word: a stretch with no white space in it', () => {
  // Test data, written as escapes: a no-break space (00a0), the ideographic space (3000), six
  // Chinese characters for "the weather is fine today" (4eca 5929 5929 6c14 5f88 597d), an emoji
  // of two code units (d83d de00), two emoji joined by a zero-width joiner (200d), and an "e"
  // with a combining acute accent (0301).
  const cases: Array<[string, string, number, number, number]> = [
    ['spaces end it', 'one two three', 6, 4, 7],
    ['a tab and a line break end it', 'one\ttwo\nthree', 6, 4, 7],
    ['a no-break space ends it', 'one\u00a0two\u00a0three', 6, 4, 7],
    ['the ideographic space ends it', '\u4eca\u5929\u3000\u5929\u6c14\u3000ok', 4, 3, 5],
    ['punctuation belongs to the word it touches', 'so go. then', 5, 3, 6],
    ['brackets and quotes too', 'a (go) b', 4, 2, 6],
    ['text written without spaces is one word to the next white space', '\u4eca\u5929\u5929\u6c14\u5f88\u597d ok', 2, 0, 6],
    ['at white space on both sides: the place itself', 'one  two', 4, 4, 4],
    ['the start and the end of the text', 'word', 2, 0, 4],
    ['an emoji of two code units is inside the word, never cut', 'w1\ud83d\ude002 x', 2, 0, 5],
    ['a joined emoji is inside the word, never cut', 'a\ud83d\udc68\u200d\ud83d\udc69b c', 1, 0, 7],
    ['a letter with a combining mark is inside the word', 'cafe\u0301s ok', 4, 0, 6],
  ]
  it.each(cases)('%s', (_name, text, pos, start, end) => {
    expect([wordStart(text, pos), wordEnd(text, pos)]).toEqual([start, end])
  })
})

describe('caretIsTheirs (R2)', () => {
  const cases: Array<[string, TypedInTake, number, number, number, boolean]> = [
    ['nobody typed: not theirs, wherever it is', null, 3, 3, 9, false],
    ['typed, the caret away from the dictation\'s point: theirs', { from: 0 }, 3, 3, 9, true],
    ['typed, a bare caret on the dictation\'s point: it rides along', { from: 0 }, 9, 9, 9, false],
    ['typed, a selection that starts on the point: theirs', { from: 0 }, 9, 12, 9, true],
  ]
  it.each(cases)('%s', (_name, typed, from, to, point, want) => {
    expect(caretIsTheirs(typed, from, to, point)).toBe(want)
  })
})

describe('spanAfterEdit: a dictation\'s place after the person\'s edit', () => {
  const span = { start: 6, length: 3 }
  const cases: Array<[string, TextEdit, number]> = [
    ['text typed in front of it moves it', { start: 2, removed: 0, added: 4 }, 10],
    ['text removed in front of it moves it back', { start: 1, removed: 2, added: 0 }, 4],
    ['a letter typed right at its start goes in front of it', { start: 6, removed: 0, added: 1 }, 7],
    ['a letter removed right in front of it', { start: 5, removed: 1, added: 0 }, 5],
    ['a letter typed right behind it leaves it', { start: 9, removed: 0, added: 1 }, 6],
    ['text typed further behind leaves it', { start: 12, removed: 0, added: 5 }, 6],
    ['an edit inside its words is not followed', { start: 7, removed: 0, added: 1 }, 6],
    ['an edit that reaches into it is not followed', { start: 4, removed: 3, added: 0 }, 6],
  ]
  it.each(cases)('%s', (_name, edit, start) => {
    expect(spanAfterEdit(span, span.length, edit)).toEqual({ start, length: 3 })
  })
  it('a letter typed at an empty span leaves it: the next words go in front of the letter, as before', () => {
    expect(spanAfterEdit({ start: 6, length: 0 }, 0, { start: 6, removed: 0, added: 1 })).toEqual({ start: 6, length: 0 })
  })
  it('keeps what else the place holds (the last final\'s words)', () => {
    expect(spanAfterEdit({ start: 6, text: 'abc' }, 3, { start: 0, removed: 0, added: 2 })).toEqual({ start: 8, text: 'abc' })
  })
})

describe('landDictation: where the words go, and whose the caret is', () => {
  type Want = { text: string; start: number; theirs: { from: number; to: number } | null; typed: TypedInTake }
  type Row = [string, { text: string; from: number; to?: number }, DictationSpan | null, string, TypedInTake, Want]
  const DRAFT: DictationSpan = { start: 0, length: 6 }
  // Test data, written as escapes: the six Chinese characters and the emoji of the table above.
  const cases: Row[] = [
    // Nobody typing: as it always was. The final words then put the caret at their end.
    ['nobody typing, the caret at the end: at the caret, a space in front', { text: 'hello', from: 5 }, null, WORDS, null,
      { text: 'hello why so', start: 6, theirs: null, typed: null }],
    ['nobody typing, the caret inside a word: at the caret, as before', { text: 'hello', from: 3 }, null, WORDS, null,
      { text: 'hel why so lo', start: 4, theirs: null, typed: null }],
    ['nobody typing, over a live draft: the draft\'s words are swapped', { text: 'hi you w12', from: 10 }, DRAFT, WORDS, null,
      { text: 'why so w12', start: 0, theirs: null, typed: null }],
    // R3: the word being typed is never entered.
    ['typing, the caret at the end of their word: behind the word, the caret stays', { text: 'hello w12', from: 9 }, null, WORDS, { from: 6 },
      { text: 'hello w12 why so', start: 10, theirs: { from: 9, to: 9 }, typed: { from: 6 } }],
    ['typing, the caret inside their word: behind the whole word', { text: 'hello w12x', from: 8 }, null, WORDS, { from: 6 },
      { text: 'hello w12x why so', start: 11, theirs: { from: 8, to: 8 }, typed: { from: 6 } }],
    ['typing, text behind their word: between the word and that text', { text: 'hello w12 tail', from: 9 }, null, WORDS, { from: 6 },
      { text: 'hello w12 why so tail', start: 10, theirs: { from: 9, to: 9 }, typed: { from: 6 } }],
    ['typing, a full stop on their word: behind the full stop', { text: 'so go.', from: 5 }, null, WORDS, { from: 3 },
      { text: 'so go. why so', start: 7, theirs: { from: 5, to: 5 }, typed: { from: 3 } }],
    ['typing Chinese, no spaces: behind the sentence, the caret stays', { text: '\u4eca\u5929\u5929\u6c14\u5f88\u597d', from: 4 }, null, WORDS, { from: 0 },
      { text: '\u4eca\u5929\u5929\u6c14\u5f88\u597d why so', start: 7, theirs: { from: 4, to: 4 }, typed: { from: 0 } }],
    ['typing, an emoji in their word: behind it, never inside it', { text: 'w1\ud83d\ude002', from: 2 }, null, WORDS, { from: 0 },
      { text: 'w1\ud83d\ude002 why so', start: 6, theirs: { from: 2, to: 2 }, typed: { from: 0 } }],
    ['typing, a selection inside their word: carried as it is', { text: 'hello w12x', from: 7, to: 9 }, null, WORDS, { from: 6 },
      { text: 'hello w12x why so', start: 11, theirs: { from: 7, to: 9 }, typed: { from: 6 } }],
    // R2: the caret of someone typing.
    ['typing, the caret behind a space: at the caret, and it rides to the end of the words', { text: 'hello abc ', from: 10 }, null, WORDS, { from: 6 },
      { text: 'hello abc why so', start: 10, theirs: null, typed: { from: 6 } }],
    ['typing, but the caret is in a word they did not type: at the caret, as before', { text: 'hello abc', from: 3 }, null, WORDS, { from: 6 },
      { text: 'hel why so lo abc', start: 4, theirs: null, typed: { from: 14 } }],
    ['typing behind a live draft: the caret moves with the text, it is not taken to the words', { text: 'hi you w12', from: 10 }, DRAFT, 'hi you there', { from: 7 },
      { text: 'hi you there w12', start: 0, theirs: { from: 16, to: 16 }, typed: { from: 13 } }],
    ['typing in front of a live draft: the caret stays', { text: 'w12 hi you', from: 3 }, { start: 4, length: 6 }, 'hi you there', { from: 0 },
      { text: 'w12 hi you there', start: 4, theirs: { from: 3, to: 3 }, typed: { from: 0 } }],
    ['typed, the caret at the end of the live draft: it rides along', { text: 'hi you', from: 6 }, DRAFT, 'hi you there', { from: 0 },
      { text: 'hi you there', start: 0, theirs: null, typed: { from: 0 } }],
  ]
  it.each(cases)('%s', (_name, box, span, words, typed, want) => {
    expect(landDictation({ text: box.text, from: box.from, to: box.to ?? box.from }, span, words, typed)).toEqual(want)
  })
})

/**
 * A model of a text box and of the composer's glue around the rules (ChatInput's noteOwnEdit,
 * writeDictation and refineDictation, line for line), so whole sequences can be run without an
 * engine. The engine's own rule is in `write`: a value set by script puts the caret at the end.
 */
class Composer {
  text = ''
  from = 0
  to = 0
  span: DictationSpan | null = null
  last: { start: number; text: string } | null = null
  typed: TypedInTake = null
  busy = false
  constructor(private readonly counts: boolean) {}

  private write(next: string): void {
    if (next === this.text) return
    this.text = next
    this.from = this.to = next.length
  }

  key(ch: string): void {
    const prev = this.text
    this.text = prev.slice(0, this.from) + ch + prev.slice(this.to)
    this.from = this.to = this.from + ch.length
    const edit = editBetween(prev, this.text, this.from)
    if (!edit) return
    this.typed = this.counts ? noteTyped(this.typed, edit, this.text, this.busy) : null
    if (this.span) this.span = spanAfterEdit(this.span, this.span.length, edit)
    if (this.last) this.last = spanAfterEdit(this.last, this.last.text.length, edit)
  }

  words(words: string, isDraft: boolean): void {
    const landed = landDictation({ text: this.text, from: this.from, to: this.to }, this.span, words, this.typed)
    this.write(landed.text)
    if (isDraft) {
      this.span = { start: landed.start, length: words.length }
      this.typed = landed.typed
      if (landed.theirs) { this.from = landed.theirs.from; this.to = landed.theirs.to }
      return
    }
    this.span = null
    this.last = { start: landed.start, text: words }
    this.typed = null
    const caret = landed.start + words.length
    const select = landed.theirs ?? { from: caret, to: caret }
    this.from = select.from
    this.to = select.to
  }

  refine(finalText: string): void {
    const at = this.last
    if (!at || this.span || this.text.slice(at.start, at.start + at.text.length) !== at.text || finalText === at.text) return
    const carry = (pos: number) => shiftCaret(pos, at.start, at.text.length, finalText.length)
    const { from, to } = this
    this.write(this.text.slice(0, at.start) + finalText + this.text.slice(at.start + at.text.length))
    this.last = { start: at.start, text: finalText }
    if (this.typed) this.typed = { from: carry(this.typed.from) }
    this.from = carry(from)
    this.to = carry(to)
  }

  settle(): void { this.busy = false; this.typed = null }
}

function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One seeded run: takes with drafts, finals and refined finals landing between any two keys. The words typed, and the box at the end. */
function run(seed: number, counts: boolean): { typed: string[]; text: string; trace: string[] } {
  const rand = prng(seed)
  const box = new Composer(counts)
  const typed: string[] = []
  const trace: string[] = []
  let drafts = 0
  // What may land between two keys, or between two words.
  const land = (): void => {
    const r = rand()
    if (!box.busy) {
      if (r < 0.35) { box.busy = true; drafts = 0; trace.push('take') }
      return
    }
    if (r < 0.25 && !box.last) { drafts++; box.words(`draft${drafts} words`, true); trace.push('draft') }
    else if (r < 0.45 && !box.last) { box.words('final words here', false); trace.push('final') }
    else if (r < 0.55 && box.last && !box.span) { box.refine('final words, refined'); trace.push('refine') }
    else if (r < 0.65 && box.last && !box.span) { box.last = null; box.settle(); trace.push('settle') }
  }
  for (let n = 0; n < 12; n++) {
    const word = `w${seed}x${n}`
    typed.push(word)
    for (const ch of `${word} `) {
      if (rand() < 0.3) land()
      box.key(ch)
    }
    trace.push(word)
    if (rand() < 0.5) land()
  }
  return { typed, text: box.text, trace }
}

/** The first word that is not in the box whole, behind the ones typed before it. */
function firstBroken(typed: string[], text: string): string | null {
  let at = 0
  for (const word of typed) {
    const found = text.indexOf(word, at)
    if (found === -1) return word
    at = found + word.length
  }
  return null
}

describe('whole sequences: words typed while drafts, finals and refined finals land', () => {
  const SEEDS = Array.from({ length: 400 }, (_, i) => 5000 + i)

  it('every word typed is in the box whole, in the order typed', () => {
    for (const seed of SEEDS) {
      const { typed, text, trace } = run(seed, true)
      expect(firstBroken(typed, text), `seed ${seed}: ${trace.join(' | ')}\n${text}`).toBeNull()
    }
  })

  it('the same sequences with nobody counted as typing split a word: the check has teeth', () => {
    const broken = SEEDS.filter((seed) => { const { typed, text } = run(seed, false); return firstBroken(typed, text) !== null })
    expect(broken.length).toBeGreaterThan(SEEDS.length / 10)
  })

  it('a final that lands in a word half typed: the word stays whole, the words follow it', () => {
    const box = new Composer(true)
    for (const ch of 'hello ') box.key(ch)
    box.busy = true
    for (const ch of 'w12') box.key(ch)
    box.words(WORDS, false)
    for (const ch of '34 ') box.key(ch)
    expect(box.text).toBe('hello w1234  why so')
  })

  it('a final over a live draft, with the person typing behind the draft: they go on where they were', () => {
    const box = new Composer(true)
    box.busy = true
    box.words('hi you', true)
    for (const ch of ' w12') box.key(ch)
    box.words('hi you there', false)
    for (const ch of '34') box.key(ch)
    expect(box.text).toBe('hi you there w1234')
  })

  it('a refined final, with the person typing behind the words: they go on where they were', () => {
    const box = new Composer(true)
    box.busy = true
    box.words('hi you', false)
    for (const ch of ' w12') box.key(ch)
    box.refine('hi, you there')
    for (const ch of '34') box.key(ch)
    expect(box.text).toBe('hi, you there w1234')
  })

  it('nobody typing: the final words take the caret to their end, as before', () => {
    const box = new Composer(true)
    for (const ch of 'hello') box.key(ch)
    box.busy = true
    box.words(WORDS, false)
    expect([box.text, box.from, box.to]).toEqual(['hello why so', 12, 12])
  })
})

describe('no caret is placed later than its dictation\'s write (R1)', () => {
  /** Handed dictated words, with how each places its caret. */
  const WRITERS: Record<string, string> = {
    'web/src/components/chat/ChatInput.tsx': 'the composer: writeDictation and refineDictation place it in the task of the write',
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

  it('the code that writes the words places no caret in a later frame, timer or promise', () => {
    const found = [
      ...laterCarets('web/src/components/chat/ChatInput.tsx', ['writeDictation', 'refineDictation', 'noteOwnEdit']),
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
})
