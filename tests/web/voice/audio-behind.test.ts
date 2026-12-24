/**
 * How far the page's audio fell behind the clock (web/src/voice/audio-behind.ts), counted from
 * the chunks the audio thread hands over.
 *
 * The class this guards: the voice log says whether a machine's audio falls behind when it is
 * busy, which is when a lone stop word is heard less often. A measure that misses a fall says the
 * machine is fine when it is not; one that calls a thread that was merely busy a fall blames the
 * audio for nothing.
 */
import { describe, expect, it } from 'vitest'
import { AudioBehind, BEHIND_LIMIT_MS, FallTeller } from '../../../web/src/voice/audio-behind'

const RATE = 48_000
const CHUNK = 2048
const CHUNK_MS = (CHUNK / RATE) * 1000

/** Feeds chunks whose sound ends at the times `at(i)` (ms) says; returns the clock after the last. */
function feed(behind: AudioBehind, from: number, chunks: number, arrives: (i: number, due: number) => number, start = 0): number {
  let due = start
  for (let i = 0; i < chunks; i++) {
    due += CHUNK_MS
    behind.push(CHUNK, arrives(from + i, due))
  }
  return due
}

describe('how far the audio fell behind the clock', () => {
  it('audio that keeps time is 0 behind, however long it runs', () => {
    const behind = new AudioBehind(RATE)
    feed(behind, 0, 2000, (_i, due) => due)
    expect(behind.ms).toBe(0)
  })

  it('chunks held up on their way (a busy thread) are not a fall: the ones after them are on time again', () => {
    const behind = new AudioBehind(RATE)
    // Every fourth chunk comes 35 ms late.
    feed(behind, 0, 600, (i, due) => (i % 4 === 0 ? due + 35 : due))
    expect(behind.ms).toBeLessThan(1) // wall-clock-ok: worked out from the times the test hands each chunk; no clock is read.
  })

  it.each([200, 400, 800, 1500])('a thread held up for %i ms hands its waiting chunks over at once: at no chunk of them, or after, is that a fall', (held) => {
    const behind = new AudioBehind(RATE)
    let due = 0
    let most = 0
    const push = (at: number) => { behind.push(CHUNK, at); most = Math.max(most, behind.ms) }
    for (let i = 0; i < 200; i++) { due += CHUNK_MS; push(due) }
    // The chunks whose sound ended while the thread was held all arrive when it is free again.
    const free = due + held
    while (due + CHUNK_MS <= free) { due += CHUNK_MS; push(free) }
    for (let i = 0; i < 200; i++) { due += CHUNK_MS; push(due) }
    expect(most).toBeLessThan(BEHIND_LIMIT_MS)
  })

  it('sound that came 64 ms late for good shows within a third of a second, stays for ten seconds, and is forgotten after', () => {
    const behind = new AudioBehind(RATE)
    let due = feed(behind, 0, 240, (_i, d) => d)
    expect(behind.ms).toBe(0)
    // From here on every chunk arrives 64 ms later than its sound is long.
    due = feed(behind, 0, 8, (_i, d) => d + 64, due)
    expect(behind.ms).toBeGreaterThanOrEqual(63)
    due = feed(behind, 0, Math.round(9000 / CHUNK_MS), (_i, d) => d + 64, due)
    expect(behind.ms).toBeGreaterThanOrEqual(63)
    feed(behind, 0, Math.round(2000 / CHUNK_MS), (_i, d) => d + 64, due)
    expect(behind.ms).toBe(0)
  })

  it('falls add up: 12 ms three times within the window is 36 ms behind', () => {
    const behind = new AudioBehind(RATE)
    let due = feed(behind, 0, 100, (_i, d) => d)
    for (const late of [12, 24, 36]) due = feed(behind, 0, 30, (_i, d) => d + late, due)
    expect(behind.ms).toBeGreaterThanOrEqual(35)
    expect(behind.ms).toBeLessThan(37) // wall-clock-ok: worked out from the times the test hands each chunk; no clock is read.
  })

  it('audio that stood still (a suspended context) and went on is not a fall', () => {
    const behind = new AudioBehind(RATE)
    const due = feed(behind, 0, 100, (_i, d) => d)
    feed(behind, 0, 100, (_i, d) => d + 30_000, due)
    expect(behind.ms).toBe(0)
  })

  it('before any chunk it is 0', () => {
    expect(new AudioBehind(RATE).ms).toBe(0)
  })
})

describe('telling a fall', () => {
  it('is told once when it reaches the limit, and again only after its window has passed', () => {
    const teller = new FallTeller()
    expect(teller.tell(BEHIND_LIMIT_MS - 0.1, 0)).toBe(false)
    expect(teller.tell(BEHIND_LIMIT_MS, 100)).toBe(true)
    expect(teller.tell(300, 200)).toBe(false)
    expect(teller.tell(300, 10_099)).toBe(false)
    expect(teller.tell(25, 10_100)).toBe(true)
    expect(teller.tell(0, 30_000)).toBe(false)
  })
})
