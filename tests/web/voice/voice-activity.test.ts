/**
 * Voice activity from loudness (web/src/voice/voice-activity.ts): when speech
 * starts, when a pause ends a take, and talking over the answer read aloud.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BARGE_IN_OPTIONS, CANCELLED_BARGE_IN_OPTIONS, CANCELLED_ROOM_LEAK, CANCELLED_WAITING_OPTIONS, ECHO_LEARN_MS, floatRms, HELD_OFTEN_OPTIONS, HELD_TAKE_OPTIONS, LISTEN_OPTIONS, talkOverOptions, VoiceActivity, WAITING_OPTIONS } from '../../../web/src/voice/voice-activity'

/** Feed `ms` of a constant loudness at 50 ms a sample; returns the events. */
function feed(v: VoiceActivity, rms: number, ms: number, t0: number): { events: string[]; t: number } {
  const events: string[] = []
  let t = t0
  for (let i = 0; i < ms / 50; i++) {
    t += 50
    const e = v.push(rms, t)
    if (e) events.push(`${e}@${t - t0}`)
  }
  return { events, t }
}

describe('voice activity', () => {
  it('speech after quiet starts once, and a long enough pause ends the take', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let r = feed(v, 0.002, 1000, 0)
    expect(r.events).toEqual([])
    r = feed(v, 0.08, 1500, r.t)
    expect(r.events).toEqual(['speech-start@200'])
    // A short breath does not end it.
    r = feed(v, 0.002, 600, r.t)
    expect(r.events).toEqual([])
    r = feed(v, 0.08, 500, r.t)
    r = feed(v, 0.002, 2000, r.t)
    expect(r.events).toEqual(['end-of-speech@1250'])
  })

  it('a click or a cough shorter than the start time is not speech', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let r = feed(v, 0.002, 500, 0)
    r = feed(v, 0.2, 100, r.t)
    r = feed(v, 0.002, 500, r.t)
    expect(r.events).toEqual([])
  })

  it('a steady hum is learned as the room: one false take at most, then never speech', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    const first = feed(v, 0.02, 8000, 0)
    expect(first.events.length).toBeLessThanOrEqual(2)
    if (first.events.length) expect(first.events[1]).toMatch(/^end-of-speech/)
    expect(v.threshold()).toBeGreaterThan(0.02)
    expect(feed(v, 0.021, 4000, first.t).events).toEqual([])
    // A voice over the hum still counts.
    expect(feed(v, 0.2, 400, first.t + 4000).events[0]).toMatch(/^speech-start/)
  })

  it('speech already going when the mic opens counts', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    expect(feed(v, 0.1, 400, 0).events).toEqual(['speech-start@200'])
  })

  it('ten seconds of talking with gaps between words never ends the take early', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let r = feed(v, 0.003, 1000, 0)
    const events: string[] = []
    for (let i = 0; i < 25; i++) {
      r = feed(v, 0.09, 300, r.t); events.push(...r.events)
      r = feed(v, 0.006, 100, r.t); events.push(...r.events)
    }
    expect(events.filter((e) => e.startsWith('end-of-speech'))).toEqual([])
  })

  it('barge-in needs a louder and longer voice than the speaker leaking in', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    // The answer leaking into the mic at 0.02: never an interruption.
    expect(feed(v, 0.02, 3000, 0).events).toEqual([])
    // 300 ms of a real voice is not yet enough; 350 ms is.
    expect(feed(v, 0.15, 300, 3000).events).toEqual([])
    const v2 = new VoiceActivity(BARGE_IN_OPTIONS)
    feed(v2, 0.02, 3000, 0)
    expect(feed(v2, 0.15, 450, 3000).events).toEqual(['speech-start@400'])
  })

  /** Mic and output together: `leak` of the output reaches the mic, plus the person's voice. */
  function feedEcho(v: VoiceActivity, out: number, leak: number, voice: number, ms: number, t0: number) {
    const events: string[] = []
    let t = t0
    for (; t < t0 + ms; t += 50) {
      const ev = v.push(out * leak + voice, t, out)
      if (ev) events.push(`${ev}@${t}`)
    }
    return { events, t }
  }

  it('an answer read loudly through the speaker never interrupts itself (echo cancellation off)', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    // The speaker at 0.25 with half of it in the mic (0.125, far over the fixed 0.035), its level moving like speech.
    let t = 0
    const events: string[] = []
    for (let i = 0; i < 40; i++) {
      const out = i % 3 === 0 ? 0.1 : 0.25
      const r = feedEcho(v, out, 0.5, 0, 100, t); events.push(...r.events); t = r.t
    }
    expect(events).toEqual([])
    // The person talks over it, louder than the leak: interrupted.
    expect(feedEcho(v, 0.25, 0.5, 0.4, 500, t).events.length).toBe(1)
  })

  it('no one talks over the first half second of an answer: it measures the leak', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    expect(feedEcho(v, 0.2, 0.3, 0.3, ECHO_LEARN_MS, 0).events).toEqual([])
  })

  it('someone talking from the first moment never locks barge-in out', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    // They talk over the leak-measuring half second: the leak reads high.
    const r = feedEcho(v, 0.2, 0.3, 0.5, ECHO_LEARN_MS, 0)
    // A raised voice still counts.
    expect(feedEcho(v, 0.2, 0.3, 0.2, 500, r.t).events.length).toBe(1)
  })

  /** A pattern of loudness, 50 ms a sample, over an answer nothing of which reaches the mic (headphones). */
  function feedPattern(v: VoiceActivity, pattern: number[], t0: number): string[] {
    const events: string[] = []
    pattern.forEach((rms, i) => { const ev = v.push(rms, t0 + i * 50, 0.2); if (ev) events.push(ev) })
    return events
  }
  const repeat = (unit: number[], times: number) => Array.from({ length: times }, () => unit).flat()

  it('a voice that dips between syllables still interrupts: loud most of a stretch, not every sample of it', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    const t = feedEcho(v, 0.2, 0, 0, 1000, 0).t
    // Five samples of voice, one dip, again and again: the unbroken stretch the old rule needed never comes.
    expect(feedPattern(v, repeat([0.08, 0.08, 0.08, 0.08, 0.08, 0.005], 5), t)).toEqual(['speech-start'])
  })

  it('key presses and clicks, loud less than half the time, never add up to a voice', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    const t = feedEcho(v, 0.2, 0, 0, 1000, 0).t
    expect(feedPattern(v, repeat([0.2, 0.005], 60), t)).toEqual([])
    expect(feedPattern(v, repeat([0.2, 0.12, 0.005, 0.005], 30), t + 6000)).toEqual([])
    // Listening keeps the stricter rule: loud samples in a row.
    const l = new VoiceActivity(LISTEN_OPTIONS)
    const events: string[] = []
    repeat([0.2, 0.2, 0.001], 20).forEach((rms, i) => { const ev = l.push(rms, i * 50); if (ev) events.push(ev) })
    expect(events).toEqual([])
  })

  it('two coughs with a breath between them are not a voice; nor is a laugh', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    const t = feedEcho(v, 0.2, 0, 0, 1000, 0).t
    expect(feedPattern(v, [...repeat([0.15], 5), 0.005, ...repeat([0.15], 5), ...repeat([0.005], 10)], t)).toEqual([])
    expect(feedPattern(v, repeat([0.1, 0.1, 0.1, 0.005, 0.005], 6), t + 2000)).toEqual([])
  })

  it('with nothing sounding yet, a voice across the room does not stop the answer', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    // The answer is still loading: the output is measured and silent, so the lower level for a measured leak does not apply.
    const events: string[] = []
    for (let t = 0; t < 3000; t += 50) { const ev = v.push(0.03, t, 0); if (ev) events.push(ev) }
    expect(events).toEqual([])
    // Once it sounds and its leak is known (none here), the same voice near the mic counts.
    const t = feedEcho(v, 0.2, 0, 0, 1000, 3000).t
    expect(feedEcho(v, 0.2, 0, 0.03, 600, t).events.length).toBe(1)
  })

  it('a speaker louder at the mic than any fixed level does not interrupt itself', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    // All of a loud output reaches the mic (0.3), far over the level a raised voice always passes elsewhere.
    expect(feedEcho(v, 0.3, 1, 0, 5000, 0).events).toEqual([])
  })

  it('levels() reports what the mic heard under the answer, and a reset clears it', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    feedEcho(v, 0.2, 0.5, 0, 1000, 0)
    const levels = v.levels()
    expect(levels.leak).toBeCloseTo(0.5, 2)
    expect(levels.micPeak).toBeCloseTo(0.1, 3)
    expect(levels.outPeak).toBeCloseTo(0.2, 3)
    expect(levels.level).toBeGreaterThan(0.1)
    // More of the same answer after a gap keeps the peaks; an answer after listening starts over.
    v.reset(BARGE_IN_OPTIONS)
    expect(v.levels()).toMatchObject({ leak: 0, micPeak: levels.micPeak, outPeak: levels.outPeak, level: levels.level })
    v.reset(LISTEN_OPTIONS)
    v.reset(BARGE_IN_OPTIONS)
    expect(v.levels()).toMatchObject({ leak: 0, micPeak: 0, outPeak: 0, level: 0 })
  })

  /** A conversation in a room whose speaker leaks `leak`: `answers` of 3 s read to the end with nobody talking, then a new one about to load. */
  function afterAnswers(answers: number, leak: number): { v: VoiceActivity; t: number } {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let t = feed(v, 0.003, 1000, 0).t
    for (let i = 0; i < answers; i++) {
      v.reset(BARGE_IN_OPTIONS)
      t = feedEcho(v, 0.2, leak, 0, 3000, t).t
      v.answerOver('read')
      v.reset(LISTEN_OPTIONS)
      t = feed(v, 0.003, 500, t).t
    }
    v.reset(BARGE_IN_OPTIONS)
    return { v, t }
  }
  /** What the room is taken to leak (the body of the answers read to their end, scaled to the half second's measure). */
  const roomLeak = (v: VoiceActivity) => v.levels().roomLeak!

  it('someone already talking when the answer starts does not pass for the speaker: they are heard right after', () => {
    const { v, t: t0 } = afterAnswers(2, 0.2)
    // They talk while the answer loads (the output is measured and silent) and through the half second its leak is measured in.
    let t = t0
    for (; t < t0 + 300; t += 50) expect(v.push(0.1, t, 0)).toBeNull()
    const start = feedEcho(v, 0.2, 0.2, 0.1, ECHO_LEARN_MS, t)
    expect(start.events).toEqual([])
    // Still talking, in the same voice: heard. Measured as the room's leak, that voice read as 0.7 of the output and never passed.
    expect(feedEcho(v, 0.2, 0.2, 0.1, 600, start.t).events.length).toBe(1)
    expect(v.levels().leakFromEarlier).toBe(true)
  })

  it('a voice through that half second, with no words before the sound, reads far over the room\'s leak, and is heard too', () => {
    // With headphones, where next to nothing leaks, a voice stands far out of the measure.
    const { v, t } = afterAnswers(2, 0.05)
    const start = feedEcho(v, 0.2, 0.05, 0.1, ECHO_LEARN_MS, t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 600, start.t).events.length).toBe(1)
    expect(v.levels().leakFromEarlier).toBe(true)
  })

  it('through a speaker a jump in the measure is taken for the volume, never for a voice: turned up three times, the answer does not cut itself', () => {
    const { v, t } = afterAnswers(2, 0.2)
    expect(feedEcho(v, 0.2, 0.6, 0, 5000, t).events).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: false })
  })

  it('on the first answer, with no earlier measure, a voice at its start is still heard', () => {
    const { v, t: t0 } = afterAnswers(0, 0.2)
    let t = t0
    for (; t < t0 + 300; t += 50) v.push(0.1, t, 0)
    const start = feedEcho(v, 0.2, 0.2, 0.1, ECHO_LEARN_MS, t)
    expect(feedEcho(v, 0.2, 0.2, 0.1, 600, start.t).events.length).toBe(1)
  })

  /** The take after an answer: `voice` for half a second (0: nobody), then quiet, then the next answer about to load. */
  function takeThenAnswer(v: VoiceActivity, voice: number, t0: number): number {
    v.reset(LISTEN_OPTIONS)
    let t = feed(v, voice || 0.003, 500, t0).t
    t = feed(v, 0.003, 1500, t).t
    v.reset(BARGE_IN_OPTIONS)
    return t
  }

  it('a cough right before the sound is not someone talking: the answer keeps its own measure', () => {
    const { v, t: t0 } = afterAnswers(0, 0.3)
    let t = t0
    for (; t < t0 + 150; t += 50) v.push(0.15, t, 0)
    expect(feedEcho(v, 0.2, 0.3, 0, 5000, t).events).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: false })
  })

  it('"far over" has an edge: under 2.5 times the room\'s leak plus 0.1 the measure stands, over it the earlier one does', () => {
    const under = afterAnswers(2, 0.05)
    const edge = roomLeak(under.v) * 2.5 + 0.1
    feedEcho(under.v, 0.2, edge - 0.03, 0, 600, under.t)
    expect(under.v.levels()).toMatchObject({ leakFromEarlier: false })
    const over = afterAnswers(2, 0.05)
    feedEcho(over.v, 0.2, edge + 0.03, 0, 600, over.t)
    expect(over.v.levels()).toMatchObject({ leakFromEarlier: true })
    // A room taken to leak more than 0.1 (more than headphones do) is never judged this way.
    const quiet = afterAnswers(2, 0.055)
    expect(roomLeak(quiet.v)).toBeLessThan(0.1)
    feedEcho(quiet.v, 0.2, 0.5, 0, 600, quiet.t)
    expect(quiet.v.levels()).toMatchObject({ leakFromEarlier: true })
    const speaker = afterAnswers(2, 0.1)
    expect(roomLeak(speaker.v)).toBeGreaterThan(0.1)
    feedEcho(speaker.v, 0.2, 0.9, 0, 600, speaker.t)
    expect(speaker.v.levels()).toMatchObject({ leakFromEarlier: false })
  })

  it('headphones swapped for a speaker with nobody saying so cuts one answer; the same jump again after a silent take is the room', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const cut = feedEcho(v, 0.2, 0.4, 0, 1000, t0)
    expect(cut.events).toEqual([expect.stringContaining('speech-start')])
    v.answerOver('cut')
    // Nobody talks in the take after it, and the next answer measures 0.4 again: it is the room, and the answer is left alone.
    const t = takeThenAnswer(v, 0, cut.t)
    expect(feedEcho(v, 0.2, 0.4, 0, 5000, t).events).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: false })
    expect(roomLeak(v)).toBeCloseTo(0.4, 2)
  })

  it('a voice that cut the answer and went on in the take teaches nothing: the next one is heard at the start too', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const room = roomLeak(v)
    const first = feedEcho(v, 0.2, 0.05, 0.1, 1200, t0)
    expect(first.events.length).toBe(1)
    v.answerOver('cut')
    const t = takeThenAnswer(v, 0.1, first.t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 1200, t).events.length).toBe(1)
    expect(v.levels()).toMatchObject({ leakFromEarlier: true, roomLeak: room })
  })

  it('a short phrase that cut the answer, then a silent take, teaches nothing either: the next answer measures the room as it was', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const room = roomLeak(v)
    const first = feedEcho(v, 0.2, 0.05, 0.1, 1200, t0)
    expect(first.events.length).toBe(1)
    v.answerOver('cut')
    // "Stop", and nothing more: the take hears no speech. The next answer does not jump, so it was a voice.
    let t = takeThenAnswer(v, 0, first.t)
    const clean = feedEcho(v, 0.2, 0.05, 0, 3000, t)
    expect(clean.events).toEqual([])
    expect(roomLeak(v)).toBeLessThanOrEqual(room)
    v.answerOver('read')
    // And a voice at the start of the one after is told from the room as before.
    t = takeThenAnswer(v, 0, clean.t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 1200, t).events.length).toBe(1)
    expect(v.levels()).toMatchObject({ leakFromEarlier: true })
  })

  it('a jump in an answer that was read to its end is no cut: the same jump in the next answer is still a voice', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const room = roomLeak(v)
    // A word through the half second only: the measure jumps, nothing cuts the answer, and it is read to its end.
    const start = feedEcho(v, 0.2, 0.05, 0.1, ECHO_LEARN_MS, t0)
    const rest = feedEcho(v, 0.2, 0.05, 0, 3000, start.t)
    expect([...start.events, ...rest.events]).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: true })
    v.answerOver('read')
    // Nobody speaks in the take; a voice through the next answer's half second is told from the room as before.
    const t = takeThenAnswer(v, 0, rest.t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 1200, t).events.length).toBe(1)
    expect(v.levels()).toMatchObject({ leakFromEarlier: true })
    expect(roomLeak(v)).toBeCloseTo(room, 2)
  })

  it('a soft voice over the start of an answer, never heard, teaches nothing when the answer is read to its end', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const room = roomLeak(v)
    // Too soft to count as speech and too little over the room to be flagged: one second of it, then the answer alone.
    const start = feedEcho(v, 0.2, 0.05, 0.02, 1000, t0)
    const rest = feedEcho(v, 0.2, 0.05, 0, 4000, start.t)
    expect([...start.events, ...rest.events]).toEqual([])
    v.answerOver('read')
    expect(roomLeak(v)).toBeCloseTo(room, 2)
    // A voice at the start of the next answer is still told from the room.
    const t = takeThenAnswer(v, 0, rest.t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 1200, t).events.length).toBe(1)
  })

  it('an answer read to its end says what the room leaks; one stopped by a tap says nothing', () => {
    const read = afterAnswers(2, 0.2)
    const before = roomLeak(read.v)
    // The speaker turned up between two answers.
    feedEcho(read.v, 0.2, 0.5, 0, 3000, read.t)
    read.v.answerOver('read')
    expect(roomLeak(read.v)).toBeCloseTo(before * 2.5, 1)
    const tapped = afterAnswers(2, 0.2)
    feedEcho(tapped.v, 0.2, 0.5, 0, 3000, tapped.t)
    tapped.v.answerOver('stopped')
    expect(roomLeak(tapped.v)).toBeCloseTo(before, 3)
    // Too short to say (under 2 s past the half second): nothing either.
    const short = afterAnswers(2, 0.2)
    feedEcho(short.v, 0.2, 0.5, 0, 2000, short.t)
    short.v.answerOver('read')
    expect(roomLeak(short.v)).toBeCloseTo(before, 3)
  })

  it('the device\'s voice taking over in the middle of an answer teaches nothing: its output cannot be measured', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const room = roomLeak(v)
    // One second of the measured voice, then the device's own for four: the mic hears it at 0.08, the output reads as nothing.
    let t = feedEcho(v, 0.2, 0.05, 0, 1000, t0).t
    for (const end = t + 4000; t < end; t += 50) v.push(0.08, t, null)
    v.answerOver('read')
    // (The half second's own measure, a little under the room's, brought it down half way.)
    expect(roomLeak(v)).toBeLessThanOrEqual(room)
    expect(roomLeak(v)).toBeGreaterThan(room * 0.8)
  })

  it('in a noisy room the noise is no leak: the room learned from an answer\'s body never reads higher than in a quiet one', () => {
    const learned = (noise: number) => {
      const v = new VoiceActivity(LISTEN_OPTIONS)
      // A minute of the room, so its floor is known.
      let t = feed(v, noise, 60000, 0).t
      v.reset(BARGE_IN_OPTIONS)
      // The output at 0.05, a fifth of it in the mic, on top of the room's noise.
      for (const end = t + 4000; t < end; t += 50) v.push(Math.hypot(noise, 0.05 * 0.2), t, 0.05)
      v.answerOver('read')
      return roomLeak(v)
    }
    // Taken as it is, the noisy room's mic read 0.36 of the output (0.43 learned) against 0.2 (0.24).
    expect(learned(0.001)).toBeCloseTo(0.24, 1)
    expect(learned(0.015)).toBeLessThanOrEqual(learned(0.001) * 1.1)
  })

  // A mic the browser cancels the output from (a Chromium browser): next to nothing is expected to leak, from the first answer on.
  describe('a mic whose browser cancels the output', () => {
    function opened(): { v: VoiceActivity; t: number } {
      const v = new VoiceActivity(LISTEN_OPTIONS)
      v.forgetRoom(CANCELLED_ROOM_LEAK)
      const t = feed(v, 0.003, 1000, 0).t
      v.reset(BARGE_IN_OPTIONS)
      return { v, t }
    }

    it('on the very first answer, a voice through the half second is told from the speaker and heard right after', () => {
      const { v, t } = opened()
      const start = feedEcho(v, 0.2, 0.02, 0.1, ECHO_LEARN_MS, t)
      expect(start.events).toEqual([])
      expect(feedEcho(v, 0.2, 0.02, 0.1, 600, start.t).events.length).toBe(1)
      expect(v.levels()).toMatchObject({ leakFromEarlier: true })
    })

    it('a voice from further away (a quarter as loud) interrupts too, once the half second is over', () => {
      const { v, t } = opened()
      const quiet = feedEcho(v, 0.2, 0.02, 0, 1000, t)
      expect(quiet.events).toEqual([])
      expect(feedEcho(v, 0.2, 0.02, 0.03, 600, quiet.t).events.length).toBe(1)
    })

    it('where the cancelling does not work after all, one answer cuts itself, and the next one\'s measure is taken for the room', () => {
      const { v, t: t0 } = opened()
      // The mic hears the speaker as loud as the output: the first answer is taken for a voice.
      const cut = feedEcho(v, 0.2, 0.9, 0, 1200, t0)
      expect(cut.events.length).toBe(1)
      v.answerOver('cut')
      // Nobody speaks in the take; the next answer reads the same, and is left alone from then on.
      const t = takeThenAnswer(v, 0, cut.t)
      expect(feedEcho(v, 0.2, 0.9, 0, 5000, t).events).toEqual([])
      expect(roomLeak(v)).toBeCloseTo(0.9, 2)
    })

    // Review of 2026-12-21: the person asking "why did it stop" cleared the cut, and every answer after it cut itself.
    it('where the cancelling does not work and the person asks why it stopped, the next answer is still taken for the room', () => {
      const { v, t: t0 } = opened()
      const cut = feedEcho(v, 0.2, 0.9, 0, 1200, t0)
      expect(cut.events.length).toBe(1)
      v.answerOver('cut')
      // Two seconds of nothing, then they speak: speech this long after the cut is no talk-over.
      v.reset(LISTEN_OPTIONS)
      let t = feed(v, 0.003, 2000, cut.t).t
      const said = feed(v, 0.1, 800, t)
      expect(said.events.length).toBe(1)
      // Their words go out, the session works (the cue sounds), and the next answer comes.
      t = waitWithCue(v, 0.9, 2000, feed(v, 0.003, 1500, said.t).t)
      v.reset(BARGE_IN_OPTIONS)
      expect(feedEcho(v, 0.2, 0.9, 0, 5000, t).events).toEqual([])
      expect(roomLeak(v)).toBeCloseTo(0.9, 2)
    })

    it('someone who talked over the answer and goes on talking in the take is a voice: the cut is taken back', () => {
      const { v, t: t0 } = opened()
      const cut = feedEcho(v, 0.2, 0.02, 0.1, 1200, t0)
      expect(cut.events.length).toBe(1)
      v.answerOver('cut')
      const t = takeThenAnswer(v, 0.1, cut.t)
      // The next answer, talked through from its start as well, is no "room that changed": they are heard again.
      expect(feedEcho(v, 0.2, 0.02, 0.1, 1200, t).events.length).toBe(1)
      expect(v.levels().roomLeak).toBe(CANCELLED_ROOM_LEAK)
    })

    // Review of 2026-12-21: the cue, which the browser's cancelling takes down far more than a voice,
    // halved the room's leak at every wait until each answer read as a jump and cut itself.
    it('the waiting cue between answers teaches nothing: four answers in a row are read to their end', () => {
      const { v, t: t0 } = opened()
      let t = t0
      for (let i = 0; i < 4; i++) {
        t = waitWithCue(v, 0.05, 3000, t)
        expect(roomLeak(v), `wait ${i}`).toBeGreaterThanOrEqual(CANCELLED_ROOM_LEAK)
        v.reset(BARGE_IN_OPTIONS)
        const answer = feedEcho(v, 0.2, 0.3, 0, 5000, t)
        expect(answer.events, `answer ${i}`).toEqual([])
        v.answerOver('read')
        t = answer.t
      }
    })

    it('a change of audio device goes back to what a cancelled mic is taken to leak', () => {
      const { v } = opened()
      v.forgetRoom(CANCELLED_ROOM_LEAK)
      expect(v.levels().roomLeak).toBe(CANCELLED_ROOM_LEAK)
      v.forgetRoom()
      expect(v.levels().roomLeak).toBeNull()
    })
  })

  /** The session works for `ms` and the waiting cue sounds, `leak` of it in the mic; returns the time after it. */
  function waitWithCue(v: VoiceActivity, leak: number, ms: number, t0: number): number {
    v.reset(WAITING_OPTIONS)
    let t = t0
    for (const end = t + ms; t < end; t += 50) expect(v.push(0.003 + 0.03 * leak, t, 0.03)).toBeNull()
    return t
  }

  it('a cut is taken back only by speech right after it or by the next answer\'s measure, never by the wait in between', () => {
    const { v, t: t0 } = afterAnswers(2, 0.05)
    const cut = feedEcho(v, 0.2, 0.4, 0, 1000, t0)
    expect(cut.events.length).toBe(1)
    v.answerOver('cut')
    // The session worked for a while in between, its cue in the mic as loud as the answer was.
    v.reset(LISTEN_OPTIONS)
    let t = feed(v, 0.003, 500, cut.t).t
    t = waitWithCue(v, 0.4, 2000, t)
    v.reset(BARGE_IN_OPTIONS)
    expect(feedEcho(v, 0.2, 0.4, 0, 5000, t).events).toEqual([])
    expect(roomLeak(v)).toBeCloseTo(0.4, 2)
  })

  it('the waiting cue never cuts in by itself and never moves what the room is taken to leak', () => {
    // A room nothing is known of, the cue as loud in the mic as it is played.
    const fresh = new VoiceActivity(LISTEN_OPTIONS)
    waitWithCue(fresh, 1, 5000, feed(fresh, 0.003, 1000, 0).t)
    expect(fresh.levels().roomLeak).toBeNull()
    // A room learned from two answers, the cue next to silent in the mic.
    const { v, t } = afterAnswers(2, 0.3)
    const room = roomLeak(v)
    waitWithCue(v, 0.02, 5000, t)
    expect(roomLeak(v)).toBe(room)
    // A piece with no words ends "read" with no answer played: the cue is not its body.
    v.answerOver('read')
    expect(roomLeak(v)).toBe(room)
  })

  it('a voice while the session works is heard over the cue', () => {
    const { v, t: t0 } = afterAnswers(2, 0.3)
    const t = waitWithCue(v, 0.3, 2000, t0)
    const events: string[] = []
    for (let at = t; at < t + 800; at += 50) { const ev = v.push(0.1, at, 0.03); if (ev) events.push(ev) }
    expect(events).toEqual(['speech-start'])
  })

  it('forgetRoom() (a new conversation, another device) takes the next measure as it is', () => {
    const { v, t } = afterAnswers(2, 0.05)
    v.forgetRoom()
    expect(v.levels().roomLeak).toBeNull()
    expect(feedEcho(v, 0.2, 0.4, 0, 5000, t).events).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: false })
  })

  it('a first measure that may be a voice is used and not kept: later answers still tell a voice from the room', () => {
    const { v, t: t0 } = afterAnswers(0, 0.05)
    // The first answer is talked through from its first sound, with no words before it: nothing says it is a voice.
    const first = feedEcho(v, 0.2, 0.05, 0.3, 1500, t0)
    v.answerOver(first.events.length ? 'cut' : 'read')
    expect(v.levels().roomLeak).toBeNull()
    let t = takeThenAnswer(v, 0.3, first.t)
    // A clean answer gives the room its leak.
    const clean = feedEcho(v, 0.2, 0.05, 0, 3000, t)
    v.answerOver('read')
    t = takeThenAnswer(v, 0, clean.t)
    expect(feedEcho(v, 0.2, 0.05, 0.1, 1200, t).events.length).toBe(1)
    expect(v.levels()).toMatchObject({ leakFromEarlier: true })
  })

  it('a speaker turned up twice as loud between two answers is the room, not a voice: the answer does not cut itself', () => {
    const { v, t } = afterAnswers(2, 0.2)
    expect(feedEcho(v, 0.2, 0.4, 0, 5000, t).events).toEqual([])
    expect(v.levels()).toMatchObject({ leakFromEarlier: false })
    expect(v.levels().leak).toBeCloseTo(0.4, 2)
  })

  it('with headphones (no leak) a normal voice interrupts', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    const r = feedEcho(v, 0.2, 0, 0, 1000, 0)
    expect(feedEcho(v, 0.2, 0, 0.08, 500, r.t).events.length).toBe(1)
  })

  it('the device voice (output not measurable) needs the louder fixed level', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    const blind = (rms: number, ms: number, t0: number) => {
      const out: string[] = []
      for (let t = t0; t < t0 + ms; t += 50) { const ev = v.push(rms, t, null); if (ev) out.push(ev) }
      return out
    }
    expect(blind(0.06, 1000, 0)).toEqual([])
    expect(blind(0.15, 500, 1000)).toEqual(['speech-start'])
  })

  it('reset forgets the speech but keeps the floor', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    feed(v, 0.02, 2000, 0)
    feed(v, 0.3, 500, 2000)
    expect(v.inSpeech).toBe(true)
    const floor = v.threshold()
    v.reset()
    expect(v.inSpeech).toBe(false)
    expect(v.threshold()).toBeCloseTo(floor, 5)
  })

  it('floatRms', () => {
    expect(floatRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5)
    expect(floatRms(new Float32Array(0))).toBe(0)
  })
})

