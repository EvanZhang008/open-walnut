/**
 * A plain box that takes dictation (useBoxDictation), with someone typing in it while the words
 * arrive: the rules of web/src/utils/dictation-landing.ts that the composer followed and the
 * plain boxes did not.
 *
 *   R2  a write never leaves the caret where the engine puts it: a live draft carries the
 *       selection of the person in the box, the final words that of someone who typed during
 *       the take;
 *   R3  words that go in at the caret go in behind the word being typed there, and the next
 *       take's words behind the last take's while the caret is where their landing left it;
 *   R4  nothing is written while an input method composes in the box: a live draft is dropped,
 *       the final words and a refined final wait for its end, however that end is heard.
 *
 * And the hook's own line: a box that shows another text than the one the hook is given (the
 * quick bar in a search mode) is not read and not moved.
 *
 * Real React over linkedom. The page's frames are held and never run unless a test runs them:
 * a caret that is right here was placed in the commit that shows the words (R1,
 * tests/web/box-dictation-caret.test.ts). The box is a stand-in that does what an engine does
 * (tests/web/helpers/dictation-box.ts). BoxMic and MicInput around the hook, with the send gate,
 * are run in tests/web/mic-input-submit-waits.test.ts; whole seeded sequences in
 * tests/web/box-dictation-run.test.ts.
 *
 * Non-ASCII test data is written as escapes: \u4f60\u597d is "hello", \u4e16\u754c is "world".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { StandInBox } from './helpers/dictation-box'

const { useBoxDictation } = await import('../../web/src/hooks/useBoxDictation')

const HELLO = '\u4f60\u597d'
const WORLD = '\u4e16\u754c'

/** Animation frames run only when the test runs one. */
let frames: Array<() => void> = []
const everyFrame = async () => {
  for (let i = 0; i < 9; i++) await act(async () => { const due = frames; frames = []; for (const run of due) run() })
}
/** A task of the page: what was put off until after a composition's end runs. */
const task = () => act(async () => { await new Promise((done) => setTimeout(done, 0)) })

let box: StandInBox
let hook: ReturnType<typeof useBoxDictation>
let setOwnerText: (text: string) => void
/** The text the box's owner holds: what the hook is given. */
let ownerText = ''
let windowHasFocus = true

/** The box's owner. `shows`: the box shows the owner's text (React writes it in the commit); otherwise it shows a text of its own. */
function Owner({ start, shows }: { start: string; shows: boolean }) {
  const [text, setText] = useState(start)
  setOwnerText = setText
  ownerText = text
  const ref = useRef(box as unknown as HTMLTextAreaElement)
  useLayoutEffect(() => { if (shows) box.show(text) }, [text, shows])
  hook = useBoxDictation(ref, text, setText)
  return null
}

/** The person's key: the box's listeners hear the key, the box holds the letters, they hear the input event, then its owner hears of the change. */
const type = async (letters: string, composing = !!box.composing) => {
  box.emit('keydown', { isComposing: composing, keyCode: composing ? 229 : 0 })
  box.insert(letters)
  box.emit('input', { isComposing: composing })
  await act(async () => { setOwnerText(box.value) })
}
const composeStart = () => { box.composeStart(); box.emit('compositionstart') }
/** The input method commits `characters`: its last input event still says "composing", then its end follows (Chromium). `heard`: the box hears that end. */
const composeEnd = async (characters: string, heard = true) => {
  box.composeCommit(characters)
  box.emit('input', { isComposing: true })
  await act(async () => { setOwnerText(box.value) })
  if (heard) box.emit('compositionend')
  await task()
}
const draft = async (words: string) => { await act(async () => { hook.onDraft(words) }) }
const final = async (words: string) => { await act(async () => { hook.onTranscribe(words) }) }

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (box?.focused ? box : null) })
  Object.assign(dom.document, { hasFocus: () => windowHasFocus })
})

