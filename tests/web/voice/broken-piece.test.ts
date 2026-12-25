/**
 * An answer the local voice reads survives its server going away (web/src/voice/broken-piece.ts,
 * voice-speaker.ts): a piece whose stream breaks part way goes on from the last sentence or clause
 * that surely began, in the same voice, once the server is back.
 *
 * A real HTTP server on a loopback port streams the speech and is really stopped and started; the
 * page's own request code asks it. The speech is made up: every sample says which character of the
 * piece it is of, so what was heard, left out or said twice is read off the buffers that were
 * played. Web Audio is a fake, nothing makes a sound. Test data is written with \u escapes.
 */
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceSpeaker, type PieceRead } from '../../../web/src/voice/voice-speaker'
import { goesOnFrom } from '../../../web/src/voice/broken-piece'
import { estimatedSeconds } from '../../../web/src/voice/stream-reader'
import type { SpokenReply } from '../../../web/src/api/voice'
import { timersArmed } from '../../helpers/wall-clock-cures'

const RATE = 1000
const ZH = '\u8fd9\u4e2a\u95ee\u9898\u7684\u539f\u56e0\u662f\uff0c\u6bcf\u6b21\u66f4\u65b0\u7684\u65f6\u5019\uff0c\u65e7\u7684\u8bb0\u5f55\u6ca1\u6709\u88ab\u6e05\u6389\uff0c\u6240\u4ee5\u5217\u8868\u91cc\u4f1a\u51fa\u73b0\u4e24\u6761\u4e00\u6837\u7684\u5185\u5bb9\u3002'
const MIXED = '\u6211\u5efa\u8bae\u5148\u7528 Opus \u8dd1\u4e00\u904d\uff0c\u518d\u628a\u7ed3\u679c\u653e\u5230 dashboard \u4e0a\u9762\uff0c\u8fd9\u6837\u4f60\u53ef\u4ee5\u76f4\u63a5\u6bd4\u8f83\u3002'
const EN = 'Two things are left: the notes page is still slow, and I have not checked it on your phone yet.'
/** A number and abbreviations take several times what their estimate as one word each says. */
const NUMBERS = 'On 20261222 the API, the CLI and the SDK took 18446744073 ms, 340282366920 ms and 1234567 ms, so I stopped.'
const NEXT = '\u8981\u4e0d\u8981\u5173\u6389\uff1f'

const isWord = (ch: string) => /[\p{L}\p{N}]/u.test(ch)
const isPause = (ch: string) => /[\uff0c\u3002\uff1f,.:]/.test(ch)
/** Samples of speech for each character: spelled out when it is a digit or a capital, `pace` times the usual. */
function samplesOf(text: string, i: number, pace: number): { ch: number; quiet: boolean; n: number }[] {
  const ch = text[i]!
  if (isPause(ch)) return i === text.length - 1 ? [] : [{ ch: i, quiet: true, n: 300 }]
  if (!isWord(ch)) return []
  const s = /[\u3400-\u9fff]/.test(ch) ? 180 : /[0-9A-Z]/.test(ch) ? 250 : 60
  return [{ ch: i, quiet: false, n: Math.round(s * pace) }]
}
/** Big-endian 16-bit speech: a sample of character i is i + 1; a pause is zeros. */
function speech(text: string, pace = 1): Buffer {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) for (const s of samplesOf(text, i, pace)) for (let k = 0; k < s.n; k++) out.push(s.quiet ? 0 : s.ch + 1)
  const b = Buffer.alloc(out.length * 2)
  out.forEach((v, i) => b.writeInt16BE(v, i * 2))
  return b
}

/** The speak route: streams a piece; `cutAt` (seconds of the first piece) breaks the stream there. */
class Server {
  asked: { text: string; engine?: string; voice?: string }[] = []
  refused = 0
  cutAt: number | null = null
  onCut: () => void = () => {}
  /** The page got the head of an answer. */
  answered: () => void = () => {}
  /** Requests of the page that found no server. */
  missed = 0
  pace = 1
  /** The local voice is not adopted yet (just restarted): 503. */
  voiceless = 0
  /** Takes a request and never answers it. */
  silent = false
  readBy = 'qwen/model'
  port = 0
  private server: http.Server | null = null
  private sockets = new Set<Socket>()

