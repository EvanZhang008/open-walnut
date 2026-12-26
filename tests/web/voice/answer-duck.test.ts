/**
 * The answer turns itself down for a moment when the mic hears the beginning of something
 * (web/src/voice/answer-duck.ts, the experiment `voice_answer_dip`): the rule that sets a dip
 * off, the level's envelope (ramps, never a step), and the speaker's one gain every way of
 * playing goes through. With the experiment off no gain is in the path at all. Web Audio and
 * the speech route are fakes; nothing makes a sound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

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

import { AnswerDuck, DUCK_DOWN_S, DUCK_LEAD_S, DUCK_OPTIONS, DUCK_UP_S, DuckGain, dipMs, type DipSample, type DuckOptions } from '../../../web/src/voice/answer-duck'
import { BARGE_IN_OPTIONS, CANCELLED_BARGE_IN_OPTIONS, ECHO_LEARN_MS, VoiceActivity } from '../../../web/src/voice/voice-activity'
import { VoiceSpeaker } from '../../../web/src/voice/voice-speaker'
import { PcmFeed } from '../../../web/src/voice/pcm-feed'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental'

/** The device's own voices, made on it (device-voice.ts reads with no other kind). */
const DEVICE_VOICES = ['en-US', 'zh-CN'].map((lang) => ({ name: '', lang, localService: true }))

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

/** No budget: every dip is free (the rule as it was before the budget), set off by the second loud sample in a row. */
const NO_BUDGET = { windowMs: 10_000, freeDips: Infinity, strictMs: 40, maxDips: Infinity, followMs: 2000 }
const FIXED: DuckOptions = { startMs: 40, depth: 0.35, holdMs: 600, ...NO_BUDGET }
const DIP_MS = dipMs(600)
const LEAD_MS = DUCK_LEAD_S * 1000

/** A rule, what it asked of the speaker, and one sample of an answer being read through a mic the browser cancels the output from. */
const rule = (opts: DuckOptions, { does = true, on = true }: { does?: boolean; on?: boolean } = {}) => {
  const asked: { depth: number; holdMs: number }[] = []
  const duck = new AnswerDuck(opts, on, (depth, holdMs) => { asked.push({ depth, holdMs }); return does })
  const feed = (loudMs: number | null, nowMs: number, more: Partial<DipSample> = {}) => duck.sample({ phase: 'speaking', cancelled: true, talkOver: false, loudMs, nowMs, ...more })
  return { duck, asked, feed }
}

describe('the rule that sets a dip off', () => {
  /** A detector under an answer through a mic the browser cancels the output from, and a rule fed by it, a sample every 50 ms. */
  const underAnswer = (opts: DuckOptions) => {
    const activity = new VoiceActivity(CANCELLED_BARGE_IN_OPTIONS)
    activity.reset(CANCELLED_BARGE_IN_OPTIONS)
    const { asked, feed } = rule(opts)
    let now = 0
    const sample = (mic: number) => {
      activity.push(mic, now, 0.07)
      feed(activity.loudTime, now)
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
    expect(dipMs(DUCK_OPTIONS.holdMs)).toBeLessThan(1000) // wall-clock-ok: a setting's own constants compared; no clock is read
    expect(DUCK_OPTIONS.startMs).toBeGreaterThanOrEqual(0)
    expect(DUCK_OPTIONS.startMs).toBeLessThan(CANCELLED_BARGE_IN_OPTIONS.startMs)
    // Once the free dips are spent it takes more than one loud sample, and still less than the talk-over itself.
    expect(DUCK_OPTIONS.strictMs).toBeGreaterThan(DUCK_OPTIONS.startMs)
    expect(DUCK_OPTIONS.strictMs).toBeLessThan(CANCELLED_BARGE_IN_OPTIONS.startMs)
    // The budget's bound: the dips of one window, each at its whole length, are a quarter of the window at most.
    expect(DUCK_OPTIONS.maxDips * dipMs(DUCK_OPTIONS.holdMs)).toBeLessThanOrEqual(DUCK_OPTIONS.windowMs / 4) // wall-clock-ok: a setting's own constants compared; no clock is read
  })

  it('a dip is not asked for again while it lasts, and the next one starts once it is back up', () => {
    const { duck, asked, feed } = rule(FIXED)
    // Loud all the way through the first dip (down, held, back up): asked once.
    for (let now = 0; now < DIP_MS; now += 50) feed(100, now)
    expect(asked).toHaveLength(1)
    // Back at the full level, and still loud: the second one (it begins the ramp's few milliseconds of lead after its sample).
    feed(100, 850)
    expect(asked).toHaveLength(2)
    expect(duck.report(900)).toEqual({ dips: 2, ms: DIP_MS + 50 - LEAD_MS })
  })

  it('a dip the speaker did not do (nothing of the answer sounds) is not counted, and costs no budget', () => {
    const { duck, asked, feed } = rule(DUCK_OPTIONS, { does: false })
    for (let now = 0; now < 1000; now += 50) expect(feed(0, now)).toBe(false)
    expect(asked).toHaveLength(20)
    expect(duck.report(1000)).toEqual({ dips: 0, ms: 0 })
  })

  it('the report counts the dips and the time below the full level, a dip cut short by the answer ending up to there, and starts over', () => {
    const { duck, feed } = rule(FIXED)
    feed(100, 1000)
    for (let now = 1050; now < 5000; now += 50) feed(null, now)
    feed(100, 5000)
    // The answer is left 200 ms into the second dip.
    expect(duck.report(5200)).toEqual({ dips: 2, ms: DIP_MS + 200 - LEAD_MS })
    expect(duck.report(6000)).toEqual({ dips: 0, ms: 0 })
    // A new answer: a dip starts at once, the one cut short is not "still going".
    feed(100, 6000)
    expect(duck.report(6100)).toEqual({ dips: 1, ms: 100 - LEAD_MS })
  })
})

