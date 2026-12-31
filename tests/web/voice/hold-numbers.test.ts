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
import { HeldTake, LoudStretch, tellTake, type FiredNumbers, type HeldNumbers, type TakeRow, type WordsAre } from '../../../web/src/voice/hold-numbers'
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
    expect(fired).toMatchObject({ ms: 250, loud: 6, quiet: 0, loudMean: 0.03, loudPeak: 0.03, outLoudMean: OUT, outQuietMean: null, dipped: 0, soundMs: 750, leakMeasured: 0.02, leakUsed: 0.02, jumped: false, onset: false })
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
    // The answer plays on at one level under their words and under their gaps: the output says nothing of when they are loud.
    expect(v.fired()).toMatchObject({ ms: 500, loud: 8, quiet: 3, loudMean: 0.0575, loudPeak: 0.08, outLoudMean: OUT, outQuietMean: OUT, dipped: 0, jumped: false, onset: false })
  })

  it('an echo that comes through word by word is loud while the output is high and quiet once it falls: the output under its loud samples reads over the output under its quiet ones', () => {
    const v = cancelled()
    const { hear, events } = room(v)
    hear(CANCELLED_ECHO, 500, OUT)
    // The mic follows the output, a quarter as loud: two samples of a word, one of the gap after it, and so on.
    const GAP = 0.01, THROUGH = 0.25
    for (let i = 0; i < 3; i++) { hear(OUT * THROUGH, 100, OUT); hear(GAP * THROUGH, 50, GAP) }
    hear(OUT * THROUGH, 100, OUT)
    expect(events).toHaveLength(1)
    const fired = v.fired()!
    expect(fired).toMatchObject({ loud: 8, quiet: 3, outLoudMean: OUT })
    expect(fired.outLoudMean).toBeGreaterThan(fired.outQuietMean!)
  })

  it('the output under the loud samples and under the quiet ones tells the two apart: an echo follows it, a voice does not', () => {
    /** A stretch of samples 50 ms apart: for each the mic\'s level, whether it passed, and the output\'s recent peak then. */
    const stretch = (...samples: [rms: number, loud: boolean, out: number][]) => {
      const counted = new LoudStretch()
      samples.forEach(([rms, loud, out], i) => counted.sample(i === 0, 50 * (i + 1), rms, loud, 0.012, out, false))
      return counted.numbers(0, 0.02, false, false)!
    }
    // The answer's echo: the mic is loud under its words and quiet in its gaps.
    expect(stretch([0.05, true, 0.2], [0.05, true, 0.2], [0.005, false, 0.02], [0.05, true, 0.2], [0.004, false, 0.04])).toMatchObject({ loud: 3, quiet: 2, outLoudMean: 0.2, outQuietMean: 0.03 })
    // Someone talks in a gap of the answer: the mic is loud while the output is low, and quiet when the answer is back.
    expect(stretch([0.05, true, 0.02], [0.05, true, 0.02], [0.004, false, 0.2], [0.05, true, 0.04], [0.004, false, 0.2])).toMatchObject({ loud: 3, quiet: 2, outLoudMean: 0.0267, outQuietMean: 0.2 })
    // No quiet sample: nothing to set the loud ones against.
    expect(stretch([0.05, true, 0.2], [0.05, true, 0.1])).toMatchObject({ quiet: 0, outLoudMean: 0.15, outQuietMean: null })
  })

  it('a count that starts over carries nothing of the output under the one before', () => {
    const counted = new LoudStretch()
    counted.sample(true, 50, 0.05, true, 0.012, 0.2, false)
    counted.sample(false, 100, 0.004, false, 0.012, 0.1, false)
    counted.sample(true, 150, 0.05, true, 0.012, 0.02, false)
    expect(counted.numbers(0, 0.02, false, false)).toMatchObject({ ms: 0, loud: 1, quiet: 0, outLoudMean: 0.02, outQuietMean: null })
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
    expect(stretch.numbers(null, 0, false, false)).toEqual({ ms: 50, loud: 1, quiet: 1, loudMean: 0.05, loudPeak: 0.05, levelMean: 0.012, outLoudMean: 0, outQuietMean: 0, dipped: 0, soundMs: null, leakMeasured: null, leakUsed: 0, jumped: false, onset: false })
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
/** The same as a row has it, before anything is told of the take's words. */
const HEARD_ROW = { samples: 30, sounds: 12, micPeak: 0.0312, quietAfterMs: 600 }
/** The number of a take in its conversation. */
const TAKE = 7
/** A comparison that never comes (the modules it needs hang as they load), and one that fails. */
const never = () => new Promise<WordsAre>(() => {})
const failing = () => Promise.reject<WordsAre>(new Error('a module did not load'))

describe('what the words of a held take were', () => {
  it('the answer\'s own words', async () => {
    expect(await new HeldTake(TAKE, HEARD, ANSWER).numbers(ITS_OWN)).toEqual({ ...HEARD_ROW, ownWords: true, stopPhrase: false })
  })

  it('a phrase that asks to stop', async () => {
    expect(await new HeldTake(TAKE, HEARD, ANSWER).numbers(A_STOP)).toMatchObject({ ownWords: false, stopPhrase: true })
  })

  it('neither, and no words at all', async () => {
    expect(await new HeldTake(TAKE, HEARD, ANSWER).numbers(NEITHER)).toMatchObject({ ownWords: false, stopPhrase: false })
    expect(await new HeldTake(TAKE, HEARD, ANSWER).numbers('  ')).toMatchObject({ ownWords: false, stopPhrase: false })
  })

  it('how much voice its sound held is there only when the sound was asked', async () => {
    const held = new HeldTake(TAKE, HEARD, ANSWER)
    expect(await held.numbers(NEITHER)).not.toHaveProperty('voicedMs')
    held.voiced(96.4)
    expect(await held.numbers(NEITHER)).toMatchObject({ voicedMs: 96 })
    held.voiced(null)
    expect(await held.numbers(NEITHER)).toMatchObject({ voicedMs: null })
  })

  it('a take that was not read: what the mic heard in it all the same, and nothing told of its words', () => {
    const held = new HeldTake(TAKE, HEARD, ANSWER, never)
    expect(held.unread()).toEqual({ ...HEARD_ROW, ownWords: null, stopPhrase: null })
    held.voiced(96.4)
    expect(held.unread()).toEqual({ ...HEARD_ROW, voicedMs: 96, ownWords: null, stopPhrase: null })
  })

  it('a comparison that never comes or fails does not cost the row: what the mic heard, and nothing told of its words', async () => {
    expect(await new HeldTake(TAKE, HEARD, ANSWER, never, 1).numbers(ITS_OWN)).toEqual({ ...HEARD_ROW, ownWords: null, stopPhrase: null })
    expect(await new HeldTake(TAKE, HEARD, ANSWER, failing).numbers(ITS_OWN)).toEqual({ ...HEARD_ROW, ownWords: null, stopPhrase: null })
  })

  it('a take with no words asks for no comparison, and one that comes in time is what the row says', async () => {
    const asked: string[] = []
    const compare = async (words: string) => { asked.push(words); return { ownWords: false, stopPhrase: true } }
    expect(await new HeldTake(TAKE, HEARD, ANSWER, compare).numbers(' ')).toMatchObject({ ownWords: false, stopPhrase: false })
    expect(asked).toEqual([])
    expect(await new HeldTake(TAKE, HEARD, ANSWER, compare, 1).numbers(NEITHER)).toMatchObject({ ownWords: false, stopPhrase: true })
    expect(asked).toEqual([NEITHER])
  })
})

describe('a log row about a take that was not sent', () => {
  /** What such a row says without the numbers of a hold. */
  const ROW = { sessionId: 'a-session', takeMs: 1500, chars: 19 }
  /** The rows written, and a wait for the next one. */
  const written = () => {
    const rows: TakeRow[] = []
    let wrote = () => {}
    return { rows, write: (row: TakeRow) => { rows.push(row); wrote() }, next: () => new Promise<void>((resolve) => { wrote = resolve }) }
  }

  it('a take no sound over the answer opened: the row as it is, at once', () => {
    const { rows, write } = written()
    tellTake(write, ROW, undefined, ITS_OWN)
    tellTake(write, ROW, undefined, null)
    expect(rows).toEqual([ROW, ROW])
  })

  it('a take that held an answer and could not be read: at once, with its number and what the mic heard in it', () => {
    const { rows, write } = written()
    tellTake(write, { ...ROW, error: 'the engine failed' }, new HeldTake(TAKE, HEARD, ANSWER, never), null)
    expect(rows).toEqual([{ ...ROW, error: 'the engine failed', take: TAKE, held: { ...HEARD_ROW, ownWords: null, stopPhrase: null } }])
  })

  it('one that was read: with its number, what the mic heard in it and what its words were', async () => {
    const { rows, write, next } = written()
    const row = next()
    tellTake(write, ROW, new HeldTake(TAKE, HEARD, ANSWER), ITS_OWN)
    await row
    expect(rows).toEqual([{ ...ROW, take: TAKE, held: { ...HEARD_ROW, ownWords: true, stopPhrase: false } }])
  })

  it('one the engine found no words in: the same numbers, and neither kind of words', async () => {
    const { rows, write, next } = written()
    const row = next()
    tellTake(write, ROW, new HeldTake(TAKE, HEARD, ANSWER, never), '')
    await row
    expect(rows).toEqual([{ ...ROW, take: TAKE, held: { ...HEARD_ROW, ownWords: false, stopPhrase: false } }])
  })

  it('two holds in a row whose rows come out of order are still told apart: each carries its take\'s number', async () => {
    const { rows, write, next } = written()
    // The first take's words take long to compare; the second has none and is written first.
    let compared: (are: WordsAre) => void = () => {}
    const slow = () => new Promise<WordsAre>((resolve) => { compared = resolve })
    const first = next()
    tellTake(write, ROW, new HeldTake(3, HEARD, ANSWER, slow, 60_000), ITS_OWN)
    tellTake(write, ROW, new HeldTake(4, { ...HEARD, sounds: 0 }, ANSWER), '')
    await first
    expect(rows.map((row) => row.take)).toEqual([4])
    const second = next()
    compared({ ownWords: true, stopPhrase: false })
    await second
    expect(rows.map((row) => [row.take, (row.held as HeldNumbers).sounds, (row.held as HeldNumbers).ownWords])).toEqual([[4, 0, false], [3, 12, true]])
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
  /** What a hold adds to a row (`tellTake`, given a row with nothing in it): read as each kind of words, and not read. */
  const heldRows = async (): Promise<TakeRow[]> => {
    const rows: TakeRow[] = []
    const add = (held: HeldTake, words: string | null) => new Promise<void>((resolve) => tellTake((row) => { rows.push(row); resolve() }, {}, held, words))
    for (const words of [ITS_OWN, A_STOP, NEITHER, '', null]) {
      const held = new HeldTake(TAKE, HEARD, ANSWER)
      await add(held, words)
      held.voiced(120)
      await add(held, words)
    }
    await add(new HeldTake(TAKE, HEARD, ANSWER, never, 1), ITS_OWN)
    return rows
  }

  it('every value of both rows is a number, true, false or null', async () => {
    const rows = [...firedRows(), ...(await heldRows())]
    expect(rows.length).toBe(14)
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
    const written = JSON.stringify((await heldRows()).map((row) => leaves(row).map(([, value]) => value))).toLowerCase()
    expect(written).toContain('true')
    for (const text of [ITS_OWN, A_STOP, NEITHER, ANSWER.said, ANSWER.coming]) {
      for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) expect(written, word).not.toContain(word)
    }
  })

  /** The fields of an interface as its source declares them, comments taken out: one for each `;` or line. */
  const declared = (source: string, name: string): string[] => {
    const head = `export interface ${name} {`
    expect(source).toContain(head)
    const body = source.slice(source.indexOf(head) + head.length).split('\n}')[0]!
    return body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').split(/[;\n]/).map((field) => field.trim()).filter(Boolean)
  }
  /** Those that are not a number or true or false (or null): a text, a list of names, a thing with fields of its own, a function. */
  const notNumbers = (fields: string[]) => fields.filter((field) => !/^(?:readonly )?\w+\??: (?:number|boolean)(?: \| null)?$/.test(field))

  // A field declared as text could carry a word one day, whatever today's code puts in it.
  it('no field of either row is declared as text', () => {
    const source = readFileSync('web/src/voice/hold-numbers.ts', 'utf8')
    for (const name of ['FiredNumbers', 'HeldNumbers']) {
      const fields = declared(source, name)
      expect(fields.length, name).toBeGreaterThan(5)
      expect(notNumbers(fields), name).toEqual([])
    }
    // What is compared with never leaves the file: it writes no log line of its own.
    expect(source).not.toMatch(/\blog\s*\.|console\./)
  })

  it('the check sees a text however it is declared: read-only, optional, with a comment after it, a list of names, inside another field, a function', () => {
    const made = [
      'export interface Made {',
      '  /** A count; of samples. */',
      '  samples: number;',
      '  readonly peak: number | null; // the loudest',
      '  loud?: boolean;',
      '  readonly words: string;',
      '  note?: string | null; // what was read',
      "  kind: 'echo' | 'voice';",
      '  inner: { text: string };',
      '  say(): string;',
      '  parts: number[]',
      '}',
      '',
    ].join('\n')
    expect(declared(made, 'Made')).toHaveLength(9)
    expect(notNumbers(declared(made, 'Made'))).toEqual(['readonly words: string', 'note?: string | null', "kind: 'echo' | 'voice'", 'inner: { text: string }', 'say(): string', 'parts: number[]'])
  })
})

describe('the voice mode hook puts these numbers in its rows, and only them', () => {
  const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8')
  /** The lines of the hook that hold `text`. */
  const lines = (text: string) => hook.split('\n').filter((line) => line.includes(text))

  it('the row of a phase left by a sound over the answer says what the loud stretch was made of, the take it opened and how far the output is behind then', () => {
    const rows = lines('.fired()')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/event\.type === 'barge-in' \? \{/)
    for (const field of ['take: step.state.take', 'fired: ', 'outputLatencyMs: ']) expect(rows[0], field).toContain(field)
  })

  it('every row about a take that was not sent is written with the numbers of a hold: read, not read, no words in it, the answer\'s own words', () => {
    for (const message of ['a take that was not sent was heard aside', 'a take that was not sent could not be heard aside', 'no words were found in a take', 'the take that cut the answer holds the answer']) {
      const rows = lines(`'voice', '${message}`)
      expect(rows, message).toHaveLength(1)
      expect(rows[0], message).toMatch(/^\s*tellTake\(\(row\) => log\.(?:info|warn)\('voice', /)
    }
    // The take that could not be read has no words to compare.
    expect(lines('could not be heard aside')[0]).toMatch(/, null\);$/)
  })

  it('what the answer was saying is kept for the comparison alone, from a sound over it until the conversation closes, whenever speech begins in the take', () => {
    // Read in one place, where the held take is made, and the take keeps it to itself.
    const reads = lines('.around')
    expect(reads).toHaveLength(1)
    expect(reads[0]).toContain('new HeldTake(')
    expect(readFileSync('web/src/voice/hold-numbers.ts', 'utf8')).toContain('private readonly around: AnswerAround')
    // Kept when a sound opens a take over the answer (not the stop word: that stopped it), let go when the
    // conversation closes or the take starts afresh, and never because speech began late in the take.
    const sets = lines('heldForRef.current = ')
    expect(sets).toHaveLength(3)
    expect(sets.filter((line) => line.includes('answerAround()')).map((line) => /event\.type === 'barge-in' \? \{/.test(line))).toEqual([true])
    expect(sets.filter((line) => line.includes('speech-start'))).toEqual([])
  })

  it('the row of a conversation that opens says how far the output is behind its clock, when the browser tells', () => {
    const rows = lines("'voice conversation opened'")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('outputLatencyMs: ')
  })
})
