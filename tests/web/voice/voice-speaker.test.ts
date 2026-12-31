/**
 * Voice mode's speaker queue (web/src/voice/voice-speaker.ts): pieces said in order,
 * the next one's audio fetched while one plays (pieces added mid-play included), one
 * promise for the whole queue, stop and say, and the waiting cue; a streamed piece
 * (a PcmFeed) scheduled run by run as it arrives. Web Audio and the speech route
 * are fakes; nothing makes a sound. The fake route names no engine (`readBy: null`,
 * an older server), so no reply is pinned here: one voice for one reply has its
 * own file (one-voice-per-reply.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Fetch {
  text: string; previousText?: string; nextText?: string; engine?: string; voice?: string; signal?: AbortSignal
  resolve: () => void; reject: (err: Error) => void; resolveWith: (audio: unknown) => void
  /** Answered by a server that says which voice read it. */
  resolveReadBy: (readBy: { engine: string; voice: string }) => void
}
const fetches: Fetch[] = []

/** The experiment `voice_wait_repeats`, as the page would read it; on here, so the cue's rules are held on the voicing with more than one swell. */
const repeats = vi.hoisted(() => ({ on: true }))
vi.mock('@/hooks/useExperimental', () => ({ experimentalOn: (id: string) => id === 'voice_wait_repeats' && repeats.on }))

vi.mock('../../../web/src/api/voice', () => ({
  speakPiece: (piece: { text: string; previousText?: string; nextText?: string }, signal?: AbortSignal) => new Promise<unknown>((resolve, reject) => {
    fetches.push({ ...piece, signal, resolve: () => resolve({ audio: new ArrayBuffer(8), readBy: null }), reject, resolveWith: (audio) => resolve({ audio, readBy: null }), resolveReadBy: (readBy) => resolve({ audio: new ArrayBuffer(8), readBy }) })
  }),
  SpeakError: class extends Error {
    constructor(message: string, readonly status: number, readonly fallback: boolean, readonly code = '') { super(message) }
  },
  spokenReply: async () => null,
}))

import { VoiceSpeaker, type SpeakerOptions } from '../../../web/src/voice/voice-speaker'
import { CANCELLED_CUE_PEAK, CUE_PEAK, SWELL } from '../../../web/src/voice/waiting-cue'
import { SpeakError } from '../../../web/src/api/voice'
import { PcmFeed } from '../../../web/src/voice/pcm-feed'
import { clauseStart } from '../../../web/src/voice/read-position'
import { log } from '../../../web/src/utils/log'

/** The device's own voices, made on it (device-voice.ts reads with no other kind). */
const DEVICE_VOICES = ['en-US', 'zh-CN'].map((lang) => ({ name: '', lang, localService: true }))

interface FakeSource { onended: (() => void) | null; started: boolean; at?: number; stopped?: boolean; buffer: { duration: number; data: Float32Array[] } | null }

class FakeContext {
  state: AudioContextState = 'running'
  currentTime = 0
  /** How far the clock is ahead of what is heard; a browser that reports none leaves it out. */
  outputLatency: number | undefined = undefined
  destination = {}
  sources: FakeSource[] = []
  oscillators = 0
  /** The loudness each note of the cue was ramped up to, in order. */
  peaks: number[] = []
  // A steady level, so outputLevel() reads non-zero whenever it measures.
  createAnalyser() { return { fftSize: 2048, connect() {}, getFloatTimeDomainData(buf: Float32Array) { buf.fill(0.5) } } }
  decodeAudioData() { return Promise.resolve({ duration: 30 }) }
  createBuffer(channels: number, length: number, rate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return { duration: length / rate, data, getChannelData: (c: number) => data[c]! }
  }
  createBufferSource() {
    const s: FakeSource & Record<string, unknown> = { onended: null, started: false, buffer: null, connect() {}, start(at?: number) { s.started = true; s.at = at }, stop() { s.stopped = true } }
    this.sources.push(s)
    return s
  }
  createOscillator() {
    this.oscillators++
    return { type: 'sine', frequency: { value: 0 }, connect() {}, start() {}, stop() {}, onended: null }
  }
  createGain() {
    const param = { setValueAtTime() {}, linearRampToValueAtTime: (value: number) => { this.peaks.push(value) }, setTargetAtTime() {}, cancelScheduledValues() {} }
    return { gain: param, connect() {}, disconnect() {} }
  }
  resume() { return Promise.resolve() }
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }
const reply = (...chunks: string[]) => ({ text: chunks.join(' '), language: 'en-US', truncated: false, chunks })

let ctx: FakeContext
let speaker: VoiceSpeaker

beforeEach(() => {
  fetches.length = 0
  ctx = new FakeContext()
  speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'elevenlabs')
})

afterEach(() => { speaker.stop(); vi.useRealTimers() })

/** The playing piece ends. */
const endPlaying = () => { const s = ctx.sources.at(-1)!; s.onended?.() }

describe('voice speaker queue', () => {
  it('says the pieces in order and resolves done once, for pieces added while it plays too', async () => {
    const outcome = vi.fn()
    const first = speaker.enqueue(reply('One.', 'Two.'))
    void first.then(outcome)
    expect(fetches.map((f) => f.text)).toEqual(['One.'])
    fetches[0]!.resolve()
    await settle()
    // One plays, Two's audio is on its way; Three joins the same queue.
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'Two.'])
    expect(speaker.enqueue(reply('Three.'))).toBe(first)
    endPlaying()
    fetches[1]!.resolve()
    await settle()
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'Two.', 'Three.'])
    endPlaying()
    fetches[2]!.resolve()
    await settle()
    endPlaying()
    await settle()
    expect(outcome).toHaveBeenCalledTimes(1)
    expect(outcome).toHaveBeenCalledWith('done')
    expect(speaker.idle).toBe(true)
    // Each piece names the one before it, across replies, for the voice's continuity.
    expect(fetches.map((f) => f.previousText)).toEqual([undefined, 'One.', 'Two.'])
  })

  it('a piece added while the last one plays is fetched at once, not after it ends', async () => {
    void speaker.enqueue(reply('Only.'))
    fetches[0]!.resolve()
    await settle()
    expect(ctx.sources.at(-1)!.started).toBe(true)
    void speaker.enqueue(reply('Streamed next.'))
    expect(fetches.map((f) => f.text)).toEqual(['Only.', 'Streamed next.'])
  })

  it('stop resolves stopped and drops the queue; the next enqueue starts a new one', async () => {
    const first = speaker.enqueue(reply('A.', 'B.'))
    fetches[0]!.resolve()
    await settle()
    speaker.stop()
    expect(await first).toBe('stopped')
    expect(speaker.idle).toBe(true)
    const second = speaker.enqueue(reply('C.'))
    expect(second).not.toBe(first)
    expect(fetches.at(-1)!.text).toBe('C.')
    expect(fetches.at(-1)!.previousText).toBeUndefined()
  })

  it('say replaces whatever is queued', async () => {
    const first = speaker.enqueue(reply('Old one.', 'Old two.'))
    const said = speaker.say(reply('New.'))
    expect(await first).toBe('stopped')
    expect(fetches.at(-1)!.text).toBe('New.')
    fetches.at(-1)!.resolve()
    await settle()
    endPlaying()
    expect(await said).toBe('done')
  })

  it('the waiting cue swells only while idle, stops at speech, and goes quiet after its last swell', async () => {
    vi.useFakeTimers()
    const swell = SWELL.notes.length
    speaker.waitingCue(true)
    vi.advanceTimersByTime(SWELL.firstMs + 100)
    expect(ctx.oscillators).toBe(swell)
    expect(speaker.outputLevel()).not.toBeNull()
    // Speech turns it off at once.
    void speaker.enqueue(reply('Words.'))
    vi.advanceTimersByTime(30_000)
    expect(ctx.oscillators).toBe(swell)
    speaker.stop()
    // A long wait: every swell of the list, then nothing more.
    speaker.waitingCue(true)
    vi.advanceTimersByTime(10 * 60_000)
    const atEnd = ctx.oscillators
    expect(atEnd).toBe(swell * (2 + SWELL.restsMs.length))
    // Asking again in the same wait does not restart it; a new wait does.
    speaker.waitingCue(true)
    vi.advanceTimersByTime(60_000)
    expect(ctx.oscillators).toBe(atEnd)
    speaker.waitingCue(false)
    speaker.waitingCue(true)
    vi.advanceTimersByTime(SWELL.firstMs + 100)
    expect(ctx.oscillators).toBe(atEnd + swell)
  })

  it('with the experiment off, a wait has one soft note and silence after it; the switch is read at each wait', () => {
    vi.useFakeTimers()
    repeats.on = false
    speaker.waitingCue(true)
    vi.advanceTimersByTime(10 * 60_000)
    expect(ctx.oscillators).toBe(1)
    repeats.on = true
    speaker.waitingCue(false)
    speaker.waitingCue(true)
    vi.advanceTimersByTime(SWELL.firstMs + 100)
    expect(ctx.oscillators).toBe(1 + SWELL.notes.length)
  })

  // 2026-12-21, measured on a silent sound card: the cue at its usual loudness cost the answer after it its talk-over
  // on a mic the browser cancels the output from (its canceller lost what it had learned on the two pure tones).
  it('the cue is under half as loud on a mic the browser cancels the output from, and the swells to come follow the mic within one wait', () => {
    vi.useFakeTimers()
    const at = (peak: number) => SWELL.notes.map((n) => peak * n.level)
    speaker.waitingCue(true)
    vi.advanceTimersByTime(SWELL.firstMs + 100)
    expect(ctx.peaks).toEqual(at(CUE_PEAK))
    speaker.waitingCue(false)
    speaker.waitingCue(true, true)
    vi.advanceTimersByTime(SWELL.firstMs + 100)
    expect(ctx.peaks.slice(SWELL.notes.length)).toEqual(at(CANCELLED_CUE_PEAK))
    // Asked again in the same wait for the other mic: no new first swell, and the next one is as loud as that mic's.
    speaker.waitingCue(true, false)
    vi.advanceTimersByTime(SWELL.restsMs[0]!)
    expect(ctx.peaks.slice(2 * SWELL.notes.length)).toEqual(at(CUE_PEAK))
    expect(CANCELLED_CUE_PEAK).toBeGreaterThan(0)
    expect(CANCELLED_CUE_PEAK).toBeLessThan(CUE_PEAK / 2)
  })

  it('the cue makes no notes while the audio context is suspended', () => {
    vi.useFakeTimers()
    ctx.state = 'suspended'
    speaker.waitingCue(true)
    vi.advanceTimersByTime(10_000)
    expect(ctx.oscillators).toBe(0)
    // Running again: the swell it could not play comes now, not after the next rest, and the list is whole.
    ctx.state = 'running'
    vi.advanceTimersByTime(2_000)
    expect(ctx.oscillators).toBe(SWELL.notes.length)
    vi.advanceTimersByTime(10 * 60_000)
    expect(ctx.oscillators).toBe(SWELL.notes.length * (1 + SWELL.restsMs.length))
  })
})

