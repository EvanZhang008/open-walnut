/**
 * The numbers the log gets about an answer that a sound held (web/src/voice/hold-numbers.ts): what
 * the loud stretch that set the hold off was made of, and what the take that held the answer heard.
 *
 * The class this guards: an answer read aloud gave way to a sound and went on by itself a moment
 * later with nothing sent, and the log could not say whether a person had made a sound or the
 * answer's own echo had. The rows say it now, in numbers and true or false, and never in a sound
 * or a word: a field that could hold a word of the take or of the answer fails here.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HeldTake, LoudStretch, type FiredNumbers, type HeldNumbers } from '../../../web/src/voice/hold-numbers'
import { TakeSound } from '../../../web/src/voice/take-sound'
import { CANCELLED_BARGE_IN_OPTIONS, CANCELLED_ROOM_LEAK, CANCELLED_WAITING_OPTIONS, VoiceActivity } from '../../../web/src/voice/voice-activity'

/** A sample every 50 ms on a clock of its own, under an output of the level `out`; the events, each with its time. */
function room(v: VoiceActivity) {
  let t = 0
  const events: string[] = []
  const hear = (mic: number, ms: number, out: number, dipped = false) => {
    for (let i = 0; i < ms / 50; i++) {
      t += 50
      const e = v.push(mic, t, out, dipped)
      if (e) events.push(`${e}@${t}`)
    }
  }
  return { hear, events }
}

/** A mic the browser cancels the output from, in a room it is taken to leak next to nothing in. */
const cancelled = (opts = CANCELLED_BARGE_IN_OPTIONS) => {
  const v = new VoiceActivity(opts)
  v.forgetRoom(CANCELLED_ROOM_LEAK)
  return v
}

/** The answer at a steady level, and what the mic reads of it once the browser has cancelled it. */
const OUT = 0.2
const CANCELLED_ECHO = 0.004

describe('the loud stretch that began speech over an answer', () => {
  it('nothing counted yet, and nothing after a reset', () => {
    const v = cancelled()
    expect(v.fired()).toBeNull()
    const { hear, events } = room(v)
    hear(CANCELLED_ECHO, 500, OUT)
    hear(0.03, 300, OUT)
    expect(events).toEqual(['speech-start@800'])
    expect(v.fired()).not.toBeNull()
    v.reset()
    expect(v.fired()).toBeNull()
  })

  it('a steady echo that comes through after the measure: every sample loud, at one level, as long as the rule asks', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    // The half second in which the leak is measured: the browser takes nearly all of the answer out.
    hear(CANCELLED_ECHO, 500, OUT)
    // Then it lets the answer through, far over what was measured.
    hear(0.03, 300, OUT)
    expect(events).toEqual(['speech-start@800'])
    const fired = v.fired()!
    expect(fired).toMatchObject({ ms: 250, loud: 6, quiet: 0, loudMean: 0.03, loudPeak: 0.03, outMean: OUT, dipped: 0, soundMs: 750, leakMeasured: 0.02, leakUsed: 0.02, jumped: false, onset: false })
    // The level to pass rose a little with each sample (the steady level under the answer is followed).
    expect(fired.levelMean).toBeCloseTo(0.0126, 3)
    expect(fired.loudMean).toBeGreaterThan(fired.levelMean)
  })

  it('a short loud sound is no stretch that begins speech, and what follows is counted from its own first sample', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    hear(CANCELLED_ECHO, 500, OUT)
    hear(CANCELLED_ECHO, 200, OUT)
    // A click: two samples, then the answer alone again until what it counted is spent.
    hear(0.05, 100, OUT)
    hear(CANCELLED_ECHO, 250, OUT)
    expect(events).toEqual([])
    // Someone talking, with the gaps a sentence has: two loud samples, a quiet one, and so on.
    for (let i = 0; i < 3; i++) { hear(0.05, 100, OUT); hear(CANCELLED_ECHO, 50, OUT) }
    hear(0.08, 100, OUT)
    expect(events).toEqual(['speech-start@1600'])
    expect(v.fired()).toMatchObject({ ms: 500, loud: 8, quiet: 3, loudMean: 0.0575, loudPeak: 0.08, dipped: 0, jumped: false, onset: false })
  })

  it('a voice from the answer\'s first sample: the measure reads far over the room, and an earlier one stands in', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    hear(0.1, 800, OUT)
    expect(events).toEqual(['speech-start@800'])
    expect(v.fired()).toMatchObject({ ms: 250, loud: 6, quiet: 0, loudMean: 0.1, loudPeak: 0.1, soundMs: 750, leakMeasured: 0.5, leakUsed: 0.13, jumped: true, onset: false })
    expect(v.levels().leakFromEarlier).toBe(true)
  })

  it('someone already making a sound when the answer begins: said so, and the measure is not taken for the room', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    // Nothing plays yet (the answer is on its way) and they are talking.
    hear(0.1, 250, 0)
    hear(0.1, 800, OUT)
    expect(events).toEqual(['speech-start@1050'])
    expect(v.fired()).toMatchObject({ ms: 250, loud: 6, soundMs: 750, leakMeasured: 0.5, leakUsed: 0.13, jumped: false, onset: true })
  })

  it('samples taken while the answer was turned down for a moment are counted', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    hear(CANCELLED_ECHO, 500, OUT)
    hear(0.03, 100, OUT)
    hear(0.03, 200, OUT, true)
    expect(events).toEqual(['speech-start@800'])
    expect(v.fired()).toMatchObject({ loud: 6, dipped: 4 })
  })

  it('over the waiting cue: the leak used is the one the cue is taken to have, beside the one measured', () => {
    const v = cancelled(CANCELLED_WAITING_OPTIONS)
    const { hear, events } = room(v)
    hear(0.001, 500, 0.05)
    hear(0.3, 450, 0.05)
    expect(events).toEqual(['speech-start@950'])
    expect(v.fired()).toMatchObject({ ms: 400, loud: 9, quiet: 0, soundMs: 900, leakMeasured: 0.02, leakUsed: CANCELLED_WAITING_OPTIONS.leastLeak })
  })

  it('with nothing playing there is no output to say how long it sounded, and no leak measured', () => {
    const stretch = new LoudStretch()
    stretch.sample(true, 100, 0.05, true, 0.012, 0, false)
    stretch.sample(false, 150, 0.001, false, 0.012, 0, false)
    expect(stretch.numbers(null, 0, false, false)).toEqual({ ms: 50, loud: 1, quiet: 1, loudMean: 0.05, loudPeak: 0.05, levelMean: 0.012, outMean: 0, dipped: 0, soundMs: null, leakMeasured: null, leakUsed: 0, jumped: false, onset: false })
  })
})

