/**
 * The quick bar's take (web/src/components/quickbar/useQuickTake.ts) over the plain boxes' hook
 * (useBoxDictation): the lines that are the bar's own.
 *
 *   The box is the dictation's only while it holds the message. In a search or a question it
 *   holds the query, and the words of a take still being written out go to the message alone.
 *   2026-12-19: the hook told a box that shows another text by reading it, and an empty query
 *   is equal to an empty message: once the hook wrote its box itself, those words were written
 *   into the query box, which took the focus, and a key typed before React's commit made them
 *   the query. The bar hands the hook no box outside the message now.
 *
 *   "A take runs" is the recorder's own answer (its isBusy): a word typed while the take is
 *   written out is typed during it.
 *
 *   The take's end reads the box for the send only once words that wait for an input method
 *   are in it.
 *
 *   The bar's own send (Enter with no take running, the key during the count, the count's own
 *   end) reads the text the bar last drew, so it waits for words of the message that are still
 *   on their way to it: a send gate over the hook's `wordsWait` and `landed`, which the take
 *   hands the bar as `sendNow` and its count ends in. 2026-12-20: a plain Enter and the count's
 *   timer called the bar's send at once. Coming after words that had waited for an input method
 *   landed, or after a refined final came, and before React drew them, the message went without
 *   them and the emptied box dropped them.
 *
 * Real React over linkedom, the real useQuickTake and useBoxDictation. Two things are stand-ins:
 * the box, which does what an engine does (tests/web/helpers/dictation-box.ts), and the recorder
 * (useSpeechToText). The owner is the bar's shape: the message and the query in its state, one
 * box for both, the mode as of now in a ref.
 *
 * Non-ASCII test data is written as escapes: \u4f60\u597d is "hello".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { StandInBox } from './helpers/dictation-box'

type Outcome = { error: string | null }
interface RecorderProps {
  onTranscribe: (t: string) => void
  onDraft?: (t: string) => void
  onRefine?: (final: string, provisional: string) => boolean | void
}

/** The stand-in recorder: it records, then its words are on their way, then it is idle; whoever waits for its finish hears when the take is over. */
const rec = vi.hoisted(() => ({
  props: null as RecorderProps | null,
  recording: false,
  transcribing: false,
  redraw: () => {},
  waiters: [] as Array<(o: Outcome) => void>,
}))

vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/hooks/useSttStatus', () => ({
  useSttStatus: () => ({ isLoading: false, isConfigured: true, isAvailable: true }),
  sttBlocksMic: () => false,
}))
vi.mock('@/components/quickbar/quickbar-voice', () => ({ rememberVoice: () => {}, voiceLeftOn: () => false }))
vi.mock('@/hooks/useSpeechToText', async () => {
  const React = await import('../../web/node_modules/react/index.js')
  function useSpeechToText(props: RecorderProps) {
    rec.props = props
    const [, draw] = React.useState(0)
    rec.redraw = () => draw((n: number) => n + 1)
    const stopped = () => {
      if (!rec.recording) return
      rec.recording = false
      rec.transcribing = true
      rec.redraw()
    }
    return {
      isSupported: true,
      isRecording: rec.recording,
      isTranscribing: rec.transcribing,
      micOpening: false,
      micLive: rec.recording,
      level: 0,
      error: null,
      silenceWarning: null,
      draftNotice: null,
      isBusy: () => rec.recording || rec.transcribing,
      toggleRecording: () => {
        if (rec.recording) { stopped(); return }
        rec.recording = true
        rec.redraw()
      },
      finishRecording: () => {
        stopped()
        return rec.transcribing ? new Promise<Outcome>((resolve) => { rec.waiters.push(resolve) }) : Promise.resolve({ error: null })
      },
      discardRecording: () => {
        rec.recording = false
        rec.transcribing = false
        rec.redraw()
        for (const heard of rec.waiters.splice(0)) heard({ error: 'discarded' })
      },
    }
  }
  return { useSpeechToText }
})

const { useQuickTake, SEND_COUNTDOWN_MS } = await import('../../web/src/components/quickbar/useQuickTake')

const HELLO = '\u4f60\u597d'
type Mode = 'send' | 'tasks'

let box: StandInBox
let frames: Array<() => void> = []
/** What the bar hands the test: its message and its query, its take, and its switch of what the box is for. */
const bar = {
  text: '',
  query: '',
  mode: 'send' as Mode,
  setText: (_: string) => {},
  setQuery: (_: string) => {},
  enter: (_: Mode) => {},
  /** The bar's send, as QuickBar.tsx's is: it reads the text the bar last drew. */
  send: () => {},
  take: null as ReturnType<typeof useQuickTake> | null,
}
let sent: string[] = []

/**
 * An event of the page, and the turn of the event loop behind it, inside act: every promise
 * chain the event started has run by then, and what it set is rendered.
 */
const inAct = (event: () => void) => act(async () => {
  event()
  await new Promise<void>((done) => setImmediate(done))
})

/** React writes a box's text before any layout effect runs: so does this, ahead of the take's. */
function Shows({ value }: { value: string }) {
  useLayoutEffect(() => { box.show(value) }, [value])
  return null
}

