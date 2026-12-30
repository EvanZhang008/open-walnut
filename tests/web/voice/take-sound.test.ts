/**
 * Whether a take may hold words (web/src/voice/take-sound.ts): a take is dropped only when nothing
 * in it was over the room. Until 2026-12-20 a take that held a voice could be lost.
 */
import { describe, expect, it } from 'vitest'
import { SOUND_MIN_RMS, SOUND_OVER_ROOM, TakeSound } from '../../../web/src/voice/take-sound'
import { LISTEN_OPTIONS } from '../../../web/src/voice/voice-activity'

/** `ms` of one level, a sample every 50 ms. */
const feed = (take: TakeSound, rms: number, ms: number) => { for (let t = 0; t < ms; t += 50) take.push(rms) }

describe('a take may hold words', () => {
  // 2026-12-26: a sentence at -56 dBFS on average (0.002 to 0.004 as read here) was read word for word by the speech engine.
  it('when a voice far under the level for speech was in it, 8 dB over a quiet room', () => {
    const take = new TakeSound()
    feed(take, 0.0005, 1000)
    expect(take.sound).toBe(false)
    feed(take, 0.003, 150)
    expect(take.sound).toBe(true)
    // Far under what voice activity calls speech, or near it.
    expect(0.003).toBeLessThan(LISTEN_OPTIONS.minSpeechRms * 0.6)
  })

  it('says how long nothing was over the room, so what was said and ended is told from someone still talking', () => {
    const take = new TakeSound()
    let now = 0
    const say = (rms: number, ms: number) => { for (let t = 0; t < ms; t += 50) take.push(rms, (now += 50)) }
    say(0.0005, 1000)
    expect(take.stillMs(now)).toBeNull()
    say(0.05, 500)
    expect(take.stillMs(now)).toBe(0)
    say(0.0005, 1500)
    expect(take.stillMs(now)).toBe(1500)
    expect(take.sound).toBe(true)
    take.begin()
    expect(take.stillMs(now)).toBeNull()
  })

  it('not for a silent room, nor for the same soft level in a louder room, where it is the room', () => {
    const silent = new TakeSound()
    feed(silent, 0.0005, 60_000)
    expect(silent.sound).toBe(false)
    const louder = new TakeSound()
    feed(louder, 0.002, 1000)
    feed(louder, 0.003, 150)
    expect(louder.sound).toBe(false)
    // There a voice 8 dB over that room is one.
    feed(louder, 0.002 * SOUND_OVER_ROOM * 1.2, 150)
    expect(louder.sound).toBe(true)
  })

  it('not for anything under -56 dBFS, however silent the room', () => {
    const take = new TakeSound()
    feed(take, 0.0001, 1000)
    feed(take, SOUND_MIN_RMS * 0.9, 500)
    expect(take.sound).toBe(false)
  })

  it('not for clicks and key presses, one sample each, however many', () => {
    const take = new TakeSound()
    feed(take, 0.001, 500)
    for (let i = 0; i < 20; i++) { feed(take, 0.3, 50); feed(take, 0.001, 300) }
    expect(take.sound).toBe(false)
    feed(take, 0.3, 100)
    expect(take.sound).toBe(true)
  })

  it('a new take starts with none, and keeps what it learned of the room', () => {
    const take = new TakeSound()
    feed(take, 0.002, 2000)
    feed(take, 0.02, 200)
    expect(take.sound).toBe(true)
    take.begin()
    expect(take.sound).toBe(false)
    // The room is still the one of 0.002: the level that is 8 dB over a silent room is nothing here.
    feed(take, 0.003, 150)
    expect(take.sound).toBe(false)
  })

  it('a steady sound that goes on is the room after a while: a fan or a hum does not keep every take', () => {
    const take = new TakeSound()
    feed(take, 0.0005, 500)
    feed(take, 0.004, 60_000)
    take.begin()
    feed(take, 0.004, 10_000)
    expect(take.sound).toBe(false)
  })

  it('a measure that begins beside another starts with the room that one learned', () => {
    const take = new TakeSound()
    for (let i = 0; i < 20; i++) take.push(0.0004)
    // Alone, a steady soft voice from the first sample on is taken for the room.
    const alone = new TakeSound()
    alone.begin()
    for (let i = 0; i < 10; i++) alone.push(0.0028)
    expect(alone.sound).toBe(false)
    const beside = new TakeSound()
    beside.begin(take)
    for (let i = 0; i < 10; i++) beside.push(0.0028)
    expect(beside.sound).toBe(true)
  })
})
