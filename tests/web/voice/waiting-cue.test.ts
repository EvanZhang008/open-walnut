/**
 * The waiting cue's own sound (web/src/voice/waiting-cue.ts): what keeps every voicing calm, that it
 * never reads as someone talking, and that it stops at once wherever a swell is. Numbers and fakes only:
 * nothing makes a sound. When it plays in a conversation is voice-speaker.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CANCELLED_WAITING_OPTIONS, ECHO_LEARN_MS, VoiceActivity, WAITING_OPTIONS } from '../../../web/src/voice/voice-activity'
import * as cue from '../../../web/src/voice/waiting-cue'

vi.mock('@/hooks/useExperimental', () => ({ experimentalOn: (id: string) => id === 'voice_wait_repeats' }))

const { CANCELLED_CUE_PEAK, CUE_PEAK, SWELL, WaitingCue } = cue
/** Every voicing the module exports, so a new one is held to the same rules. */
const VOICINGS = Object.entries(cue).filter((e): e is [string, cue.CueVoicing] => typeof e[1] === 'object' && 'restsMs' in e[1])

/** How loud a note is `s` seconds into its swell, as a share of the cue's peak. */
const levelAt = (n: cue.CueVoicing['notes'][number], s: number) => {
  const t = s - n.at
  return t <= 0 ? 0 : n.level * (t < n.attackS ? t / n.attackS : Math.exp(-(t - n.attackS) / n.fallS))
}

it('finds the voicings', () => expect(VOICINGS.map((v) => v[0]).sort()).toEqual(['ONE_NOTE', 'SWELL']))