  async start(): Promise<void> {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => { body += d }).on('end', () => {
        if (this.silent) return
        if (this.voiceless > 0) {
          this.voiceless--
          this.refused++
          res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'tts_unavailable', message: 'not yet' } }))
          return
        }
        const piece = JSON.parse(body)
        this.asked.push(piece)
        res.writeHead(200, { 'Content-Type': `audio/L16; rate=${RATE}; channels=1`, 'X-Walnut-Tts-Engine': this.readBy, 'X-Walnut-Tts-Voice': 'Uncle_Fu' })
        const pcm = speech(piece.text, this.pace)
        if (this.cutAt === null) { res.end(pcm); return }
        const n = Math.round(this.cutAt * RATE) * 2
        this.cutAt = null
        res.write(pcm.subarray(0, n))
        // Only once the page has the answer: a request that breaks before that is another matter.
        this.answered = () => { this.answered = () => {}; setTimeout(() => { res.destroy(); this.onCut() }, 10) }
      })
    })
    server.on('connection', (s) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)) })
    await new Promise<void>((r) => server.listen(this.port, '127.0.0.1', r))
    this.port = (server.address() as AddressInfo).port
    this.server = server
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    for (const s of this.sockets) s.destroy()
    if (server) await new Promise((r) => server.close(r))
  }
}

/** Web Audio that plays each buffer at once and keeps it. */
class Context {
  state: AudioContextState = 'running'
  currentTime = 0
  destination = {}
  played: Float32Array[] = []
  createAnalyser() { return { fftSize: 2048, connect() {}, getFloatTimeDomainData(buf: Float32Array) { buf.fill(0) } } }
  createBuffer(_c: number, length: number, rate: number) { const data = new Float32Array(length); return { duration: length / rate, data, getChannelData: () => data } }
  createBufferSource() {
    const ctx = this
    const s = {
      onended: null as (() => void) | null, buffer: null as { data: Float32Array; duration: number } | null, connect() {}, stop() {},
      start(at: number) { ctx.played.push(s.buffer!.data); setTimeout(() => { ctx.currentTime = Math.max(ctx.currentTime, at + s.buffer!.duration); s.onended?.() }, 0) },
    }
    return s
  }
  createOscillator() { return { type: 'sine', frequency: { value: 0 }, connect() {}, start() {}, stop() {}, onended: null } }
  createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }, connect() {}, disconnect() {} } }
  resume() { return Promise.resolve() }
}

let server: Server
let ctx: Context
let speaker: VoiceSpeaker
let reads: PieceRead[]
let cutOffs: number
let waitings: number
const WAITS = { awayMs: 2_000, everyMs: 10 }
const realFetch = globalThis.fetch

function open(waits = WAITS): void {
  ctx = new Context()
  reads = []
  cutOffs = 0
  waitings = 0
  speaker = new VoiceSpeaker(ctx as unknown as AudioContext, 'elevenlabs', undefined, {}, undefined, { onRead: (r) => reads.push(r), onCutOff: () => { cutOffs++ }, onWaiting: () => { waitings++ }, waits })
}
const reply = (...chunks: string[]): SpokenReply => ({ text: chunks.join(''), language: 'zh-CN', truncated: false, chunks, turn: 1 })

/** Which characters of `text` were heard, and the seconds of it heard twice, from what was played for its first request and the one after. */
function heardOf(text: string, from: number, pace = 1): { missing: string; twice: number } {
  const counts = new Map<number, number>()
  let second = false
  let last = 0
  for (const buffer of ctx.played) {
    for (const x of buffer) {
      const v = Math.round(x * 32768)
      if (v === 0) continue
      // The rest starts its own count at its first character again.
      if (!second && v < last) second = true
      last = v
      const i = v - 1 + (second ? from : 0)
      counts.set(i, (counts.get(i) ?? 0) + 1)
    }
  }
  let missing = ''
  let twice = 0
  for (let i = 0; i < text.length; i++) {
    const want = samplesOf(text, i, pace).filter((s) => !s.quiet).reduce((n, s) => n + s.n, 0)
    const got = counts.get(i) ?? 0
    if (got < want) missing += text[i]
    twice += Math.max(0, got - want)
  }
  return { missing, twice: twice / RATE }
}

