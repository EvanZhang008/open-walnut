/**
 * The seeded sequences of tests/web/helpers/dictation-run.ts over the plain boxes' own lines.
 *
 * The run types words a key at a time while drafts, final words and refined finals land, with
 * clicks, text the page puts in, compositions (some whose end is never heard) and messages
 * sent. tests/web/dictation-landing.test.ts drives the composer's lines with it; here it drives
 * what every other plain box runs: the real BoxMic and useBoxDictation under React, and the real
 * send gate (useSendAfterDictation) its owner sends through. Two things are stand-ins: the box,
 * which does what an engine does (tests/web/helpers/dictation-box.ts), and the recorder.
 *
 * What the composer does in a task of its own, the hook does too: after each event the page's
 * timers and frames are run, so the next event finds what a browser would have done by then.
 * A caret that is right after that was placed in the commit that showed the words.
 *
 * Non-ASCII test data is written as escapes (HELLO of the helper is \u4f60\u597d).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { Fragment, createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { Arrival, DictationSpan, Leaving } from '../../web/src/utils/dictation-landing'
import { StandInBox } from './helpers/dictation-box'
import { HELLO, SEEDS, run, wrong, type Subject } from './helpers/dictation-run'

type Outcome = { error: string | null }
interface MicProps {
  onTranscribe: (t: string) => void
  onDraft?: (t: string) => void
  onRefine?: (final: string, provisional: string) => boolean | void
  onSettled?: () => void
  controlRef?: { current: unknown }
}

/** The stand-in recorder: busy while a take records or its words are on their way; whoever waits for its finish hears when the take is over. */
const rec = vi.hoisted(() => ({
  props: null as MicProps | null,
  busy: false,
  waiters: [] as Array<(o: Outcome) => void>,
}))

vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/components/common/MicButton', async () => {
  const React = await import('../../web/node_modules/react/index.js')
  function MicButton(props: MicProps) {
    rec.props = props
    React.useEffect(() => {
      if (!props.controlRef) return
      props.controlRef.current = {
        busy: () => rec.busy,
        finish: () => (rec.busy ? new Promise<Outcome>((resolve) => { rec.waiters.push(resolve) }) : Promise.resolve({ error: null })),
        discard: () => {
          rec.busy = false
          for (const heard of rec.waiters.splice(0)) heard({ error: 'discarded' })
        },
      }
      return () => { props.controlRef!.current = null }
    }, [props.controlRef])
    return React.createElement('button', { type: 'button', className: 'mic-btn' })
  }
  return { MicButton }
})

const { BoxMic } = await import('../../web/src/components/common/BoxMic')
const { useSendAfterDictation, useDictationGroup } = await import('../../web/src/hooks/useSendAfterDictation')
type BoxMicHandle = import('../../web/src/components/common/BoxMic').BoxMicHandle
type DictationControl = import('../../web/src/hooks/useSendAfterDictation').DictationControl

let win: { Event: typeof Event }
let box: StandInBox
let frames: Array<() => void> = []
/** What the owner hands the test: its text and its setter, its send gate, its mic's handle, and whether the box has its mic. */
const owner = { text: '', setText: (_: string) => {}, send: () => {}, leaveWaits: () => false, mic: { current: null as BoxMicHandle | null }, setMic: (_: boolean) => {} }
let sent: string[] = []
let onSent = () => {}
/** What the owner makes of a text the dictation hands it (`held`: the text it holds). The app's owners keep it as handed. */
let ownerTakes = (handed: string, _held: string): string => handed
/** The first half of the composer's seeds: each sequence is a few hundred React commits here. */
const BOX_SEEDS = SEEDS.slice(0, 200)

/**
 * An event of the page, and the turn of the event loop behind it, inside act: every promise
 * chain the event started has run by then (a send that waited goes through the gate's), and
 * what it set is rendered.
 */
const inAct = (event: () => void) => act(async () => {
  event()
  await new Promise<void>((done) => setImmediate(done))
})

/** React writes a box's text before any layout effect runs: so does this, ahead of the mic's. */
function Shows({ text }: { text: string }) {
  useLayoutEffect(() => { box.show(text) }, [text])
  return null
}

