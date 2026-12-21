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
  text: string; previousText?: string; nextText?: string; signal?: AbortSignal
  resolve: () => void; reject: (err: Error) => void; resolveWith: (audio: unknown) => void
}
const fetches: Fetch[] = []

vi.mock('../../../web/src/api/voice', () => ({
  speakPiece: (piece: { text: string; previousText?: string; nextText?: string }, signal?: AbortSignal) => new Promise<unknown>((resolve, reject) => {
    fetches.push({ ...piece, signal, resolve: () => resolve({ audio: new ArrayBuffer(8), readBy: null }), reject, resolveWith: (audio) => resolve({ audio, readBy: null }) })
  }),
  SpeakError: class extends Error {
    constructor(message: string, readonly status: number, readonly fallback: boolean, readonly code = '') { super(message) }
  },
  spokenReply: async () => null,
}))

import { VoiceSpeaker } from '../../../web/src/voice/voice-speaker'
import { CANCELLED_CUE_PEAK, CUE_PEAK } from '../../../web/src/voice/waiting-cue'
import { SpeakError } from '../../../web/src/api/voice'
import { PcmFeed } from '../../../web/src/voice/pcm-feed'

interface FakeSource { onended: (() => void) | null; started: boolean; at?: number; stopped?: boolean; buffer: { duration: number; data: Float32Array[] } | null }

class FakeContext {
  state: AudioContextState = 'running'
  currentTime = 0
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

  it('the waiting cue chimes only while idle, stops at speech, and goes quiet after a minute', async () => {
    vi.useFakeTimers()
    speaker.waitingCue(true)
    vi.advanceTimersByTime(800)
    expect(ctx.oscillators).toBe(2)
    expect(speaker.outputLevel()).not.toBeNull()
    // Speech turns it off at once.
    void speaker.enqueue(reply('Words.'))
    vi.advanceTimersByTime(5_000)
    expect(ctx.oscillators).toBe(2)
    speaker.stop()
    // A long wait: no chime after about a minute.
    speaker.waitingCue(true)
    vi.advanceTimersByTime(70_000)
    const atCap = ctx.oscillators
    vi.advanceTimersByTime(20_000)
    expect(ctx.oscillators).toBe(atCap)
    // Asking again in the same wait does not restart it; a new wait does.
    speaker.waitingCue(true)
    vi.advanceTimersByTime(5_000)
    expect(ctx.oscillators).toBe(atCap)
    speaker.waitingCue(false)
    speaker.waitingCue(true)
    vi.advanceTimersByTime(800)
    expect(ctx.oscillators).toBe(atCap + 2)
  })

  // 2026-12-21, measured on a silent sound card: the cue at its usual loudness cost the answer after it its talk-over
  // on a mic the browser cancels the output from (its canceller lost what it had learned on the two pure tones).
  it('the cue is under half as loud on a mic the browser cancels the output from, and the chimes to come follow the mic within one wait', () => {
    vi.useFakeTimers()
    speaker.waitingCue(true)
    vi.advanceTimersByTime(800)
    expect(ctx.peaks).toEqual([CUE_PEAK, CUE_PEAK])
    speaker.waitingCue(false)
    speaker.waitingCue(true, true)
    vi.advanceTimersByTime(800)
    expect(ctx.peaks.slice(2)).toEqual([CANCELLED_CUE_PEAK, CANCELLED_CUE_PEAK])
    // Asked again in the same wait for the other mic: no new first chime, and the next one is as loud as that mic's.
    speaker.waitingCue(true, false)
    vi.advanceTimersByTime(1_800)
    expect(ctx.peaks.slice(4)).toEqual([CUE_PEAK, CUE_PEAK])
    expect(CANCELLED_CUE_PEAK).toBeGreaterThan(0)
    expect(CANCELLED_CUE_PEAK).toBeLessThan(CUE_PEAK / 2)
  })

  it('the cue makes no notes while the audio context is suspended', () => {
    vi.useFakeTimers()
    ctx.state = 'suspended'
    speaker.waitingCue(true)
    vi.advanceTimersByTime(10_000)
    expect(ctx.oscillators).toBe(0)
  })
})

describe('a language with a voice of its own (the local Chinese voice)', () => {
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

  /** A device conversation with the local Chinese voice, its device voice heard through `spoken`. */
  function zhSpeaker(): string[] {
    const spoken: string[] = []
    vi.stubGlobal('speechSynthesis', { getVoices: () => [], cancel() {}, speak(u: { text: string; onend?: () => void }) { spoken.push(u.text); setTimeout(() => u.onend?.(), 0) } })
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; voice = null; onend: (() => void) | null = null; onerror = null; constructor(readonly text: string) {} })
    speaker.stop()
    speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'device', undefined, { zh: 'qwen' })
    return spoken
  }
  const unavailable = () => new SpeakError('The local voice is still loading', 503, true, 'tts_unavailable')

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

  it('a stream that breaks part way ends that piece; the next one plays, and the server voice stays', async () => {
    const done = speaker.enqueue(reply('One.', 'Two.'))
    const s = pcmStream()
    s.push(100)
    await answerStream(0, s)
    s.fail()
    await settle()
    ctx.sources[0]!.onended?.()
    fetches[1]!.resolve()
    await settle()
    // Two arrived whole (a cached piece): it plays.
    expect(ctx.sources).toHaveLength(2)
    ctx.sources[1]!.onended?.()
    expect(await done).toBe('done')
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
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() {}, getVoices: () => [] })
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

  it('hold stops the sound at once and keeps the answer; resume reads the interrupted piece again from its start, then the rest, once', async () => {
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
    vi.stubGlobal('speechSynthesis', { speak() {}, cancel() { cancelled++ }, getVoices: () => [] })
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