describe.each(VOICINGS)('%s', (_name, voicing) => {
  // 2026-12-22, the user: the first cue (two notes going up every 1.8 s, at full level in 0.03 s) was "very fast"
  // and "makes one anxious". What made it so, held off for every voicing.
  it('stays calm: it starts late and softly, sits low, never climbs, and mostly leaves silence', () => {
    expect(voicing.firstMs).toBeGreaterThanOrEqual(1_500)
    const lasts = Math.max(...voicing.notes.map((n) => n.at + n.attackS + n.fallS * 3))
    let before = 0
    for (const rest of voicing.restsMs) {
      expect(rest).toBeGreaterThan(before)
      expect(rest / 1000).toBeGreaterThan(lasts * 2)
      before = rest
    }
    expect(voicing.firstMs + voicing.restsMs.reduce((sum, r) => sum + r, 0)).toBeLessThanOrEqual(60_000)
    const main = voicing.notes.filter((n) => n.level >= 0.5)
    expect(main.length).toBeGreaterThan(0)
    for (const n of main) expect(n.hz).toBeLessThan(450)
    for (const n of voicing.notes) expect(n.attackS).toBeGreaterThanOrEqual(0.2)
    expect(main.map((n) => n.hz)).toEqual(main.map((n) => n.hz).sort((x, y) => y - x))
  })

  it('has every note at its peak while the detector still learns what the speaker leaks', () => {
    for (const n of voicing.notes) expect((n.at + n.attackS) * 1000).toBeLessThanOrEqual(ECHO_LEARN_MS)
  })

  // 2026-12-22, recorded on a silent sound card (Chromium): its canceller took a swell out of the mic for half a second,
  // or for the whole of the first one, then let it through at up to twice the output's level of that moment. The leak, learned at
  // the first swell only, read as none, and the swells cut their own wait in 18 of 25.
  it('never reads as someone talking when the browser stops cancelling it part way, in the first swell or a later one', () => {
    for (const inFirst of [true, false]) for (let fromMs = 0; fromMs <= 1_500; fromMs += 50) {
      const activity = new VoiceActivity(CANCELLED_WAITING_OPTIONS)
      for (let ms = 0; ms < 14_000; ms += 50) {
        const swellMs = ms % 8_000
        const out = Math.sqrt(voicing.notes.reduce((sum, n) => sum + (CANCELLED_CUE_PEAK * levelAt(n, swellMs / 1000)) ** 2 / 2, 0))
        const through = (inFirst || ms >= 8_000) && swellMs >= fromMs
        expect(activity.push(through ? out * 1.9 : 0, 1_000 + ms, out), `let through from ${fromMs} ms, ${ms} ms in`).toBeNull()
      }
    }
  })

  // 2026-12-22, the same card: after 10 s of quiet the browser's gain control had turned the mic up, and a swell came
  // back at up to five times the output, and stayed in the mic 0.2 s after it ended. No level tells that from a voice;
  // the swell giving way does.
  it.each([1, 2, 3, 5])('gives way before its own echo counts as speech, let through at %s times the output', (gain) => {
    for (let fromMs = 0; fromMs <= 1_500; fromMs += 50) for (const lagMs of [50, 100, 150, 200, 250]) {
      const activity = new VoiceActivity(CANCELLED_WAITING_OPTIONS)
      let hushedAt: number | null = null
      // What the speaker plays at `ms`: the swell, or its fade once it gave way.
      const outAt = (ms: number) => ms < 0 ? 0 : (hushedAt !== null && ms > hushedAt ? Math.exp(-(ms - hushedAt) / 30) : 1)
        * Math.sqrt(voicing.notes.reduce((sum, n) => sum + (CANCELLED_CUE_PEAK * levelAt(n, ms / 1000)) ** 2 / 2, 0))
      for (let ms = 0; ms < 4_000; ms += 50) {
        const heard = activity.push(ms >= fromMs ? outAt(ms - lagMs) * gain : 0, 1_000 + ms, outAt(ms))
        expect(heard, `from ${fromMs} ms, ${lagMs} ms late, ${ms} ms in`).toBeNull()
        if (activity.rising) hushedAt ??= ms
      }
    }
  })

  it('is left to die away when it comes through as loud as it was played', () => {
    for (let fromMs = 0; fromMs <= 1_500; fromMs += 50) for (const gain of [0.5, 1, 1.5]) {
      const activity = new VoiceActivity(CANCELLED_WAITING_OPTIONS)
      const outAt = (ms: number) => Math.sqrt(voicing.notes.reduce((sum, n) => sum + (CANCELLED_CUE_PEAK * levelAt(n, ms / 1000)) ** 2 / 2, 0))
      for (let ms = 0; ms < 4_000; ms += 50) {
        activity.push(ms >= fromMs ? outAt(ms - 100) * gain : 0, 1_000 + ms, outAt(ms))
        expect(activity.rising, `from ${fromMs} ms, ${gain} times, ${ms} ms in`).toBe(false)
      }
    }
  })

  it('a short word in the rest after it is heard as fast as over an answer', () => {
    const activity = new VoiceActivity(CANCELLED_WAITING_OPTIONS)
    const outAt = (ms: number) => Math.sqrt(voicing.notes.reduce((sum, n) => sum + (CANCELLED_CUE_PEAK * levelAt(n, ms / 1000)) ** 2 / 2, 0))
    const events: (string | null)[] = []
    for (let ms = 0; ms < 6_000; ms += 50) events.push(activity.push(ms >= 5_000 && ms <= 5_250 ? 0.05 : 0, 1_000 + ms, outAt(ms)))
    expect(events.filter(Boolean)).toEqual(['speech-start'])
  })

  it('a voice near the mic is heard within 0.6 s while it sounds', () => {
    for (let fromMs = 550; fromMs <= 1_500; fromMs += 50) {
      const activity = new VoiceActivity(CANCELLED_WAITING_OPTIONS)
      let heardMs: number | null = null
      for (let ms = 0; ms < 4_000 && heardMs === null; ms += 50) {
        const out = Math.sqrt(voicing.notes.reduce((sum, n) => sum + (CANCELLED_CUE_PEAK * levelAt(n, ms / 1000)) ** 2 / 2, 0))
        if (activity.push(ms >= fromMs ? 0.05 : 0, 1_000 + ms, out) === 'speech-start') heardMs = ms
      }
      expect(heardMs, `from ${fromMs} ms`).not.toBeNull()
      expect(heardMs! - fromMs).toBeLessThanOrEqual(600)
    }
  })

  // A speaker and a room carry one note better than another; the cue must not cut in on itself for it.
  it('never reads as someone talking, however unevenly its notes reach the mic', () => {
    const leaks = [0.05, 0.2, 0.5, 0.8]
    for (const [opts, peak] of [[WAITING_OPTIONS, CUE_PEAK], [CANCELLED_WAITING_OPTIONS, CANCELLED_CUE_PEAK]] as const) {
      for (const first of leaks) for (const rest of leaks) for (const lateMs of [0, 100]) {
        const activity = new VoiceActivity(opts)
        const rms = (ms: number, leak: (i: number) => number) => Math.sqrt(voicing.notes.reduce((sum, n, i) => sum + (peak * leak(i) * levelAt(n, ms / 1000)) ** 2 / 2, 0))
        for (let ms = 0; ms < 6_000; ms += 50) {
          const room = 0.0008
          const heard = activity.push(Math.hypot(room, rms(ms - lateMs, (i) => (i === 0 ? first : rest))), 1_000 + ms, rms(ms, () => 1))
          expect(heard, `leaks ${first} and ${rest}, ${lateMs} ms late, ${ms} ms in`).toBeNull()
        }
      }
    }
  })
})

