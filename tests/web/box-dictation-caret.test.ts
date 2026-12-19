/**
 * A plain box that takes dictation (useBoxDictation): when its caret is placed.
 *
 * 2026-12-18: the hook worked out the caret when a take's words were written and placed it in a
 * later frame. A letter typed in that frame went in where the engine had left the caret, the
 * frame then put the caret back in front of the letter, and the rest of the word was typed in
 * front of its own first letter. The caret was then placed in the commit that shows the words
 * (R1 of web/src/utils/dictation-landing.ts).
 *
 * 2026-12-19: the hook writes the box itself, as the composer does: the text, the caret and the
 * focus in the task the words land in, before React's commit (a key typed before that commit
 * went into the old text, and the words were lost: tests/web/box-dictation-typing.test.ts). So
 * a caret is here before any frame, whoever writes the box afterwards; a box that shows another
 * text is not written, focused or given a caret; and a box React wrote twice (its owner drew
 * the text from before the words in between) gets its caret back in the commit that shows them.
 *
 * tests/web/dictation-landing.test.ts reads the source for a caret placed in a later frame, and
 * says what it cannot read: a caret reached through another call, which is the shape this hook
 * had. So this file runs the hook: real React over linkedom, the page's frames held until a test
 * runs one, and the box a stand-in with the members the hook reads and writes (its text, its
 * selection, the focus). The stand-in does what an engine does to a box whose text is written
 * by script: the caret goes to the end of it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useBoxDictation } = await import('../../web/src/hooks/useBoxDictation')

/** Animation frames run only when the test runs one. */
let frames: Array<() => void> = []
let framesRun = 0
const frame = async () => {
  await act(async () => {
    const due = frames; frames = []
    framesRun++
    for (const run of due) run()
  })
}
/** More frames than the hook ever waits. */
const everyFrame = async () => { for (let i = 0; i < 9; i++) await frame() }

class Box {
  private text = ''
  get value(): string { return this.text }
  /** Written by script, as the hook and React write it. */
  set value(text: string) { this.show(text) }
  selectionStart = 0
  selectionEnd = 0
  focused = false
  /** Every caret placed by script, with the number of frames that had run by then. */
  placed: Array<{ from: number; to: number; frames: number }> = []
  /** The hook listens on the box for an input method (R4); none composes in this file (tests/web/box-dictation-typing.test.ts). */
  addEventListener(): void {}
  removeEventListener(): void {}
  focus(): void { this.focused = true }
  setSelectionRange(from: number, to: number): void {
    this.selectionStart = from; this.selectionEnd = to
    this.placed.push({ from, to, frames: framesRun })
  }
  /** The box's text written by script: the engine puts the caret at its end. */
  show(text: string): void {
    if (text === this.text) return
    this.text = text
    this.selectionStart = this.selectionEnd = text.length
  }
  /** A click in the box. */
  caretTo(pos: number): void { this.selectionStart = this.selectionEnd = pos }
  /** The person's key: `letters` go in at the caret. */
  insert(letters: string): void {
    const at = this.selectionStart
    this.text = this.text.slice(0, at) + letters + this.text.slice(at)
    this.selectionStart = this.selectionEnd = at + letters.length
  }
  get caret(): [string, number, number] { return [this.value, this.selectionStart, this.selectionEnd] }
}

let box: Box
let hook: ReturnType<typeof useBoxDictation>
let setOwnerText: (text: string) => void

const START = 'Ask now'

/** The box's owner. `inCommit`: it is a box React writes (its text is there in the commit, before
 *  the layout effects); otherwise its owner writes it later, outside React. */
function Owner({ inCommit }: { inCommit: boolean }) {
  const [text, setText] = useState(START)
  setOwnerText = setText
  const ref = useRef(box as unknown as HTMLTextAreaElement)
  useLayoutEffect(() => { if (inCommit) box.show(text) }, [text, inCommit])
  hook = useBoxDictation(ref, text, setText, () => false)
  return null
}

/** The person types `letters` at the caret: the box holds them, then its owner hears of it. */
const type = async (letters: string) => {
  box.insert(letters)
  await act(async () => { setOwnerText(box.value) })
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (box?.focused ? box : null) })
})