describe('what the mic read while an answer was held', () => {
  /** A take of 1.5 s, a sample every 50 ms from 50 on: `levels` in order, each for so many ms. */
  const take = (...levels: [rms: number, ms: number][]) => {
    const sound = new TakeSound()
    let now = 0
    for (const [rms, ms] of levels) for (let t = 0; t < ms; t += 50) sound.push(rms, (now += 50))
    return sound
  }

  it('the answer\'s echo held it: the room alone once the answer is held', () => {
    expect(take([0.0005, 1500]).counts).toEqual({ samples: 30, sounds: 0, peak: 0.0005, lastSoundMs: 0 })
  })

  it('the echo\'s tail, then the room: quiet after a sample or two', () => {
    expect(take([0.02, 100], [0.0005, 1400]).counts).toEqual({ samples: 30, sounds: 2, peak: 0.02, lastSoundMs: 50 })
  })

  it('a person held it and talks on: over the room for most of the hold', () => {
    expect(take([0.0005, 200], [0.03, 1000], [0.0005, 300]).counts).toEqual({ samples: 30, sounds: 20, peak: 0.03, lastSoundMs: 1150 })
  })

  it('a new take counts from nothing, and what was read of the last one stays as it was read', () => {
    const sound = take([0.03, 500])
    const before = sound.counts
    sound.begin()
    sound.push(0.0005, 5000)
    expect(before).toEqual({ samples: 10, sounds: 10, peak: 0.03, lastSoundMs: 450 })
    expect(sound.counts).toEqual({ samples: 1, sounds: 0, peak: 0.0005, lastSoundMs: 0 })
  })
})

/** Made-up words: what an answer was saying when it was held, and what a take over it was read as. */
const ANSWER = { said: 'I looked at the log first. The tests are green and the build', coming: ' passed on the second try.' }
const ITS_OWN = 'green and the build'
const A_STOP = 'Stop.'
const NEITHER = 'What about the other one?'
const HEARD = { samples: 30, sounds: 12, peak: 0.0312345, lastSoundMs: 600.4 }

describe('what the words of a held take were', () => {
  it('the answer\'s own words', async () => {
    expect(await new HeldTake(HEARD, ANSWER).numbers(ITS_OWN)).toEqual({ samples: 30, sounds: 12, micPeak: 0.0312, quietAfterMs: 600, ownWords: true, stopPhrase: false })
  })

  it('a phrase that asks to stop', async () => {
    expect(await new HeldTake(HEARD, ANSWER).numbers(A_STOP)).toMatchObject({ ownWords: false, stopPhrase: true })
  })

  it('neither, and no words at all', async () => {
    expect(await new HeldTake(HEARD, ANSWER).numbers(NEITHER)).toMatchObject({ ownWords: false, stopPhrase: false })
    expect(await new HeldTake(HEARD, ANSWER).numbers('  ')).toMatchObject({ ownWords: false, stopPhrase: false })
  })

  it('how much voice its sound held is there only when the sound was asked', async () => {
    const held = new HeldTake(HEARD, ANSWER)
    expect(await held.numbers(NEITHER)).not.toHaveProperty('voicedMs')
    held.voiced(96.4)
    expect(await held.numbers(NEITHER)).toMatchObject({ voicedMs: 96 })
    held.voiced(null)
    expect(await held.numbers(NEITHER)).toMatchObject({ voicedMs: null })
  })
})

