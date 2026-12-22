/**
 * The answer turns itself down for a moment when the mic hears the beginning of something
 * (web/src/voice/answer-duck.ts, the experiment `voice_answer_dip`): the rule that sets a dip
 * off, the level's envelope (ramps, never a step), and the speaker's one gain every way of
 * playing goes through. With the experiment off no gain is in the path at all. Web Audio and
 * the speech route are fakes; nothing makes a sound.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Fetch { text: string; signal?: AbortSignal; resolve: () => void; resolveWith: (audio: unknown) => void; reject: (err: Error) => void }
const fetches: Fetch[] = []

vi.mock('../../../web/src/api/voice', () => ({
  speakPiece: (piece: { text: string }, signal?: AbortSignal) => new Promise<unknown>((resolve, reject) => {
    fetches.push({ ...piece, signal, resolve: () => resolve({ audio: new ArrayBuffer(8), readBy: null }), resolveWith: (audio) => resolve({ audio, readBy: null }), reject })
  }),
  SpeakError: class extends Error {
    constructor(message: string, readonly status: number, readonly fallback: boolean, readonly code = '') { super(message) }
  },
  spokenReply: async () => null,
}))

import { AnswerDuck, DUCK_DOWN_S, DUCK_OPTIONS, DUCK_UP_S, DuckGain, type DuckOptions } from '../../../web/src/voice/answer-duck'
import { CANCELLED_BARGE_IN_OPTIONS, ECHO_LEARN_MS, VoiceActivity } from '../../../web/src/voice/voice-activity'
import { VoiceSpeaker } from '../../../web/src/voice/voice-speaker'
import { PcmFeed } from '../../../web/src/voice/pcm-feed'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental'

/**
 * An AudioParam as Web Audio computes it: the value of the last event at or before a time, and a
 * ramp event after that one is a straight line from it. Cancelling drops every event from a time on.
 */
class SimParam {
  events: { kind: 'set' | 'ramp'; value: number; time: number }[] = []
  calls = 0
  setValueAtTime(value: number, time: number) { this.calls++; this.events.push({ kind: 'set', value, time }); return this }
  linearRampToValueAtTime(value: number, time: number) { this.calls++; this.events.push({ kind: 'ramp', value, time }); return this }
  cancelScheduledValues(time: number) { this.calls++; this.events = this.events.filter((e) => e.time < time); return this }
  /** Only the waiting cue's own notes fade this way; the answer's level never does. */
  setTargetAtTime() { return this }
  at(t: number): number {
    let last = { value: 1, time: Number.NEGATIVE_INFINITY }
    for (const e of this.events) {
      if (e.time <= t) { last = e; continue }
      if (e.kind === 'ramp') return last.value + (e.value - last.value) * ((t - last.time) / (e.time - last.time))
      break
    }
    return last.value
  }
}

/** The largest change of the level between two moments a millisecond apart, over a stretch: a step shows as a large one. */
function largestStep(p: SimParam, from: number, to: number): number {
  let worst = 0
  for (let t = from; t < to; t += 0.001) worst = Math.max(worst, Math.abs(p.at(t + 0.001) - p.at(t)))
  return worst
}

const FIXED: DuckOptions = { startMs: 40, depth: 0.35, holdMs: 600, extend: false, maxMs: 3000 }
const EXTENDED: DuckOptions = { ...FIXED, extend: true }
const WHOLE_MS = (DUCK_DOWN_S + DUCK_UP_S) * 1000