describe('a language with a voice of its own', () => {
  const zh = (...chunks: string[]) => ({ text: chunks.join(''), language: 'zh-CN', truncated: false, chunks })

  it('with the device voice, a Chinese piece is still fetched from the server and an English one is not', async () => {
    speaker.stop()
    speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'device', undefined, { zh: 'qwen' })
    const done = speaker.enqueue(zh('\u4f60\u597d\u3002'))
    expect(fetches.map((f) => f.text)).toEqual(['\u4f60\u597d\u3002'])
    fetches[0]!.resolve()
    await settle()
    endPlaying()
    expect(await done).toBe('done')
    await speaker.enqueue(reply('Hello.'))
    expect(fetches).toHaveLength(1)
    expect(speaker.currentEngine).toBe('device')
  })

  it('without one, a device conversation fetches nothing', async () => {
    speaker.stop()
    speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
    await speaker.enqueue(zh('\u4f60\u597d\u3002'))
    expect(fetches).toHaveLength(0)
  })

  /** A device conversation whose Chinese has a voice of its own, its device voice heard through `spoken`. */
  function zhSpeaker(own: 'elevenlabs' | 'qwen' = 'elevenlabs', opts: SpeakerOptions = {}): string[] {
    const spoken: string[] = []
    vi.stubGlobal('speechSynthesis', { getVoices: () => DEVICE_VOICES, cancel() {}, speak(u: { text: string; onend?: () => void }) { spoken.push(u.text); setTimeout(() => u.onend?.(), 0) } })
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; voice = null; onend: (() => void) | null = null; onerror = null; constructor(readonly text: string) {} })
    speaker.stop()
    speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'device', undefined, { zh: own }, undefined, opts)
    return spoken
  }
  const unavailable = () => new SpeakError('The voice is not there now', 503, true, 'tts_unavailable')

  it('the speed changes while a sentence is read: the next one, made already at the old speed, is asked for again; the same speed asks nothing', async () => {
    zhSpeaker('qwen')
    void speaker.enqueue(zh('\u4e00\u3002', '\u4e8c\u3002'))
    fetches[0]!.resolveWith(new ArrayBuffer(8))
    await settle()
    expect(fetches.map((f) => f.text)).toEqual(['\u4e00\u3002', '\u4e8c\u3002'])
    speaker.setSpeed(1)
    expect(fetches).toHaveLength(2)
    speaker.setSpeed(1.25)
    expect(fetches.map((f) => f.text)).toEqual(['\u4e00\u3002', '\u4e8c\u3002', '\u4e8c\u3002'])
    // What was made at the old speed is let go when it comes; the sentence being read goes on.
    const feed = new PcmFeed(pcmStream().body, { rate: 1000, channels: 1 })
    const cancel = vi.spyOn(feed, 'cancel')
    fetches[1]!.resolveWith(feed)
    await settle()
    expect(cancel).toHaveBeenCalled()
    expect(ctx.sources).toHaveLength(1)
    fetches[2]!.resolveWith(new ArrayBuffer(8))
    ctx.sources[0]!.onended?.()
    await settle()
    expect(ctx.sources).toHaveLength(2)
  })

  it('the local voice still loads at the first piece: the answer waits for it, says so, and is read by it alone', async () => {
    const waiting: boolean[] = []
    const spoken = zhSpeaker('qwen', { waits: { awayMs: 5_000, everyMs: 1 }, onWaiting: (loading) => waiting.push(loading) })
    vi.useFakeTimers()
    try {
      const done = speaker.enqueue(zh('\u4e00\u3002'))
      // The server holds the first piece while the model loads.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(waiting).toEqual([])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(new Set(waiting)).toEqual(new Set([true]))
      fetches[0]!.reject(unavailable())
      await vi.advanceTimersByTimeAsync(2)
      expect(fetches).toHaveLength(2)
      vi.useRealTimers()
      fetches[1]!.resolve()
      await settle()
      endPlaying()
      expect(await done).toBe('done')
      expect(spoken).toEqual([])
    } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })

  it('the local voice never comes: nothing else reads the answer, in any later reply either, and the screen says so each time', async () => {
    const cut: boolean[] = []
    const spoken = zhSpeaker('qwen', { waits: { awayMs: 0, everyMs: 1 }, onCutOff: ({ begun }) => { cut.push(begun) } })
    try {
      for (let i = 0; i < 5; i++) {
        const done = speaker.enqueue(zh('\u4e00\u3002', '\u4e8c\u3002'))
        fetches[i]!.reject(i % 2 ? unavailable() : new SpeakError('The local voice answered 500', 502, false, 'tts_failed'))
        expect(await done).toBe('done')
      }
      expect(fetches).toHaveLength(5)
      // Nothing of any of them was read: no answer was cut short.
      expect(cut).toEqual([false, false, false, false, false])
      expect(spoken).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('a local voice the server names later reads the next answers, and a status without it takes nothing away', async () => {
    const spoken = zhSpeaker('qwen', { waits: { awayMs: 0, everyMs: 1 } })
    try {
      expect(speaker.throughPage).toBe(true)
      speaker.stop()
      speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
      expect(speaker.throughPage).toBe(false)
      await speaker.enqueue(zh('\u4e00\u3002'))
      expect(spoken).toEqual(['\u4e00\u3002'])
      speaker.localVoiceNow({ engines: [], byLanguage: { zh: 'qwen', fr: 'elevenlabs' } })
      // A restart names none for a moment.
      speaker.localVoiceNow({ engines: [{ id: 'qwen', available: false, state: 'setting-up' }] })
      expect(speaker.throughPage).toBe(true)
      const next = speaker.enqueue(zh('\u4e8c\u3002'))
      expect(fetches.map((f) => f.text)).toEqual(['\u4e8c\u3002'])
      fetches[0]!.resolve()
      await settle()
      endPlaying()
      expect(await next).toBe('done')
      // Turned off in Settings: not waited for any more.
      speaker.localVoiceNow({ engines: [{ id: 'qwen', available: false, state: 'off' }] })
      await speaker.enqueue(zh('\u4e09\u3002'))
      expect(spoken).toEqual(['\u4e00\u3002', '\u4e09\u3002'])
    } finally { vi.unstubAllGlobals() }
  })

  it('no voice made on this device: the piece is not read, and the screen says so', async () => {
    const silent = vi.fn()
    const spoken = zhSpeaker('elevenlabs', { onNoVoice: silent })
    const online = [{ name: 'Google', lang: 'zh-CN', localService: false }, { name: 'Local', lang: 'en-US', localService: true }]
    vi.stubGlobal('speechSynthesis', { ...speechSynthesis, getVoices: () => online })
    try {
      const done = speaker.enqueue(zh('\u4e00\u3002'))
      fetches[0]!.reject(unavailable())
      expect(await done).toBe('done')
      expect(spoken).toEqual([])
      expect(silent).toHaveBeenCalledTimes(1)
      expect(speaker.heard()).toBe('')
    } finally { vi.unstubAllGlobals() }
  })

  it('a tts_unavailable from its own voice gives the rest of that reply to the device, and the voice is asked again for the next reply', async () => {
    const spoken = zhSpeaker()
    try {
      const done = speaker.enqueue(zh('\u4e00\u3002', '\u4e8c\u3002'))
      fetches[0]!.reject(unavailable())
      expect(await done).toBe('done')
      // One reply, one voice: the second piece is not asked of the server (no device, then the voice).
      expect(spoken).toEqual(['\u4e00\u3002', '\u4e8c\u3002'])
      expect(fetches.map((f) => f.text)).toEqual(['\u4e00\u3002'])
      // The next reply goes to the server again, and it plays.
      const next = speaker.enqueue(zh('\u4e09\u3002'))
      expect(fetches.map((f) => f.text)).toEqual(['\u4e00\u3002', '\u4e09\u3002'])
      fetches[1]!.resolve()
      await settle()
      endPlaying()
      expect(await next).toBe('done')
      expect(spoken).toEqual(['\u4e00\u3002', '\u4e8c\u3002'])
    } finally { vi.unstubAllGlobals() }
  })

  it('three replies missed in a row, or another failure, and the language is said on the device from then on', async () => {
    const spoken = zhSpeaker()
    try {
      const pieces = ['\u4e00\u3002', '\u4e8c\u3002', '\u4e09\u3002', '\u56db\u3002']
      for (let i = 0; i < 3; i++) {
        const done = speaker.enqueue(zh(pieces[i]!))
        fetches[i]!.reject(unavailable())
        expect(await done).toBe('done')
      }
      expect(await speaker.enqueue(zh(pieces[3]!))).toBe('done')
      // The fourth reply was never asked of the server.
      expect(fetches.map((f) => f.text)).toEqual(pieces.slice(0, 3))
      expect(spoken).toEqual(pieces)

      // A failure that is not "unavailable" (the engine refused the piece) drops it at once.
      fetches.length = 0
      spoken.length = 0
      const again = zhSpeaker()
      const next = speaker.enqueue(zh('\u4e94\u3002', '\u516d\u3002'))
      fetches[0]!.reject(new SpeakError('The local voice answered 500', 502, false, 'tts_failed'))
      expect(await next).toBe('done')
      expect(await speaker.enqueue(zh('\u4e03\u3002'))).toBe('done')
      expect(fetches).toHaveLength(1)
      expect(again).toEqual(['\u4e94\u3002', '\u516d\u3002', '\u4e03\u3002'])
    } finally { vi.unstubAllGlobals() }
  })

  it('a reply that plays clears the misses: two, a success, then two more keep the voice', async () => {
    zhSpeaker()
    try {
      const pieces = ['\u4e00\u3002', '\u4e8c\u3002', '\u4e09\u3002', '\u56db\u3002', '\u4e94\u3002', '\u516d\u3002']
      for (let i = 0; i < pieces.length; i++) {
        const done = speaker.enqueue(zh(pieces[i]!))
        // Every reply is asked of the server: the misses never reach three in a row.
        expect(fetches.map((f) => f.text)).toEqual(pieces.slice(0, i + 1))
        if (i === 2 || i === 5) { fetches[i]!.resolve(); await settle(); endPlaying() } else fetches[i]!.reject(unavailable())
        expect(await done).toBe('done')
      }
    } finally { vi.unstubAllGlobals() }
  })
})

/** A streamed piece's body the test writes: big-endian 16-bit samples at 1 kHz (100 samples = 0.1 s). */
function pcmStream() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c } })
  const be = (n: number, value: number) => { const b = new Uint8Array(n * 2); const v = new DataView(b.buffer); for (let i = 0; i < n; i++) v.setInt16(i * 2, value, false); return b }
  return { body, push: (n: number, value = 16384) => ctrl.enqueue(be(n, value)), bytes: (b: Uint8Array) => ctrl.enqueue(b), end: () => ctrl.close(), fail: () => ctrl.error(new Error('cut')) }
}

