/**
 * Whole sequences of a box that takes dictation while someone types in it, for the rules of
 * web/src/utils/dictation-landing.ts: a seeded run types words a key at a time while drafts,
 * final words and refined finals land, with clicks that move the caret, text the page puts in,
 * compositions (some whose end is never heard) and messages sent; `wrong` says what is wrong
 * with the box at the end.
 *
 * The run drives a Subject. Two are run over the same seeds:
 *   Composer (here): the composer as far as dictation goes, the real functions and an engine's
 *     box, with the few lines between them that are ChatInput's own
 *     (tests/web/dictation-landing.test.ts);
 *   the plain box: the real useBoxDictation and BoxMic under React, with a stand-in box, the
 *     send gate and a stand-in recorder (tests/web/box-dictation-run.test.ts).
 * A subject's events may be asynchronous (React commits, tasks): the run awaits each.
 *
 * Non-ASCII test data is written as escapes: \u4f60\u597d is "hello".
 */
import {
  arrive, boxReplaced, composingSaid, compositionEnded, compositionStarted, followEdit, landRefined, landWords, noDictation, takeSettled,
  waitsForComposition, wordsLeave,
  type Arrival, type BoxFocus, type BoxWrite, type DictationSpan, type Leaving,
} from '../../../web/src/utils/dictation-landing'

export const HELLO = '\u4f60\u597d'

type Awaitable<T> = T | Promise<T>

/** A box that takes dictation, as the run drives it and reads it. */
export interface Subject {
  /** The box's text, and the person's caret in it. */
  readonly text: string
  readonly from: number
  /** The mic is busy: a take is recording or its words are on their way. */
  readonly busy: boolean
  /** The messages that left the box, in the order they went. */
  readonly sent: string[]
  /** Every draft and final words that went into the box, with how often the caret had been put somewhere (a click, a text of the page) by then. */
  readonly landings: Array<{ words: string; puts: number }>
  /** The live draft's place and the last final words': a click inside either is not followed, so the run never clicks there. */
  draftAt(): DictationSpan | null
  lastAt(): DictationSpan | null
  /** Final words wait for the end of a composition. */
  wordsWait(): boolean
  /** The box's words were asked to leave it, and wait for those words. */
  leaveWaits(): boolean
  /**
   * The subject's send waits for a take in flight and goes when that take is over, wherever the
   * person's typing is then (the plain boxes' send gate). The run starts no take while such a
   * send waits: a word typed across that moment goes in two messages, which is the gate's rule
   * and no landing. The composer's model leaves at the end of the composition, take or not.
   */
  readonly sendWaitsForTakes?: boolean
  takeStarts(): Awaitable<void>
  arrival(arrival: Arrival): Awaitable<boolean>
  settled(): Awaitable<void>
  type(letters: string): Awaitable<void>
  click(pos: number): Awaitable<void>
  blur(): Awaitable<void>
  pageInsert(at: number, text: string): Awaitable<void>
  composeStart(): Awaitable<void>
  composeEnd(characters: string, heard?: boolean, endFirst?: boolean): Awaitable<void>
  leave(how: Leaving): Awaitable<boolean>
  press(how: Leaving): Awaitable<boolean>
}

/** What one faulty rule does, so that a run of the model can show it is able to see that fault. */
export interface Fault {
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
export class Composer implements Subject {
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

  /** A take starts: the mic is busy from here. */
  takeStarts(): void { this.busy = true }

  /** The mic is idle again (micSettled). */
  settled(): void { this.busy = false; this.d = takeSettled(this.d) }

