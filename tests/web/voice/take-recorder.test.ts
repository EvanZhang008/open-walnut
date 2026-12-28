/**
 * The recorder of voice mode's takes (web/src/voice/take-recorder.ts) and the mic that owns it
 * (web/src/voice/voice-mic.ts): a take's recording may begin before the take is opened, so the
 * first words of a talk-over are in it.
 *
 * 2026-12-21: a take was a new recording started when the talk-over was reported, a quarter
 * second and more after its sound began, so the first words of someone who went on talking
 * were not in it.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LATE_MS, LateMic } from '../../../web/src/voice/late-mic'
import { TakeRecorder } from '../../../web/src/voice/take-recorder'
import { CANCELLED_ROOM_LEAK, LISTEN_OPTIONS, talkOverOptions, VoiceActivity } from '../../../web/src/voice/voice-activity'
import { VoiceMic } from '../../../web/src/voice/voice-mic'

/** A recorder that hands over one part per 100 ms it ran, when it stops (as a short real one does). */
class FakeRecorder {
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  private since = 0
  constructor(private readonly world: World, readonly id: number) {}
  start(): void {
    this.state = 'recording'
    this.since = this.world.t
    this.world.log.push(`start ${this.id}`)
    this.world.startedAt.push(this.world.t)
  }
  stop(): void {
    this.state = 'inactive'
    this.world.log.push(`stop ${this.id}`)
    const ms = this.world.t - this.since
    this.ondataavailable?.({ data: new Blob(['x'.repeat(Math.round(ms / 100))]) })
    this.onstop?.()
  }
}

/** The clock, what the recorders did in order, and when each one started. */
interface World { t: number; log: string[]; made: number; startedAt: number[] }
const newWorld = (): World => ({ t: 1000, log: [], made: 0, startedAt: [] })

function recorder(opts: { failFirst?: boolean } = {}) {
  const world = newWorld()
  let fail = !!opts.failFirst
  const takes = new TakeRecorder(
    {} as MediaStream,
    null,
    () => {
      if (fail) { fail = false; throw new Error('no recorder') }
      return new FakeRecorder(world, ++world.made) as unknown as MediaRecorder
    },
    () => world.t,
  )
  return { takes, world }
}

describe('the take up to this moment, while it goes on', () => {
  it('holds what the recorder had not handed over yet, and the take goes on', async () => {
    const listeners: (() => void)[] = []
    const made = {
      state: 'inactive', mimeType: 'audio/webm', ondataavailable: null as ((e: { data: Blob }) => void) | null, onstop: null as (() => void) | null,
      start() { this.state = 'recording' },
      stop() { this.state = 'inactive'; this.hand('end'); this.onstop?.() },
      hand(part: string) { this.ondataavailable?.({ data: new Blob([part]) }); for (const l of listeners.splice(0)) l() },
      addEventListener(_type: string, l: () => void) { listeners.push(l) },
      requestData() { this.hand('till now,') },
    }
    const takes = new TakeRecorder({} as MediaStream, null, () => made as unknown as MediaRecorder, () => 0)
    expect(await takes.soFar()).toBeNull()
    takes.start()
    made.hand('first,')
    expect(await (await takes.soFar())!.blob.text()).toBe('first,till now,')
    expect(takes.recording).toBe(true)
    expect(await (await takes.finish())!.blob.text()).toBe('first,till now,end')
  })
})