describe('stopping', () => {
  interface FakeOsc { onended: (() => void) | null; startAt: number; stops: number[] }
  interface FakeGain { targets: { value: number; at: number }[]; into: unknown[]; gone: boolean }
  let oscs: FakeOsc[], gains: FakeGain[]
  const out = { name: 'out' }
  const ctx = {
    state: 'running', currentTime: 0,
    createOscillator() {
      const o: FakeOsc & Record<string, unknown> = { onended: null, startAt: -1, stops: [], type: '', frequency: { value: 0 }, connect() {}, start(at: number) { o.startAt = at }, stop(at: number) { o.stops.push(at) } }
      oscs.push(o)
      return o
    },
    createGain() {
      const g: FakeGain & Record<string, unknown> = { targets: [], into: [], gone: false, connect(node: unknown) { g.into.push(node) }, disconnect() { g.gone = true } }
      g.gain = { setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime(value: number, at: number) { g.targets.push({ value, at }) } }
      gains.push(g)
      return g
    },
  }
  beforeEach(() => { vi.useFakeTimers(); oscs = []; gains = []; ctx.currentTime = 0 })
  afterEach(() => { vi.useRealTimers() })

  it.each([0.05, 0.2, 1.5])('%s s into a swell: the whole swell fades and every note of it ends within a tenth of a second', (into) => {
    const waiting = new WaitingCue(ctx as unknown as AudioContext, out as unknown as AudioNode)
    waiting.start()
    vi.advanceTimersByTime(SWELL.firstMs)
    expect(oscs).toHaveLength(SWELL.notes.length)
    const swell = gains.find((g) => g.into.includes(out))!
    expect(swell.targets).toEqual([])
    ctx.currentTime = into
    waiting.stop()
    expect(waiting.playing).toBe(false)
    expect(swell.targets).toEqual([{ value: 0, at: into }])
    for (const o of oscs) expect(o.stops.at(-1)).toBeLessThanOrEqual(into + 0.1)
    // The notes over, nothing of the swell stays connected; and no swell follows.
    for (const o of oscs) o.onended?.()
    expect(gains.every((g) => g.gone)).toBe(true)
    vi.advanceTimersByTime(120_000)
    expect(oscs).toHaveLength(SWELL.notes.length)
  })

  it('hushed, the swell sounding ends and the next one still comes when it is due', () => {
    const waiting = new WaitingCue(ctx as unknown as AudioContext, out as unknown as AudioNode)
    waiting.start()
    vi.advanceTimersByTime(SWELL.firstMs)
    ctx.currentTime = 0.3
    waiting.hush()
    waiting.hush()
    expect(gains.find((g) => g.into.includes(out))!.targets).toEqual([{ value: 0, at: 0.3 }])
    for (const o of oscs) expect(o.stops.at(-1)).toBeLessThanOrEqual(0.5)
    expect(waiting.playing).toBe(true)
    vi.advanceTimersByTime(SWELL.restsMs[0]!)
    expect(oscs).toHaveLength(2 * SWELL.notes.length)
    waiting.stop()
  })

  it('a swell played to its end leaves nothing connected and the cue still due', () => {
    const waiting = new WaitingCue(ctx as unknown as AudioContext, out as unknown as AudioNode)
    waiting.start()
    vi.advanceTimersByTime(SWELL.firstMs)
    oscs[0]!.onended?.()
    expect(gains.find((g) => g.into.includes(out))!.gone).toBe(false)
    for (const o of oscs.slice(1)) o.onended?.()
    expect(gains.every((g) => g.gone)).toBe(true)
    expect(waiting.playing).toBe(true)
    waiting.stop()
  })
})