  draftAt(): DictationSpan | null { return this.d.span }
  lastAt(): DictationSpan | null { return this.d.last ? { start: this.d.last.start, length: this.d.last.text.length } : null }
  wordsWait(): boolean { return this.d.held.length > 0 }
  leaveWaits(): boolean { return this.d.leaving !== null }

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

/** A small seeded generator (mulberry32). */
export const seeded = (seed: number) => {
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
export const LETTERS = 'nihao'

/**
 * `text`: every message that went and then the box, a line each. `strays`: takes that arrived
 * before a message went and are not in it. `firstPuts`: for each take whose words went into
 * the box, how often the caret had been put somewhere by then (Composer.puts).
 */
export interface Told { text: string; trace: string[]; words: string[]; takes: number; prompts: string[]; compositions: number; strays: string[]; firstPuts: Map<number, number> }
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
export async function run(seed: number, midBox: boolean, c: Subject): Promise<Told> {
  const rand = seeded(seed)
  const pick = (n: number) => Math.floor(rand() * n)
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

  const dictationStep = async (): Promise<boolean> => {
    const roll = pick(10)
    // A take starts between two words. One that starts in the middle of a word and lands before
    // the next key finds a person who did not type during it: its words go in at the caret,
    // which is what someone who stops in a word to dictate asked for, and is no split.
    if (drafts < 0 && toRefine === null && !midWord && !(c.sendWaitsForTakes && c.leaveWaits()) && roll < 3) { take++; drafts = 0; await c.takeStarts(); trace.push('take'); return true }
    if (drafts >= 0 && roll < 5) { drafts++; await c.arrival({ kind: 'draft', words: drafts === 1 ? `d${id(take)}a` : `d${id(take)}a d${id(take)}b` }); trace.push('draft'); return true }
    if (drafts >= 0 && roll < 8) {
      // The stop hands over the words as they stand; the refined ones come later, or never.
      drafts = -1
      await c.arrival({ kind: 'final', words: finalOf(take) })
      arrived.push(take)
      toRefine = pick(3) > 0 ? finalOf(take) : null
      if (toRefine === null) await c.settled()
      trace.push('final')
      return true
    }
    if (toRefine !== null && roll < 6) {
      await c.arrival({ kind: 'refine', words: `r${id(take)}a r${id(take)}b`, provisional: toRefine })
      toRefine = null
      await c.settled()
      trace.push('refine')
      return true
    }
    return false
  }
  /** A place a click may go: at an edge of a word, and not inside the live draft (an edit there is not followed). */
  const clickable = (): number[] => {
    const span = c.draftAt()
    const last = c.lastAt()
    const at: number[] = []
    for (let pos = 0; pos <= c.text.length; pos++) {
      const edge = pos === 0 || pos === c.text.length || /\s/.test(c.text[pos - 1]!) || /\s/.test(c.text[pos]!)
      const inDraft = !!span && pos > span.start && pos < span.start + span.length
      const inLast = !!last && pos > last.start && pos < last.start + last.length
      if (edge && !inDraft && !inLast) at.push(pos)
    }
    return at
  }

  for (let step = 0; step < 140; step++) {
    noteSent()
    if (await dictationStep()) continue
    // The box's words leave it. A send waits for the mic, so never during a take; the person
    // presses it between two words, and one that waited for the mic goes by itself during a
    // composition, when the take's words wait there.
    // Once in a composition: asked again while it waits, a leaving goes at once (the person's second press).
    const waitedForTheMic = !!composingLeft && c.wordsWait() && !c.leaveWaits()
    if (midBox && !c.busy && !pending && c.text.trim() && (waitedForTheMic ? pick(3) === 0 : !composingLeft && pick(14) === 0)) {
      const how = WAYS_OUT[pick(3)]!
      if (waitedForTheMic) await c.leave(how); else await c.press(how)
      trace.push(waitedForTheMic ? `${how} by itself` : how)
      continue
    }
    if (composingLeft) {
      await c.type(composingLeft[0]!)
      composingLeft = composingLeft.slice(1)
      if (!composingLeft) {
        // One end in six is never heard; the engines send the end before or behind the last input event.
        const heard = pick(6) !== 0
        await c.composeEnd(HELLO, heard, pick(2) === 0)
        await c.type(' ')
        trace.push(heard ? 'composed' : 'composed, its end not heard')
      }
      continue
    }
    if (pending) { await c.type(pending[0]!); pending = pending.slice(1); midWord = pending.length > 0; continue }
    const roll = midBox ? pick(10) : 9
    if (roll === 0) { const at = clickable(); await c.click(at[pick(at.length)]!); trace.push(`click ${c.from}`); continue }
    if (roll === 1) {
      const prompt = `P${id(prompts.length)}x `
      prompts.push(prompt.trim())
      // In front of everything (the Schedule prompt), or at the caret (a shortcut).
      await c.pageInsert(pick(2) ? 0 : c.from, prompt)
      trace.push(`page ${prompt.trim()}`)
      continue
    }
    if (roll === 2) { await c.composeStart(); composingLeft = LETTERS; compositions++; trace.push('compose'); continue }
    if (words.length < 12) { const word = `w${id(words.length)}x`; words.push(word); pending = `${word} `; trace.push(word) }
  }
  // Everything still on its way arrives, and what is half typed is typed out.
  while (composingLeft) { await c.type(composingLeft[0]!); composingLeft = composingLeft.slice(1); if (!composingLeft) { await c.composeEnd(HELLO); await c.type(' ') } }
  while (pending) { await c.type(pending[0]!); pending = pending.slice(1) }
  noteSent()
  if (drafts >= 0) { await c.arrival({ kind: 'final', words: finalOf(take) }); arrived.push(take); await c.settled() }
  // The person leaves the box: nothing waits for a composition after that.
  await c.blur()
  noteSent()
  const firstPuts = new Map<number, number>()
  for (const landing of c.landings) {
    const n = Number(landing.words.slice(1, 3))
    if (!firstPuts.has(n)) firstPuts.set(n, landing.puts)
  }
  return { text: [...c.sent, c.text].join('\n'), trace, words, takes: take, prompts, compositions, strays, firstPuts }
}

/** What is wrong with the box at the end of a sequence; empty: nothing. */
export function wrong(told: Told): string[] {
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
export const SEEDS = Array.from({ length: 400 }, (_, i) => 5000 + i)
