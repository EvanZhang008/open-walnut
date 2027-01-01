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
 * And the hook's own lines:
 *
 *   R1  the hook writes the box in the task the words land in, so a key typed before React's
 *       commit is typed into them (tests/web/box-dictation-caret.test.ts holds the caret);
 *   words handed to the owner are on their way until its commit shows them, so its send, which
 *       reads the text it last drew, waits for them (tests/web/box-dictation-run.test.ts runs
 *       the send);
 *   "during a take" is the recorder's answer, not the press on the mic;
 *   a box that becomes another element has no input method composing in it;
 *   a hook that goes hands the words that still wait to the owner's text;
 *   a box that has no selection is given none;
 *   a box that shows another text than the one the hook is given (the quick bar in a search
 *   mode) is not read, not written and not moved.
 *
 * Real React over linkedom. The box is a stand-in that does what an engine does
 * (tests/web/helpers/dictation-box.ts). BoxMic and MicInput around the hook, with the send gate,
 * are run in tests/web/mic-input-submit-waits.test.ts; whole seeded sequences, and the send
 * that waits, in tests/web/box-dictation-run.test.ts.
 *
 * Non-ASCII test data is written as escapes: \u4f60\u597d is "hello", \u4e16\u754c is "world".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { Fragment, createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { StandInBox } from './helpers/dictation-box'

const { useBoxDictation } = await import('../../web/src/hooks/useBoxDictation')
const { noteCaretPut } = await import('../../web/src/utils/caret-put')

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
/** The recorder's answer to "a take records, or its words are on their way". */
let takeRuns = false
/** The mic is pressed and its recorder runs. */
const takeStarts = () => { hook.started(); takeRuns = true }
/** The take is over for the recorder. */
const takeEnds = () => { takeRuns = false; hook.settled() }

/** An input of type email or number: it has no selection. One read is null, one set throws. */
class NoSelectionBox extends StandInBox {
  constructor() {
    super()
    for (const end of ['selectionStart', 'selectionEnd']) Object.defineProperty(this, end, { get: () => null, set: () => {} })
  }
  override setSelectionRange(): void { throw new Error('InvalidStateError: this input element\'s type does not support selection') }
}

/** Run once in the next commit that shows a new text, ahead of the hook's layout effects (Shows is drawn ahead of the mic). */
let inCommit: (() => void) | null = null
/** Run in every commit that draws the mic, behind the hook's layout effects. */
let afterCommit: (() => void) | null = null

/** React writes a box's text before any layout effect runs: so does this, ahead of the hook's. */
function Shows({ text }: { text: string }) {
  useLayoutEffect(() => {
    box.show(text)
    const run = inCommit
    inCommit = null
    run?.()
  }, [text])
  return null
}
/** The box's mic: the hook, on the box as it is at this draw. */
function Mic({ text, setText }: { text: string; setText: (t: string) => void }) {
  const ref = useRef(box as unknown as HTMLTextAreaElement)
  ref.current = box as unknown as HTMLTextAreaElement
  hook = useBoxDictation(ref, text, setText, () => takeRuns)
  useLayoutEffect(() => { afterCommit?.() })
  return null
}
/** The box's owner, with the text. `shows`: the box shows the owner's text (React writes it in the commit); otherwise it shows a text of its own. `mic`: the box has its mic. */
function Owner({ start, shows, mic }: { start: string; shows: boolean; mic: boolean; draw: number }) {
  const [text, setText] = useState(start)
  setOwnerText = setText
  ownerText = text
  return createElement(Fragment, null, shows ? createElement(Shows, { text }) : null, mic ? createElement(Mic, { text, setText }) : null)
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
/** The take's final words, as the recorder hands them over: the words, and with them it is idle again. */
const final = async (words: string) => { await act(async () => { hook.onTranscribe(words); takeEnds() }) }
/** The words of a take stopped mid-sentence: handed over at once, the refined ones still on their way (the recorder stays busy). */
const provisional = async (words: string) => { await act(async () => { hook.onTranscribe(words) }) }
/**
 * The person's key after a dictation's write and before React's commit of it (called inside the
 * act of that write): the box's listeners hear the key, the box holds the letter, its owner
 * hears of the change as its onChange would.
 */
const keyBeforeCommit = (letter: string) => {
  box.emit('keydown', { isComposing: false, keyCode: 0 })
  box.insert(letter)
  box.emit('input', { isComposing: false })
  setOwnerText(box.value)
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (box?.focused ? box : null) })
  Object.assign(dom.document, { hasFocus: () => windowHasFocus })
})