/** The bar as QuickBar.tsx holds its take: one box, the message or (in a search) the query in it. */
function Bar() {
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<Mode>('send')
  const modeNow = useRef<Mode>('send')
  const boxRef = useRef(box as unknown as HTMLTextAreaElement)
  const enter = (next: Mode) => {
    if (next !== 'send') take.drop()
    modeNow.current = next
    setMode(next)
    setQuery('')
  }
  const take = useQuickTake({
    boxRef,
    text,
    setText,
    hasPictures: false,
    inSend: () => modeNow.current === 'send',
    toSend: () => enter('send'),
    onScreen: () => true,
    address: (value) => ({ to: null, words: value }),
    onNewMessage: () => {},
    send: () => bar.send(),
    setNotice: () => {},
  })
  const send = () => {
    sent.push(bar.text)
    bar.take!.sent()
    setText('')
  }
  Object.assign(bar, { text, query, mode, setText, setQuery, enter, send, take })
  return createElement(Shows, { value: mode === 'send' ? text : query })
}

/** The page's frames and its timers up to `ms` from now, until none of those is left. */
const after = async (ms = 100) => {
  await inAct(() => {
    vi.advanceTimersByTime(ms)
    for (const frame of frames.splice(0)) frame()
  })
  await inAct(() => { for (const frame of frames.splice(0)) frame() })
}

/** The person's key: the box's listeners hear it, the box holds the letters, they hear the input event, the bar hears the change for what the box holds. */
const key = (letters: string, composing = !!box.composing) => {
  box.emit('keydown', { isComposing: composing, keyCode: composing ? 229 : 0 })
  box.insert(letters)
  box.emit('input', { isComposing: composing })
  if (bar.mode === 'send') bar.setText(box.value)
  else bar.setQuery(box.value)
}
const type = async (letters: string, composing?: boolean) => {
  await inAct(() => key(letters, composing))
  await after(0)
}
/** The recorder hands over the take's words and is idle again. */
const wordsCome = (words: string) => {
  rec.props!.onTranscribe(words)
  rec.transcribing = false
  rec.redraw()
  for (const heard of rec.waiters.splice(0)) heard({ error: null })
}
/**
 * Enter in the bar with no take running, as QuickBar.tsx's key handler does it: the count stops
 * and the take's `sendNow` is asked. Until 2026-12-20 the handler called the bar's send at once:
 * a take that has no `sendNow` is that code, and this runs what it ran. Call inside an act.
 */
const enterNow = () => {
  bar.take!.stopCount()
  const sendNow = (bar.take as { sendNow?: () => void }).sendNow
  if (sendNow) sendNow()
  else bar.send()
}
const takeStarts = () => inAct(() => { bar.take!.startTake() })
/** The take stopped as Esc and the mic's key stop it: its words stay in the box, no count follows. */
const takeStopsQuietly = () => inAct(() => { bar.take!.switchVoice(false) })
/** The take ended as its button ends it ("done speaking"): its words count down to the send. */
const takeEndsForTheSend = () => inAct(() => { void bar.take!.finishTake() })

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(dom.document, { hasFocus: () => true })
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (box?.focused ? box : null) })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.document,
    Element: (dom.window as unknown as { Element: unknown }).Element,
    Node: (dom.window as unknown as { Node: unknown }).Node,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => { frames.push(run); return frames.length },
    cancelAnimationFrame: () => {},
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