beforeEach(async () => {
  server = new Server()
  await server.start()
  // The page asks its own origin; here that is the test's server.
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const res = await realFetch(`http://127.0.0.1:${server.port}${path}`, init).catch((err) => { server.missed++; throw err })
    server.answered()
    return res
  })
})
afterEach(async () => { speaker?.stop(); await server.stop(); vi.unstubAllGlobals() })

describe('a piece whose stream breaks part way', () => {
  it('the server restarts in the middle of a sentence: it goes on from the clause, in the same voice, and nothing is left out', async () => {
    open()
    server.cutAt = 5
    let back: Promise<void> | null = null
    server.onCut = () => { back = server.stop().then(() => new Promise((r) => setTimeout(r, 1_000))).then(() => { server.voiceless = 3; return server.start() }) }
    expect(await speaker.enqueue(reply(ZH, NEXT))).toBe('done')
    await back
    expect(server.asked).toHaveLength(3)
    const [, rest, next] = server.asked
    const from = ZH.length - rest!.text.length
    expect(from).toBeGreaterThan(0)
    expect(ZH.slice(from)).toBe(rest!.text)
    expect('\uff0c').toBe(ZH[from - 1])
    // Both name the voice the answer began in; it had been away and then had no voice yet.
    expect(rest).toMatchObject({ engine: 'qwen', voice: 'Uncle_Fu' })
    expect(next).toMatchObject({ text: NEXT, engine: 'qwen', voice: 'Uncle_Fu' })
    expect(server.refused).toBe(3)
    expect(new Set(reads.map((r) => `${r.engine}/${r.voice}`))).toEqual(new Set(['qwen/Uncle_Fu']))
    expect(speaker.heard()).toBe(ZH + NEXT)
    expect(cutOffs).toBe(0)
    // Away for over a second: the screen said why it was silent.
    expect(waitings).toBeGreaterThan(0)
  })

  it.each([['Chinese', ZH, 1], ['mixed', MIXED, 1], ['English', EN, 1], ['numbers and abbreviations', NUMBERS, 1], ['Chinese, slowly', ZH, 1.35], ['Chinese, fast', ZH, 0.75]] as const)('%s, cut anywhere: no word is left out, and only the end of what was heard is said twice', async (_name, text, pace) => {
    server.pace = pace
    const whole = speech(text, pace).length / 2 / RATE
    let most = 0
    let cuts = 0
    for (let at = 0.05; at < whole; at += 0.2, cuts++) {
      open()
      server.asked = []
      server.cutAt = at
      expect(await speaker.enqueue(reply(text))).toBe('done')
      expect(server.asked, `cut at ${at.toFixed(2)} of ${whole.toFixed(2)} s`).toHaveLength(2)
      const { missing, twice } = heardOf(text, text.length - server.asked[1]!.text.length, pace)
      expect(missing, `cut at ${at.toFixed(2)} s`).toBe('')
      expect(cutOffs).toBe(0)
      most = Math.max(most, twice)
    }
    expect(cuts).toBeGreaterThan(20)
    // Never the whole of a long piece: at most a sentence or clause and the one before it.
    expect(most).toBeLessThan(whole * 0.8)
  })

  it('the server stays away: the reading ends once the wait is over, says so, and keeps what was heard; no other voice', async () => {
    open({ ...WAITS, awayMs: 300 })
    server.cutAt = 5
    server.onCut = () => { void server.stop() }
    expect(await speaker.enqueue(reply(ZH, NEXT))).toBe('done')
    expect(cutOffs).toBe(1)
    expect(reads).toHaveLength(1)
    const heard = speaker.heard()
    expect(heard.length).toBeGreaterThan(5)
    expect(ZH.startsWith(heard) && heard.length < ZH.length).toBe(true)
  })

  it('no clause ended before the break: what was heard stays known while all of it is asked for again', async () => {
    open({ ...WAITS, awayMs: 300 })
    server.cutAt = 1
    server.onCut = () => { void server.stop() }
    const done = speaker.enqueue(reply(ZH))
    await vi.waitFor(() => expect(server.missed).toBeGreaterThan(2))
    const heard = speaker.heard()
    expect(heard.length).toBeGreaterThan(0)
    expect(speaker.hold()).toBe(true)
    speaker.resume()
    expect(speaker.heard()).toBe(heard)
    await done
    expect(speaker.heard()).toBe(heard)
    expect(cutOffs).toBe(1)
  })

  it('the server takes the request and never answers: the screen says it waits, and the limit ends it', async () => {
    open({ ...WAITS, awayMs: 1_200 })
    server.cutAt = 5
    server.onCut = () => { server.silent = true }
    const { outcome, delays } = await timersArmed(() => speaker.enqueue(reply(ZH, NEXT)), { from: () => server.silent })
    expect(outcome).toEqual({ status: 'fulfilled', value: 'done' })
    // The server never answers, so only the ask's own deadline ends it: what is left of the limit, not the usual one.
    expect(delays.filter((ms) => ms > 1_000 && ms <= 1_200), `timers armed: ${delays.join(', ')}`).not.toEqual([])
    expect(waitings).toBeGreaterThan(0)
    expect(cutOffs).toBe(1)
  })

  it('it breaks off again: once is all, the reading ends there', async () => {
    open()
    server.cutAt = 3
    server.onCut = () => { server.cutAt = 1; server.onCut = () => {} }
    expect(await speaker.enqueue(reply(ZH, NEXT))).toBe('done')
    expect(server.asked).toHaveLength(2)
    expect(cutOffs).toBe(1)
  })

  it.each(['stop', 'hold'] as const)('the person speaks while it waits (%s): nothing more is asked or read', async (how) => {
    open()
    server.cutAt = 5
    let down!: () => void
    const away = new Promise<void>((r) => { down = r })
    server.onCut = () => { void server.stop().then(down) }
    const done = speaker.enqueue(reply(ZH, NEXT))
    await away
    await vi.waitFor(() => expect(server.missed).toBeGreaterThan(2))
    const heard = speaker.heard()
    expect(ZH.startsWith(heard) && heard.length > 5).toBe(true)
    if (how === 'stop') speaker.stop(); else speaker.hold()
    const played = ctx.played.length
    // What was heard before the break stays known while it waits, and after a hold.
    if (how === 'hold') expect(speaker.heard()).toBe(heard)
    await server.start()
    await new Promise((r) => setTimeout(r, 200))
    expect(server.asked).toHaveLength(1)
    expect(ctx.played).toHaveLength(played)
    expect(cutOffs).toBe(0)
    if (how === 'stop') { expect(await done).toBe('stopped'); return }
    // Only a noise: it goes on, whole.
    speaker.resume()
    expect(await done).toBe('done')
    expect(heardOf(ZH, ZH.length - server.asked[1]!.text.length).missing).toBe('')
    expect(server.asked.at(-1)!.text).toBe(NEXT)
  })
})