/** A box's owner as the app's are: the text in its state, the mic beside the box, the send through the gate. */
function Owner() {
  const [text, setText] = useState('')
  const [hasMic, setMic] = useState(true)
  const ref = useRef(box as unknown as HTMLTextAreaElement)
  // The box as it is at this draw: a test may make it another element.
  ref.current = box as unknown as HTMLTextAreaElement
  const mic = useRef<BoxMicHandle | null>(null)
  const gate = useSendAfterDictation([mic], () => {
    sent.push(text)
    setText('')
    mic.current?.clear()
    onSent()
  })
  owner.text = text
  owner.setText = setText
  owner.send = gate.send
  owner.leaveWaits = gate.isWaiting
  owner.mic = mic
  owner.setMic = setMic
  const handed = (t: string) => setText(ownerTakes(t, text))
  return createElement(Fragment, null, createElement(Shows, { text }), hasMic ? createElement(BoxMic, { boxRef: ref, text, setText: handed, handleRef: mic }) : null)
}

/** The plain box, as the run drives it. */
class PlainBox implements Subject {
  readonly sendWaitsForTakes = true
  landings: Array<{ words: string; puts: number }> = []
  /** How often the caret was put somewhere: a click of the person, a text the page put in. */
  private puts = 0
  /** Final words that arrived and are not in the box yet: they wait for a composition. */
  private coming: string[] = []
  /** The live draft's words and the last final words, while the box holds them. `lastWas`: the words a refined final is to replace, until it has. */
  private draft: string | null = null
  private last: string | null = null
  private lastWas: string | null = null
  constructor(private readonly host: Element) {
    onSent = () => { this.draft = null; this.last = null; this.lastWas = null }
  }

  get text(): string { return box.value }
  get from(): number { return box.selectionStart }
  get busy(): boolean { return rec.busy }
  get sent(): string[] { return sent }
  private place(words: string | null): DictationSpan | null {
    const at = words ? box.value.indexOf(words) : -1
    return at < 0 ? null : { start: at, length: words!.length }
  }
  draftAt(): DictationSpan | null { return this.place(this.draft) }
  lastAt(): DictationSpan | null { return this.place(this.last) ?? this.place(this.lastWas) }
  /** Asked of the mic's handle, as a send asks: with the recorder idle, only words that wait keep it busy. */
  wordsWait(): boolean { return !rec.busy && !!owner.mic.current?.busy() }
  leaveWaits(): boolean { return owner.leaveWaits() }

  /** The page's timers (what waits for the end of a composition lands in one) and frames, until none is left. */
  private async after(): Promise<void> {
    while (vi.getTimerCount() > 0 || frames.length > 0) {
      await inAct(() => {
        vi.runOnlyPendingTimers()
        for (const frame of frames.splice(0)) frame()
      })
    }
    for (const words of [...this.coming]) {
      if (!box.value.includes(words) && !sent.some((message) => message.includes(words))) continue
      this.coming = this.coming.filter((w) => w !== words)
      this.landings.push({ words, puts: this.puts })
      if (box.value.includes(words)) { this.draft = null; this.last = words; this.lastWas = null }
    }
  }

  async takeStarts(): Promise<void> {
    rec.busy = true
    // The press on the mic: BoxMic hears it and tells the hook a take began.
    const press = new win.Event('pointerdown', { bubbles: true })
    Object.assign(press, { button: 0 })
    await inAct(() => { this.host.querySelector('.mic-btn')!.dispatchEvent(press) })
  }

  async arrival(arrival: Arrival): Promise<boolean> {
    let taken = true
    await inAct(() => {
      if (arrival.kind === 'draft') rec.props!.onDraft!(arrival.words)
      else if (arrival.kind === 'final') rec.props!.onTranscribe(arrival.words)
      else taken = rec.props!.onRefine!(arrival.words, arrival.provisional) !== false
    })
    if (arrival.kind === 'draft') {
      // A draft that arrives under a composition is dropped: the one before it stays.
      if (box.value.includes(arrival.words)) { this.draft = arrival.words; this.landings.push({ words: arrival.words, puts: this.puts }) }
    } else if (arrival.kind === 'final') {
      this.coming.push(arrival.words)
    } else if (taken) {
      if (this.coming.includes(arrival.provisional)) this.coming = this.coming.map((w) => (w === arrival.provisional ? arrival.words : w))
      else if (this.last === arrival.provisional) { this.lastWas = arrival.provisional; this.last = arrival.words }
    }
    await this.after()
    return taken
  }

  async settled(): Promise<void> {
    rec.busy = false
    await inAct(() => {
      rec.props!.onSettled?.()
      for (const heard of rec.waiters.splice(0)) heard({ error: null })
    })
    await this.after()
  }

