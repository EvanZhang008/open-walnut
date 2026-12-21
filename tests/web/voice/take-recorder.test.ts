/**
 * The recorder of voice mode's takes (web/src/voice/take-recorder.ts): a take's recording may
 * begin before the take is opened, so the first words of a talk-over are in it.
 *
 * 2026-12-21: a take was a new recording started when the talk-over was reported, a quarter
 * second and more after its sound began. Someone who said only "stop" was over by then: the
 * take held nothing, and the answer went on over them.
 */
import { describe, expect, it } from 'vitest'
import { TakeRecorder } from '../../../web/src/voice/take-recorder'
import { CANCELLED_BARGE_IN_OPTIONS, CANCELLED_ROOM_LEAK, LISTEN_OPTIONS, VoiceActivity } from '../../../web/src/voice/voice-activity'

/** A recorder that hands over one part per 100 ms it ran, when it stops (as a short real one does). */
class FakeRecorder {
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  private since = 0
  constructor(private readonly clock: () => number, readonly log: string[], readonly id: number) {}
  start(): void {
    this.state = 'recording'
    this.since = this.clock()
    this.log.push(`start ${this.id}`)
  }
  stop(): void {
    this.state = 'inactive'
    this.log.push(`stop ${this.id}`)
    const ms = this.clock() - this.since
    this.ondataavailable?.({ data: new Blob(['x'.repeat(Math.round(ms / 100))]) })
    this.onstop?.()
  }
}

function recorder(opts: { cancelled?: boolean; failFirst?: boolean } = {}) {
  const world = { t: 1000, log: [] as string[], made: 0 }
  let fail = !!opts.failFirst
  const takes = new TakeRecorder(
    {} as MediaStream,
    () => opts.cancelled !== false,
    () => {
      if (fail) { fail = false; throw new Error('no recorder') }
      return new FakeRecorder(() => world.t, world.log, ++world.made) as unknown as MediaRecorder
    },
    () => world.t,
  )
  return { takes, world }
}

describe('the recording of a take may begin before the take', () => {
  it('begins when loud time starts being counted, once, and is dropped when the count is spent', () => {
    const { takes, world } = recorder()
    takes.follow(false)
    expect(world.log).toEqual([])
    takes.follow(true)
    takes.follow(true)
    takes.follow(true)
    expect(world.log).toEqual(['start 1'])
    expect(takes.recording).toBe(true)
    // Not a take yet: nothing says the sound is a talk-over.
    expect(takes.beganEarly).toBe(false)
    takes.follow(false)
    expect(world.log).toEqual(['start 1', 'stop 1'])
    expect(takes.recording).toBe(false)
    // The next sound begins another.
    takes.follow(true)
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2'])
    expect(takes.earlyCounts).toEqual({ begun: 2, dropped: 1, taken: 0 })
  })

  it('the talk-over takes that recording as its take: no new recorder, and the take holds the sound from its start', async () => {
    const { takes, world } = recorder()
    takes.follow(true)
    world.t += 300
    takes.start()
    expect(world.log).toEqual(['start 1'])
    expect(takes.beganEarly).toBe(true)
    // The detector is reset for the take: its count no longer rising must not drop a take.
    takes.follow(false)
    expect(takes.recording).toBe(true)
    world.t += 500
    const take = await takes.finish()
    expect(world.log).toEqual(['start 1', 'stop 1'])
    // 800 ms of sound: the 300 before the take opened and the 500 after.
    expect(take).toMatchObject({ format: 'webm', ms: 800 })
    expect(take!.blob.size).toBe(8)
    expect(takes.beganEarly).toBe(false)
    expect(takes.earlyCounts).toEqual({ begun: 1, dropped: 0, taken: 1 })
  })

  it('never through a mic that hears the speaker: nothing is recorded early, and the take begins when it opens', async () => {
    const { takes, world } = recorder({ cancelled: false })
    takes.follow(true)
    takes.follow(true)
    expect(world.log).toEqual([])
    expect(takes.recording).toBe(false)
    world.t += 300
    takes.start()
    expect(world.log).toEqual(['start 1'])
    expect(takes.beganEarly).toBe(false)
    world.t += 500
    expect(await takes.finish()).toMatchObject({ ms: 500 })
    expect(takes.earlyCounts).toEqual({ begun: 0, dropped: 0, taken: 0 })
  })

  it('a take with no sound before it begins when it opens, and a new take ends the one before', () => {
    const { takes, world } = recorder()
    takes.start()
    expect(world.log).toEqual(['start 1'])
    expect(takes.beganEarly).toBe(false)
    // A take that is running is not an early recording: the detector's count neither restarts nor drops it.
    takes.follow(true)
    takes.follow(false)
    expect(world.log).toEqual(['start 1'])
    takes.start()
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2'])
  })

  it('a dropped recording hands nothing to the take after it', async () => {
    const { takes, world } = recorder()
    takes.follow(true)
    world.t += 400
    takes.follow(false)
    takes.start()
    world.t += 200
    const take = await takes.finish()
    expect(take).toMatchObject({ ms: 200 })
    expect(take!.blob.size).toBe(2)
  })

  it('discard ends an early recording as it ends a take', () => {
    const { takes, world } = recorder()
    takes.follow(true)
    takes.discard()
    expect(world.log).toEqual(['start 1', 'stop 1'])
    expect(takes.recording).toBe(false)
    // Nothing is left to drop.
    takes.follow(false)
    expect(takes.earlyCounts.dropped).toBe(0)
  })

  it('a recorder that cannot start early breaks nothing: the take begins when it opens', () => {
    const { takes, world } = recorder({ failFirst: true })
    expect(() => takes.follow(true)).not.toThrow()
    expect(takes.recording).toBe(false)
    takes.follow(false)
    takes.start()
    expect(world.log).toEqual(['start 1'])
    expect(takes.beganEarly).toBe(false)
  })
})