describe('the piece after it, asked while the server is away', () => {
  it('is waited for: a restart between two sentences leaves nothing out', async () => {
    open()
    const first = speaker.enqueue(reply(ZH))
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    await server.stop()
    const second = speaker.enqueue(reply(NEXT))
    await vi.waitFor(() => expect(server.missed).toBeGreaterThan(2))
    server.voiceless = 2
    await server.start()
    expect(await first).toBe('done')
    expect(await second).toBe('done')
    expect(speaker.heard()).toBe(ZH + NEXT)
    expect(cutOffs).toBe(0)
    expect(server.asked.at(-1)).toMatchObject({ text: NEXT, engine: 'qwen' })
  })

  it('a server that is back but gets no local voice: the wait is over, the reading ends', async () => {
    open({ awayMs: 100, everyMs: 10 })
    await speaker.enqueue(reply(ZH))
    server.voiceless = 1_000
    expect(await speaker.enqueue(reply(NEXT))).toBe('done')
    expect(cutOffs).toBe(1)
    expect(reads).toHaveLength(1)
  })
})

describe('where it goes on from', () => {
  it('needs both the sound and the pauses for the words before it', () => {
    const long = estimatedSeconds(EN) * 2
    expect(goesOnFrom(EN, long, 0)).toBe(0)
    expect(goesOnFrom(EN, long, 1)).toBe(EN.indexOf('the notes'))
    expect(goesOnFrom(EN, long, 9)).toBe(EN.indexOf('and I have'))
    expect(goesOnFrom(EN, 0.4, 9)).toBe(0)
    expect(goesOnFrom('\u3002', 5, 5)).toBe(0)
  })
})