describe('which samples the rule takes: the whole decision voice mode\'s timer leaves to it', () => {
  /** Loud for two seconds, every sample one that would set a dip off, under the given conditions. */
  const dipsWith = (more: Partial<DipSample>, on = true) => {
    const { duck, asked, feed } = rule(DUCK_OPTIONS, { on })
    const set: boolean[] = []
    for (let now = 0; now < 2000; now += 50) set.push(feed(now % 100 === 0 ? 0 : 50, now, more))
    return { duck, asked, set }
  }

  it('with the experiment on, an answer being read and a mic the browser cancels the output from: it dips', () => {
    const { asked, set, duck } = dipsWith({})
    expect(asked.length).toBeGreaterThan(0)
    expect(set[0]).toBe(true)
    expect(duck.report(2000)!.dips).toBe(asked.length)
  })

  it('with the experiment off nothing is ever asked of the speaker, whatever the samples, and nothing is reported', () => {
    for (const more of [{}, { phase: 'waiting' }, { cancelled: false }, { talkOver: true }]) {
      const { asked, set, duck } = dipsWith(more, false)
      expect(asked).toEqual([])
      expect(set.every((x) => !x)).toBe(true)
      expect(duck.report(2000)).toBeNull()
    }
  })

  it.each(['waiting', 'listening', 'transcribing', 'paused'])('never in the phase %s: only an answer being read dips (the waiting cue is no answer)', (phase) => {
    const { asked, duck } = dipsWith({ phase })
    expect(asked).toEqual([])
    expect(duck.report(2000)).toEqual({ dips: 0, ms: 0 })
  })

  it('never on a mic that hears the speaker', () => {
    const { asked, duck } = dipsWith({ cancelled: false })
    expect(asked).toEqual([])
    expect(duck.report(2000)).toEqual({ dips: 0, ms: 0 })
  })

  it('never at the sample that is the talk-over: the answer is held there, nothing is left to turn down', () => {
    const { asked } = dipsWith({ talkOver: true })
    expect(asked).toEqual([])
  })

  it('a quiet mic never dips', () => {
    const { asked, feed } = rule(DUCK_OPTIONS)
    for (let now = 0; now < 5000; now += 50) feed(null, now)
    expect(asked).toEqual([])
  })
})