  /** The person's key: the box's listeners hear it, the box holds the letters, they hear the input event, its owner hears the change. */
  async type(letters: string, composing = !!box.composing): Promise<void> {
    box.emit('keydown', { isComposing: composing, keyCode: composing ? 229 : 0 })
    box.insert(letters)
    box.emit('input', { isComposing: composing })
    await inAct(() => { owner.setText(box.value) })
    await this.after()
  }

  async click(pos: number): Promise<void> { box.caretTo(pos); this.puts++ }

  async blur(): Promise<void> {
    box.focused = false
    box.emit('blur')
    await this.after()
  }

  /** The page puts text in for the person (setRangeText, then an input event of its own, which says nothing of an input method), the caret behind it. */
  async pageInsert(at: number, text: string): Promise<void> {
    box.edit(box.value.slice(0, at) + text + box.value.slice(at))
    box.caretTo(at + text.length)
    this.puts++
    box.emit('input')
    await inAct(() => { owner.setText(box.value) })
    await this.after()
  }

  async composeStart(): Promise<void> { box.composeStart(); box.emit('compositionstart') }

  /** The engines send the end before the last input event, which then says "not composing" (WebKit, Firefox), or behind one that says "composing" (Chromium). */
  async composeEnd(characters: string, heard = true, endFirst = false): Promise<void> {
    if (heard && endFirst) box.emit('compositionend')
    box.composeCommit(characters)
    box.emit('input', { isComposing: !endFirst })
    await inAct(() => { owner.setText(box.value) })
    if (heard && !endFirst) box.emit('compositionend')
    await this.after()
  }

  /** The owner's send, through its gate. Whether a message went. */
  async leave(_how: Leaving): Promise<boolean> {
    const before = sent.length
    await inAct(() => { owner.send() })
    await this.after()
    return sent.length > before
  }