/** Answer fetch i with a stream, as speakPiece does: resolved at its first audio. */
async function answerStream(i: number, stream: ReturnType<typeof pcmStream>): Promise<PcmFeed> {
  const feed = new PcmFeed(stream.body, { rate: 1000, channels: 1 }, fetches[i]!.signal)
  await feed.firstAudio
  fetches[i]!.resolveWith(feed)
  await settle()
  return feed
}

describe('a streamed piece (the local voice, audio/L16)', () => {
  it('sound that comes faster counts as long as it is at the voice\'s own speed, pauses too: where a broken piece goes on from is worked out from both', async () => {
    const s = pcmStream()
    const feed = new PcmFeed(s.body, { rate: 1000, channels: 1 }, undefined, 2)
    s.push(400); s.push(60, 0); s.push(100); s.end()
    await feed.done
    expect(feed.seconds).toBeCloseTo(1.12)
    expect(feed.pauses).toBe(1)
  })

  it('plays as it arrives: runs back to back, a run after a gap from now, done only after the stream ended and its last buffer did', async () => {
    const outcome = vi.fn()
    void speaker.enqueue(reply('One.')).then(outcome)
    const s = pcmStream()
    s.push(100)
    await answerStream(0, s)
    expect(ctx.sources).toHaveLength(1)
    // The first buffer starts a lead from now (room for the next chunk).
    expect(ctx.sources[0]!.at).toBeCloseTo(0.2)
    expect(ctx.sources[0]!.buffer!.data[0]![0]).toBe(0.5)
    expect(speaker.outputLevel()).toBeGreaterThan(0)
    // The next run starts where the first ends, with no gap.
    s.push(50)
    await settle()
    expect(ctx.sources[1]!.at).toBeCloseTo(0.3)
    // The buffers ran out and the stream fell behind: the next run starts a longer lead from now.
    ctx.sources[0]!.onended?.()
    ctx.currentTime = 1
    s.push(20)
    await settle()
    expect(ctx.sources[2]!.at).toBeCloseTo(1.4)
    // Buffers played out, but the stream has not ended: not done.
    ctx.sources[1]!.onended?.()
    await settle()
    expect(outcome).not.toHaveBeenCalled()
    s.end()
    await settle()
    expect(outcome).not.toHaveBeenCalled()
    expect(speaker.outputLevel()).toBeGreaterThan(0)
    ctx.sources[2]!.onended?.()
    await settle()
    expect(outcome).toHaveBeenCalledWith('done')
    expect(speaker.outputLevel()).toBe(0)
  })

  it.each(['a whole file', 'a stream'])('%s: on audio running late the next piece waits for the real end; a clock that stands still drops the piece, silenced', async (kind) => {
    vi.useFakeTimers()
    const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const done = vi.fn()
    void speaker.enqueue(reply('One.', 'Two.')).then(done)
    let length = 30
    if (kind === 'a stream') {
      const s = pcmStream()
      s.push(1000)
      s.end()
      const feed = new PcmFeed(s.body, { rate: 1000, channels: 1 }, fetches[0]!.signal)
      await feed.firstAudio
      fetches[0]!.resolveWith(feed)
      length = 1.2
    } else fetches[0]!.resolve()
    await tick(0)
    fetches[1]!.resolve()
    await tick(0)
    expect(ctx.sources).toHaveLength(1)
    // The wall clock is past the end, the audio clock half way there: it still sounds.
    ctx.currentTime = length / 2
    await tick(length * 1000 + 1500)
    expect(ctx.sources).toHaveLength(1)
    expect(ctx.sources[0]!.stopped).toBeFalsy()
    // The clock moves no more: nothing sounds, so the reading goes on, and this piece never comes back.
    await tick(length * 500 + 1500)
    expect(ctx.sources).toHaveLength(1)
    await tick(length * 500 + 1500)
    expect(ctx.sources[0]!.stopped).toBe(true)
    expect(ctx.sources).toHaveLength(2)
    ctx.sources[1]!.onended?.()
    await tick(0)
    expect(done).toHaveBeenCalledWith('done')
  })

  it('stopped while the audio context wakes: the piece never starts beside the next answer', async () => {
    let wake = () => {}
    ctx.state = 'suspended'
    ctx.resume = () => new Promise<void>((resolve) => { wake = () => { ctx.state = 'running'; resolve() } })
    void speaker.enqueue(reply('One.'))
    fetches[0]!.resolve()
    await settle()
    speaker.stop()
    void speaker.enqueue(reply('Two.'))
    wake()
    fetches[1]!.resolve()
    await settle()
    expect(ctx.sources.filter((s) => s.started)).toHaveLength(1)
  })

  it('a sample cut across two network chunks waits for its other half', async () => {
    void speaker.enqueue(reply('One.'))
    const s = pcmStream()
    s.bytes(new Uint8Array([0x40, 0x00, 0xc0]))
    await answerStream(0, s)
    s.bytes(new Uint8Array([0x00]))
    await settle()
    expect(ctx.sources.map((x) => [...x.buffer!.data[0]!])).toEqual([[0.5], [-0.5]])
  })

  it('stop stops every scheduled buffer and ends the reading', async () => {
    const said = speaker.enqueue(reply('One.'))
    const s = pcmStream()
    s.push(100)
    const feed = await answerStream(0, s)
    s.push(100)
    await settle()
    expect(ctx.sources).toHaveLength(2)
    speaker.stop()
    expect(await said).toBe('stopped')
    expect(ctx.sources.every((x) => x.stopped)).toBe(true)
    expect(feed.failed).toBeTruthy()
    expect(fetches[0]!.signal!.aborted).toBe(true)
    expect(speaker.outputLevel()).toBe(0)
  })

  it('the next piece is fetched once the current stream ended (the local voice makes one at a time), read while that one plays, then plays from what it held', async () => {
    const done = speaker.enqueue(reply('One.', 'Two.'))
    const first = pcmStream()
    first.push(100)
    await answerStream(0, first)
    // One is still being made: a fetch of Two now would only wait in the voice's line.
    expect(fetches.map((f) => f.text)).toEqual(['One.'])
    void speaker.enqueue(reply('Three.'))
    expect(fetches.map((f) => f.text)).toEqual(['One.'])
    first.end()
    await settle()
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'Two.'])
    // Two's whole stream comes while One still plays.
    const second = pcmStream()
    second.push(30)
    second.push(30)
    second.end()
    const held = await answerStream(1, second)
    expect(ctx.sources).toHaveLength(1)
    ctx.sources[0]!.onended?.()
    await settle()
    // What it held plays as one buffer, then the queue is done.
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[1]!.buffer!.data[0]!.length).toBe(60)
    expect(held.failed).toBeNull()
    // Two's stream had ended: Three is on its way while Two plays.
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'Two.', 'Three.'])
    ctx.sources[1]!.onended?.()
    fetches[2]!.resolve()
    await settle()
    ctx.sources[2]!.onended?.()
    expect(await done).toBe('done')
  })

  it('every underrun doubles the lead, up to a second, and the next piece starts with the grown lead', async () => {
    void speaker.enqueue(reply('One.', 'Two.'))
    const s = pcmStream()
    s.push(100)
    await answerStream(0, s)
    expect(ctx.sources[0]!.at).toBeCloseTo(0.2)
    // Each run comes after the one before ran out: 0.4, 0.8, then 1.0 (the cap).
    const leads: number[] = []
    for (const now of [1, 3, 5, 7]) {
      ctx.currentTime = now
      s.push(10)
      await settle()
      leads.push(ctx.sources.at(-1)!.at! - now)
    }
    expect(leads.map((l) => Math.round(l * 10) / 10)).toEqual([0.4, 0.8, 1, 1])
    // A run that comes in time adds no lead: right after the one before.
    const end = ctx.sources.at(-1)!.at! + 0.01
    s.push(10)
    await settle()
    expect(ctx.sources.at(-1)!.at).toBeCloseTo(end)
    s.end()
    await settle()
    ctx.sources.at(-1)!.onended?.()
    await settle()
    const t = pcmStream()
    t.push(10)
    ctx.currentTime = 10
    await answerStream(1, t)
    expect(ctx.sources.at(-1)!.at).toBeCloseTo(11)
  })

  it('a stream that breaks part way is asked for again, before the piece after it; the server voice stays', async () => {
    const done = speaker.enqueue(reply('One.', 'Two.'))
    const s = pcmStream()
    s.push(100)
    await answerStream(0, s)
    s.fail()
    await settle()
    // Asked at once, while the sound that came still plays: no sentence ended in it, so all of it.
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'One.'])
    ctx.sources[0]!.onended?.()
    fetches[1]!.resolve()
    await settle()
    ctx.sources[1]!.onended?.()
    await settle()
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'One.', 'Two.'])
    fetches[2]!.resolve()
    await settle()
    expect(ctx.sources).toHaveLength(3)
    ctx.sources[2]!.onended?.()
    expect(await done).toBe('done')
    expect(speaker.heard()).toBe('One. Two.')
    expect(speaker.currentEngine).toBe('elevenlabs')
  })
})

