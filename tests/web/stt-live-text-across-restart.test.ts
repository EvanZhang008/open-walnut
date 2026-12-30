/**
 * The live text keeps its words while Walnut is away (web/src/hooks/useSpeechToText.ts).
 *
 * A phrase that ended while the server restarted was sent once, nobody answered, and the draft
 * window moved past it: about 8 words were missing from the live text until the stop. The phrase now
 * waits for the server, up to the byte cap of one draft request.
 *
 * Runs the REAL hook, window rules, decoder wrapper and API client without a DOM. React and the
 * recorder are stand-ins; the "sound" is numbered words, each at a level of its own, and the engine
 * reads the numbers back out of the WAV it is sent, so a lost stretch shows in the text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const effects: Array<() => void | (() => void)> = []
// The frontend's React lives in web/node_modules (see use-project-actions.test.ts).
vi.mock('../../web/node_modules/react', () => ({
  useState: <T,>(initial: T | (() => T)) => [typeof initial === 'function' ? (initial as () => T)() : initial, () => {}] as const,
  useRef: <T,>(initial: T) => ({ current: initial }),
  useCallback: <T,>(fn: T) => fn,
  useMemo: <T,>(make: () => T) => make(),
  useLayoutEffect: (fn: () => void) => { fn() },
  useEffect: (fn: () => void) => { effects.push(fn) },
}))
vi.mock('@/api/media-hold', () => ({ acquireMediaHold: () => ({ release: vi.fn() }) }))
vi.mock('@/api/stt-take-ahead', () => ({ TakeAhead: class { finish() {} drop() {} }, formatOfMime: () => 'webm' }))
vi.mock('@/utils/voice-status', () => ({ setVoiceStatus: vi.fn() }))
vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const RATE = 16_000
const TICK_S = 2
const CAP = 4 * 1024 * 1024 // DRAFT_MAX_BYTES
// Eight words, one a second, then a pause: a phrase every 9.6 s.
const wordAt = (i: number) => Math.floor(i / 8) * 9.6 + (i % 8) + 0.3
const WORD_S = 0.65
const levelOf = (i: number) => 3000 + i * 100
const names = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => `w${from + k}`)

let now = 0 // seconds said so far
function soundSoFar(): Float32Array {
  const pcm = new Float32Array(Math.round(now * RATE))
  for (let i = 0; wordAt(i) < now; i++) {
    const end = Math.min(pcm.length, Math.round((wordAt(i) + WORD_S) * RATE))
    for (let s = Math.round(wordAt(i) * RATE); s < end; s++) pcm[s] = ((s % 2 ? 1 : -1) * levelOf(i)) / 32767
  }
  return pcm
}
function hear(base64: string): string {
  const bytes = Buffer.from(base64, 'base64')
  const heard: string[] = []
  for (let at = 44; at + 1 < bytes.length; at += 2) {
    const level = Math.abs(bytes.readInt16LE(at))
    if (!level) continue
    const name = `w${Math.round((level - 3000) / 100)}`
    if (heard.at(-1) !== name) heard.push(name)
  }
  return heard.join(' ')
}

let server: 'up' | 'no answer' | number = 'up'
let sent: number[] = [] // base64 length of each draft request
let tick: () => Promise<void>
let recorder: { ondataavailable: ((e: { data: Blob }) => void) | null } | undefined

beforeEach(() => {
  effects.length = 0
  now = 0
  server = 'up'
  sent = []
  recorder = undefined
  vi.stubGlobal('window', {
    OfflineAudioContext: class {
      async decodeAudioData() {
        const pcm = soundSoFar()
        return { length: pcm.length, numberOfChannels: 1, sampleRate: RATE, getChannelData: () => pcm }
      }
    },
  })
  vi.stubGlobal('MediaRecorder', class {
    static isTypeSupported() { return true }
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable = null
    constructor() { recorder ??= this }
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
    addEventListener() {}
  })
  const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}) }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url !== '/api/stt/draft') return Response.json({})
    const { audio } = JSON.parse(String(init!.body)) as { audio: string }
    sent.push(audio.length)
    if (server === 'no answer') throw new TypeError('Failed to fetch')
    if (server !== 'up') return Response.json({ error: 'away' }, { status: server })
    return Response.json({ text: hear(audio), durationMs: 1 })
  })
  // The test runs the draft tick itself; the early first one never fires.
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => Promise<void>) => { tick = fn; return 1 }) as never)
  const later = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => (ms === 1150 ? 0 : later(fn, ms))) as never)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Starts a take; `talk(s)` goes on speaking for `s` seconds, one draft tick every two. */
async function take() {
  const { useSpeechToText } = await import('../../web/src/hooks/useSpeechToText')
  let shown = ''
  const stt = useSpeechToText({ onTranscribe: () => {}, onDraft: (text) => { shown = text } })
  for (const fn of effects) fn()
  await (stt.toggleRecording() as unknown as Promise<void>)
  return {
    words: () => shown.split(' ').filter(Boolean),
    talk: async (seconds: number) => {
      for (const until = now + seconds; now < until;) {
        now += TICK_S
        recorder!.ondataavailable!({ data: new Blob(['x']) })
        await tick()
      }
    },
  }
}

describe('the live text across a restart', () => {
  it.each(['no answer', 502, 503, 504] as const)('loses no word of a phrase that ended while Walnut was away (%s)', async (away) => {
    const t = await take()
    await t.talk(6)
    server = away
    await t.talk(12)
    server = 'up'
    sent = []
    await t.talk(2 * TICK_S)
    // The waiting phrases in one request, what is being said now in the next.
    expect(sent).toHaveLength(2)
    expect(t.words().length).toBeGreaterThan(16)
    expect(t.words()).toEqual(names(0, t.words().length))
  })

  it('catches up a minute in one request, and past the cap gives up what waited instead of growing', async () => {
    const t = await take()
    await t.talk(6)
    server = 'no answer'
    await t.talk(60)
    server = 'up'
    sent = []
    await t.talk(2 * TICK_S)
    expect(sent).toHaveLength(2)
    expect(t.words().length).toBeGreaterThan(48)
    expect(t.words()).toEqual(names(0, t.words().length))

    server = 'no answer'
    await t.talk(110)
    expect(Math.max(...sent)).toBeLessThanOrEqual(CAP)
    server = 'up'
    sent = []
    await t.talk(2 * TICK_S)
    expect(sent).toHaveLength(2)
    // One hole, the audio that had waited at the cap (about 98 s); every word after it is there, to the newest.
    const said = t.words().map((w) => Number(w.slice(1)))
    const holes = said.filter((n, i) => n !== (i ? said[i - 1]! + 1 : 0))
    expect(holes).toHaveLength(1)
    expect(holes[0]! - said[said.indexOf(holes[0]!) - 1]!).toBeLessThan(90)
    expect(wordAt(said.at(-1)! + 2)).toBeGreaterThan(now)
  })

  it('still moves past a phrase the engine itself failed on', async () => {
    const t = await take()
    await t.talk(6)
    server = 500
    await t.talk(40)
    // No request holds more than the usual open window, 20 s of audio at most.
    expect(Math.max(...sent)).toBeLessThan((20 * RATE * 2 * 4) / 3 + 100)
  })
})