describe('a plain box: the caret of a take\'s words is placed with them, in the task they land in', () => {
  let root: ReturnType<typeof createRoot> | undefined

  const open = async (inCommit: boolean) => {
    await act(async () => { root!.render(createElement(Owner, { inCommit })) })
    box.show(START)
    // The caret behind "Ask ", where the words will go in.
    box.caretTo(4)
  }
  const final = async (words: string) => { await act(async () => { hook.onTranscribe(words) }) }

  beforeEach(() => {
    frames = []; framesRun = 0
    box = new Box()
    Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => { frames.push(run); return frames.length }, cancelAnimationFrame: () => {} })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host as unknown as Element)
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
  })

  it('the final words: the caret is behind them before any frame has run', async () => {
    await open(true)
    await final('why so')
    expect(box.value).toBe('Ask why so now')
    expect(box.placed, 'placed once, with no frame run').toEqual([{ from: 10, to: 10, frames: 0 }])
    expect(box.focused).toBe(true)
    await everyFrame()
    expect(box.placed, 'and not again in a frame').toHaveLength(1)
  })

  it('a letter typed behind the words before the next frame: the caret stays behind the letter', async () => {
    await open(true)
    await final('why so')
    await type('w')
    await everyFrame()
    expect(box.caret, 'the letter is behind the words and the caret behind the letter').toEqual(['Ask why sow now', 11, 11])
    await type('12 ')
    expect(box.value, 'so the rest of the word follows its first letter').toBe('Ask why sow12  now')
  })

  it('a refined final: the caret the person had is back in the commit that shows it', async () => {
    await open(true)
    await final('why so')
    // A click into "Ask", then the refined words arrive.
    box.caretTo(2)
    await act(async () => { hook.onRefine('why is it so', 'why so') })
    expect(box.value).toBe('Ask why is it so now')
    expect(box.placed.at(-1), 'placed where it was, with no frame run').toEqual({ from: 2, to: 2, frames: 0 })
    await type('x')
    await everyFrame()
    expect(box.caret, 'and a letter typed before the next frame keeps its caret').toEqual(['Asxk why is it so now', 3, 3])
  })

  it('a box its owner writes later, outside React: the hook has written it itself, the words and the caret are there before any frame', async () => {
    // Until 2026-12-19 the caret waited for the owner's write, a few frames at most.
    await open(false)
    await final('why so')
    expect(box.caret, 'the words, and the caret behind them').toEqual(['Ask why so now', 10, 10])
    expect(box.placed).toEqual([{ from: 10, to: 10, frames: 0 }])
    expect(box.focused).toBe(true)
    await everyFrame()
    expect(box.placed, 'and not again in a frame').toHaveLength(1)
  })

  it('that box typed in before its owner writes it: the letter is behind the words, and the caret behind the letter', async () => {
    await open(false)
    await final('why so')
    await type('w')
    await everyFrame()
    expect(box.caret).toEqual(['Ask why sow now', 11, 11])
    expect(box.placed, 'the caret was placed once, with the words').toHaveLength(1)
    expect(box.focused).toBe(true)
  })

  it('a box that shows another text than the one the words go to: it is not written, not focused, and no caret is placed on a text that is not there', async () => {
    // Until 2026-12-19 such a box took the focus after the frames waited (the quick bar in a
    // search mode: the query box was focused when the message's words landed).
    await open(false)
    box.show('query')
    box.caretTo(2)
    await final('why so')
    await everyFrame()
    expect(box.caret).toEqual(['query', 2, 2])
    expect(box.placed).toEqual([])
    expect(box.focused).toBe(false)
  })

  it('a box React wrote twice (its owner drew the text from before the words, then the words): the caret the engine threw to the end is back in the commit that shows them', async () => {
    await open(true)
    await act(async () => {
      hook.onTranscribe('why so')
      expect(box.caret, 'the hook wrote the box').toEqual(['Ask why so now', 10, 10])
      // The owner draws for something else it holds, before the words: React puts the old text back.
      box.show(START)
    })
    expect(box.caret, 'the commit that shows the words put the caret back behind them').toEqual(['Ask why so now', 10, 10])
    expect(box.placed).toEqual([{ from: 10, to: 10, frames: 0 }, { from: 10, to: 10, frames: 0 }])
  })

  it('a caret the person put elsewhere before the commit stays there', async () => {
    await open(true)
    await act(async () => {
      hook.onTranscribe('why so')
      // A click into "Ask", before React's commit of the words.
      box.caretTo(2)
    })
    expect(box.caret).toEqual(['Ask why so now', 2, 2])
    expect(box.placed, 'placed once, with the words').toHaveLength(1)
  })

  it('a live draft takes neither the focus nor the caret', async () => {
    await open(true)
    await act(async () => { hook.onDraft('why') })
    await everyFrame()
    expect(box.value).toBe('Ask why now')
    expect(box.placed).toEqual([])
    expect(box.focused).toBe(false)
  })
})