describe('how far it has read', () => {
  it('nothing while idle; the piece playing by the share of its time; whole pieces once they ended', async () => {
    expect(speaker.reading()).toBeNull()
    expect(speaker.heard()).toBe('')
    void speaker.enqueue(reply('One two three four.', 'Five six.'))
    // Its audio is still on its way: nothing is being said yet.
    expect(speaker.reading()).toBeNull()
    fetches[0]!.resolve()
    await settle()
    // 30 s of audio (the fake decode): 12 s in, the voice is inside the second of four words, which does not count yet.
    ctx.currentTime = 12
    expect(speaker.reading()).toEqual({ text: 'One two three four.', at: 4 })
    expect(speaker.heard()).toBe('One')
    // It never goes back within a piece, and never past the piece's own sound.
    ctx.currentTime = 5
    expect(speaker.reading()!.at).toBe(4)
    ctx.currentTime = 500
    expect(speaker.reading()!.at).toBe(19)
    ctx.currentTime = 10
    endPlaying()
    fetches[1]!.resolve()
    await settle()
    expect(speaker.reading()).toEqual({ text: 'Five six.', at: 0 })
    expect(speaker.heard()).toBe('One two three four.')
    ctx.currentTime = 10 + 15
    expect(speaker.heard()).toBe('One two three four. Five')
  })

  it('stop and a new message forget what was said', async () => {
    void speaker.enqueue(reply('Said whole.', 'Cut.'))
    fetches[0]!.resolve()
    await settle()
    endPlaying()
    await settle()
    expect(speaker.heard()).toBe('Said whole.')
    speaker.forget()
    expect(speaker.heard()).toBe('')
    speaker.stop()
    expect(speaker.reading()).toBeNull()
    void speaker.enqueue(reply('Again.'))
    fetches.at(-1)!.resolve()
    await settle()
    endPlaying()
    await settle()
    expect(speaker.heard()).toBe('Again.')
    speaker.stop()
    expect(speaker.heard()).toBe('')
  })

  it('Chinese is placed by the character, with no word to finish', async () => {
    void speaker.enqueue({ text: '今天有两个会议。', language: 'zh-CN', truncated: false, chunks: [] })
    fetches[0]!.resolve()
    await settle()
    ctx.currentTime = 15
    expect(speaker.reading()!.at).toBe(3)
    expect(speaker.heard()).toBe('今天有')
  })

  it('a piece stopped part way is not counted as said', async () => {
    void speaker.enqueue(reply('Never finished.'))
    fetches[0]!.resolve()
    await settle()
    speaker.stop()
    void speaker.enqueue(reply('Next.'))
    expect(speaker.heard()).toBe('')
  })
})

describe('how far a streamed piece has read', () => {
  it('counts only sound that played: the wait for the next chunk and the gap before it do not move it', async () => {
    void speaker.enqueue(reply('Aaaa bbbb cccc dddd.'))
    const s = pcmStream()
    s.push(100)
    await answerStream(0, s)
    // 0.1 s of sound from 0.2 on; its words are about 1.6 s. The stream then falls behind.
    ctx.currentTime = 5
    const stalled = speaker.reading()!.at
    ctx.currentTime = 50
    expect(speaker.reading()!.at).toBe(stalled)
    expect(stalled).toBe(0)
    // The rest comes (1.5 s): it starts a lead from now, and the place follows the sound again.
    ctx.sources[0]!.onended?.()
    s.push(1500)
    await settle()
    const start = ctx.sources[1]!.at!
    ctx.currentTime = start + 0.75
    // The stream still runs and already outlasts its estimate: more is taken to be coming, so the place stays behind.
    expect(speaker.heard()).toBe('Aaaa')
    s.end()
    await settle()
    // It ended: 1.6 s of sound in all, 0.85 s of it played.
    expect(speaker.heard()).toBe('Aaaa bbbb')
    ctx.currentTime = start + 1.5
    expect(speaker.reading()).toEqual({ text: 'Aaaa bbbb cccc dddd.', at: 20 })
  })
})

describe('where a share of the sound falls in the words', () => {
  it('a long English word in a Chinese sentence does not pull the place ahead', async () => {
    const { charsSaid, saidUpTo } = await import('../../../web/src/voice/read-position')
    // Seven Chinese characters and one long word: the word is one beat and a half, not seventeen characters.
    const text = '我们先看 internationalization 这个问题。'
    const half = charsSaid(text, 0.5)
    expect(text.slice(0, saidUpTo(text, half))).toBe('我们先看 ')
    expect(charsSaid(text, 0)).toBe(0)
    expect(charsSaid(text, 1)).toBe(text.length)
    expect(charsSaid('...', 0.5)).toBe(0)
  })

  it('a place inside a word goes back to its start; a place at its edge stays', async () => {
    const { saidUpTo } = await import('../../../web/src/voice/read-position')
    expect(saidUpTo('One two', 5)).toBe(4)
    expect(saidUpTo('One two', 3)).toBe(3)
    expect(saidUpTo('One two', 7)).toBe(7)
    expect(saidUpTo('今天开会', 2)).toBe(2)
  })
})