describe('a plain box with someone typing in it while dictated words arrive', () => {
  let root: ReturnType<typeof createRoot> | undefined

  /** The box with `start` in it and the person's caret at `caret`. `other`: the box shows that text instead of the owner's. */
  const open = async (start: string, caret: number, opts: { focused?: boolean; other?: string } = {}) => {
    await act(async () => { root!.render(createElement(Owner, { start, shows: opts.other === undefined })) })
    box.show(opts.other ?? start)
    box.caretTo(caret)
    box.focused = opts.focused ?? true
  }

  beforeEach(() => {
    frames = []
    windowHasFocus = true
    box = new StandInBox()
    Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => { frames.push(run); return frames.length }, cancelAnimationFrame: () => {} })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host as unknown as Element)
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
  })

  it('R2, R3: a live draft while the person types a word goes in behind the word, and the caret stays in it through every draft and the final words', async () => {
    await open('note: ', 6)
    hook.started()
    await type('w')
    await draft('why')
    expect(box.caret, 'the draft is behind the word, the caret in it').toEqual(['note: w why', 7, 7])
    await type('1')
    expect(box.value, 'so the next letter follows the first').toBe('note: w1 why')
    await draft('why so')
    expect(box.caret, 'the next draft replaces the first, and the caret is still theirs').toEqual(['note: w1 why so', 8, 8])
    await final('why so now')
    expect(box.caret, 'the final words too: the person typed during the take').toEqual(['note: w1 why so now', 8, 8])
    expect(box.focused).toBe(true)
    await type('2 ')
    expect(box.value).toBe('note: w12  why so now')
  })

  it('R2: a live draft in a box the person is in and does not type in: a caret on the draft\'s own point rides along, any other stays', async () => {
    await open('Ask now', 4)
    hook.started()
    await draft('why')
    expect(box.caret, 'the caret was where the words go in: it is behind them').toEqual(['Ask why now', 7, 7])
    box.caretTo(2)
    await draft('why so')
    expect(box.caret, 'a caret put elsewhere stays there').toEqual(['Ask why so now', 2, 2])
  })

  it('R3: the final words of a take with no draft go in behind the word being typed, the caret stays in it, and the next take stands behind this one', async () => {
    await open('note: ', 6)
    hook.started()
    await type('w')
    await final('why so')
    expect(box.caret, 'behind the word, the caret in it').toEqual(['note: w why so', 7, 7])
    await type('12')
    expect(box.value, 'the word is whole').toBe('note: w12 why so')
    hook.settled()
    hook.started()
    await final('and then')
    expect(box.caret, 'the caret is where the first landing left it: the second take goes behind the first, not in front of it').toEqual(['note: w12 why so and then', 25, 25])
  })

  it('R4: words that arrive while an input method composes wait for its end, and land by the text and the caret of that moment', async () => {
    await open('note: ', 6)
    hook.started()
    composeStart()
    await type('n')
    await draft('why')
    await final('why so')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    expect(hook.wordsWait(), 'the final words wait').toBe(true)
    let refined = false
    await act(async () => { refined = hook.onRefine('why is it so', 'why so') })
    expect(refined, 'the refined words take the place of the ones that wait').toBe(true)
    expect(box.value).toBe('note: n')
    await composeEnd(HELLO)
    expect(box.caret, 'the characters are whole, the words behind them, the caret where the person is').toEqual([`note: ${HELLO} why is it so`, 8, 8])
    expect(hook.wordsWait()).toBe(false)
    await type(WORLD)
    expect(box.value).toBe(`note: ${HELLO}${WORLD} why is it so`)
  })

  it('R4: a composition whose end is never heard is over at the person\'s next key that no input method handles', async () => {
    await open('note: ', 6)
    hook.started()
    composeStart()
    await type('n')
    await final('why so')
    expect(box.value).toBe('note: n')
    await composeEnd(HELLO, false)
    expect(box.value, 'nothing has said the composition is over: the words still wait').toBe(`note: ${HELLO}`)
    await type(' ')
    await task()
    expect(box.caret).toEqual([`note: ${HELLO} why so`, 15, 15])
  })

  it('R4: an input event that says an input method composes, though its start was never heard: the words wait until the box loses the focus, and not while only the window lost it', async () => {
    await open('note: ', 6)
    hook.started()
    await type('n', true)
    await final('why so')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    // Another app comes in front: the input method may keep its letters open.
    windowHasFocus = false
    box.focused = false
    box.emit('blur')
    await task()
    expect([box.value, hook.wordsWait()], 'the window lost the focus, not the box').toEqual(['note: n', true])
    // Back, and the person leaves the box.
    windowHasFocus = true
    box.emit('blur')
    await task()
    expect([box.value, hook.wordsWait()]).toEqual(['note: n why so', false])
  })

  it('R4: two takes whose words waited land in the order they came, the second behind the first', async () => {
    await open('note: ', 6)
    hook.started()
    composeStart()
    await type('n')
    await final('one')
    hook.settled()
    hook.started()
    await final('two')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    await composeEnd(HELLO)
    expect(box.caret).toEqual([`note: ${HELLO} one two`, 16, 16])
  })

  it('R4: a box reset while words wait (sent, or moved to another question): they do not land in what it holds next, and whoever waited for them hears', async () => {
    await open('note: ', 6)
    hook.started()
    composeStart()
    await type('n')
    await final('why so')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    let heard = false
    void hook.landed().then(() => { heard = true })
    await act(async () => { hook.reset(); setOwnerText('') })
    box.emit('compositionend')
    await task()
    expect([box.value, hook.wordsWait(), heard]).toEqual(['', false, true])
  })

  it('a box that shows another text than the one the words go to: they go to the end of that text, and the box is left alone', async () => {
    // The quick bar in a search mode: the box shows the query, the hook holds the message.
    await open('hello world', 1, { other: 'ab' })
    hook.started()
    await draft('fo')
    expect(ownerText, 'not at the query\'s caret, in the middle of a word of the message').toBe('hello world fo')
    await final('foo bar')
    expect(ownerText).toBe('hello world foo bar')
    await everyFrame()
    expect(box.caret, 'the query and its caret are as they were').toEqual(['ab', 1, 1])
    expect(box.placed, 'no caret of the message was placed on the query').toEqual([])
  })

  it('kept: a live draft whose words are gone (the owner put another text in the box, with no reset): the next draft lands at the caret, not over what sits at the old place', async () => {
    await open('Ask now', 4)
    hook.started()
    await draft('why')
    box.show('Other text')
    await act(async () => { setOwnerText('Other text') })
    await draft('why so')
    expect(ownerText).toBe('Other text why so')
  })

  it('kept: the final words and their refined ones in one task: the caret is behind the refined words', async () => {
    await open('Ask now', 4, { focused: false })
    await act(async () => { hook.onTranscribe('why so'); hook.onRefine('why is it so', 'why so') })
    expect(box.caret).toEqual(['Ask why is it so now', 16, 16])
    expect(box.focused).toBe(true)
  })

  it('the hook listens on the box for an input method, and stops when the box\'s owner goes', async () => {
    await open('note: ', 6)
    expect(box.listeners).toBe(5)
    await act(async () => { root!.unmount() })
    root = undefined
    expect(box.listeners).toBe(0)
  })
})