describe('a recording that stands by while the engine reads the take before', () => {
  it('is not dropped by the count of loud time, and is the next take when one opens, from where it began', async () => {
    const { takes, world } = recorder()
    takes.standby()
    expect(world.log).toEqual(['start 1'])
    expect(takes.standingBy).toBe(true)
    takes.follow(false)
    takes.follow(false)
    expect(takes.standingBy).toBe(true)
    world.t += 600
    takes.start()
    expect(takes.standingBy).toBe(false)
    expect(world.log).toEqual(['start 1'])
    // A take now, as any other: the count neither drops it nor starts another.
    takes.follow(false)
    world.t += 400
    expect(await takes.finish()).toMatchObject({ ms: 1000 })
    expect(takes.earlyCounts).toEqual({ begun: 1, dropped: 0, taken: 1 })
  })

  it('stopped by the browser (the microphone went away) still hands over what it recorded', async () => {
    const { takes, world } = recorder()
    takes.standby()
    world.t += 800
    ;(takes as unknown as { run: { recorder: FakeRecorder } }).run.recorder.stop()
    expect(takes.recording).toBe(false)
    expect(takes.standingBy).toBe(true)
    const take = await takes.finish()
    expect(take).toMatchObject({ ms: 800 })
    expect(take!.blob.size).toBe(8)
    expect(takes.standingBy).toBe(false)
  })

  it('is handed over when no take opens, and never begins over a take that runs', async () => {
    const { takes, world } = recorder()
    takes.standby()
    world.t += 500
    expect(await takes.finish()).toMatchObject({ ms: 500 })
    expect(takes.standingBy).toBe(false)
    takes.start()
    takes.standby()
    expect(takes.standingBy).toBe(false)
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2'])
  })
})

/**
 * 2026-12-28: a recording begun at the second loud sample of a talk-over missed the first 100 ms of it, the whole
 * first consonant of 385 made-up words in 401, and the engine wrote another word. It records the microphone as it
 * was LATE_MS before (web/src/voice/late-mic.ts). A stream here is what it says it is; the recorder keeps the one it got.
 */