describe('the device voice says where it is', () => {
  it('nothing counts before it starts to speak, and its word marks place it once they come', async () => {
    const utterances: { text: string; onstart?: () => void; onboundary?: (e: { charIndex: number }) => void; onend?: () => void }[] = []
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
    try {
      const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
      void device.enqueue(reply('One two three four.'))
      await settle()
      // Asked to speak, not speaking yet: nothing is being said, whatever time passes.
      ctx.currentTime = 30
      expect(device.reading()).toBeNull()
      expect(device.heard()).toBe('')
      utterances[0]!.onstart!()
      utterances[0]!.onboundary!({ charIndex: 4 })
      expect(device.heard()).toBe('One')
      // A mark is the truth from then on, whatever the clock says.
      ctx.currentTime = 300
      expect(device.heard()).toBe('One')
      device.stop()
    } finally { vi.unstubAllGlobals() }
  })
})

describe('a piece that broke off counts only as far as it got', () => {
  it('a stream cut part way: what was reached is heard, not the whole piece', async () => {
    void speaker.enqueue(reply('Aaaa bbbb cccc dddd.'))
    const s = pcmStream()
    s.push(800)
    await answerStream(0, s)
    // 0.8 s of its 1.6 s came, then the stream broke; the sound that came plays out.
    s.fail()
    await settle()
    ctx.currentTime = 5
    ctx.sources.at(-1)!.onended?.()
    await settle()
    // Asked for once more, and refused: the reading ends there.
    fetches[1]!.reject(new SpeakError('no', 400, false, 'bad_request'))
    await settle()
    expect(speaker.idle).toBe(true)
    expect(speaker.heard()).toBe('Aaaa bbbb')
  })

  it('a device with no voice at all says nothing, so nothing is heard', async () => {
    const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
    await device.enqueue(reply('Never said.'))
    expect(device.heard()).toBe('')
  })
})