describe('a plain box with someone typing in it while dictated words arrive', () => {
  let root: ReturnType<typeof createRoot> | undefined

  let drawn: { start: string; shows: boolean }
  let draws = 0
  /** The box with `start` in it and the person's caret at `caret`. `other`: the box shows that text instead of the owner's. */
  const open = async (start: string, caret: number, opts: { focused?: boolean; other?: string } = {}) => {
    drawn = { start, shows: opts.other === undefined }
    await act(async () => { root!.render(createElement(Owner, { ...drawn, mic: true, draw: ++draws })) })
    box.show(opts.other ?? start)
    box.caretTo(caret)
    box.focused = opts.focused ?? true
  }
  /** The owner draws again. `mic` false: without the box's mic (the hook goes, the owner and its text stay). */
  const redraw = async (mic = true) => { await act(async () => { root!.render(createElement(Owner, { ...drawn, mic, draw: ++draws })) }) }

  beforeEach(() => {
    frames = []
    windowHasFocus = true
    takeRuns = false
    inCommit = null
    afterCommit = null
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
    takeStarts()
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
    takeStarts()
    await draft('why')
    expect(box.caret, 'the caret was where the words go in: it is behind them').toEqual(['Ask why now', 7, 7])
    box.caretTo(2)
    await draft('why so')
    expect(box.caret, 'a caret put elsewhere stays there').toEqual(['Ask why so now', 2, 2])
  })

  it('R3: the final words of a take with no draft go in behind the word being typed, the caret stays in it, and the next take stands behind this one', async () => {
    await open('note: ', 6)
    takeStarts()
    await type('w')
    await final('why so')
    expect(box.caret, 'behind the word, the caret in it').toEqual(['note: w why so', 7, 7])
    await type('12')
    expect(box.value, 'the word is whole').toBe('note: w12 why so')
    takeStarts()
    await final('and then')
    expect(box.caret, 'the caret is where the first landing left it: the second take goes behind the first, not in front of it').toEqual(['note: w12 why so and then', 25, 25])
  })

  it('R4: words that arrive while an input method composes wait for its end, and land by the text and the caret of that moment', async () => {
    await open('note: ', 6)
    takeStarts()
    composeStart()
    await type('n')
    await draft('why')
    await provisional('why so')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    expect(hook.wordsWait(), 'the final words wait').toBe(true)
    let refined = false
    await act(async () => { refined = hook.onRefine('why is it so', 'why so'); takeEnds() })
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
    takeStarts()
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
    takeStarts()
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
    takeStarts()
    composeStart()
    await type('n')
    await final('one')
    takeStarts()
    await final('two')
    expect(box.value, 'nothing is written under the composition').toBe('note: n')
    await composeEnd(HELLO)
    expect(box.caret).toEqual([`note: ${HELLO} one two`, 16, 16])
  })

  it('R4: a box reset while words wait (sent, or moved to another question): they do not land in what it holds next, and whoever waited for them hears', async () => {
    await open('note: ', 6)
    takeStarts()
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
    takeStarts()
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
    takeStarts()
    await draft('why')
    box.show('Other text')
    await act(async () => { setOwnerText('Other text') })
    await draft('why so')
    expect(ownerText).toBe('Other text why so')
  })

  it('a box drawn with words in it that nobody has been in: the words go behind them', async () => {
    await open('golden', 0, { focused: false })
    takeStarts()
    await final('maroon')
    expect(box.value).toBe('golden maroon')
  })

  it('where somebody put the caret at the start, the words go there', async () => {
    await open('golden', 0)
    noteCaretPut(box)
    takeStarts()
    await final('maroon')
    expect(box.value).toBe('maroon golden')
  })

  it('kept: the final words and their refined ones in one task: the caret is behind the refined words', async () => {
    await open('Ask now', 4, { focused: false })
    takeStarts()
    await act(async () => { hook.onTranscribe('why so'); hook.onRefine('why is it so', 'why so'); takeEnds() })
    expect(box.caret).toEqual(['Ask why is it so now', 16, 16])
    expect(box.focused).toBe(true)
  })

  it('R1: a key typed after the final words landed and before React\'s commit of them is typed into them: the words and the key are both in the box', async () => {
    // Until 2026-12-19 the owner's commit was the first to show the words: the key went into the
    // text from before them, the owner stored that, and the words were gone ('note: x').
    await open('note: ', 6)
    takeStarts()
    await act(async () => { hook.onTranscribe('why is it so'); keyBeforeCommit('x'); takeEnds() })
    expect(box.caret, 'the letter is behind the words').toEqual(['note: why is it sox', 19, 19])
    expect(ownerText, 'and the owner holds what the box shows').toBe('note: why is it sox')
  })

  it('R1: a key typed after a live draft landed and before React\'s commit: the next draft takes the first one\'s place, and the words are in the box once', async () => {
    await open('note: ', 6)
    takeStarts()
    await act(async () => { hook.onDraft('why is'); keyBeforeCommit('x') })
    expect(ownerText, 'the draft and the letter').toBe('note: why isx')
    await draft('why is it')
    expect(ownerText, 'the next draft over the first').toBe('note: why is itx')
    await final('why is it so')
    expect(box.caret).toEqual(['note: why is it sox', 19, 19])
    expect(ownerText).toBe('note: why is it sox')
  })

  it('the send: words handed to the owner are on their way until its commit shows them, and whoever waits for them hears in that commit, not after a while', async () => {
    // Until 2026-12-20 nothing was on its way once the words were handed over. The owner's send
    // reads the text it last drew: pressed before its next commit, it went without the words.
    await open('note: ', 6)
    takeStarts()
    let heard = false
    await act(async () => {
      hook.onTranscribe('why is it so')
      takeEnds()
      expect(hook.wordsWait(), 'handed over, not drawn yet').toBe(true)
      void hook.landed().then(() => { heard = true })
      await new Promise((done) => setTimeout(done, 0))
      expect(heard, 'a task later and no commit yet: no timer lets them go').toBe(false)
    })
    await task()
    expect([hook.wordsWait(), heard, ownerText]).toEqual([false, true, 'note: why is it so'])
  })

  it('the send: words handed over while React commits the ones before them are still on their way after that commit, until the one that shows them', async () => {
    await open('note: ', 6)
    takeStarts()
    const onTheirWay: boolean[] = []
    afterCommit = () => { onTheirWay.push(hook.wordsWait()) }
    inCommit = () => { hook.onTranscribe('and more') }
    await final('why so')
    await task()
    afterCommit = null
    expect(ownerText).toBe('note: why so and more')
    expect(onTheirWay, 'after the commit of the first words, then after the commit of the second').toEqual([true, false])
  })

  it('R2, R3: a take that began with no press on the mic (Retry): what is typed while it runs is typed during the take', async () => {
    // "A take runs" is the recorder's answer. Until 2026-12-19 it was the press on the mic
    // button: a take begun by Retry was none, the words went in at the caret and took it along.
    await open('note: ', 6)
    takeRuns = true
    await type('w')
    await final('why so')
    expect(box.caret, 'behind the word, the caret in it').toEqual(['note: w why so', 7, 7])
    await type('12')
    expect(box.value, 'the word is whole').toBe('note: w12 why so')
  })

  it('a press on the mic that never recorded (voice not set up, the microphone refused): what is typed after it is not typed during a take', async () => {
    // Until 2026-12-19 that press alone said "a take runs", and nothing said it was over: the
    // word typed after it counted as typed during the next take, whose words left the caret in it.
    await open('note: ', 6)
    // The press, and no recorder runs: nothing says the mic is idle again either.
    hook.started()
    await type('abc')
    // A take that does record, with nobody typing: its words take the caret along.
    takeStarts()
    await final('why so')
    expect(box.caret, 'the caret rides to the end of the words: nothing was typed during this take').toEqual(['note: abc why so', 16, 16])
  })

  it('R4: the box becomes another element while an input method composes in it: none composes in the new one, and the words that waited land', async () => {
    await open('note: ', 6)
    takeStarts()
    composeStart()
    await type('n')
    await final('why so')
    expect([box.value, hook.wordsWait()], 'nothing is written under the composition').toEqual(['note: n', true])
    // The row is drawn again with another element for the box: the old one can no longer say that its composition ended.
    const old = box
    box = new StandInBox()
    box.show('note: n')
    box.caretTo(7)
    box.focused = true
    await redraw()
    await task()
    expect(old.listeners, 'the old element is not listened on any more').toBe(0)
    expect(box.caret, 'the words are behind what the person typed, in the new element').toEqual(['note: n why so', 7, 7])
    expect(hook.wordsWait()).toBe(false)
  })

  it('R4: the box\'s mic goes while words wait (its row is closed, its owner stays): they are in the owner\'s text, and whoever waited for them hears', async () => {
    // Until 2026-12-19 the words were dropped, and a send that waited for them waited for good.
    await open('note: ', 6)
    takeStarts()
    composeStart()
    await type('n')
    await final('why so')
    expect(ownerText, 'nothing is written under the composition').toBe('note: n')
    let heard = false
    void hook.landed().then(() => { heard = true })
    await redraw(false)
    expect(ownerText, 'the words went into the text the owner holds').toBe('note: n why so')
    expect([hook.wordsWait(), heard]).toEqual([false, true])
    let after = false
    void hook.landed().then(() => { after = true })
    await act(async () => {})
    expect(after, 'a hook that is gone holds no words to wait for').toBe(true)
  })

  it('R4: asked to let the words go while they wait (the send pressed a second time): they land now, under the composition, in the order they came', async () => {
    await open('note: ', 6)
    takeStarts()
    composeStart()
    await type('n')
    await final('one')
    takeStarts()
    await final('two')
    let went = false
    await act(async () => { went = hook.landNow() })
    expect([went, hook.wordsWait()]).toEqual([true, false])
    expect(ownerText).toBe('note: n one two')
    expect(hook.landNow(), 'with nothing waiting it does nothing').toBe(false)
  })

  it('a box that has no selection (an input of type email or number): a draft and the final words land, and nothing throws', async () => {
    box = new NoSelectionBox()
    await open('a@b', 3)
    takeStarts()
    await draft('why')
    expect(ownerText).toBe('a@b why')
    await final('why so')
    expect([ownerText, box.value]).toEqual(['a@b why so', 'a@b why so'])
    expect(box.focused, 'the final words still take the focus').toBe(true)
  })

  it('the hook listens on the box for an input method, and stops when the box\'s owner goes', async () => {
    await open('note: ', 6)
    expect(box.listeners).toBe(5)
    await act(async () => { root!.unmount() })
    root = undefined
    expect(box.listeners).toBe(0)
  })
})
