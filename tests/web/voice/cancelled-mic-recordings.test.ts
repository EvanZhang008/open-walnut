/**
 * The detector on recordings of a mic whose browser cancels the output
 * (tests/fixtures/voice-cancelled-mic, a silent virtual sound card: see its README).
 *
 * The cancelling leaves next to nothing of the answer at the mic, and takes most of a
 * voice away with it: a half to a quarter of a voice's samples come through. The options
 * for the other mics ask for most of a stretch to be loud, so they miss a voice as loud
 * as the answer; `CANCELLED_BARGE_IN_OPTIONS` hear it, and no answer cuts itself. The
 * made-up rooms (echo-bench.test.ts) cannot show this: they have no cancelling in them.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BARGE_IN_OPTIONS, CANCELLED_BARGE_IN_OPTIONS, CANCELLED_ROOM_LEAK, LISTEN_OPTIONS, talkOverOptions, VoiceActivity, type VoiceActivityOptions } from '../../../web/src/voice/voice-activity'

interface Answer { name: string; endMs: number; voices: { kind: string; atMs: number }[]; rows: [number, number, number][] }
const answers = (JSON.parse(readFileSync('tests/fixtures/voice-cancelled-mic/answers.json', 'utf8')) as { answers: Answer[] }).answers

/** A voice file lasts under four seconds; its samples, and the echo that trails them, are left out this long. */
const VOICE_MS = 4000
const TRAIL_MS = 1500
/**
 * From the start of the voice file (its sound begins about 300 ms in) to the speech start, at most.
 * Measured on these six with the cancelled options: 710, 1731, 1462, 1068, 1468 and 637 ms.
 */
const HEARD_WITHIN_MS = 1800
/** The other mics' options on the same six: four never heard it, two after 3618 and 3987 ms. */
const MISSED_FOR_MS = 3000

/** The answer through the detector the way the hook feeds it, with the samples of the voices at `skip` left out: when speech first started. */
function firstStart(answer: Answer, opts: VoiceActivityOptions, skip: number[]): number | null {
  const act = new VoiceActivity(LISTEN_OPTIONS)
  act.forgetRoom(CANCELLED_ROOM_LEAK)
  for (const [ms, mic] of answer.rows) if (ms < 0) act.push(mic / 10000, ms)
  act.reset(opts)
  for (const [ms, mic, out] of answer.rows) {
    if (ms < 0 || ms >= answer.endMs) continue
    if (skip.some((at) => ms >= at - 100 && ms < at + VOICE_MS + TRAIL_MS)) continue
    if (act.push(mic / 10000, ms, out / 10000) === 'speech-start') return ms
  }
  return null
}

/** The voice as loud as the answer, and the others (left out when it is the one listened for). */
const loud = (answer: Answer) => answer.voices.find((v) => v.kind !== 'far')!
const others = (answer: Answer) => answer.voices.filter((v) => v !== loud(answer)).map((v) => v.atMs)

describe('a mic whose browser cancels the output, on recordings', () => {
  it('the fixture is what the README says: six answers of about 23 s, sampled every 50 ms, each with a voice as loud as the answer', () => {
    expect(answers).toHaveLength(6)
    for (const a of answers) {
      expect(a.endMs).toBeGreaterThan(20_000)
      expect(a.rows.filter(([ms]) => ms >= 0).length).toBeGreaterThan(400)
      expect(a.rows.every((r) => r.length === 3 && r.every(Number.isInteger))).toBe(true)
      expect(loud(a)).toBeDefined()
    }
  })

  it('the hook picks these options for such a mic', () => {
    expect(talkOverOptions(true)).toBe(CANCELLED_BARGE_IN_OPTIONS)
  })

  it.each(answers.map((a) => [a.name, a] as const))('%s: with nobody talking the answer does not cut itself', (_name, answer) => {
    const all = answer.voices.map((v) => v.atMs)
    expect(firstStart(answer, CANCELLED_BARGE_IN_OPTIONS, all)).toBeNull()
    expect(firstStart(answer, BARGE_IN_OPTIONS, all)).toBeNull()
  })

  it.each(answers.map((a) => [a.name, a] as const))('%s: a voice as loud as the answer is heard under it', (_name, answer) => {
    const voice = loud(answer)
    const at = firstStart(answer, CANCELLED_BARGE_IN_OPTIONS, others(answer))
    expect(at, 'never heard').not.toBeNull()
    // Not before the voice (that would be the answer cutting itself), and soon after it.
    expect(at!).toBeGreaterThanOrEqual(voice.atMs)
    expect(at! - voice.atMs).toBeLessThanOrEqual(HEARD_WITHIN_MS) // wall-clock-ok: recorded time, the fixture's own stamps 50 ms apart; no clock is read
  })

  // Why the softer options exist: the day this fails, the stricter ones hear a cancelled voice and the two sets can be one again.
  it.each(answers.map((a) => [a.name, a] as const))('%s: the options of the other mics miss that voice', (_name, answer) => {
    const voice = loud(answer)
    const at = firstStart(answer, BARGE_IN_OPTIONS, others(answer))
    if (at !== null) expect(at - voice.atMs).toBeGreaterThan(MISSED_FOR_MS)
  })
})