describe('a held answer (a sound over it): kept, then read on or dropped', () => {
  /** The newest fetch's audio comes and its piece starts to play. */
  const play = async () => { fetches.at(-1)!.resolve(); await settle() }

  it('hold stops the sound at once and keeps the answer; resume reads the interrupted piece again (from its start: no sentence or clause ended in it), then the rest, once', async () => {
    const outcome = vi.fn()
    void speaker.enqueue(reply('One two three four.', 'Two.', 'Three.')).then(outcome)
    await play()
    // One plays, Two's audio is on its way.
    expect(fetches.map((f) => f.text)).toEqual(['One two three four.', 'Two.'])
    ctx.currentTime = 12
    expect(speaker.hold()).toBe(true)
    expect(ctx.sources[0]!.stopped).toBe(true)
    expect(speaker.outputLevel()).toBe(0)
    // Nothing is fetched or played for a held answer, and its queue has not ended.
    expect(fetches[1]!.signal!.aborted).toBe(true)
    expect(speaker.idle).toBe(false)
    await settle()
    expect(outcome).not.toHaveBeenCalled()
    expect(fetches).toHaveLength(2)
    expect(ctx.sources).toHaveLength(1)
    // It still says how far it read, and the place stays where the hold found it whatever time passes.
    ctx.currentTime = 500
    expect(speaker.reading()).toEqual({ text: 'One two three four.', at: 4 })
    expect(speaker.heard()).toBe('One')

    expect(speaker.resume()).toBe(true)
    // The interrupted piece is asked for again, not the one after it.
    expect(fetches.map((f) => f.text)).toEqual(['One two three four.', 'Two.', 'One two three four.'])
    expect(speaker.reading()).toBeNull()
    expect(speaker.heard()).toBe('')
    await play()
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[1]!.started).toBe(true)
    // From its start: the place is the new sound's, not where the hold was.
    expect(speaker.reading()).toEqual({ text: 'One two three four.', at: 0 })
    endPlaying()
    await play()
    endPlaying()
    await play()
    endPlaying()
    await settle()
    expect(fetches.map((f) => f.text)).toEqual(['One two three four.', 'Two.', 'One two three four.', 'Two.', 'Three.'])
    // Each piece names the one before it, as if nothing had happened.
    expect(fetches.slice(2).map((f) => f.previousText)).toEqual([undefined, 'One two three four.', 'Two.'])
    expect(outcome).toHaveBeenCalledTimes(1)
    expect(outcome).toHaveBeenCalledWith('done')
    expect(speaker.heard()).toBe('One two three four. Two. Three.')
    expect(speaker.idle).toBe(true)
  })

  // 2026-12-22: a noise hold read the piece again from its start. Measured in real voice mode on a silent sound card
  // (29 noise holds): 2.4 s said twice in the middle, 3.7 s on average, 12 s at most, a piece being up to 227 characters.
  describe('the piece goes on from the start of the sentence or clause it was held in', () => {
    /** Ten words, so 3 s a word in the fake's 30 s of sound; a sentence ends after the third, a clause after the seventh. */
    const PIECE = 'First sentence here. Second one goes on, and ends here.'
    /** The piece plays from the clock's 0, and is held with `s` seconds of it played. `said`: the queue's promise (in an object: awaiting this must not wait for the queue). */
    const heldAt = async (s: number, ...more: string[]) => {
      ctx.currentTime = 0
      const said = speaker.enqueue(reply(PIECE, ...more))
      await play()
      ctx.currentTime = s
      expect(speaker.hold()).toBe(true)
      return { said }
    }

    it('what was said before that sentence is not asked for again, and counts as said once', async () => {
      const { said } = await heldAt(14, 'Next.')
      // The voice was in the fifth word.
      expect(speaker.reading()).toEqual({ text: PIECE, at: 28 })
      expect(speaker.heard()).toBe('First sentence here. Second')

      expect(speaker.resume()).toBe(true)
      // Only the rest is asked for: from the sentence the voice was in, after the words just before it, before the next piece.
      expect(fetches.at(-1)).toMatchObject({ text: 'Second one goes on, and ends here.', previousText: 'First sentence here.', nextText: 'Next.' })
      // The line over the composer stays on the whole piece, the voice back at the sentence's start, before any sound.
      expect(speaker.reading()).toEqual({ text: PIECE, at: 21 })
      expect(speaker.heard()).toBe('First sentence here.')
      await play()
      expect(speaker.reading()).toEqual({ text: PIECE, at: 21 })
      // Half of the rest's sound: the voice is in its fourth word.
      ctx.currentTime += 15
      expect(speaker.reading()).toEqual({ text: PIECE, at: 37 })
      expect(speaker.heard()).toBe('First sentence here. Second one goes')
      endPlaying()
      await play()
      // The next piece names the whole piece before it, as if nothing had happened.
      expect(fetches.at(-1)).toMatchObject({ text: 'Next.', previousText: PIECE })
      endPlaying()
      expect(await said).toBe('done')
      // Every word once.
      expect(speaker.heard()).toBe(`${PIECE} Next.`)
      expect(fetches.map((f) => f.text)).toEqual([PIECE, 'Next.', 'Second one goes on, and ends here.', 'Next.'])
    })

    it('a hold in the first words: the piece is read from its start, as before', async () => {
      await heldAt(4)
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: PIECE })
      expect(fetches.at(-1)!.previousText).toBeUndefined()
      expect(speaker.reading()).toBeNull()
    })

    it('a hold within half a second of a sentence\'s start goes on from the one before: the place is an estimate, and no word may be left out', async () => {
      // 9.2 s: the place is the start of "Second" (three words said); half a second earlier it was still in "here".
      await heldAt(9.2)
      expect(speaker.reading()).toEqual({ text: PIECE, at: 21 })
      speaker.resume()
      expect(fetches.at(-1)!.text).toBe(PIECE)
      // Half a second later the sentence had begun for sure.
      speaker.stop()
      await heldAt(9.7)
      speaker.resume()
      expect(fetches.at(-1)!.text).toBe('Second one goes on, and ends here.')
    })

    it('a hold at the piece\'s end: its last clause is said again, never nothing', async () => {
      await heldAt(30)
      expect(speaker.reading()).toEqual({ text: PIECE, at: PIECE.length })
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'and ends here.', previousText: 'First sentence here. Second one goes on,' })
    })

    it('held again while the rest is read: it goes on from the clause it is in now, and never from before where the rest began', async () => {
      const { said } = await heldAt(14)
      speaker.resume()
      await play()
      // At once (the rest's sound just began): the same rest again, not the piece from its start.
      ctx.currentTime += 0.1
      speaker.hold()
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'Second one goes on, and ends here.', previousText: 'First sentence here.' })
      await play()
      // Two thirds of the rest: past its comma.
      ctx.currentTime += 20
      speaker.hold()
      expect(speaker.heard()).toBe('First sentence here. Second one goes on,')
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'and ends here.', previousText: 'First sentence here. Second one goes on,' })
      expect(speaker.reading()).toEqual({ text: PIECE, at: 41 })
      await play()
      endPlaying()
      expect(await said).toBe('done')
      expect(speaker.heard()).toBe(PIECE)
    })

    it('held again before the rest sounds: the same rest is kept, with what was said before it', async () => {
      await heldAt(14)
      speaker.resume()
      // Its audio is on its way.
      speaker.hold()
      expect(speaker.heard()).toBe('First sentence here.')
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'Second one goes on, and ends here.', previousText: 'First sentence here.' })
      expect(speaker.reading()).toEqual({ text: PIECE, at: 21 })
    })

    it('a hold whose take held words still cuts as before: what was heard is told up to where the voice was, and nothing is asked for again', async () => {
      const { said } = await heldAt(14, 'Next.')
      const asked = fetches.length
      // The hook tells the cut from `heard()` and stops the speaker (useVoiceConversation.ts `stop-speaking`).
      expect(speaker.heard()).toBe('First sentence here. Second')
      speaker.stop()
      expect(await said).toBe('stopped')
      expect(speaker.resume()).toBe(false)
      await settle()
      expect(fetches).toHaveLength(asked)
      expect(speaker.heard()).toBe('')
    })

    it('the rest is asked for in the turn\'s voice, like every piece after the first', async () => {
      void speaker.enqueue({ ...reply(PIECE, 'Next.'), turn: 7 })
      expect(fetches[0]!.engine).toBeUndefined()
      fetches[0]!.resolveReadBy({ engine: 'qwen', voice: 'voice-local' })
      await settle()
      ctx.currentTime = 14
      speaker.hold()
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'Second one goes on, and ends here.', engine: 'qwen', voice: 'voice-local' })
    })

    it('a streamed piece whose stream ended goes on the same way: its length is known', async () => {
      void speaker.enqueue(reply('Aaaa bbbb, cccc dddd.'))
      const s = pcmStream()
      s.push(1500)
      await answerStream(0, s)
      s.end()
      await settle()
      // 1.5 s of its sound played (it began 0.2 s ahead): the voice is past the comma by more than half a second.
      ctx.currentTime = 0.2 + 1.5
      speaker.hold()
      speaker.resume()
      expect(fetches.at(-1)).toMatchObject({ text: 'cccc dddd.', previousText: 'Aaaa bbbb,' })
    })

    // 2026-12-22 (review): a length that is still an estimate (0.4 s a word) put the place more than a second ahead of
    // the voice, so going on from a clause's start could leave out words never said. Only an exact place may.
    describe('a place that is not exact: the piece is read from its start, as it always was', () => {
      /** The same piece and the same hold as the test above, with the stream as `then` leaves it. */
      const streamHeld = async (then: (s: ReturnType<typeof pcmStream>) => void) => {
        void speaker.enqueue(reply('Aaaa bbbb, cccc dddd.'))
        const s = pcmStream()
        s.push(1500)
        await answerStream(0, s)
        then(s)
        await settle()
        ctx.currentTime = 0.2 + 1.5
        // The place itself is well past the comma, as it is for the line over the composer.
        expect(speaker.heard()).toBe('Aaaa bbbb, cccc')
        speaker.hold()
        speaker.resume()
        return fetches.at(-1)!
      }

      it('a stream still open at the hold: how long the piece lasts is not known yet', async () => {
        const again = await streamHeld(() => {})
        expect(again.text).toBe('Aaaa bbbb, cccc dddd.')
        expect(again.previousText).toBeUndefined()
      })

      it('a stream that broke off: the sound that came is only part of the piece', async () => {
        const again = await streamHeld((s) => s.fail())
        expect(again.text).toBe('Aaaa bbbb, cccc dddd.')
        expect(again.previousText).toBeUndefined()
      })

      it('the device voice naming no word: it is placed by the time passed alone', async () => {
        const utterances: { text: string; onstart?: () => void; onboundary?: (e: { charIndex: number }) => void; onend?: () => void }[] = []
        vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
        vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
        try {
          const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
          void device.enqueue(reply(PIECE))
          await settle()
          utterances[0]!.onstart!()
          // Ten words, taken to last 4 s; 3.9 s on, with no word mark, the place is taken to be in the last clause.
          ctx.currentTime = 3.9
          expect(device.reading()!.at).toBeGreaterThan(41)
          device.hold()
          device.resume()
          await settle()
          expect(utterances.map((u) => u.text)).toEqual([PIECE, PIECE])
          device.stop()
        } finally { vi.unstubAllGlobals() }
      })

      it('the rest of a held piece, held again before its length is known: the same rest, never the piece from its start', async () => {
        await heldAt(14)
        speaker.resume()
        const s = pcmStream()
        s.push(1500)
        await answerStream(fetches.length - 1, s)
        ctx.currentTime += 0.2 + 1.5
        speaker.hold()
        speaker.resume()
        expect(fetches.at(-1)).toMatchObject({ text: 'Second one goes on, and ends here.', previousText: 'First sentence here.' })
        expect(speaker.reading()).toEqual({ text: PIECE, at: 21 })
      })
    })

    // 2026-12-22 (review): the half second behind the voice is all spent on the estimate's own error. The hold comes
    // after the noise began (460 to 530 ms measured), and the output has a latency, so the last words of the clause
    // the noise covered were not read again.
    describe('the clause is the one the voice was in when the noise began, as heard', () => {
      const REST = 'Second one goes on, and ends here.'
      const LAST = 'and ends here.'
      /** The piece plays from the clock's 0 and is held at `s` seconds by a noise that began `noiseMs` before; what it goes on with. */
      const goesOnWith = async (s: number, noiseMs?: number) => {
        speaker.stop()
        ctx.currentTime = 0
        void speaker.enqueue(reply(PIECE))
        await play()
        ctx.currentTime = s
        expect(speaker.hold(noiseMs)).toBe(true)
        speaker.resume()
        return fetches.at(-1)!.text
      }

      it('a noise that began half a second before the hold: one clause earlier than the same hold with none', async () => {
        // 21.7 s: half a second behind, the voice is in "and" (the eighth word, from 21 s). When the noise began it was in "on".
        expect(await goesOnWith(21.7)).toBe(LAST)
        expect(await goesOnWith(21.7, 500)).toBe(REST)
        // 9.7 s: in "Second"; when the noise began, still in the first sentence, so the piece is read from its start.
        expect(await goesOnWith(9.7)).toBe(REST)
        expect(await goesOnWith(9.7, 500)).toBe(PIECE)
        // A time that is no time is taken for none.
        expect(await goesOnWith(21.7, 0)).toBe(LAST)
        expect(await goesOnWith(21.7, -500)).toBe(LAST)
        expect(await goesOnWith(21.7, Number.NaN)).toBe(LAST)
      })

      it('a latency the output reports moves it the same way: the clock is that far ahead of what is heard', async () => {
        ctx.outputLatency = 0.3
        expect(await goesOnWith(21.7)).toBe(REST)
        expect(await goesOnWith(9.7)).toBe(PIECE)
      })

      it('the two add up', async () => {
        // Either alone leaves the voice in "and" (from 21 s); together they put it back in "on".
        ctx.outputLatency = 0.15
        expect(await goesOnWith(21.75)).toBe(LAST)
        expect(await goesOnWith(21.75, 150)).toBe(REST)
        ctx.outputLatency = undefined
        expect(await goesOnWith(21.75, 150)).toBe(LAST)
      })

      it('no latency reported changes nothing', async () => {
        for (const none of [undefined, 0, Number.NaN, -0.3, Number.POSITIVE_INFINITY]) {
          ctx.outputLatency = none
          expect(await goesOnWith(21.7)).toBe(LAST)
          expect(await goesOnWith(9.7)).toBe(REST)
        }
      })

      it('the latency is told in ms for the log, and as none where the browser reports none', () => {
        ctx.outputLatency = 0.1234
        expect(speaker.outputLatencyMs).toBe(123)
        for (const none of [undefined, 0, Number.NaN, -0.3, Number.POSITIVE_INFINITY]) {
          ctx.outputLatency = none
          expect(speaker.outputLatencyMs).toBeNull()
        }
      })

      it('the device voice naming its words: the last word it had named when the noise began', async () => {
        const utterances: { text: string; onstart?: () => void; onboundary?: (e: { charIndex: number }) => void; onend?: () => void }[] = []
        vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
        vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
        /** It names "First" at 0.1 s, "on" at 9.5 s and "and" at 10 s, and is held at 10.2 s by a noise that began `noiseMs` before. */
        const deviceGoesOnWith = async (noiseMs?: number) => {
          utterances.length = 0
          ctx.currentTime = 0
          const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
          void device.enqueue(reply(PIECE))
          await settle()
          utterances[0]!.onstart!()
          for (const [at, charIndex] of [[0.1, 0], [9.5, 37], [10, 41]] as const) {
            ctx.currentTime = at
            utterances[0]!.onboundary!({ charIndex })
          }
          ctx.currentTime = 10.2
          device.hold(noiseMs)
          // What was heard is where the voice is, whenever the noise began.
          expect(device.heard()).toBe('First sentence here. Second one goes on,')
          device.resume()
          await settle()
          device.stop()
          return utterances.at(-1)!.text
        }
        try {
          expect(await deviceGoesOnWith()).toBe(LAST)
          // Half a second before, it was saying "on": that clause is read again.
          expect(await deviceGoesOnWith(500)).toBe(REST)
          // Before it had named any word past the first: from the start.
          expect(await deviceGoesOnWith(10_000)).toBe(PIECE)
          expect(await deviceGoesOnWith(60_000)).toBe(PIECE)
        } finally { vi.unstubAllGlobals() }
      })
    })

    // What goes on is other words than the piece's, so nothing the server kept answers it: real use shows what that costs.
    describe('the line logged when it goes on says how long the first sound after it took', () => {
      const lines = (info: { mock: { calls: unknown[][] } }) => info.mock.calls.filter((c) => c[1] === 'the held answer goes on').map((c) => c[2])

      it('written once, at the first sound: the place, and the milliseconds since it went on', async () => {
        const info = vi.spyOn(log, 'info')
        const clock = vi.spyOn(performance, 'now')
        try {
          await heldAt(14)
          clock.mockReturnValue(1000)
          speaker.resume()
          // Nothing sounds yet.
          expect(lines(info)).toEqual([])
          clock.mockReturnValue(1840)
          await play()
          expect(lines(info)).toEqual([{ from: 21, at: 28, of: PIECE.length, soundMs: 840 }])
          // Once: the pieces after it write none.
          endPlaying()
          await settle()
          expect(lines(info)).toHaveLength(1)
        } finally { clock.mockRestore(); info.mockRestore() }
      })

      it('a streamed piece is scheduled a moment ahead: that moment counts', async () => {
        const info = vi.spyOn(log, 'info')
        const clock = vi.spyOn(performance, 'now')
        try {
          await heldAt(14)
          clock.mockReturnValue(1000)
          speaker.resume()
          clock.mockReturnValue(1300)
          const s = pcmStream()
          s.push(100)
          await answerStream(fetches.length - 1, s)
          // 300 ms to its first audio, which starts 0.2 s from then.
          expect(lines(info)).toEqual([{ from: 21, at: 28, of: PIECE.length, soundMs: 500 }])
        } finally { clock.mockRestore(); info.mockRestore() }
      })

      it('held again, or stopped, before anything sounded: the line says so, and the next going on has its own', async () => {
        const info = vi.spyOn(log, 'info')
        const clock = vi.spyOn(performance, 'now')
        try {
          await heldAt(14)
          clock.mockReturnValue(1000)
          speaker.resume()
          speaker.hold()
          expect(lines(info)).toEqual([{ from: 21, at: 28, of: PIECE.length, soundMs: null }])
          clock.mockReturnValue(5000)
          speaker.resume()
          clock.mockReturnValue(5200)
          await play()
          expect(lines(info).at(-1)).toEqual({ from: 21, at: 21, of: PIECE.length, soundMs: 200 })
          speaker.hold()
          speaker.resume()
          speaker.stop()
          expect(lines(info)).toHaveLength(3)
          expect(lines(info).at(-1)).toMatchObject({ soundMs: null })
        } finally { clock.mockRestore(); info.mockRestore() }
      })
    })

    it('the device voice says the word it is at: the piece goes on from the clause that word is in', async () => {
      const utterances: { text: string; onstart?: () => void; onboundary?: (e: { charIndex: number }) => void; onend?: () => void }[] = []
      vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
      vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
      try {
        const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
        void device.enqueue(reply(PIECE))
        await settle()
        utterances[0]!.onstart!()
        // It starts the word "and", the first after the comma: nothing of that clause is said yet.
        utterances[0]!.onboundary!({ charIndex: 41 })
        device.hold()
        expect(device.heard()).toBe('First sentence here. Second one goes on,')
        device.resume()
        await settle()
        expect(utterances.map((u) => u.text)).toEqual([PIECE, 'and ends here.'])
        utterances[1]!.onstart!()
        utterances[1]!.onboundary!({ charIndex: 4 })
        expect(device.reading()).toEqual({ text: PIECE, at: 45 })
        utterances[1]!.onend!()
        await settle()
        expect(device.heard()).toBe(PIECE)
        device.stop()
      } finally { vi.unstubAllGlobals() }
    })
  })

  it('pieces said to their end before the hold are not read again, and stay heard', async () => {
    void speaker.enqueue(reply('First.', 'Second.'))
    await play()
    endPlaying()
    await play()
    speaker.hold()
    expect(speaker.heard()).toBe('First.')
    speaker.resume()
    expect(fetches.at(-1)!.text).toBe('Second.')
    await play()
    endPlaying()
    await settle()
    expect(speaker.heard()).toBe('First. Second.')
    expect(fetches.map((f) => f.text)).toEqual(['First.', 'Second.', 'Second.'])
  })

  it('hold then stop drops it: the queue ends stopped, and a resume after it does nothing', async () => {
    const said = speaker.enqueue(reply('One.', 'Two.'))
    await play()
    speaker.hold()
    speaker.stop()
    expect(await said).toBe('stopped')
    expect(speaker.idle).toBe(true)
    expect(speaker.heard()).toBe('')
    const before = fetches.length
    expect(speaker.resume()).toBe(false)
    await settle()
    expect(fetches).toHaveLength(before)
    expect(ctx.sources.filter((s) => s.started && !s.stopped)).toHaveLength(0)
  })

  it('say over a held answer replaces it', async () => {
    const first = speaker.enqueue(reply('Old one.', 'Old two.'))
    await play()
    speaker.hold()
    const said = speaker.say(reply('New.'))
    expect(await first).toBe('stopped')
    expect(speaker.resume()).toBe(false)
    await play()
    endPlaying()
    expect(await said).toBe('done')
    expect(fetches.at(-1)!.text).toBe('New.')
  })

  it('a second hold during the resume, before the piece sounds again: still read once', async () => {
    const outcome = vi.fn()
    void speaker.enqueue(reply('One.', 'Two.')).then(outcome)
    await play()
    speaker.hold()
    speaker.resume()
    // Its audio is on its way again when the second sound comes.
    const again = fetches.at(-1)!
    expect(again.text).toBe('One.')
    expect(speaker.hold()).toBe(true)
    expect(again.signal!.aborted).toBe(true)
    // A hold of an answer already held changes nothing.
    expect(speaker.hold()).toBe(true)
    // The audio of the aborted fetch coming late plays nothing.
    again.resolve()
    await settle()
    expect(ctx.sources).toHaveLength(1)
    speaker.resume()
    await play()
    expect(ctx.sources).toHaveLength(2)
    endPlaying()
    await play()
    endPlaying()
    await settle()
    expect(outcome).toHaveBeenCalledTimes(1)
    expect(outcome).toHaveBeenCalledWith('done')
    expect(speaker.heard()).toBe('One. Two.')
    // One played once before the first hold and once after the second resume; Two once.
    expect(ctx.sources).toHaveLength(3)
  })

  it('resume with nothing held does nothing: idle, and while a piece plays', async () => {
    expect(speaker.resume()).toBe(false)
    expect(speaker.hold()).toBe(false)
    expect(fetches).toHaveLength(0)
    void speaker.enqueue(reply('One.'))
    await play()
    expect(speaker.resume()).toBe(false)
    expect(ctx.sources[0]!.stopped).toBeFalsy()
    expect(fetches).toHaveLength(1)
  })

  it('pieces queued while it is held are said after it, in order', async () => {
    const first = speaker.enqueue(reply('One.'))
    await play()
    speaker.hold()
    expect(speaker.enqueue(reply('Late.'))).toBe(first)
    // Nothing sounds, and nothing is fetched, until it goes on.
    await settle()
    expect(fetches).toHaveLength(1)
    speaker.resume()
    await play()
    endPlaying()
    await play()
    endPlaying()
    expect(await first).toBe('done')
    expect(fetches.map((f) => f.text)).toEqual(['One.', 'One.', 'Late.'])
  })

  it('the waiting cue does not play over a held answer', () => {
    vi.useFakeTimers()
    void speaker.enqueue(reply('One.'))
    speaker.hold()
    speaker.waitingCue(true)
    vi.advanceTimersByTime(5_000)
    expect(ctx.oscillators).toBe(0)
  })

  it('a streamed piece: every scheduled buffer stops and its stream ends; resume asks for it again and plays it from its start', async () => {
    const said = speaker.enqueue(reply('Aaaa bbbb cccc dddd.', 'Next.'))
    const s = pcmStream()
    s.push(800)
    const feed = await answerStream(0, s)
    s.push(100)
    await settle()
    expect(ctx.sources).toHaveLength(2)
    ctx.currentTime = 0.2 + 0.8
    speaker.hold()
    expect(ctx.sources.every((x) => x.stopped)).toBe(true)
    expect(feed.failed).toBeTruthy()
    expect(fetches[0]!.signal!.aborted).toBe(true)
    expect(speaker.outputLevel()).toBe(0)
    // Half of its 1.6 s had played.
    ctx.currentTime = 50
    expect(speaker.heard()).toBe('Aaaa bbbb')
    await settle()
    expect(speaker.idle).toBe(false)

    speaker.resume()
    expect(fetches.map((f) => f.text)).toEqual(['Aaaa bbbb cccc dddd.', 'Aaaa bbbb cccc dddd.'])
    const again = pcmStream()
    again.push(1600)
    await answerStream(1, again)
    expect(ctx.sources).toHaveLength(3)
    expect(ctx.sources[2]!.stopped).toBeFalsy()
    // Scheduled from now, not from where the old stream was.
    expect(ctx.sources[2]!.at).toBeGreaterThanOrEqual(50)
    again.end()
    await settle()
    ctx.sources[2]!.onended?.()
    await settle()
    // The next piece follows, as it would have.
    expect(fetches.at(-1)!.text).toBe('Next.')
    await play()
    endPlaying()
    expect(await said).toBe('done')
    expect(speaker.heard()).toBe('Aaaa bbbb cccc dddd. Next.')
  })

  it('the device voice: its utterance is cancelled and the place it reported stays; resume says the piece again', async () => {
    const utterances: { text: string; onstart?: () => void; onboundary?: (e: { charIndex: number }) => void; onend?: () => void }[] = []
    let cancelled = 0
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() { cancelled++ }, getVoices: () => DEVICE_VOICES })
    try {
      const device = new VoiceSpeaker(ctx as unknown as AudioContext, 'device')
      const outcome = vi.fn()
      void device.enqueue(reply('One two three four.', 'Five.')).then(outcome)
      await settle()
      utterances[0]!.onstart!()
      utterances[0]!.onboundary!({ charIndex: 8 })
      expect(device.outputLevel()).toBeNull()
      const before = cancelled
      expect(device.hold()).toBe(true)
      expect(cancelled).toBe(before + 1)
      // Not speaking any more: the output is silent, not "cannot be measured".
      expect(device.outputLevel()).toBe(0)
      await settle()
      // The cancelled utterance's late marks and end move nothing, and the next piece is not said.
      utterances[0]!.onboundary!({ charIndex: 14 })
      utterances[0]!.onend!()
      await settle()
      expect(utterances).toHaveLength(1)
      expect(device.heard()).toBe('One two')
      expect(outcome).not.toHaveBeenCalled()

      expect(device.resume()).toBe(true)
      await settle()
      expect(utterances.map((u) => u.text)).toEqual(['One two three four.', 'One two three four.'])
      utterances[1]!.onstart!()
      expect(device.heard()).toBe('')
      utterances[1]!.onend!()
      await settle()
      utterances[2]!.onstart!()
      utterances[2]!.onend!()
      await settle()
      expect(utterances.map((u) => u.text)).toEqual(['One two three four.', 'One two three four.', 'Five.'])
      expect(outcome).toHaveBeenCalledTimes(1)
      expect(outcome).toHaveBeenCalledWith('done')
      expect(device.heard()).toBe('One two three four. Five.')
    } finally { vi.unstubAllGlobals() }
  })
})