describe('the rows hold numbers and true or false, never a sound or a word', () => {
  /** Every value of a row, however deep, with where it stands. */
  const leaves = (value: unknown, at = ''): [string, unknown][] =>
    value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, inner]) => leaves(inner, at ? `${at}.${key}` : key)) : [[at, value]]
  const notANumber = (row: unknown) => leaves(row).filter(([, value]) => value !== null && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))).map(([at]) => at)

  const firedRows = (): (FiredNumbers | null)[] => {
    const rows: (FiredNumbers | null)[] = []
    for (const mic of [0.03, 0.1]) {
      const v = cancelled()
      const { hear } = room(v)
      hear(mic === 0.1 ? mic : CANCELLED_ECHO, 500, OUT)
      hear(mic, 300, OUT)
      rows.push(v.fired())
    }
    const stretch = new LoudStretch()
    stretch.sample(true, 100, 0.05, true, 0.012, 0, false)
    return [...rows, stretch.numbers(null, 0, false, false)]
  }
  const heldRows = async (): Promise<HeldNumbers[]> => {
    const rows: HeldNumbers[] = []
    for (const words of [ITS_OWN, A_STOP, NEITHER, '']) {
      const held = new HeldTake(HEARD, ANSWER)
      rows.push(await held.numbers(words))
      held.voiced(120)
      rows.push(await held.numbers(words))
    }
    return rows
  }

  it('every value of both rows is a number, true, false or null', async () => {
    const rows = [...firedRows(), ...(await heldRows())]
    expect(rows.length).toBe(11)
    for (const row of rows) {
      expect(row).not.toBeNull()
      expect(notANumber(row)).toEqual([])
    }
    // The check itself tells a word from a number.
    expect(notANumber({ held: { samples: 3, words: ITS_OWN } })).toEqual(['held.words'])
    expect(notANumber({ fired: { ms: Number.NaN } })).toEqual(['fired.ms'])
  })

  it('nothing of the take\'s words or of the answer is in a row', async () => {
    // (The values as they are written, without the fields' names: one of those is about stopping.)
    const written = JSON.stringify((await heldRows()).map((row) => Object.values(row))).toLowerCase()
    expect(written).toContain('true')
    for (const text of [ITS_OWN, A_STOP, NEITHER, ANSWER.said, ANSWER.coming]) {
      for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) expect(written, word).not.toContain(word)
    }
  })

  // A field declared as text could carry a word one day, whatever today's code puts in it.
  it('no field of either row is declared as text', () => {
    const source = readFileSync('web/src/voice/hold-numbers.ts', 'utf8')
    for (const name of ['FiredNumbers', 'HeldNumbers']) {
      const body = source.slice(source.indexOf(`export interface ${name} {`)).split('\n}')[0]!
      const fields = [...body.matchAll(/^ {2}(\w+)\??: ([^;]+);$/gm)].map((m) => [m[1]!, m[2]!])
      expect(fields.length, name).toBeGreaterThan(5)
      expect(fields.filter(([, type]) => !/^(?:number|boolean)(?: \| null)?$/.test(type!)).map(([field]) => field), name).toEqual([])
    }
    // What is compared with never leaves the file: it writes no log line of its own.
    expect(source).not.toMatch(/\blog\s*\.|console\./)
  })
})

describe('the voice mode hook puts these numbers in its rows, and only them', () => {
  const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8')

  it('the row of a phase left by a sound over the answer says what the loud stretch was made of', () => {
    expect(hook).toContain("const fired = event.type === 'barge-in' ? { fired: activityRef.current.fired() } : {};")
    expect(hook).toContain('{ sessionId: sessionRef.current, event: event.type, ...under, ...fired }')
  })

  it('the row of a take heard aside says what a hold heard: read as the take ends, its words compared and not written', () => {
    expect(hook).toContain('over.around && over.take === stateRef.current?.take ? new HeldTake(takeSoundRef.current.counts, over.around) : undefined')
    expect(hook).toContain("leaveTake(mic, mayHold, 'line', spoke, heldNow());")
    expect(hook).toContain('const row = { sessionId, takeMs: Math.round(clip.ms), chars: words.length, where, spoke };')
    expect(hook).toContain("log.info('voice', 'a take that was not sent was heard aside', numbers ? { ...row, held: numbers } : row)")
    expect(hook).toContain('if (held) void held.numbers(words).then(told);')
    // The answer's words are kept for the comparison and go nowhere else.
    expect(hook.match(/\.around\b/g)?.length).toBe(2)
  })

  it('the row of a conversation that opens says how far the output is behind its clock, when the browser tells', () => {
    expect(hook).toContain("log.info('voice', 'voice conversation opened', { sessionId: sessionRef.current, engine: tts, mic: mic.processing, outputLatencyMs: speaker.outputLatencyMs });")
  })
})