  /** The person presses Enter in the box: the key says no input method composes, then the send. */
  async press(how: Leaving): Promise<boolean> {
    box.emit('keydown', { key: 'Enter', isComposing: false, keyCode: 13 })
    return this.leave(how)
  }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  win = dom.window as unknown as { Event: typeof Event }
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

describe('the plain box under whole sequences: words typed while drafts, finals and refined finals land', () => {
  let root: ReturnType<typeof createRoot> | null = null
  let host: Element | null = null

  const open = async (): Promise<PlainBox> => {
    rec.props = null; rec.busy = false; rec.waiters = []
    frames = []
    sent = []
    ownerTakes = (handed) => handed
    box = new StandInBox()
    box.focused = true
    host = document.createElement('div') as unknown as Element
    document.body.appendChild(host as unknown as Node)
    root = createRoot(host)
    await act(async () => { root!.render(createElement(Owner)) })
    return new PlainBox(host)
  }
  const close = async () => {
    if (root) await act(async () => { root!.unmount() })
    ;(host as unknown as { remove: () => void } | null)?.remove()
    root = null; host = null
    vi.clearAllTimers()
  }
  afterEach(close)

  /** The seeds whose sequence left something wrong in the box, each with what and how it came about. */
  const failing = async (midBox: boolean, alsoWrong: (told: Awaited<ReturnType<typeof run>>) => string[] = () => []): Promise<string[]> => {
    const failed: string[] = []
    for (const seed of BOX_SEEDS) {
      const told = await run(seed, midBox, await open())
      await close()
      const bad = [...wrong(told), ...alsoWrong(told)]
      if (bad.length > 0) failed.push(`seed ${seed}: ${bad.join('; ')}\n  ${told.trace.join(' | ')}\n  ${JSON.stringify(told.text)}`)
    }
    return failed
  }

  it(`${BOX_SEEDS.length} seeds, typing where the caret is: every typed word and every take is in the box once, the takes stand in the order they were spoken, and the typed words in the order they were typed`, async () => {
    const failed = await failing(false, (told) => {
      const at = told.words.map((word) => told.text.indexOf(word))
      return at.every((pos, i) => i === 0 || pos >= at[i - 1]!) ? [] : ['the typed words are not in the order they were typed']
    })
    expect(failed.slice(0, 3), `${failed.length} of ${BOX_SEEDS.length} seeds`).toEqual([])
  })

  it(`${BOX_SEEDS.length} seeds with clicks, texts the page puts in, compositions and messages sent: the same (a take goes in front of the one before it only where the caret was put there), no letter of a composition is left, and a take's words go with the message they arrived for`, async () => {
    const failed = await failing(true)
    expect(failed.slice(0, 3), `${failed.length} of ${BOX_SEEDS.length} seeds`).toEqual([])
  })

  it('named: a send that waits for words under a composition, and a take begun meanwhile: one message, with both takes', async () => {
    const c = await open()
    await c.type('before ')
    await c.takeStarts()
    await c.composeStart()
    await c.type('n')
    await c.arrival({ kind: 'final', words: 'one' })
    await c.settled()
    expect(await c.leave('send'), 'not while the input method composes').toBe(false)
    expect([sent, c.text], 'nothing went, nothing was written under the composition').toEqual([[], 'before n'])
    await c.takeStarts()
    await c.composeEnd(HELLO)
    expect(sent, 'the take begun meanwhile is waited for').toEqual([])
    await c.arrival({ kind: 'final', words: 'two' })
    await c.settled()
    expect(sent, 'the message, once, with the characters and both takes').toEqual([`before ${HELLO} one two`])
    expect(c.text).toBe('')
  })

  /** Words that wait for a composition, and a send that waits for them. */
  const sendWaitsForWords = async (): Promise<PlainBox> => {
    const c = await open()
    await c.type('before ')
    await c.takeStarts()
    await c.composeStart()
    await c.type('n')
    await c.arrival({ kind: 'final', words: 'one' })
    await c.settled()
    expect(await c.leave('send'), 'not while the input method composes').toBe(false)
    expect([sent, c.text], 'nothing went, nothing was written under the composition').toEqual([[], 'before n'])
    return c
  }

  it('named: the send pressed a second time while words wait for a composition whose end is never heard: the message goes, with them', async () => {
    // Until 2026-12-19 the second press cancelled the wait, the third waited again, and nothing
    // went until the person typed a key in the box. A leaving waits only once (R4).
    const c = await sendWaitsForWords()
    expect(await c.leave('send'), 'the second press takes the words along').toBe(true)
    expect(sent).toEqual(['before n one'])
    expect(c.text).toBe('')
  })

  it('named (kept): the send pressed a second time while a take still records: the wait is cancelled, and its words land unsent', async () => {
    const c = await open()
    await c.type('before ')
    await c.takeStarts()
    expect(await c.leave('send'), 'the first press waits for the take').toBe(false)
    expect(await c.leave('send'), 'the second cancels the wait').toBe(false)
    await c.arrival({ kind: 'final', words: 'one' })
    await c.settled()
    expect([sent, c.text]).toEqual([[], 'before one'])
  })

  it('named (kept): pressed a second time while words wait and another take records: the wait is cancelled, and nothing is written under the composition', async () => {
    const c = await sendWaitsForWords()
    await c.takeStarts()
    expect(await c.leave('send'), 'the take that records is not hurried: this press cancels').toBe(false)
    expect([sent, c.text, c.leaveWaits()]).toEqual([[], 'before n', false])
  })

  it('named: the box\'s mic goes while a send waits for words under a composition (its row is closed, its owner stays): the words are in the owner\'s text, and the message goes once, with them', async () => {
    // Until 2026-12-19 the words were dropped and the send waited for good.
    await sendWaitsForWords()
    await inAct(() => { owner.setMic(false) })
    await inAct(() => {})
    expect(sent).toEqual(['before n one'])
    expect(owner.text).toBe('')
  })

  // The send reads its owner's text as the owner last drew it. Words the dictation handed over
  // are in that text only after the owner's next commit: until then they are still on their way
  // (the mic's handle is busy, and its finish resolves in the commit that shows the hook's own
  // draw, asked for with every write; no timer, and the box is not read).
  // 2026-12-20, read in WebKit: the press on a send ended a composition whose end was never
  // heard (the box lost the focus), the words that waited landed in the next task, the click
  // came before React drew, and the tier was named without them. Until then a send pressed in
  // that gap went at once with the text from before the words, and the owner's own write after
  // the send (the box emptied) dropped them.

  /** The recorder hands over a take's final words and is idle: what it does in one callback. Call inside an act. */
  const handsOver = (words: string) => {
    rec.props!.onTranscribe(words)
    rec.busy = false
    rec.props!.onSettled?.()
    for (const heard of rec.waiters.splice(0)) heard({ error: null })
  }
  /** What followed from the events before it (a commit, the promises behind it, the gate's own draw) has run. */
  const settle = async () => { for (let i = 0; i < 3; i++) await inAct(() => {}) }
  /** A box with "before " typed in it and a take that records. */
  const taking = async (): Promise<PlainBox> => {
    const c = await open()
    await c.type('before ')
    await c.takeStarts()
    return c
  }

  it('named: the send pressed after a take\'s words were handed over and before the owner drew them: one message, with the words', async () => {
    await taking()
    await inAct(() => {
      handsOver('one')
      expect(owner.mic.current!.busy(), 'the words are on their way until the owner has drawn them').toBe(true)
      owner.send()
      expect(sent, 'nothing goes with the text from before the words').toEqual([])
    })
    await settle()
    expect(sent).toEqual(['before one'])
    expect([owner.text, owner.mic.current!.busy(), owner.leaveWaits()], 'the box is empty, and nothing waits').toEqual(['', false, false])
  })

  it('named: the press on the send ends a composition whose end was never heard, the words that waited land in the next task, and the click comes before the owner drew them: one message, with the words', async () => {
    const c = await taking()
    await c.composeStart()
    await c.type('n')
    await c.arrival({ kind: 'final', words: 'one' })
    await c.settled()
    expect(c.text, 'nothing is written under the composition').toBe('before n')
    await inAct(() => {
      // The press: the box loses the focus, and what waited lands in the task behind that.
      box.focused = false
      box.emit('blur')
      vi.runOnlyPendingTimers()
      expect(box.value, 'the words are in the box').toBe('before n one')
      // The click of the same press.
      owner.send()
      expect(sent, 'nothing goes with the text from before the words').toEqual([])
    })
    await settle()
    expect(sent).toEqual(['before n one'])
    expect([owner.text, owner.leaveWaits()]).toEqual(['', false])
  })

  it('named: the owner keeps its text as it was (React draws nothing for it): the send that waited goes, and waits for nothing', async () => {
    await taking()
    ownerTakes = (_handed, held) => held
    await inAct(() => {
      handsOver('one')
      owner.send()
      expect([sent, owner.leaveWaits()], 'it waits for the commit that shows the hook\'s own draw').toEqual([[], true])
    })
    await settle()
    expect(sent, 'the owner holds what it kept, and that goes').toEqual(['before '])
    expect([owner.mic.current!.busy(), owner.leaveWaits(), vi.getTimerCount()], 'nothing waits, and no timer was needed').toEqual([false, false, 0])
  })

  it('named: the owner cuts the text it is handed (its commit shows another text than the one handed over): the send that waited goes with what the owner holds', async () => {
    await taking()
    ownerTakes = (handed) => handed.slice(0, 9)
    await inAct(() => { handsOver('one'); owner.send() })
    await settle()
    expect(sent).toEqual(['before on'])
    expect([owner.mic.current!.busy(), owner.leaveWaits()]).toEqual([false, false])
  })

  it('named: two takes\' words handed over one behind the other, neither drawn yet, then the send: one message, with both', async () => {
    await taking()
    await inAct(() => {
      rec.props!.onTranscribe('one')
      handsOver('two')
      owner.send()
      expect(sent).toEqual([])
    })
    await settle()
    expect(sent).toEqual(['before one two'])
    expect(owner.leaveWaits()).toBe(false)
  })

  it('named: a key typed while the send waits for the owner\'s draw: one message, with the words and the key', async () => {
    await taking()
    await inAct(() => {
      handsOver('one')
      owner.send()
      // The person's key, before React drew: typed into the words the hook wrote in the box.
      box.emit('keydown', { isComposing: false, keyCode: 0 })
      box.insert('x')
      box.emit('input', { isComposing: false })
      owner.setText(box.value)
    })
    await settle()
    expect(sent).toEqual(['before onex'])
    expect([owner.text, owner.leaveWaits()]).toEqual(['', false])
  })

  it('named: a key typed after the words were handed over and before the owner drew them, then the send: one message, with the words and the key', async () => {
    await taking()
    await inAct(() => {
      handsOver('one')
      box.emit('keydown', { isComposing: false, keyCode: 0 })
      box.insert('x')
      box.emit('input', { isComposing: false })
      owner.setText(box.value)
      owner.send()
    })
    await settle()
    expect(sent).toEqual(['before onex'])
  })

  it('named: the box\'s mic goes before the owner drew the words (its row is closed, its owner stays): the send that waited goes once, with them', async () => {
    await taking()
    await inAct(() => { handsOver('one'); owner.send(); owner.setMic(false) })
    await settle()
    expect(sent).toEqual(['before one'])
    expect([owner.text, owner.leaveWaits()]).toEqual(['', false])
  })

  it('named: the box becomes another element before the owner drew the words: the send that waited goes once, with them', async () => {
    await taking()
    await inAct(() => {
      handsOver('one')
      owner.send()
      // The owner draws its box as another element (a row that became a card): it shows the owner's text.
      box = new StandInBox()
      box.show('before ')
      box.focused = true
    })
    await settle()
    expect(sent).toEqual(['before one'])
    expect([owner.text, owner.mic.current!.busy(), owner.leaveWaits()]).toEqual(['', false, false])
  })

  it('named: the owner goes before it drew the words (its card is closed): nothing is sent, nothing throws, and nothing is left waiting', async () => {
    await taking()
    const mic = owner.mic.current!
    let finished = false
    await inAct(() => {
      handsOver('one')
      owner.send()
      void mic.finish().then(() => { finished = true })
      root!.unmount()
    })
    await settle()
    root = null
    expect([sent, finished, vi.getTimerCount()], 'whoever waited on the mic has heard').toEqual([[], true, 0])
  })

  it('named (kept): with nothing on its way the send goes at the press, in the press', async () => {
    const c = await open()
    await c.type('before ')
    await inAct(() => {
      owner.send()
      expect(sent, 'not a draw later').toEqual(['before '])
    })
  })

  /**
   * A form of rows with a mic each, sent through one gate (useDictationGroup). The rows are
   * stand-ins that answer as BoxMic's handle does: a row whose words wait is busy, asked to
   * let them go it does and stays busy until its owner drew them (its finish resolves then).
   */
  interface Row extends DictationControl { drawn: () => void }
  const rowOf = (state: 'words wait' | 'records' | 'idle'): Row => {
    let now: 'words wait' | 'records' | 'idle' | 'not drawn' = state
    const waiters: Array<(o: Outcome) => void> = []
    return {
      busy: () => now !== 'idle',
      finish: () => (now === 'idle' ? Promise.resolve({ error: null }) : new Promise<Outcome>((resolve) => { waiters.push(resolve) })),
      wordsGoNow: () => {
        if (now !== 'words wait') return false
        now = 'not drawn'
        return true
      },
      drawn: () => { now = 'idle'; for (const heard of waiters.splice(0)) heard({ error: null }) },
    }
  }
  const form = { send: () => {}, waits: () => false }
  const formOf = async (rows: Record<string, Row>): Promise<void> => {
    function Form() {
      const { micOf, group } = useDictationGroup()
      for (const [key, row] of Object.entries(rows)) micOf(key).current = row
      const gate = useSendAfterDictation([group], () => { sent.push('the form') })
      form.send = gate.send
      form.waits = gate.isWaiting
      return null
    }
    await open()
    await act(async () => { root!.render(createElement(Form)) })
  }

  it('named: a form of rows, the send pressed a second time: a row whose words went just now is busy until its owner drew them, and that does not cancel the send', async () => {
    const rows = { a: rowOf('words wait'), b: rowOf('idle') }
    await formOf(rows)
    await inAct(() => { form.send() })
    expect([sent, form.waits()], 'the first press waits for the words').toEqual([[], true])
    await inAct(() => { form.send() })
    expect([sent, form.waits()], 'the second lets them go, and waits for the row\'s owner to draw them').toEqual([[], true])
    await inAct(() => { rows.a.drawn() })
    await settle()
    expect([sent, form.waits()]).toEqual([['the form'], false])
  })

  it('named (kept): a form of rows, the send pressed a second time while another row still records: the words of the first go, and the wait is cancelled', async () => {
    const rows = { a: rowOf('words wait'), b: rowOf('records') }
    await formOf(rows)
    await inAct(() => { form.send() })
    await inAct(() => { form.send() })
    expect(form.waits(), 'the take that records is not hurried: this press cancels').toBe(false)
    await inAct(() => { rows.a.drawn(); rows.b.drawn() })
    await settle()
    expect(sent, 'nothing goes').toEqual([])
  })

  it('named: a take begun by Retry (the recorder runs, and nobody pressed the mic): a word typed while it runs is whole, its caret in it, the words behind it', async () => {
    // Until 2026-12-19 "a take runs" was the press on the mic button, which Retry is not.
    const c = await open()
    await c.type('note: ')
    rec.busy = true
    await c.type('w')
    await c.arrival({ kind: 'final', words: 'why so' })
    await c.settled()
    expect([c.text, c.from], 'behind the word, the caret in it').toEqual(['note: w why so', 7])
    await c.type('12')
    expect(c.text).toBe('note: w12 why so')
  })
})