// The stop word's listener checks the echo's delay where the speaker starts to sound after standing still (echo-delay.ts
// ANSWER_WAIT). The class this guards: every such start is told, a piece that follows another in the same queue never is
// (a check costs a third of a second in which no stop word is heard), nor a piece the page does not play itself.
describe('which pieces begin a sound (onSound\'s `begins`)', () => {
  const telling = (engine: 'elevenlabs' | 'device' = 'elevenlabs') => {
    const begins: boolean[] = []
    speaker = new VoiceSpeaker(ctx as unknown as AudioContext, engine, undefined, {}, (_inSeconds, first) => { begins.push(first) })
    return begins
  }

  it('the first piece of a queue does; the pieces behind it and an answer queued behind them do not; the next queue\'s first does again', async () => {
    const begins = telling()
    void speaker.enqueue(reply('One.', 'Two.'))
    fetches[0]!.resolve()
    await settle()
    expect(begins).toEqual([true])
    // Another answer comes while the first is still read: it sounds right behind it, with nothing between.
    void speaker.enqueue(reply('Another answer.'))
    endPlaying()
    fetches[1]!.resolve()
    await settle()
    endPlaying()
    fetches[2]!.resolve()
    await settle()
    expect(begins).toEqual([true, false, false])
    endPlaying()
    await settle()
    expect(speaker.idle).toBe(true)
    void speaker.enqueue(reply('Later.'))
    fetches[3]!.resolve()
    await settle()
    expect(begins).toEqual([true, false, false, true])
  })

  it('a held answer that goes on begins a sound again', async () => {
    const begins = telling()
    void speaker.enqueue(reply('One two three four.', 'Two.'))
    fetches.at(-1)!.resolve()
    await settle()
    ctx.currentTime = 12
    expect(speaker.hold()).toBe(true)
    expect(speaker.resume()).toBe(true)
    fetches.at(-1)!.resolve()
    await settle()
    expect(begins).toEqual([true, true])
  })

  it('a piece read by the device\'s own voice does not: the page plays nothing the mic could be cleared of', async () => {
    const utterances: { onstart?: () => void }[] = []
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) { utterances.push(this as never) } })
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => DEVICE_VOICES })
    try {
      const begins = telling('device')
      void speaker.enqueue(reply('One two three four.'))
      await settle()
      utterances[0]!.onstart!()
      expect(begins).toEqual([false])
    } finally { vi.unstubAllGlobals() }
  })
})