describe('the budget: sounds that are no talk-over never keep the answer down', () => {
  /** The share of `ms` an answer was down, fed `loudAt(t)` every 50 ms with nobody ever talking over it. */
  const downShare = (opts: DuckOptions, ms: number, loudAt: (t: number) => number | null) => {
    const { duck, asked, feed } = rule(opts)
    for (let t = 0; t < ms; t += 50) feed(loudAt(t), t)
    const report = duck.report(ms)!
    return { share: report.ms / ms, dips: report.dips, asked }
  }
  /** A key press: one loud sample alone (the first of a count, never a second in a row). */
  const keyEvery = (everyMs: number) => (t: number) => (t % everyMs === 0 ? 0 : null)

  it('one loud sample a second for a minute (typing, a television): the answer is down a quarter of the time at most', () => {
    const { share, dips } = downShare(DUCK_OPTIONS, 60_000, keyEvery(1000))
    expect(share).toBeLessThanOrEqual(0.25)
    // A key press is one loud sample: once the free dips of a window are spent it sets nothing off.
    expect(dips).toBeLessThanOrEqual(Math.ceil(60_000 / DUCK_OPTIONS.windowMs) * DUCK_OPTIONS.freeDips)
    // Without the budget the same minute is mostly quiet: this is what it is there to stop.
    const before = downShare({ ...DUCK_OPTIONS, ...NO_BUDGET }, 60_000, keyEvery(1000))
    expect(before.share).toBeGreaterThan(0.8)
    expect(before.dips).toBe(60)
  })

  it.each([250, 300, 500, 700, 1000])('a key press every %i ms for a minute: down a quarter of the time at most', (every) => {
    expect(downShare(DUCK_OPTIONS, 60_000, keyEvery(every)).share).toBeLessThanOrEqual(0.25)
  })

  it('a sound that never stops being loud (every sample a second one in a row) is bounded too: a quarter of any minute at most', () => {
    const { share, dips } = downShare(DUCK_OPTIONS, 60_000, (t) => (t === 0 ? 0 : 50))
    expect(share).toBeLessThanOrEqual(0.25)
    expect(dips).toBeLessThanOrEqual(6 * DUCK_OPTIONS.maxDips)
    // And no stretch of ten seconds holds more dips than the budget's most.
    const { feed, asked } = rule(DUCK_OPTIONS)
    const at: number[] = []
    for (let t = 0; t < 60_000; t += 50) if (feed(t === 0 ? 0 : 50, t)) at.push(t)
    expect(at).toHaveLength(asked.length)
    for (const t of at) expect(at.filter((x) => x >= t && x < t + DUCK_OPTIONS.windowMs).length).toBeLessThanOrEqual(DUCK_OPTIONS.maxDips)
  })

  it('the free dips spent, one loud sample alone sets nothing off and the second in a row still does', () => {
    const { asked, feed } = rule(DUCK_OPTIONS)
    // Two key presses a second apart: two dips, and nothing followed either.
    expect(feed(0, 0)).toBe(true)
    expect(feed(0, 1000)).toBe(true)
    // A third key press: nothing.
    expect(feed(0, 2000)).toBe(false)
    // Somebody starts to talk: the second loud sample in a row turns the answer down.
    expect(feed(0, 3000)).toBe(false)
    expect(feed(50, 3050)).toBe(true)
    expect(asked).toHaveLength(3)
    // That was the last of the window: nothing more, however loud, until the oldest dip is ten seconds old.
    for (let t = 4000; t < 10_000; t += 50) expect(feed(100, t)).toBe(false)
    // The first dip is out of the window: two are left in it, so the second sample in a row is asked for again.
    expect(feed(0, 10_000)).toBe(false)
    expect(feed(50, 10_050)).toBe(true)
  })

  it('the window passed with no dip in it, the first loud sample sets one off again', () => {
    const { feed } = rule(DUCK_OPTIONS)
    feed(0, 0)
    feed(0, 1000)
    expect(feed(0, 5000)).toBe(false)
    expect(feed(0, 11_000)).toBe(true)
  })

  it('a dip a talk-over followed is not a wasted one: the answer was held, and the budget is as it was', () => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    // Again and again: somebody starts, the answer dips, the talk-over holds it. Never a stricter rule.
    for (let i = 0; i < 6; i++) {
      const t = i * 3000
      expect(feed(0, t)).toBe(true)
      expect(duck.report(t + 600, true)).toEqual({ dips: 1, ms: 600 - LEAD_MS })
    }
    // Held by the sound a dip began for, even when that dip was over by then (the talk-over comes up to 2 s after it).
    expect(feed(0, 20_000)).toBe(true)
    duck.report(20_000 + 1500, true)
    expect(feed(0, 22_000)).toBe(true)
    duck.report(23_000, true)
    expect(feed(0, 24_000)).toBe(true)
  })

  it('a talk-over takes back only the dips just before it: key presses long before it stay counted', () => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    feed(0, 0)
    feed(0, 1000)
    // The person talks over the answer four seconds later: their own dip (the second sample in a row) is taken back.
    expect(feed(50, 5000)).toBe(true)
    duck.report(5600, true)
    // The answer goes on (or the next one is read): the two key presses are still in the window.
    expect(feed(0, 7000)).toBe(false)
    expect(feed(50, 7050)).toBe(true)
  })

  it('an answer read to its end, or stopped, takes nothing back: the room is the same for the next answer', () => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    feed(0, 0)
    feed(0, 1000)
    expect(duck.report(2000)).toEqual({ dips: 2, ms: 2 * DIP_MS })
    // The next answer, three seconds later.
    expect(feed(0, 5000)).toBe(false)
  })

  /**
   * A sound that never stops being loud under an answer, with a hold after `holdsAt` each: the talk-over, a take
   * of 1.5 s, and then either the answer goes on (a noise: the take held no words) or it does not (a person:
   * their words were sent, and what is read next is another answer). When each dip began, over 30 s.
   */
  const dipsWithHolds = (holdsAt: number[], noise: boolean) => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    const at: number[] = []
    let t = 0
    for (const until of [...holdsAt, 30_000]) {
      for (; t < until; t += 50) if (feed(t === 0 ? 0 : 50, t)) at.push(t)
      if (until === 30_000) break
      duck.left({ phase: 'speaking', event: 'barge-in', cancelled: true, nowMs: t })
      t += 1500
      if (noise) duck.wentOn()
    }
    return at
  }
  const mostInAWindow = (at: number[]) => Math.max(...at.map((s) => at.filter((x) => x >= s && x < s + DUCK_OPTIONS.windowMs).length))

  // The review's second round, N1: a hold took back the dips before it at once, before its take said whether a person talked,
  // so a steady noise that held the answer twice gave 9 dips in 10 s instead of 3.
  it('a noise that holds the answer takes no budget back: steady loud samples and two noise holds never give more than the budget\'s dips in any 10 s', () => {
    // The first hold right after the third dip (they began at 0, 850 and 1700 ms), the second two seconds after the answer went on.
    const at = dipsWithHolds([1750, 5250], true)
    expect(at.slice(0, 3)).toEqual([0, 850, 1700])
    expect(mostInAWindow(at)).toBe(DUCK_OPTIONS.maxDips)
    // The three dips before the first hold are counted as begun when they began: none until the oldest is 10 s old.
    expect(at[3]).toBe(10_000)
    // Wherever the two holds fall.
    for (const first of [600, 900, 1750, 2600, 4000]) for (const gap of [1600, 2500, 4000]) expect(mostInAWindow(dipsWithHolds([first, first + gap], true))).toBeLessThanOrEqual(DUCK_OPTIONS.maxDips)
  })

  it('the same two holds by a person whose words were sent take their dips back, as before: the next answer dips at once', () => {
    const at = dipsWithHolds([1750, 5250], false)
    expect(at.slice(0, 6)).toEqual([0, 850, 1700, 3250, 4100, 4950])
    expect(mostInAWindow(at)).toBeGreaterThan(DUCK_OPTIONS.maxDips)
  })

  it('the dips set aside at a hold are dropped once another answer is read or left: nothing said later brings them back', () => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    // A person: two dips, the talk-over, their words are sent (the held answer never goes on).
    feed(0, 0)
    feed(0, 850)
    duck.left({ phase: 'speaking', event: 'barge-in', cancelled: true, nowMs: 1000 })
    // The next answer is read: its first loud sample dips, so those two cost nothing.
    expect(feed(0, 4000)).toBe(true)
    // Nothing is held now: a `wentOn` with no hold before it counts nothing again.
    duck.wentOn()
    expect(feed(0, 5000)).toBe(true)
  })
})