describe('a recording begun by a talk-over is of the microphone a moment ago', () => {
  const LIVE = { is: 'live' } as unknown as MediaStream
  const LATE = { is: 'late' } as unknown as MediaStream
  function recorder(late: MediaStream | null = LATE) {
    const world = newWorld()
    const of: MediaStream[] = []
    const mic = { stream: late, breaks: 0 }
    const takes = new TakeRecorder(LIVE, mic, (stream) => { of.push(stream); return new FakeRecorder(world, ++world.made) as unknown as MediaRecorder }, () => world.t)
    const talkOver = () => { for (let i = 0; i < 2; i++) { world.t += 50; takes.follow(true) } takes.start() }
    return { takes, world, of, talkOver, mic }
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('only that one, with the microphone itself beside it: a take that begins as it opens, and one that stands by, are of the microphone alone', () => {
    const { takes, of, talkOver } = recorder()
    talkOver()
    takes.start()
    takes.discard()
    takes.standby()
    expect(of).toEqual([LIVE, LATE, LIVE, LIVE])
  })

  it('and the microphone itself while the page\'s audio does not run, when the copy would be silence', () => {
    const { of, talkOver } = recorder(null)
    talkOver()
    expect(of).toEqual([LIVE])
  })

  it('ended by a pause it ends at once; cut off in a word it goes on until that word is in it', async () => {
    const pause = recorder()
    pause.talkOver()
    pause.world.t += 2000
    const whole = pause.takes.finish(1200)
    expect(pause.world.log.slice(-2)).toEqual(['stop 2', 'stop 1'])
    expect((await whole)!.ms).toBe(2000)

    const cut = recorder()
    cut.talkOver()
    cut.world.t += 1000
    let ended = false
    const last = cut.takes.finish(50)
    void cut.takes.ended.then(() => { ended = true })
    // A take that opens meanwhile is its own recording.
    cut.takes.start()
    await vi.advanceTimersByTimeAsync(LATE_MS - 51)
    expect([ended, cut.world.log.includes('stop 2')]).toEqual([false, false])
    cut.world.t += LATE_MS - 50
    await vi.advanceTimersByTimeAsync(1)
    expect((await last)!.ms).toBe(1000 + LATE_MS - 50)
    expect([ended, cut.world.log.includes('stop 2'), cut.takes.recording]).toEqual([true, true, true])
  })

  it('asked for while it goes on, it is asked once that moment is in it; not at all once the take ended', async () => {
    const asked: number[] = []
    const world = newWorld()
    const heard: (() => void)[] = []
    const made = {
      state: 'inactive', mimeType: 'audio/webm', ondataavailable: null as ((e: { data: Blob }) => void) | null, onstop: null as (() => void) | null,
      start() { this.state = 'recording' }, stop() { this.state = 'inactive'; this.onstop?.() },
      addEventListener(_: string, l: () => void) { heard.push(l) },
      requestData() { asked.push(world.t); this.ondataavailable?.({ data: new Blob(['x']) }); for (const l of heard.splice(0)) l() },
    }
    const takes = new TakeRecorder(LIVE, { stream: LATE, breaks: 0 }, (stream) => stream === LIVE ? new FakeRecorder(world, 9) as unknown as MediaRecorder : made as unknown as MediaRecorder, () => world.t)
    takes.follow(true); takes.follow(true); takes.start()
    const clip = takes.soFar()
    world.t += LATE_MS
    await vi.advanceTimersByTimeAsync(LATE_MS)
    expect(asked).toEqual([1000 + LATE_MS])
    expect((await clip)!.ms).toBe(LATE_MS)
    const gone = takes.soFar()
    void takes.finish(LATE_MS)
    await vi.advanceTimersByTimeAsync(LATE_MS)
    expect([await gone, asked.length]).toEqual([null, 1])
  })

  // The copy goes through the page's audio: stopped for 0.9 s in a take of 2 s, that 0.9 s was gone from it (Chromium).
  it('once the page\'s audio stopped in it, the take is what the microphone itself gave', async () => {
    const before = recorder()
    before.talkOver()
    before.world.t += 500
    before.mic.breaks++
    before.world.t += 500
    // What the copy holds is of no use, so nothing waits for its end.
    const take = before.takes.finish(0)
    expect(before.world.log).toEqual(['start 1', 'start 2', 'stop 2', 'stop 1'])
    expect((await take)!.ms).toBe(1000)

    const last = recorder()
    last.talkOver()
    last.world.t += 1000
    const cut = last.takes.finish(0)
    last.mic.breaks++
    last.world.t += LATE_MS
    await vi.advanceTimersByTimeAsync(LATE_MS)
    expect((await cut)!.ms).toBe(1000)
  })

  it('a copy that recorded nothing is no take of silence: the microphone\'s own is there', async () => {
    const world = newWorld()
    const takes = new TakeRecorder(LIVE, { stream: LATE, breaks: 0 }, (stream) => {
      const made = new FakeRecorder(world, ++world.made)
      if (stream === LATE) Object.defineProperty(made, 'ondataavailable', { set() {}, get: () => null })
      return made as unknown as MediaRecorder
    }, () => world.t)
    takes.follow(true); takes.follow(true); takes.start()
    world.t += 800
    expect((await takes.finish(LATE_MS))!.blob.size).toBe(8)
  })

  it('someone else\'s use of the microphone ended: what was heard until then is let go of', () => {
    const wires: string[] = []
    let made = 0
    const node = (id: string) => ({ id, delayTime: { value: 0 }, connect(to: { id: string }) { wires.push(`${id}>${to.id}`); return to }, disconnect(to?: { id: string }) { wires.push(`${id}x${to?.id ?? ''}`) } })
    let changed = () => {}
    const ctx = { state: 'running', addEventListener: (_: string, told: () => void) => { changed = told }, createMediaStreamDestination: () => ({ ...node('out'), stream: LATE }), createDelay: () => node(`delay${++made}`) }
    const late = LateMic.of(ctx as unknown as AudioContext, node('mic') as unknown as AudioNode)!
    expect([late.stream, wires.splice(0)]).toEqual([LATE, ['mic>delay1', 'delay1>out']])
    late.forget()
    // A new delay holds silence: nothing of the old one comes through.
    expect(wires).toEqual(['mic>delay2', 'delay2>out', 'micxdelay1', 'delay1x'])
    ctx.state = 'suspended'
    changed()
    expect([late.stream, late.breaks]).toEqual([null, 1])
    ctx.state = 'running'
    changed()
    expect(late.breaks).toBe(1)
  })
})

describe('a recorder the browser stopped by itself', () => {
  // The microphone went away in the middle of a sentence (headphones off): the recorder is inactive, and what it recorded is still here.
  it('still hands over what it recorded until then', async () => {
    const { takes, world } = recorder()
    takes.start()
    world.t += 700
    const made = (takes as unknown as { run: { recorder: FakeRecorder } }).run.recorder
    made.stop()
    const take = await takes.finish()
    expect(take).toMatchObject({ format: 'webm', ms: 700 })
    expect(take!.blob.size).toBe(7)
    expect(await takes.finish()).toBeNull()
  })
})

describe('the recording of a take may begin before the take', () => {
  it('begins at the second sample in a row of loud time being counted, once, and is dropped when the count is spent', () => {
    const { takes, world } = recorder()
    takes.follow(false)
    expect(world.log).toEqual([])
    takes.follow(true)
    expect(world.log).toEqual([])
    takes.follow(true)
    takes.follow(true)
    expect(world.log).toEqual(['start 1'])
    expect(takes.recording).toBe(true)
    takes.follow(false)
    expect(world.log).toEqual(['start 1', 'stop 1'])
    expect(takes.recording).toBe(false)
    // The next sound begins another, at its own second sample.
    takes.follow(true)
    expect(world.log).toEqual(['start 1', 'stop 1'])
    takes.follow(true)
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2'])
    expect(takes.earlyCounts).toEqual({ begun: 2, dropped: 1, taken: 0 })
  })

  // A keyboard under an answer: each key press is one loud sample, and each one made and stopped a recorder.
  it('single loud samples, however many, make no recorder: the two must be in a row', () => {
    const { takes, world } = recorder()
    for (let i = 0; i < 40; i++) { takes.follow(true); takes.follow(false) }
    expect(world.log).toEqual([])
    expect(takes.earlyCounts).toEqual({ begun: 0, dropped: 0, taken: 0 })
    // One sample before a take, and one after it, are not two in a row.
    takes.follow(true)
    takes.start()
    takes.discard()
    takes.follow(true)
    expect(world.log).toEqual(['start 1', 'stop 1'])
  })

  it('the talk-over takes that recording as its take: no new recorder, and the take holds the sound from its start', async () => {
    const { takes, world } = recorder()
    takes.follow(true)
    takes.follow(true)
    world.t += 300
    takes.start()
    expect(world.log).toEqual(['start 1'])
    // The detector is reset for the take: its count no longer rising must not drop a take.
    takes.follow(false)
    expect(takes.recording).toBe(true)
    world.t += 500
    const take = await takes.finish()
    expect(world.log).toEqual(['start 1', 'stop 1'])
    // 800 ms of sound: the 300 before the take opened and the 500 after.
    expect(take).toMatchObject({ format: 'webm', ms: 800 })
    expect(take!.blob.size).toBe(8)
    expect(takes.earlyCounts).toEqual({ begun: 1, dropped: 0, taken: 1 })
  })

  it('nothing is recorded early while no sound rises: the take begins when it opens', async () => {
    const { takes, world } = recorder()
    takes.follow(false)
    takes.follow(false)
    takes.follow(false)
    expect(world.log).toEqual([])
    expect(takes.recording).toBe(false)
    world.t += 300
    takes.start()
    expect(world.log).toEqual(['start 1'])
    world.t += 500
    expect(await takes.finish()).toMatchObject({ ms: 500 })
    expect(takes.earlyCounts).toEqual({ begun: 0, dropped: 0, taken: 0 })
  })

  it('a take with no sound before it begins when it opens, and a new take ends the one before', () => {
    const { takes, world } = recorder()
    takes.start()
    expect(world.log).toEqual(['start 1'])
    // A take that is running is not an early recording: the detector's count neither restarts nor drops it.
    takes.follow(true)
    takes.follow(true)
    takes.follow(false)
    expect(world.log).toEqual(['start 1'])
    takes.start()
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2'])
    expect(takes.earlyCounts).toEqual({ begun: 0, dropped: 0, taken: 0 })
  })

  it('a dropped recording hands nothing to the take after it', async () => {
    const { takes, world } = recorder()
    takes.follow(true)
    takes.follow(true)
    world.t += 400
    takes.follow(false)
    takes.start()
    world.t += 200
    const take = await takes.finish()
    expect(world.log).toEqual(['start 1', 'stop 1', 'start 2', 'stop 2'])
    expect(take).toMatchObject({ ms: 200 })
    expect(take!.blob.size).toBe(2)
  })

  it('discard ends an early recording as it ends a take', () => {
    const { takes, world } = recorder()
    takes.follow(true)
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
    takes.follow(true)
    expect(() => takes.follow(true)).not.toThrow()
    expect(takes.recording).toBe(false)
    takes.follow(false)
    takes.start()
    expect(world.log).toEqual(['start 1'])
    expect(takes.earlyCounts).toEqual({ begun: 0, dropped: 0, taken: 0 })
  })
})

/**
 * The mic itself, on a made-up stream, with the browser's recorder replaced: what the loop of
 * useVoiceConversation calls for every sample while an answer is read (`hearTalkOver`), then
 * `startTake` at the talk-over. Nothing here reads the source: with the early recording off
 * anywhere on that path (the mic not following the count, the mic saying it may not record
 * early, the recorder not handing its recording over), these fail.
 */
function micOf(cancelled: boolean) {
  const world = newWorld()
  vi.stubGlobal('MediaRecorder', class { constructor() { return new FakeRecorder(world, ++world.made) } })
  vi.spyOn(performance, 'now').mockImplementation(() => world.t)
  const track = { getSettings: () => ({ echoCancellation: cancelled }), addEventListener: () => {}, stop: () => {} }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  // The constructor is private (the app opens a mic with VoiceMic.open, which asks the browser for one).
  const Mic = VoiceMic as unknown as new (stream: unknown, analyser: unknown, source: unknown, hold: unknown) => VoiceMic
  return { mic: new Mic(stream, { fftSize: 1024 }, { disconnect: () => {} }, { release: () => {} }), world }
}

/** A quiet room, then an answer being read, heard the way the hook hears it for that mic. */
function listeningUnderAnAnswer(cancelled: boolean) {
  const { mic, world } = micOf(cancelled)
  const activity = new VoiceActivity(LISTEN_OPTIONS)
  activity.forgetRoom(cancelled ? CANCELLED_ROOM_LEAK : null)
  for (let i = 0; i < 40; i++) { world.t += 50; activity.push(0.001, world.t) }
  activity.reset(talkOverOptions(cancelled))
  return { mic, world, activity }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the mic hands a talk-over the recording that began with its sound', () => {
  /** An answer at 0.1 of which next to nothing reaches the mic, then `voice`: one mic sample every 50 ms, up to the talk-over. */
  function under(voice: number[], opts: { cancelled?: boolean; deviceVoice?: boolean } = {}) {
    const { mic, world, activity } = listeningUnderAnAnswer(opts.cancelled !== false)
    const sample = (rms: number): boolean => {
      world.t += 50
      return mic.hearTalkOver(activity, rms, world.t, opts.deviceVoice ? null : 0.1)
    }
    for (let i = 0; i < 40; i++) sample(0.001)
    const from = world.t
    for (const rms of voice) {
      if (!sample(rms)) continue
      world.log.push('talk-over')
      mic.startTake()
      return { mic, world, heardAfterMs: world.t - from, from }
    }
    return { mic, world, heardAfterMs: null, from }
  }
  const TALKING = Array.from({ length: 20 }, () => 0.3)

  it('the take is the recorder started before the talk-over was reported, one sample after the sound began, and no new one', async () => {
    const { mic, world, heardAfterMs, from } = under([0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05])
    expect(heardAfterMs).toBe(300)
    // One recorder, running before the talk-over was reported; opening the take made no other.
    expect(world.log).toEqual(['start 1', 'talk-over'])
    expect(mic.recording).toBe(true)
    expect(mic.earlyTakes).toEqual({ begun: 1, dropped: 0, taken: 1 })
    // The first loud sample is at 50 ms: the recording began at the next one.
    expect(world.startedAt[0]! - from).toBe(100)
    // What it hands over at the end is that recording: the 200 ms before the talk-over, and what came after.
    world.t += 400
    const take = await mic.finishTake()
    expect(world.log).toEqual(['start 1', 'talk-over', 'stop 1'])
    expect(take).toMatchObject({ ms: 600 })
    expect(take!.blob.size).toBe(6)
  })

  // 2026-12-26: the Mac app's mic. Its take used to begin at the talk-over, a third of a second and more into the words.
  it('a mic that hears the speaker hands over the recording that began with the sound too: the first words are in its take', async () => {
    const { mic, world, heardAfterMs, from } = under(TALKING, { cancelled: false })
    expect(heardAfterMs).not.toBeNull()
    expect(heardAfterMs!).toBeGreaterThanOrEqual(350)
    expect(world.log).toEqual(['start 1', 'talk-over'])
    expect(mic.earlyTakes).toEqual({ begun: 1, dropped: 0, taken: 1 })
    expect(world.startedAt[0]! - from).toBe(100)
    world.t += 400
    // What was said before the talk-over was told, less the one sample the recording waits, and the 400 ms after.
    expect(await mic.finishTake()).toMatchObject({ ms: heardAfterMs! - 100 + 400 })
  })

  it('under the device\'s own voice, which no browser takes out of the mic, nothing is recorded before the talk-over either', () => {
    const { mic, world, heardAfterMs } = under(TALKING, { deviceVoice: true })
    expect(heardAfterMs).not.toBeNull()
    expect(world.log).toEqual(['talk-over', 'start 1'])
    expect(mic.earlyTakes).toEqual({ begun: 0, dropped: 0, taken: 0 })
  })

  it('a click starts no recording; a sound of two samples starts one that is dropped when its count is spent', () => {
    const click = under([0.3, 0.001, 0.001, 0.001, 0.001, 0.001])
    expect(click.heardAfterMs).toBeNull()
    expect(click.world.log).toEqual([])
    const knock = under([0.3, 0.3, 0.001, 0.001, 0.001, 0.001])
    expect(knock.heardAfterMs).toBeNull()
    expect(knock.world.log).toEqual(['start 1', 'stop 1'])
    expect(knock.mic.recording).toBe(false)
    expect(knock.mic.earlyTakes).toEqual({ begun: 1, dropped: 1, taken: 0 })
  })

  it('an answer nobody talks over starts no recording at all', () => {
    const { world, heardAfterMs } = under(Array.from({ length: 200 }, () => 0.001))
    expect(heardAfterMs).toBeNull()
    expect(world.log).toEqual([])
  })
})