describe('the rule that sets a dip off', () => {
  const rule = (opts: DuckOptions, does = true) => {
    const asked: { depth: number; holdMs: number }[] = []
    const duck = new AnswerDuck(opts, (depth, holdMs) => { asked.push({ depth, holdMs }); return does })
    return { duck, asked }
  }

  /** A detector under an answer through a mic the browser cancels the output from, and a rule fed by it, a sample every 50 ms. */
  const underAnswer = (opts: DuckOptions) => {
    const activity = new VoiceActivity(CANCELLED_BARGE_IN_OPTIONS)
    activity.reset(CANCELLED_BARGE_IN_OPTIONS)
    const { duck, asked } = rule(opts)
    let now = 0
    const sample = (mic: number) => {
      activity.push(mic, now, 0.07)
      duck.push(activity.loudTime, now, true)
      now += 50
    }
    return { activity, asked, sample, now: () => now }
  }

  it('the setting shipped: the first loud sample under an answer sets it off, a quiet mic and the half second the leak is measured in never do', () => {
    const { activity, asked, sample, now } = underAnswer(DUCK_OPTIONS)
    // The first half second of an answer: a mic over the level for speech (0.006) there is the leak being measured, never a dip.
    while (now() < ECHO_LEARN_MS) sample(0.008)
    expect(activity.loudTime).toBeNull()
    expect(asked).toEqual([])
    // A quiet mic for a second: nothing.
    for (let i = 0; i < 20; i++) sample(0.0005)
    expect(asked).toEqual([])
    // The first sample over the level for speech: the beginning of something, a quarter second before any talk-over.
    sample(0.03)
    expect(activity.loudTime).toBe(0)
    expect(activity.inSpeech).toBe(false)
    expect(asked).toEqual([{ depth: DUCK_OPTIONS.depth, holdMs: DUCK_OPTIONS.holdMs }])
  })

  it('a setting that waits for the second loud sample in a row: one alone (a click) sets nothing off', () => {
    const { activity, asked, sample, now } = underAnswer(FIXED)
    while (now() < ECHO_LEARN_MS + 500) sample(0.0005)
    sample(0.03)
    expect(activity.loudTime).toBe(0)
    sample(0.0005)
    sample(0.0005)
    expect(asked).toEqual([])
    sample(0.03)
    sample(0.03)
    expect(activity.loudTime).toBe(50)
    expect(asked).toEqual([{ depth: 0.35, holdMs: 600 }])
  })

  it('the setting shipped is within what was measured: a dip of under a second, set off before the talk-over it is there to help', () => {
    expect(DUCK_OPTIONS.depth).toBeGreaterThan(0)
    expect(DUCK_OPTIONS.depth).toBeLessThan(1)
    expect(DUCK_OPTIONS.holdMs).toBeGreaterThanOrEqual(200)
    expect(DUCK_OPTIONS.holdMs + WHOLE_MS).toBeLessThan(1000)
    expect(DUCK_OPTIONS.startMs).toBeGreaterThanOrEqual(0)
    expect(DUCK_OPTIONS.startMs).toBeLessThan(CANCELLED_BARGE_IN_OPTIONS.startMs)
  })

  it('nothing on a mic that hears the speaker', () => {
    const { duck, asked } = rule(FIXED)
    for (let now = 0; now < 2000; now += 50) duck.push(200, now, false)
    expect(asked).toEqual([])
    expect(duck.report(2000)).toEqual({ dips: 0, ms: 0 })
  })

  it('a fixed dip is not asked for again while it lasts, and the next one starts once it is back up', () => {
    const { duck, asked } = rule(FIXED)
    // Loud all the way through the first dip (down, held, back up: 830 ms): asked once.
    for (let now = 0; now < 600 + WHOLE_MS; now += 50) duck.push(100, now, true)
    expect(asked).toHaveLength(1)
    // Back at the full level, and still loud: the second one.
    duck.push(100, 850, true)
    expect(asked).toHaveLength(2)
    expect(duck.report(900)).toEqual({ dips: 2, ms: 600 + WHOLE_MS + 50 })
  })

  it('an extended dip is held down by every sample that would set one off, and ends a hold after the last', () => {
    const { duck, asked } = rule(EXTENDED)
    for (let now = 0; now <= 400; now += 50) duck.push(100, now, true)
    expect(asked).toHaveLength(9)
    expect(asked.every((a) => a.holdMs === 600 && a.depth === 0.35)).toBe(true)
    // Quiet from here: nothing more is asked, and it counts as one dip that lasted until the last ask's way back up.
    for (let now = 450; now <= 3000; now += 50) duck.push(null, now, true)
    expect(asked).toHaveLength(9)
    expect(duck.report(3000)).toEqual({ dips: 1, ms: 400 + 600 + WHOLE_MS })
  })

  it('an extended dip ends at its longest, and no new one starts until the mic was quiet once', () => {
    const opts = { ...EXTENDED, maxMs: 1000 }
    const { duck, asked } = rule(opts)
    for (let now = 0; now <= 4000; now += 50) duck.push(100, now, true)
    // Never held past the longest: the last ask's hold ends there.
    const total = asked.length
    expect(asked.at(-1)!.holdMs).toBeLessThanOrEqual(50)
    expect(total).toBeLessThanOrEqual(1000 / 50 + 1)
    // Quiet once (the loud count ran out), then loud again: a new dip.
    duck.push(null, 4050, true)
    duck.push(100, 4100, true)
    expect(asked).toHaveLength(total + 1)
    expect(duck.report(4150).dips).toBe(2)
  })

  it('a dip the speaker did not do (nothing of the answer sounds) is not counted', () => {
    const { duck, asked } = rule(FIXED, false)
    duck.push(100, 0, true)
    duck.push(100, 50, true)
    expect(asked).toHaveLength(2)
    expect(duck.report(100)).toEqual({ dips: 0, ms: 0 })
  })

  it('the report counts the dips and the time below the full level, a dip cut short by the answer ending up to there, and starts over', () => {
    const { duck } = rule(FIXED)
    duck.push(100, 1000, true)
    for (let now = 1050; now < 5000; now += 50) duck.push(null, now, true)
    duck.push(100, 5000, true)
    // The answer is left 200 ms into the second dip.
    expect(duck.report(5200)).toEqual({ dips: 2, ms: 600 + WHOLE_MS + 200 })
    expect(duck.report(6000)).toEqual({ dips: 0, ms: 0 })
    // A new answer: a dip starts at once, the one cut short is not "still going".
    duck.push(100, 6000, true)
    expect(duck.report(6100)).toEqual({ dips: 1, ms: 100 })
  })
})