// The review's second round, N3: with these decisions made in voice mode's hook, nothing failed when the hook said
// `held = false` or never passed a sample. They are the rule's now, held here by behaviour; the hook only passes values.
describe('what voice mode passes the rule: each phase it leaves, a held answer going on, each sample of its timer', () => {
  const left = (duck: AnswerDuck, nowMs: number, more: { phase?: string; event?: string; cancelled?: boolean } = {}) => duck.left({ phase: 'speaking', event: 'barge-in', cancelled: true, nowMs, ...more })
  /** Two dips nothing followed, then the answer is left at 1900 ms the given way; answers whether the first loud sample of what is read next dips. */
  const nextDipsAfter = (more: { phase?: string; event?: string; cancelled?: boolean }) => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    feed(0, 0)
    feed(0, 850)
    const report = left(duck, 1900, more)
    return { report, dips: feed(0, 3000) }
  }

  it('a talk-over through a mic the browser cancels the output from: the dips are reported, and the ones just before it cost no budget', () => {
    expect(nextDipsAfter({})).toEqual({ report: { dips: 2, ms: 2 * DIP_MS }, dips: true })
  })

  it.each(['speech-done', 'tap', 'run-stopped', 'speak-failed', 'replay'])('the answer left by %s: reported, and nothing is taken back', (event) => {
    expect(nextDipsAfter({ event })).toEqual({ report: { dips: 2, ms: 2 * DIP_MS }, dips: false })
  })

  it.each([{ phase: 'waiting' }, { phase: 'listening' }, { phase: 'transcribing' }, { cancelled: false }])('leaving %o is no answer read through such a mic: nothing is reported, and nothing changes', (more) => {
    const { duck, feed } = rule(DUCK_OPTIONS)
    feed(0, 0)
    feed(0, 850)
    expect(left(duck, 1900, more)).toBeNull()
    // Still counted, and still in the budget.
    expect(feed(0, 3000)).toBe(false)
    expect(duck.report(4000)).toEqual({ dips: 2, ms: 2 * DIP_MS })
  })

  it('a held answer that goes on counts the dips before its hold again; one that is cut does not', () => {
    const goesOn = (noise: boolean) => {
      const { duck, feed } = rule(DUCK_OPTIONS)
      feed(0, 0)
      feed(0, 850)
      left(duck, 1900)
      if (noise) duck.wentOn()
      return feed(0, 3000)
    }
    expect(goesOn(true)).toBe(false)
    expect(goesOn(false)).toBe(true)
  })

  it('with the experiment off: nothing is reported for any phase left, and a held answer going on does nothing', () => {
    const { duck, asked, feed } = rule(DUCK_OPTIONS, { on: false })
    feed(0, 0)
    expect(left(duck, 1500)).toBeNull()
    duck.wentOn()
    expect(feed(0, 3000)).toBe(false)
    expect(asked).toEqual([])
  })

  // The hook cannot be run in a unit test (the mic, the audio context, the socket), so its side is held the way
  // this repository holds the hook elsewhere: the lines that pass the values, as they are, and nothing decided beside them.
  describe('the hook', () => {
    const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8')

    it('passes every phase it leaves with its event and the mic, and decides nothing of what a hold is', () => {
      expect(hook).toContain('const dips = duckRef.current?.left({ phase: current.phase, event: event.type, cancelled: !!micRef.current?.echoCancelled, nowMs: performance.now() });')
      expect(hook).toContain("...(dips ? { duck: dips } : {})")
      // The rule's own `report(nowMs, held)` is never called from the hook: whether the answer was held is not the hook's to say.
      expect(hook).not.toMatch(/duckRef\.current\??\.report\(/)
    })

    it('passes every sample taken while an answer is read or the session works, after the talk-over is heard', () => {
      expect(hook).toContain('duckRef.current?.sample({ phase: s.phase, cancelled: mic.echoCancelled, talkOver, loudMs: activityRef.current.loudTime, nowMs: now });')
      const timer = hook.slice(hook.indexOf("} else if (s.phase === 'speaking' || s.phase === 'waiting') {"))
      expect(timer.indexOf('duckRef.current?.sample(')).toBeGreaterThan(timer.indexOf('const talkOver = mic.hearTalkOver('))
      expect(timer.indexOf('duckRef.current?.sample(')).toBeLessThan(timer.indexOf('}, SAMPLE_MS);'))
    })

    it('says a held answer goes on only where the speaker went on with one', () => {
      expect(hook).toMatch(/if \(speaker\?\.resume\(\)\) \{[^}]*duckRef\.current\?\.wentOn\(\);\s*\}/)
      expect(hook.match(/\.wentOn\(/g)?.length).toBe(1)
    })

    it('makes one rule a conversation, with the experiment as it is when the conversation opens, and uses it nowhere else', () => {
      expect(hook).toContain("const dips = experimentalOn('voice_answer_dip');")
      expect(hook).toContain('duckRef.current = new AnswerDuck(DUCK_OPTIONS, dips, (depth, holdMs) => speaker.duck(depth, holdMs));')
      // The three calls above, the rule made, and dropped when the conversation closes.
      expect(hook.match(/duckRef\.current/g)?.length).toBe(5)
    })
  })
})