describe('where a held piece goes on from (read-position.ts clauseStart)', () => {
  /** The words the piece goes on with, held with the words up to and including `upTo` said. */
  const rest = (text: string, upTo: string) => text.slice(clauseStart(text, text.indexOf(upTo) + upTo.length))

  it('the start of the sentence or clause the place is in: after a full stop, a comma, a semicolon, a colon, a question or an exclamation mark', () => {
    const text = 'It builds. Does it pass? Yes! The tests, all of them; the review: done.'
    expect(rest(text, 'It')).toBe(text)
    expect(rest(text, 'Does it')).toBe('Does it pass? Yes! The tests, all of them; the review: done.')
    expect(rest(text, 'Yes')).toBe('Yes! The tests, all of them; the review: done.')
    expect(rest(text, 'The tests')).toBe('The tests, all of them; the review: done.')
    expect(rest(text, 'all of')).toBe('all of them; the review: done.')
    expect(rest(text, 'the review')).toBe('the review: done.')
    expect(rest(text, 'done')).toBe('done.')
  })

  it('never from the middle of a word, and never past the place: a mark the voice has not passed is no start', () => {
    const text = 'One two, three four.'
    // Every place in the piece: the start is 0 or right after the comma and its space, and never after the place.
    for (let at = 0; at <= text.length; at++) {
      const from = clauseStart(text, at)
      expect([0, 9]).toContain(from)
      expect(from).toBeLessThanOrEqual(at)
    }
    // At the comma itself, and in the space after it, the clause after it has not begun.
    expect(clauseStart(text, 7)).toBe(0)
    expect(clauseStart(text, 8)).toBe(0)
    expect(clauseStart(text, 9)).toBe(9)
  })

  it('a mark inside a number, a time or a name is no clause: 3.5, 1,000, 10:30, example.com', () => {
    const text = 'It took 3.5 seconds for 1,000 rows at 10:30 on example.com today'
    for (let at = 0; at <= text.length; at++) expect(clauseStart(text, at)).toBe(0)
  })

  it('a closing quote or bracket after the mark belongs to what was said', () => {
    expect(rest('He said "stop." Then it stopped.', 'Then')).toBe('Then it stopped.')
    expect(rest('The first (of two), then the second.', 'then the')).toBe('then the second.')
  })

  it('Chinese: the full-width marks, with no space after them, and a mark that ends the piece is no start', () => {
    // "The build passed, the tests too; what is left? Only the review."
    const text = '\u6784\u5efa\u901a\u8fc7\u4e86\uff0c\u6d4b\u8bd5\u4e5f\u901a\u8fc7\u4e86\uff1b\u8fd8\u5269\u4ec0\u4e48\uff1f\u53ea\u5269\u8bc4\u5ba1\u3002'
    expect(clauseStart(text, 3)).toBe(0)
    // Right after the comma: the clause after it starts there.
    expect(clauseStart(text, 6)).toBe(6)
    expect(clauseStart(text, 9)).toBe(6)
    expect(clauseStart(text, 14)).toBe(13)
    expect(clauseStart(text, 17)).toBe(13)
    expect(clauseStart(text, 18)).toBe(18)
    // All of it said: the last clause, never the empty end after the last mark.
    expect(clauseStart(text, text.length)).toBe(18)
    expect(text.slice(18)).toBe('\u53ea\u5269\u8bc4\u5ba1\u3002')
  })

  it('Chinese with a Western mark and no space, and English inside Chinese', () => {
    // "OK, we use React; then deploy."
    const text = '\u597d\u7684,\u6211\u4eec\u7528 React\uff1b\u7136\u540e\u90e8\u7f72\u3002'
    expect(clauseStart(text, 5)).toBe(3)
    expect(text.slice(clauseStart(text, text.length))).toBe('\u7136\u540e\u90e8\u7f72\u3002')
  })

  it('a piece with no mark in it, an empty one, and a place outside it: the piece\'s start', () => {
    expect(clauseStart('One two three four', 11)).toBe(0)
    expect(clauseStart('', 0)).toBe(0)
    expect(clauseStart('One, two', -5)).toBe(0)
    expect(clauseStart('One, two', 99)).toBe(5)
    // A line break is a start too.
    expect(clauseStart('First line\nsecond line', 15)).toBe(11)
  })
})