describe('the voice mode hook tells the rules what they cannot hear', () => {
  // The rules learn the room from how each answer ended and forget it when the room changes; only the hook knows either.
  const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8')

  it('how each answer ended: read to its end, cut by the mic, or stopped', () => {
    expect(hook).toContain("activityRef.current.answerOver(event.type === 'speech-done' ? 'read' : event.type === 'barge-in' ? 'cut' : 'stopped')")
  })

  it('a take a mic that hears the speaker opened is told apart: its sound says first whether anyone spoke', () => {
    expect(hook).toContain("dispatch({ type: 'barge-in', ...(micRef.current?.echoCancelled ? {} : { cut: true }) })")
  })

  it('a new conversation and a change of audio device forget the room, and say what a cancelled mic is taken to leak', () => {
    expect(hook).toContain('activityRef.current.forgetRoom(mic.echoCancelled ? CANCELLED_ROOM_LEAK : null)')
    expect(hook).toContain('activityRef.current.forgetRoom(micRef.current?.echoCancelled ? CANCELLED_ROOM_LEAK : null)')
    expect(hook.match(/activityRef\.current\.forgetRoom\(/g)?.length).toBe(2)
    expect(hook).toContain("addEventListener('devicechange'")
  })

  // 2026-12-21, the user: "why did it become paused after I said nothing for a while? Only the user says so."
  it('silence never pauses the conversation: a take that only waits is started afresh, and one they asked for gives way', () => {
    expect(hook).not.toContain('idle-timeout')
    // A take that holds an answer (a sound over it) gives way much sooner: a noise must not leave it silent for six seconds.
    expect(hook).toContain("if (s.listenFirst && quietMs > (s.hold && !s.talkedOver ? HOLD_QUIET_MS : LISTEN_FIRST_MS)) dispatch({ type: 'take-quiet' })")
    expect(hook).toContain('const HOLD_QUIET_MS = 1_500;')
    expect(hook).toContain('const LISTEN_FIRST_MS = 6_000;')
    // The minute that ends is not dropped unheard when something in it was over the room (take-sound.ts); the sound that
    // opened the old recording is not in the new one, so it does not keep every later minute; then the take starts afresh.
    const refresh = hook.slice(hook.indexOf('else if (quietMs > TAKE_REFRESH_MS) {'), hook.indexOf('listenSinceRef.current = now;'))
    expect(refresh).toContain('leaveTake(mic, takeHoldsSound() || bySoundRef.current === s.take);')
    expect(refresh).toContain('if (bySoundRef.current === s.take) bySoundRef.current = 0;')
    expect(refresh.indexOf('leaveTake(')).toBeLessThan(refresh.indexOf('mic.startTake();'))
    expect(refresh.indexOf('mic.startTake();')).toBeGreaterThan(0)
  })

  it('while the session works the mic is heard as under an answer, with the cue\'s own options: it teaches nothing about the room', () => {
    expect(hook).toContain("if (step.state.phase === 'waiting') activityRef.current.reset(talkOverOptions(!!micRef.current?.echoCancelled, true))")
    expect(hook).not.toContain("if (current.phase === 'waiting') activityRef.current.answerOver")
    expect(WAITING_OPTIONS).toEqual({ ...BARGE_IN_OPTIONS, cue: true })
    expect(CANCELLED_WAITING_OPTIONS).toEqual({ ...CANCELLED_BARGE_IN_OPTIONS, cue: true, leastLeak: 1.6, startOverOutputMs: 400 })
    // The swell gives way to what may be someone, before it has lasted long enough to be speech.
    expect(hook).toContain("if (s.phase === 'waiting' && activityRef.current.rising) speakerRef.current?.hushCue();")
    expect(hook).toContain("} else if (s.phase === 'speaking' || s.phase === 'waiting') {")
  })

  it('under an answer the options are the mic\'s: picked where the answer starts and where a held one goes on, nowhere by name', () => {
    // A new answer, and pieces after a gap.
    expect(hook).toMatch(/if \(type === 'speak' \|\| speaker\.idle\) \{\s*noiseHoldsRef\.current = 0;\s*activityRef\.current\.reset\(talkOverOptions\(!!micRef\.current\?\.echoCancelled\)\);/)
    // A held answer going on is heard under the way a new one is. Two holds in a row in one answer that held no
    // words (someone typing) and the rest of it gets the stricter levels: a steady noise must not stall the answer.
    // (A hold for a dictation was no noise and is not counted: the answer that goes on after it is heard as a new one.)
    // (A mic that hears the speaker has those already: a sound has to last longer there, and after a few more the reading ends.)
    expect(hook).toMatch(/if \(speaker\?\.resume\(\)\) \{\s*if \(byNoise\) noiseHoldsRef\.current\+\+;\s*wentOnAtRef\.current = performance\.now\(\);\s*const often = noiseHoldsRef\.current >= NOISE_HOLDS_MAX, cancelled = !!micRef\.current\?\.echoCancelled;\s*activityRef\.current\.reset\(often && !cancelled \? HELD_OFTEN_OPTIONS : talkOverOptions\(!often && cancelled\)\);/)
    expect(hook).toMatch(/const nothingSaid = [^\n]*opened && stateRef\.current\?\.hold && noiseHoldsRef\.current >= NOISE_HOLDS_END \? \{ stop: true \}/)
    expect(hook).toContain('const byNoise = !heldForBoxRef.current;')
    expect(hook).toContain('const NOISE_HOLDS_MAX = 2;')
    expect(hook.match(/noiseHoldsRef\.current/g)?.length).toBe(6)
    expect(hook.match(/talkOverOptions\(/g)?.length).toBe(4)
    // Read on for a while, the noises are forgotten; and what was found in a take is no later take's of the same number.
    expect(hook).toMatch(/now - wentOnAtRef\.current > NOISE_FORGOTTEN_MS && !activityRef\.current\.rising\) \{\s*noiseHoldsRef\.current = 0;\s*activityRef\.current\.reset\(talkOverOptions\(!!mic\.echoCancelled\)\);/)
    expect(hook).toMatch(/event\.type === 'barge-in' && step\.state\.talkedOver\) \{ [^\n]*voiceInRef\.current = \{ take: 0, voice: null \}/)
    expect(hook).not.toMatch(/\b(CANCELLED_)?(BARGE_IN|WAITING)_OPTIONS\b/)
  })

  // 2026-12-21: the take of a talk-over began when it was reported, a quarter second and more after its sound.
  // What the mic then does with the sample (the recording that begins with the sound) is held by take-recorder.test.ts,
  // on the mic itself; here only that the hook hears a talk-over through it and nowhere else.
  it('a talk-over is heard through the mic, which begins the take\'s recording with its sound', () => {
    expect(hook).toContain('const talkOver = mic.hearTalkOver(activityRef.current, rms, now, echo, speakerRef.current?.dipped() ?? false);')
    expect(hook).toContain("if (talkOver) dispatch({ type: 'barge-in'")
    expect(hook.match(/hearTalkOver\(/g)?.length).toBe(1)
    expect(hook.match(/activityRef\.current\.push\(/g)?.length).toBe(1)
  })

  it('a take that holds an answer listens with the levels that stopped it; every other take with the ordinary ones', () => {
    expect(hook).toContain('activityRef.current.reset(stateRef.current?.hold && !stateRef.current.talkedOver ? HELD_TAKE_OPTIONS : LISTEN_OPTIONS);')
    expect(hook.match(/HELD_TAKE_OPTIONS/g)?.length).toBe(2)
  })

  it('a sound over the answer holds it: the cut is told only when the answer is let go, and the message waits for it', () => {
    // The hold is told how long ago its sound began (the answer went on under it since), read before the take's
    // effect, which comes after it in the same step, resets the count.
    expect(hook).toMatch(/case 'hold-speaking': \{\n(\s*\/\/[^\n]*\n)*\s*const began = activityRef\.current\.loudSince;\n\s*speakerRef\.current\?\.hold\(began === null \? 0 : performance\.now\(\) - began\);/)
    expect(hook.match(/\.hold\(/g)?.length).toBe(1)
    // The one place a cut is reported for the voice stopping: a held answer is not idle, so it is reported there too.
    expect(hook).toContain('if (speaker && !speaker.idle) reportCut(effect.goesOn);')
    expect(hook).toContain('const cut = cutReportRef.current;')
  })
})

describe('the options for talking over an answer, by the mic', () => {
  it('a mic the browser cancels the output from gets the softer ones, over an answer and over the waiting cue', () => {
    expect(talkOverOptions(false)).toBe(BARGE_IN_OPTIONS)
    expect(talkOverOptions(false, true)).toBe(WAITING_OPTIONS)
    expect(talkOverOptions(true)).toBe(CANCELLED_BARGE_IN_OPTIONS)
    expect(talkOverOptions(true, true)).toBe(CANCELLED_WAITING_OPTIONS)
    // Softer where the cancelling takes the voice away, the same everywhere else.
    expect(CANCELLED_BARGE_IN_OPTIONS).toEqual({ ...BARGE_IN_OPTIONS, minSpeechRms: 0.012, measuredMinRms: 0.006, startMs: 250, quietCost: 0.5 })
  })

  /** An answer at 0.1 of which next to nothing reaches the mic, then `voice`: one sample of mic loudness every 50 ms. */
  function under(opts: typeof BARGE_IN_OPTIONS, voice: number[]): number | null {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    v.forgetRoom(CANCELLED_ROOM_LEAK)
    let t = feed(v, 0.001, 2000, 0).t
    v.reset(opts)
    for (let i = 0; i < 40; i++) { t += 50; v.push(0.001, t, 0.1) }
    const from = t
    for (const rms of voice) { t += 50; if (v.push(rms, t, 0.1) === 'speech-start') return t - from }
    return null
  }
  /** `ms` of a pattern of samples, repeated. */
  const repeat = (pattern: number[], ms: number) => Array.from({ length: ms / 50 }, (_, i) => pattern[i % pattern.length]!)

  it('a voice of which half the samples come through, in bursts, is heard with the softer options and missed with the others', () => {
    const broken = repeat([0.03, 0.03, 0.03, 0.001, 0.001, 0.001], 3000)
    expect(under(CANCELLED_BARGE_IN_OPTIONS, broken)).toBe(750)
    expect(under(BARGE_IN_OPTIONS, broken)).toBeNull()
    // Loud a quarter of the time is not a voice with either: the softer options still ask for more than a third.
    const sparse = repeat([0.03, 0.03, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001], 4000)
    expect(under(CANCELLED_BARGE_IN_OPTIONS, sparse)).toBeNull()
  })

  it('a soft voice (0.01) is heard with the softer options only', () => {
    const soft = repeat([0.01], 1000)
    expect(under(CANCELLED_BARGE_IN_OPTIONS, soft)).toBe(300)
    expect(under(BARGE_IN_OPTIONS, soft)).toBeNull()
  })

  it('a single click, and a key press every half second, start nothing with either', () => {
    for (const opts of [CANCELLED_BARGE_IN_OPTIONS, BARGE_IN_OPTIONS]) {
      expect(under(opts, [0.3, ...repeat([0.001], 2000)])).toBeNull()
      expect(under(opts, repeat([0.2, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001, 0.001], 5000))).toBeNull()
    }
  })

  // 2026-12-22 (review): where a held answer goes on from was looked for from the place the voice had at the hold,
  // a quarter second and more after the noise began, so the words the noise covered were not read again.
  it('says when the loud time it counts began: the hold comes that long after the noise', () => {
    /** The answer plays over a quiet mic, then `voice`; the time of the first sample of it, and of the talk-over. */
    const heard = (voice: number[]) => {
      const v = new VoiceActivity(LISTEN_OPTIONS)
      v.forgetRoom(CANCELLED_ROOM_LEAK)
      let t = feed(v, 0.001, 2000, 0).t
      v.reset(CANCELLED_BARGE_IN_OPTIONS)
      for (let i = 0; i < 40; i++) { t += 50; v.push(0.001, t, 0.1) }
      expect(v.loudSince).toBeNull()
      const first = t + 50
      for (const rms of voice) { t += 50; if (v.push(rms, t, 0.1) === 'speech-start') return { v, first, at: t } }
      throw new Error('no talk-over')
    }
    // A steady soft voice: the talk-over comes with 250 ms of loud time counted from its first sample.
    const steady = heard(repeat([0.01], 1000))
    expect(steady.v.loudSince).toBe(steady.first)
    expect(steady.at - steady.first).toBe(250)
    // A voice in bursts: the quiet between them takes loud time back, so the talk-over comes later than the loud
    // time counted says. The noise still began at its first sample.
    const broken = heard(repeat([0.03, 0.03, 0.03, 0.001, 0.001, 0.001], 3000))
    expect(broken.v.loudSince).toBe(broken.first)
    expect(broken.at - broken.first).toBe(700)
    expect(broken.v.loudTime).toBeLessThan(broken.at - broken.first)
    // A count spent to nothing is over: the next loud sample begins another, and a reset leaves none.
    const v = new VoiceActivity(CANCELLED_BARGE_IN_OPTIONS)
    v.push(0.001, 0)
    v.push(0.3, 50)
    expect(v.loudSince).toBe(50)
    v.push(0.001, 100)
    v.push(0.001, 150)
    expect(v.loudSince).toBeNull()
    v.push(0.3, 200)
    expect(v.loudSince).toBe(200)
    v.reset()
    expect(v.loudSince).toBeNull()
  })
})

describe('the take that holds an answer hears the voice that stopped it', () => {
  // The mic's level in the 1.5 s after a soft voice held the answer, one sample every 50 ms, as recorded on the
  // sound card harness on 2026-12-21 (Chromium, its cancelling and noise suppression on; thousandths of full scale).
  // The voice went on for all of it. A tenth as loud as the answer, the speaker muted (three takes); a third as loud.
  const RECORDED: Record<string, number[]> = {
    'a tenth as loud, take 1': [10, 9, 8, 0, 0, 6, 10, 9, 7, 3, 6, 0, 0, 7, 8, 1, 0, 4, 11, 13, 9, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    'a tenth as loud, take 2': [10, 6, 4, 6, 3, 6, 10, 12, 0, 0, 8, 11, 10, 7, 4, 6, 0, 0, 5, 9, 0, 1, 0, 10, 11, 12, 2, 1, 0, 0, 0],
    'a tenth as loud, take 3': [7, 4, 8, 3, 3, 11, 13, 11, 0, 0, 12, 12, 10, 8, 4, 7, 0, 0, 10, 5, 1, 0, 11, 13, 16, 11, 2, 0, 0, 0, 0],
    'a third as loud': [31, 10, 0, 0, 0, 0, 0, 2, 27, 18, 6, 7, 18, 13, 6, 7, 8, 4, 12, 14, 4, 1, 2, 12, 10, 4, 2, 4, 0, 10, 16],
  }
  /** When speech starts in a take that hears `samples`, after a quiet room; null when it never does. */
  function heardAfter(opts: typeof LISTEN_OPTIONS, samples: number[]): number | null {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let t = feed(v, 0.001, 2000, 0).t
    v.reset(opts)
    const from = t
    for (const rms of samples) { t += 50; if (v.push(rms, t) === 'speech-start') return t - from }
    return null
  }

  it('its levels are the ordinary ones with the level and the broken-up rule of a cancelled mic\'s talk-over', () => {
    expect(HELD_TAKE_OPTIONS).toEqual({ ...LISTEN_OPTIONS, minSpeechRms: 0.006, quietCost: 0.5 })
    expect(HELD_TAKE_OPTIONS.minSpeechRms).toBe(CANCELLED_BARGE_IN_OPTIONS.measuredMinRms)
    expect(HELD_TAKE_OPTIONS.quietCost).toBe(CANCELLED_BARGE_IN_OPTIONS.quietCost)
  })

  it.each(Object.entries(RECORDED))('%s: the ordinary levels report no speech in it, the held take\'s do, well inside the time it waits', (_name, thousandths) => {
    const samples = thousandths.map((x) => x / 1000)
    expect(heardAfter(LISTEN_OPTIONS, samples)).toBeNull()
    const at = heardAfter(HELD_TAKE_OPTIONS, samples)
    expect(at).not.toBeNull()
    expect(at!).toBeLessThanOrEqual(750)
  })

  it('a quiet room, a click and a key press every half second start no speech in it', () => {
    const quiet = Array.from({ length: 60 }, () => 0.001)
    expect(heardAfter(HELD_TAKE_OPTIONS, quiet)).toBeNull()
    expect(heardAfter(HELD_TAKE_OPTIONS, [0.3, ...quiet])).toBeNull()
    expect(heardAfter(HELD_TAKE_OPTIONS, Array.from({ length: 60 }, (_, i) => (i % 10 === 0 ? 0.2 : 0.001)))).toBeNull()
  })

  it('a room with a steady noise is still judged by its own floor: the softer level never goes under it', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    const t = feed(v, 0.004, 4000, 0).t
    v.reset(HELD_TAKE_OPTIONS)
    expect(v.threshold()).toBeGreaterThan(0.011)
    // The same noise going on is no speech.
    expect(feed(v, 0.004, 3000, t).events).toEqual([])
  })
})

describe('the room is learned only while nothing plays', () => {
  /** A quiet room, then `seconds` of an answer read aloud: the output at 0.1, `leak` of it reaching the mic. */
  function afterAnAnswer(seconds: number, leak: number): { v: VoiceActivity; t: number; room: number } {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let t = feed(v, 0.002, 2000, 0).t
    const room = v.threshold()
    v.reset(BARGE_IN_OPTIONS)
    for (let i = 0; i < seconds * 20; i++) { t += 50; v.push(0.1 * leak, t, 0.1) }
    v.reset(LISTEN_OPTIONS)
    return { v, t, room }
  }

  // The class: whatever played before a take, the level for speech in that take is the room's.
  // (2026-12-20: the answer leaking into the mic was learned as the room, so the first words
  // said after talking over it were not heard, and a tap then dropped them.)
  it.each([[5, 0.2], [20, 0.3], [60, 0.5], [120, 0.8]])('after %i s of an answer leaking at %f, the level for speech is the room\'s and speech is heard at once', (seconds, leak) => {
    const { v, t, room } = afterAnAnswer(seconds, leak)
    expect(v.threshold()).toBeCloseTo(room, 6)
    expect(feed(v, 0.04, 400, t).events).toEqual(['speech-start@200'])
  })

  it('the device\'s own voice (not measurable) leaves the room alone too', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let t = feed(v, 0.002, 2000, 0).t
    const room = v.threshold()
    v.reset(BARGE_IN_OPTIONS)
    for (let i = 0; i < 400; i++) { t += 50; v.push(0.05, t, null) }
    v.reset(LISTEN_OPTIONS)
    expect(v.threshold()).toBeCloseTo(room, 6)
  })

  it('once noises held it often, half a second of noise no longer stops the answer; a sentence still does', () => {
    for (const [options, ms, stops] of [[BARGE_IN_OPTIONS, 500, true], [HELD_OFTEN_OPTIONS, 500, false], [HELD_OFTEN_OPTIONS, 900, true]] as const) {
      const v = new VoiceActivity(options)
      let t = 0
      for (let i = 0; i < 40; i++) { t += 50; v.push(0.01, t, 0.05) }
      expect(v.loudAt).toBeNull()
      const events: string[] = []
      for (let i = 0; i < ms / 50; i++) { t += 50; const e = v.push(0.2, t, 0.05); if (e) events.push(e) }
      expect(v.loudAt).toBe(t)
      expect(events.includes('speech-start'), String(ms)).toBe(stops)
    }
  })

  it('under the answer its own steady level still stops counting as a voice', () => {
    const v = new VoiceActivity(BARGE_IN_OPTIONS)
    let t = 0
    const events: string[] = []
    // A leak the first half second under-measured: the mic then hears 0.06 under an output of 0.1.
    for (let i = 0; i < 10; i++) { t += 50; v.push(0.01, t, 0.1) }
    for (let i = 0; i < 1200; i++) { t += 50; const e = v.push(0.06, t, 0.1); if (e) events.push(e) }
    // It may be taken for a voice once, never again once its level is learned.
    expect(events.filter((e) => e === 'speech-start').length).toBeLessThanOrEqual(1)
    expect(v.threshold()).toBeGreaterThan(0.06)
  })
})

describe('sound in a take', () => {
  it('soft speech below the speech level is sound; a quiet room is not', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let r = feed(v, 0.001, 1000, 0)
    expect(v.sound).toBe(false)
    r = feed(v, 0.008, 400, r.t)
    expect(r.events).toEqual([])
    expect(v.sound).toBe(true)
  })

  it('a click or a few key presses are not sound, and a new take starts with none', () => {
    const v = new VoiceActivity(LISTEN_OPTIONS)
    let r = feed(v, 0.001, 500, 0)
    // Four clicks of one sample each, seconds apart.
    for (let i = 0; i < 4; i++) { r = feed(v, 0.3, 50, r.t); r = feed(v, 0.001, 2000, r.t) }
    expect(v.sound).toBe(false)
    feed(v, 0.05, 400, r.t)
    expect(v.sound).toBe(true)
    v.reset(LISTEN_OPTIONS)
    expect(v.sound).toBe(false)
  })
})