describe('with the rules that hear a talk-over (the loop of useVoiceConversation)', () => {
  /** An answer at 0.1 of which next to nothing reaches the mic, then `voice`: one mic sample every 50 ms. */
  function under(voice: number[]) {
    const { takes, world } = recorder()
    const activity = new VoiceActivity(LISTEN_OPTIONS)
    activity.forgetRoom(CANCELLED_ROOM_LEAK)
    for (let i = 0; i < 40; i++) { world.t += 50; activity.push(0.001, world.t) }
    activity.reset(CANCELLED_BARGE_IN_OPTIONS)
    const sample = (rms: number): boolean => {
      world.t += 50
      const event = activity.push(rms, world.t, 0.1)
      takes.follow(activity.rising)
      return event === 'speech-start'
    }
    for (let i = 0; i < 40; i++) sample(0.001)
    const from = world.t
    for (const rms of voice) {
      if (!sample(rms)) continue
      takes.start()
      return { takes, world, heardAfterMs: world.t - from }
    }
    return { takes, world, heardAfterMs: null }
  }

  it('a short word over the answer is in the take from its first loud sample', async () => {
    // "Stop": 300 ms of voice, then nothing.
    const { takes, world, heardAfterMs } = under([0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.001, 0.001])
    expect(heardAfterMs).toBe(300)
    expect(takes.beganEarly).toBe(true)
    // One recorder, begun at the first loud sample: the 250 ms that set the talk-over off are in the take.
    expect(world.log).toEqual(['start 1'])
    expect((await takes.finish())!.ms).toBe(250)
  })

  it('a click starts a recording that is dropped at the next quiet sample, and nothing is left running', () => {
    const { takes, world, heardAfterMs } = under([0.3, 0.001, 0.001, 0.001, 0.001, 0.001])
    expect(heardAfterMs).toBeNull()
    expect(world.log).toEqual(['start 1', 'stop 1'])
    expect(takes.recording).toBe(false)
  })

  it('an answer nobody talks over starts no recording at all', () => {
    const { world, heardAfterMs } = under(Array.from({ length: 200 }, () => 0.001))
    expect(heardAfterMs).toBeNull()
    expect(world.log).toEqual([])
  })
})