describe('the quick bar\'s take: dictated words and the one box the bar has', () => {
  let root: ReturnType<typeof createRoot> | null = null
  let host: Element | null = null

  beforeEach(async () => {
    rec.props = null; rec.recording = false; rec.transcribing = false; rec.waiters = []
    frames = []
    sent = []
    box = new StandInBox()
    box.focused = true
    host = document.createElement('div') as unknown as Element
    document.body.appendChild(host as unknown as Node)
    root = createRoot(host)
    await act(async () => { root!.render(createElement(Bar)) })
  })
  afterEach(async () => {
    if (root) await act(async () => { root!.unmount() })
    ;(host as unknown as { remove: () => void } | null)?.remove()
    root = null; host = null
    vi.clearAllTimers()
  })

  /** A take in an empty message, stopped, its words still on their way, and the bar turned to a search with nothing typed yet. */
  const searchWhileWordsAreWrittenOut = async () => {
    await takeStarts()
    await takeStopsQuietly()
    await inAct(() => { bar.enter('tasks') })
    expect([bar.mode, bar.text, bar.query, box.value], 'a search, the query and the message both empty').toEqual(['tasks', '', '', ''])
    box.placed = []
  }

  it('a search with nothing typed yet, and the words of the take before it arrive: they are the message\'s alone, and a key typed before React draws is the query\'s alone', async () => {
    // Until this fix the words were written into the query box (an empty query reads as the
    // empty message), and the key then made "why sox" the query.
    await searchWhileWordsAreWrittenOut()
    await inAct(() => {
      wordsCome('why so')
      expect(box.caret, 'nothing of the message is in the query box').toEqual(['', 0, 0])
      key('x')
    })
    expect([bar.query, bar.text, box.value]).toEqual(['x', 'why so', 'x'])
    expect(box.placed, 'no caret was placed in the query').toEqual([])
    await after()
    // Back to the message: it holds the words.
    await inAct(() => { bar.enter('send') })
    expect([bar.mode, box.value]).toEqual(['send', 'why so'])
  })

  it('the same with the person elsewhere (on a result): the query box does not take the focus when the message\'s words arrive', async () => {
    await searchWhileWordsAreWrittenOut()
    box.focused = false
    await inAct(() => {
      wordsCome('why so')
      expect([box.value, box.focused], 'not written, not focused').toEqual(['', false])
    })
    expect([bar.query, bar.text]).toEqual(['', 'why so'])
  })

  it('a word typed while the take is written out (the recorder says a take runs): it stays whole, its caret in it, the words behind it', async () => {
    await type('b ')
    await takeStarts()
    await takeStopsQuietly()
    await type('w')
    await inAct(() => { wordsCome('why so') })
    await after()
    expect(box.caret, 'behind the word, the caret in it').toEqual(['b w why so', 3, 3])
    await type('12')
    expect(box.value).toBe('b w12 why so')
    expect(sent, 'a take stopped quietly sends nothing').toEqual([])
  })

  it('the take ended for the send while an input method composes: the count starts only once the words are in the box, and the message goes with them', async () => {
    await takeStarts()
    box.composeStart()
    box.emit('compositionstart')
    await type('n', true)
    await takeEndsForTheSend()
    await inAct(() => { wordsCome('why so') })
    await after()
    expect([box.value, bar.take!.countdownAt, sent], 'nothing is written under the composition, and nothing counts down').toEqual(['n', null, []])
    // The input method commits: its last input event still says "composing", then its end is heard.
    box.composeCommit(HELLO)
    box.emit('input', { isComposing: true })
    await inAct(() => { bar.setText(box.value) })
    box.emit('compositionend')
    await after()
    expect(box.value, 'the words are behind the characters').toBe(`${HELLO} why so`)
    expect(bar.take!.countdownAt, 'the count runs now').not.toBeNull()
    await after(SEND_COUNTDOWN_MS)
    expect(sent, 'one message, with the characters and the words').toEqual([`${HELLO} why so`])
  })

  it('Enter after words that waited for an input method landed and before the bar drew them: one message, with the words', async () => {
    await takeStarts()
    box.composeStart()
    box.emit('compositionstart')
    await type('n', true)
    await takeStopsQuietly()
    await inAct(() => { wordsCome('why so') })
    await after()
    expect([box.value, sent], 'nothing is written under the composition').toEqual(['n', []])
    box.composeCommit(HELLO)
    box.emit('input', { isComposing: true })
    await inAct(() => { bar.setText(box.value) })
    await inAct(() => {
      // The input method's end is heard, and the words that waited land in the task behind it.
      box.emit('compositionend')
      vi.advanceTimersByTime(0)
      expect(box.value, 'the words are in the box, which the hook writes itself').toBe(`${HELLO} why so`)
      // Enter, before React drew them.
      enterNow()
      expect(sent, 'nothing goes with the text from before the words').toEqual([])
    })
    await after()
    expect(sent, 'one message, with the characters and the words').toEqual([`${HELLO} why so`])
    expect([bar.text, bar.take!.countdownAt], 'the box is empty and nothing counts down').toEqual(['', null])
  })

  it('Enter after a refined final came and before the bar drew it: the message goes with the refined words', async () => {
    await type('b ')
    await takeStarts()
    await takeStopsQuietly()
    await inAct(() => { wordsCome('why so') })
    await after()
    expect(box.value).toBe('b why so')
    await inAct(() => {
      rec.props!.onRefine!('why so slow', 'why so')
      enterNow()
      expect(sent, 'nothing goes with the words from before the refined ones').toEqual([])
    })
    await after()
    expect(sent).toEqual(['b why so slow'])
  })

  it('a refined final comes during the count, and the count ends before the bar drew it: the message goes with the refined words', async () => {
    await type('b ')
    await takeStarts()
    await takeEndsForTheSend()
    await inAct(() => { wordsCome('why so') })
    await after()
    expect([box.value, sent], 'the words are in the box and nothing is sent yet').toEqual(['b why so', []])
    expect(bar.take!.countdownAt, 'the count runs').not.toBeNull()
    await inAct(() => {
      // The refined final is handed to the bar, and the count ends before React drew it.
      rec.props!.onRefine!('why so slow', 'why so')
      vi.advanceTimersByTime(SEND_COUNTDOWN_MS)
      expect(sent, 'nothing goes with the words from before the refined ones').toEqual([])
    })
    await after()
    expect(sent, 'one message, with the refined words').toEqual(['b why so slow'])
    expect([bar.text, bar.take!.countdownAt], 'the box is empty and nothing counts down').toEqual(['', null])
  })

  it('kept: Enter with nothing on its way sends at the press', async () => {
    await type('hello')
    await inAct(() => {
      enterNow()
      expect(sent, 'in the press, not a draw later').toEqual(['hello'])
    })
  })
})