describe('the level: down, held, back up, by ramps only', () => {
  it('goes down in the ramp time, holds, and is back at the full level by itself', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    expect(level.valueAt(5)).toBe(1)
    level.down(0.35, 0.6, 10)
    expect(p.at(10)).toBeCloseTo(1)
    expect(p.at(10 + DUCK_DOWN_S)).toBeCloseTo(0.35)
    expect(p.at(10 + DUCK_DOWN_S + 0.3)).toBeCloseTo(0.35)
    expect(p.at(10 + DUCK_DOWN_S + 0.6 + DUCK_UP_S / 2)).toBeCloseTo(0.675)
    expect(p.at(10 + DUCK_DOWN_S + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    expect(p.at(20)).toBe(1)
    // What the level says of itself is what the param plays.
    for (const t of [10, 10.01, 10.03, 10.2, 10.63, 10.7, 10.83, 11]) expect(level.valueAt(t)).toBeCloseTo(p.at(t))
    // Never a step: the steepest change is the ramp down's.
    expect(largestStep(p, 9.9, 11.2)).toBeLessThanOrEqual((1 - 0.35) / DUCK_DOWN_S * 0.001 + 1e-9)
  })

  it('asked again while down it stays down longer, with no new ramp; asked on the way back up it turns from where it is', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    // What is played, a millisecond at a time, as the clock moves (a later ask rewrites only what is still to come).
    // (Whole milliseconds, so a moment an ask is made at is the same number here and there.)
    const played: number[] = []
    let ms = 0
    const playTo = (t: number) => { for (; ms < Math.round(t * 1000); ms++) played.push(p.at(ms / 1000)) }
    level.down(0.35, 0.6, 0)
    playTo(0.4)
    level.down(0.35, 0.6, 0.4)
    // Held from the second ask: still down where the first one would have been half way up.
    expect(p.at(0.03 + 0.6 + 0.1)).toBeCloseTo(0.35)
    expect(p.at(0.4 + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    // On the way back up (half way: 0.675), asked again: down from there, not from the top and not by a step.
    const mid = 1.0 + DUCK_UP_S / 2
    playTo(mid)
    expect(played.at(-1)).toBeCloseTo(0.675, 1)
    level.down(0.35, 0.6, mid)
    expect(p.at(mid)).toBeCloseTo(0.675)
    expect(p.at(mid + DUCK_DOWN_S)).toBeCloseTo(0.35)
    playTo(3)
    expect(played.at(-1)).toBe(1)
    let worst = 0
    for (let i = 1; i < played.length; i++) worst = Math.max(worst, Math.abs(played[i]! - played[i - 1]!))
    expect(worst).toBeLessThanOrEqual((1 - 0.35) / DUCK_DOWN_S * 0.001 + 1e-9)
  })

  it('full level at once, for a sound that starts after a silence; nothing is touched when it was never down', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    level.full(1)
    expect(p.calls).toBe(0)
    level.down(0.2, 0.6, 2)
    level.full(2.3)
    expect(p.at(2.3)).toBe(1)
    expect(p.at(5)).toBe(1)
    expect(level.valueAt(2.4)).toBe(1)
  })
})

// --- the speaker: one gain every way of playing goes through --------------------------------

interface Node { name: string }
class FakeContext {
  state: AudioContextState = 'running'
  currentTime = 0
  destination: Node = { name: 'destination' }
  /** Every connection made, as [from, to]. */
  edges: [string, string][] = []
  gains: { name: string; gain: SimParam }[] = []
  sources: { name: string; onended: (() => void) | null; stopped?: boolean; buffer: unknown }[] = []
  private wire = (name: string) => (to: Node) => { this.edges.push([name, to.name]) }
  createAnalyser() { return { name: 'analyser', fftSize: 2048, connect: this.wire('analyser'), getFloatTimeDomainData(buf: Float32Array) { buf.fill(0.5) } } }
  decodeAudioData() { return Promise.resolve({ duration: 30 }) }
  createBuffer(channels: number, length: number, rate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return { duration: length / rate, getChannelData: (c: number) => data[c]! }
  }
  createBufferSource() {
    const name = `source${this.sources.length}`
    const s = { name, onended: null as (() => void) | null, stopped: false, buffer: null as unknown, connect: this.wire(name), start() {}, stop() { s.stopped = true } }
    this.sources.push(s)
    return s
  }
  createOscillator() { return { name: 'note', type: 'sine', frequency: { value: 0 }, connect: this.wire('note'), start() {}, stop() {}, onended: null } }
  createGain() {
    const name = `gain${this.gains.length}`
    const g = { name, gain: new SimParam(), connect: this.wire(name), disconnect() {} }
    this.gains.push(g)
    return g
  }
  resume() { return Promise.resolve() }
  /** What a node's sound goes into. */
  into(name: string): string[] { return this.edges.filter((e) => e[0] === name).map((e) => e[1]) }
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }
const reply = (...chunks: string[]) => ({ text: chunks.join(' '), language: 'en-US', truncated: false, chunks })

let ctx: FakeContext
let speaker: VoiceSpeaker
const make = (duck: boolean, engine: 'elevenlabs' | 'device' = 'elevenlabs') => {
  ctx = new FakeContext()
  speaker = new VoiceSpeaker(ctx as unknown as AudioContext, engine, undefined, {}, undefined, duck ? { duck: true } : {})
}
/** A piece of decoded bytes starts to sound. */
const playOne = async (text = 'One.') => {
  void speaker.enqueue(reply(text))
  fetches.at(-1)!.resolve()
  await settle()
}

beforeEach(() => { fetches.length = 0 })
afterEach(() => { speaker?.stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the speaker with the answer\'s dips on', () => {
  beforeEach(() => make(true))

  it('decoded bytes and a streamed piece both go through the one gain, the gain into the measured output, the waiting cue past it', async () => {
    const answerGain = ctx.gains[0]!
    expect(ctx.into(answerGain.name)).toEqual(['analyser'])
    expect(ctx.into('analyser')).toEqual(['destination'])
    await playOne()
    expect(ctx.into('source0')).toEqual([answerGain.name])
    // A streamed piece (the local voice).
    speaker.stop()
    void speaker.enqueue(reply('Streamed.'))
    let ctrl!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c } })
    ctrl.enqueue(new Uint8Array(200))
    const feed = new PcmFeed(body, { rate: 1000, channels: 1 }, fetches.at(-1)!.signal)
    await feed.firstAudio
    fetches.at(-1)!.resolveWith(feed)
    await settle()
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.into('source1')).toEqual([answerGain.name])
    // The cue: its notes go straight to the output, never through the answer's gain.
    speaker.stop()
    vi.useFakeTimers()
    speaker.waitingCue(true)
    vi.advanceTimersByTime(10_000)
    const cueGains = ctx.gains.slice(1)
    expect(cueGains.length).toBeGreaterThan(0)
    for (const g of cueGains) expect(ctx.into(g.name)).toEqual(['analyser'])
    expect(ctx.edges.some((e) => e[0] !== 'source0' && e[0] !== 'source1' && e[1] === answerGain.name)).toBe(false)
  })

  it('turns the answer down and back up while a piece sounds; never with nothing of the answer sounding, the cue included', async () => {
    const p = ctx.gains[0]!.gain
    // Nothing plays yet.
    expect(speaker.duck(0.35, 600)).toBe(false)
    // Only the cue plays: it is no answer.
    speaker.waitingCue(true)
    expect(speaker.duck(0.35, 600)).toBe(false)
    expect(p.calls).toBe(0)
    await playOne()
    ctx.currentTime = 2
    expect(speaker.duck(0.35, 600)).toBe(true)
    expect(p.at(2 + DUCK_DOWN_S + 0.1)).toBeCloseTo(0.35)
    expect(p.at(2 + DUCK_DOWN_S + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    // The output is still measured (after the gain, so at the level played), and the read position is the speaker's own.
    expect(speaker.outputLevel()).toBeGreaterThan(0)
    expect(speaker.reading()?.text).toBe('One.')
  })

  it('a hold while down keeps the answer and its place, and the resumed answer starts at the full level', async () => {
    const p = ctx.gains[0]!.gain
    await playOne('One two three four five six.')
    ctx.currentTime = 10
    speaker.duck(0.2, 600)
    ctx.currentTime = 10.2
    expect(p.at(10.2)).toBeCloseTo(0.2)
    const heardBefore = speaker.heard()
    expect(speaker.hold()).toBe(true)
    // The sound stopped, so the level is back at once (no step can be heard), and stays there.
    expect(p.at(10.2)).toBe(1)
    expect(p.at(10.5)).toBe(1)
    expect(speaker.heard()).toBe(heardBefore)
    expect(speaker.reading()?.text).toBe('One two three four five six.')
    expect(speaker.resume()).toBe(true)
    fetches.at(-1)!.resolve()
    await settle()
    expect(ctx.into(ctx.sources.at(-1)!.name)).toEqual([ctx.gains[0]!.name])
    expect(p.at(ctx.currentTime)).toBe(1)
    expect(p.at(ctx.currentTime + 1)).toBe(1)
  })

  it('stop while down, and an answer that ended while down: what plays next is at the full level', async () => {
    const p = ctx.gains[0]!.gain
    await playOne()
    ctx.currentTime = 1
    speaker.duck(0.2, 600)
    speaker.stop()
    expect(p.at(1)).toBe(1)
    // An answer that runs out part way through a dip.
    const done = speaker.enqueue(reply('Two.'))
    fetches.at(-1)!.resolve()
    await settle()
    ctx.currentTime = 5
    speaker.duck(0.2, 600)
    ctx.currentTime = 5.1
    ctx.sources.at(-1)!.onended?.()
    expect(await done).toBe('done')
    expect(p.at(5.1)).toBeCloseTo(0.2)
    await playOne('Three.')
    expect(p.at(5.1)).toBe(1)
    expect(p.at(5.4)).toBe(1)
  })

  it('the device\'s own voice has no gain of ours: nothing is done', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; voice = null; constructor(public text: string) {} })
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => [] })
    make(true, 'device')
    void speaker.enqueue(reply('Said by the device.'))
    await settle()
    expect(speaker.outputLevel()).toBeNull()
    expect(speaker.duck(0.35, 600)).toBe(false)
    expect(ctx.gains[0]!.gain.calls).toBe(0)
  })
})