describe('the level: down, held, back up, by ramps only', () => {
  const L = DUCK_LEAD_S

  it('goes down in the ramp time, holds, and is back at the full level by itself', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    expect(level.valueAt(5)).toBe(1)
    level.down(0.35, 0.6, 10)
    expect(p.at(10)).toBeCloseTo(1)
    expect(p.at(10 + L)).toBeCloseTo(1)
    expect(p.at(10 + L + DUCK_DOWN_S)).toBeCloseTo(0.35)
    expect(p.at(10 + L + DUCK_DOWN_S + 0.3)).toBeCloseTo(0.35)
    expect(p.at(10 + L + DUCK_DOWN_S + 0.6 + DUCK_UP_S / 2)).toBeCloseTo(0.675)
    expect(p.at(10 + L + DUCK_DOWN_S + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    expect(p.at(20)).toBe(1)
    // What the level says of itself is what the param plays.
    for (const t of [10, 10.01, 10.03, 10.2, 10.63, 10.7, 10.83, 11]) expect(level.valueAt(t)).toBeCloseTo(p.at(t))
    // Never a step: the steepest change is the ramp down's.
    expect(largestStep(p, 9.9, 11.2)).toBeLessThanOrEqual((1 - 0.35) / DUCK_DOWN_S * 0.001 + 1e-9)
  })

  it('nothing is scheduled at or before the clock as the page read it: the ramp begins a few milliseconds ahead', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    level.down(0.2, 0.6, 3)
    expect(p.events.length).toBeGreaterThan(0)
    expect(Math.min(...p.events.map((e) => e.time))).toBeCloseTo(3 + DUCK_LEAD_S)
    expect(DUCK_LEAD_S).toBeGreaterThanOrEqual(0.003)
    expect(DUCK_LEAD_S).toBeLessThanOrEqual(0.02)
    // A render thread a few milliseconds ahead of that reading still plays the full level, then the whole ramp.
    expect(p.at(3 + DUCK_LEAD_S - 0.001)).toBe(1)
    expect(p.at(3 + DUCK_LEAD_S + DUCK_DOWN_S)).toBeCloseTo(0.2)
    // Again part way down and part way back up: still nothing in the past.
    level.down(0.2, 0.6, 3.01)
    level.down(0.2, 0.6, 3.75)
    expect(p.events.filter((e) => e.time < 3 + DUCK_LEAD_S)).toEqual([])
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
    expect(p.at(L + 0.03 + 0.6 + 0.1)).toBeCloseTo(0.35)
    expect(p.at(0.4 + L + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    // On the way back up (half way: 0.675), asked again: down from where it is when the new ramp begins, not from the top and not by a step.
    const mid = 1.0 + L + DUCK_UP_S / 2
    playTo(mid)
    expect(played.at(-1)).toBeCloseTo(0.675, 1)
    level.down(0.35, 0.6, mid)
    expect(p.at(mid)).toBeCloseTo(0.675)
    expect(p.at(mid + L + DUCK_DOWN_S)).toBeCloseTo(0.35)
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

  it('says it is low from the dip\'s start until a while after it is back up, and never otherwise', () => {
    const p = new SimParam()
    const level = new DuckGain(p)
    expect(level.lowWithin(1, 0.5)).toBe(false)
    level.down(0.2, 0.6, 2)
    const upEnd = 2 + L + DUCK_DOWN_S + 0.6 + DUCK_UP_S
    expect(level.lowWithin(2, 0.5)).toBe(true)
    expect(level.lowWithin(2.4, 0.5)).toBe(true)
    expect(level.lowWithin(upEnd + 0.49, 0.5)).toBe(true)
    expect(level.lowWithin(upEnd + 0.51, 0.5)).toBe(false)
    // Put back to full with nothing sounding: not low.
    level.down(0.2, 0.6, 10)
    level.full(10.2)
    expect(level.lowWithin(10.3, 0.5)).toBe(false)
  })
})

describe('what the room leaks is learned the same with dips and without (voice-activity.ts)', () => {
  /**
   * An answer of 30 s through a room that leaks `LEAK` of what is played, read to its end; `dipEvery`:
   * the answer is turned down to a fifth that often (ms), as the speaker's gain does it. `told`: the
   * detector is told which samples are dipped ones, as voice mode tells it. Answers the room's leak learned.
   */
  const LEAK = 0.3
  const learned = (dipEvery: number | null, told: boolean): number => {
    const p = new SimParam()
    const level = new DuckGain(p)
    // A mic that hears the speaker: there the room's leak is what every answer is judged by.
    const activity = new VoiceActivity(BARGE_IN_OPTIONS)
    for (let t = 0; t < 2000; t += 50) activity.push(0.001, t)
    activity.reset(BARGE_IN_OPTIONS)
    let seed = 7
    for (let t = 0; t < 30_000; t += 50) {
      const s = t / 1000
      if (dipEvery !== null && t >= 1000 && (t - 1000) % dipEvery === 0) level.down(0.2, 0.6, s)
      // A steady output that moves a little from sample to sample (made-up numbers, the same every run), at the gain's level; the mic hears the leak of it.
      seed = (seed * 1103515245 + 12345) % 2147483648
      const out = (0.05 + 0.005 * (seed / 2147483648)) * p.at(s)
      activity.push(out * LEAK, 2000 + t, out, told && level.lowWithin(s, 0.5))
    }
    activity.answerOver('read')
    return activity.levels().roomLeak!
  }

  it('an answer with a dip every two seconds, or with as many as the budget allows, teaches the same leak as one with none', () => {
    const plain = learned(null, true)
    expect(plain).toBeGreaterThan(0.2)
    expect(plain).toBeLessThan(0.4)
    expect(learned(2000, true)).toBeCloseTo(plain, 2)
    // As many dips as the budget ever allows (three in ten seconds).
    expect(learned(Math.ceil(DUCK_OPTIONS.windowMs / DUCK_OPTIONS.maxDips / 50) * 50, true)).toBeCloseTo(plain, 2)
  })

  it('and would teach a lower one if the dipped samples were counted (the output\'s peak kept by the detector trails the dip), as one dip after another showed', () => {
    expect(learned(900, false)).toBeLessThan(learned(null, true) * 0.9)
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
    // The cue: its notes go to the output by its own gain, never through the answer's gain.
    speaker.stop()
    vi.useFakeTimers()
    speaker.waitingCue(true)
    vi.advanceTimersByTime(5_000)
    const cueGains = ctx.gains.slice(1)
    expect(cueGains.length).toBeGreaterThan(0)
    // One swell so far. The first gain is the swell's own; each note's gain goes into it.
    expect(ctx.into(cueGains[0]!.name)).toEqual(['analyser'])
    for (const g of cueGains.slice(1)) expect(ctx.into(g.name)).toEqual([cueGains[0]!.name])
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
    expect(p.at(2 + DUCK_LEAD_S + DUCK_DOWN_S + 0.1)).toBeCloseTo(0.35)
    expect(p.at(2 + DUCK_LEAD_S + DUCK_DOWN_S + 0.6 + DUCK_UP_S)).toBeCloseTo(1)
    // While it is down, and for half a second after, the speaker says so (the detector learns nothing of the room then).
    expect(speaker.dipped()).toBe(true)
    ctx.currentTime = 2 + DUCK_LEAD_S + DUCK_DOWN_S + 0.6 + DUCK_UP_S + 0.4
    expect(speaker.dipped()).toBe(true)
    ctx.currentTime += 0.2
    expect(speaker.dipped()).toBe(false)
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
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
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
    expect(speaker.dipped()).toBe(false)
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
})