describe('on recordings of a mic whose browser cancels the output (tests/fixtures/voice-cancelled-mic)', () => {
  interface Answer { name: string; endMs: number; voices: { kind: string; atMs: number }[]; rows: [number, number, number][] }
  const answers = (JSON.parse(readFileSync('tests/fixtures/voice-cancelled-mic/answers.json', 'utf8')) as { answers: Answer[] }).answers
  /** A voice file lasts under four seconds; its samples, and the echo that trails them, are left out this long. */
  const VOICE_MS = 5500

  /**
   * One recorded answer through the mic, the samples of the voices at `skip` left out, up to the first talk-over
   * (the take opens there) or the answer's end. `counts`: how often loud time began to be counted, and how often
   * for one sample only. `began`: rows between the first sample of the count that became the talk-over and the
   * take's recording.
   */
  function play(answer: Answer, skip: number[]) {
    const { mic, world } = micOf(true)
    const activity = new VoiceActivity(LISTEN_OPTIONS)
    activity.forgetRoom(CANCELLED_ROOM_LEAK)
    for (const [ms, level] of answer.rows) if (ms < 0) activity.push(level / 10000, ms)
    activity.reset(talkOverOptions(true))
    const counts = { rises: 0, single: 0 }
    let run = 0
    let row = 0
    let roseAtRow = 0
    const startedAtRow: number[] = []
    for (const [ms, level, out] of answer.rows) {
      if (ms < 0 || ms >= answer.endMs) continue
      if (skip.some((at) => ms >= at - 100 && ms < at + VOICE_MS)) continue
      row++
      world.t = ms
      const heard = mic.hearTalkOver(activity, level / 10000, ms, out / 10000)
      while (startedAtRow.length < world.startedAt.length) startedAtRow.push(row)
      if (activity.rising) {
        if (run++ === 0) { counts.rises++; roseAtRow = row }
      } else {
        if (run === 1) counts.single++
        run = 0
      }
      if (!heard) continue
      mic.startTake()
      return { mic, world, counts, heardAtMs: ms, began: startedAtRow.at(-1)! - roseAtRow }
    }
    return { mic, world, counts, heardAtMs: null, began: null }
  }

  it.each(answers.map((a) => [a.name, a] as const))('%s: the take of the voice talking over it is a recording begun one sample after its sound, never a new one', (_name, answer) => {
    const voice = answer.voices.find((v) => v.kind !== 'far')!
    const heard = play(answer, answer.voices.filter((v) => v !== voice).map((v) => v.atMs))
    expect(heard.heardAtMs, 'never heard').not.toBeNull()
    expect(heard.heardAtMs!).toBeGreaterThanOrEqual(voice.atMs)
    expect(heard.mic.earlyTakes.taken).toBe(1)
    expect(heard.began).toBe(1)
    // The take opened on a recorder that was already running: the last thing the recorders did is a start, before it.
    expect(heard.world.log.at(-1)).toMatch(/^start /)
    expect(heard.world.made).toBe(heard.mic.earlyTakes.begun)
  })

  // What the second sample saves: a recorder was made for every count, and most counts are one loud sample.
  it('with nobody talking, the six answers make a recorder only for a count of two samples and more', () => {
    const total = { rises: 0, single: 0, begun: 0 }
    for (const answer of answers) {
      const alone = play(answer, answer.voices.map((v) => v.atMs))
      expect(alone.heardAtMs).toBeNull()
      expect(alone.mic.earlyTakes.begun).toBe(alone.counts.rises - alone.counts.single)
      expect(alone.mic.earlyTakes.dropped).toBe(alone.mic.earlyTakes.begun)
      expect(alone.mic.recording).toBe(false)
      total.rises += alone.counts.rises
      total.single += alone.counts.single
      total.begun += alone.mic.earlyTakes.begun
    }
    // Measured on these six: loud time began to be counted 12 times, 9 of them for one sample.
    expect(total).toEqual({ rises: 12, single: 9, begun: 3 })
  })
})

// 2026-12-27: the Mac app's recorder probe (tests/desktop/voice-recorder-page.ts) still passed the
// predicate an earlier constructor took. That page is built with no type check, so the predicate was
// taken for the recorder factory, and on the CI Mac no take was recorded.
describe('who makes a recorder outside this file', () => {
  it('gives it the stream, and the late microphone at most: the other arguments are for tests', () => {
    for (const file of ['web/src/voice/voice-mic.ts', 'tests/desktop/voice-recorder-page.ts']) {
      const made = [...readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').matchAll(/new TakeRecorder\(([^)]*)\)/g)]
      expect(made.length, file).toBeGreaterThan(0)
      for (const call of made) expect(call[1], file).toMatch(file.endsWith('voice-mic.ts') ? /^stream, late$/ : /^[\w.]+$/)
    }
  })
})