describe('with the experiment off', () => {
  beforeEach(() => make(false))

  it('no gain is in the answer\'s path: every piece goes straight into the measured output, as before', async () => {
    // No gain is made for the answer (the cue makes its own, one per note, only while it chimes).
    expect(ctx.gains).toHaveLength(0)
    expect(ctx.edges).toEqual([['analyser', 'destination']])
    await playOne()
    expect(ctx.into('source0')).toEqual(['analyser'])
    expect(ctx.gains).toHaveLength(0)
  })

  it('asked to turn down, it does nothing and says so', async () => {
    await playOne()
    expect(speaker.duck(0.2, 600)).toBe(false)
    expect(ctx.gains).toHaveLength(0)
    expect(speaker.hold()).toBe(true)
    expect(speaker.resume()).toBe(true)
    fetches.at(-1)!.resolve()
    await settle()
    expect(ctx.into(ctx.sources.at(-1)!.name)).toEqual(['analyser'])
  })
})

describe('the switch', () => {
  it('is off by default, and "Every experiment on" does not turn it on', () => {
    const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === 'voice_answer_dip')!
    expect(feature.default).toBe(false)
    expect(experimentalEnabled({}, 'voice_answer_dip')).toBe(false)
    expect(experimentalEnabled({ every_experiment: true }, 'voice_answer_dip')).toBe(false)
    expect(experimentalEnabled({ voice_answer_dip: true }, 'voice_answer_dip')).toBe(true)
  })

  it('voice mode builds the gain and the rule only under it, and feeds the rule only while an answer is read', () => {
    const hook = fs.readFileSync(path.resolve(import.meta.dirname, '../../../web/src/hooks/useVoiceConversation.ts'), 'utf8')
    // Read once, where the speaker is made.
    expect(hook.match(/experimentalOn\('voice_answer_dip'\)/g)).toHaveLength(1)
    expect(hook).toMatch(/\.\.\.\(dips \? \{ duck: true \} : \{\}\)/)
    expect(hook).toMatch(/duckRef\.current = dips \? new AnswerDuck\(/)
    // Every `new AnswerDuck` and every `duck: true` in the hook is one of those two.
    expect(hook.match(/new AnswerDuck\(/g)).toHaveLength(1)
    expect(hook.match(/duck: true/g)).toHaveLength(1)
    // Fed in the `speaking` phase only (the waiting cue is no answer), with whether the browser cancels the output from this mic.
    expect(hook).toMatch(/s\.phase === 'speaking'\) duckRef\.current\?\.push\(activityRef\.current\.loudTime, now, mic\.echoCancelled\)/)
    // No page variable or other side door names a setting.
    expect(hook).not.toMatch(/globalThis|window\./)
  })
})
