/**
 * One reply, one voice (web/src/voice/voice-speaker.ts, voice-answer.ts): the
 * server picks the engine of every piece on its own, so a reply whose first
 * sentence came while the local voice still loaded was read by two voices, one
 * after the other. Every piece now carries its turn, the speaker pins the rest of
 * a turn to what read its first piece, and a piece the device says gives it the
 * rest of the turn.
 *
 * The speech route is a two-engine server in memory with the route's own rules
 * for a pin (src/core/tts/index.ts enginesFor and pinEngines); Web Audio and the
 * device's voice are fakes, nothing makes a sound. Every piece read is recorded
 * through the speaker's own `onRead`, and one helper says what "one voice" means.
 * Non-ASCII test data is written with \u escapes (repo language rule).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Engine = 'elevenlabs' | 'qwen'
interface Piece { text: string; language?: string; engine?: Engine; voice?: string }

const LOCAL = 'qwen/voice-local'
const MAIN = 'elevenlabs/voice-main'
const ZH_VOICE = 'elevenlabs/voice-zh'
const DEVICE = 'device/'

/** The server's settings and health, each read at the call it answers (`call` counts from 1). */
interface FakeServer {
  /** ElevenLabs' voices, or null with no key. */
  eleven: (call: number) => { voice: string; voiceZh?: string } | null
  /** The local voice is set up (it reads Chinese and English). */
  local: (call: number) => boolean
  /** Its model answers (false: still loading). */
  localReady: (call: number) => boolean
  /** This engine cannot read this piece (too slow once, unreachable). */
  dies: (call: number, engine: Engine) => boolean
  /** The route itself fails this call. */
  fails: (call: number) => Error | null
  /** An older server: a local-voice pin it cannot hold is no pin, and its other voice answers. */
  dropsPin?: boolean
}

const healthy: FakeServer = {
  eleven: () => ({ voice: 'voice-main' }),
  local: () => true,
  localReady: () => true,
  dies: () => false,
  fails: () => null,
}
let server: FakeServer = healthy
const calls: Piece[] = []
/** The time since voice mode opened, for a server whose local voice loads by the clock. */
let clock = 0

/** POST /api/v1/voice/speak, in memory: which engine and voice read the piece. */
function serve(piece: Piece): { engine: Engine; voice: string } {
  const call = calls.push(piece)
  const failure = server.fails(call)
  if (failure) throw failure
  const eleven = server.eleven(call)
  const zh = !!piece.language?.toLowerCase().startsWith('zh')
  const local = server.local(call) && /^(zh|en)/i.test(piece.language ?? '')
  // Unpinned: the local voice first, the usual engine behind it.
  let order: Engine[] = local ? ['qwen', ...(eleven ? ['elevenlabs' as const] : [])] : eleven ? ['elevenlabs'] : []
  // The pin rule: the engine named, alone, when it can read the piece.
  if (piece.engine === 'elevenlabs' && order.includes('elevenlabs')) order = ['elevenlabs']
  if (piece.engine === 'qwen' && (order.includes('qwen') || !server.dropsPin)) order = order.filter((id) => id === 'qwen')
  for (const engine of order) {
    if (server.dies(call, engine)) continue
    if (engine === 'qwen') {
      if (server.localReady(call)) return { engine, voice: 'voice-local' }
      continue
    }
    const own = [eleven!.voice, eleven!.voiceZh]
    const pinned = piece.engine === 'elevenlabs' && piece.voice && own.includes(piece.voice) ? piece.voice : null
    return { engine, voice: pinned ?? (zh && eleven!.voiceZh ? eleven!.voiceZh : eleven!.voice) }
  }
  throw new SpeakError('No voice engine could read the piece', 503, true, 'tts_unavailable')
}

vi.mock('../../../web/src/api/voice', () => ({
  speakPiece: async (piece: Piece) => ({ audio: new ArrayBuffer(8), readBy: serve(piece) }),
  SpeakError: class extends Error {
    constructor(message: string, readonly status: number, readonly fallback: boolean, readonly code = '') { super(message) }
  },
  // The server's cleaning, simplified: the words as they are, their language from the words.
  spokenReply: async (text: string, opts: { piece?: boolean; language?: string } = {}) => {
    const head = text.split('\n---')[0]!.replace(/\n/g, ' ').trim()
    if (!head) return null
    const language = opts.language ?? (/[\u4e00-\u9fff]{2}/.test(head) ? 'zh-CN' : 'en-US')
    if (opts.piece || !text.includes('\n---')) return { text: head, language, truncated: false, chunks: [head] }
    return { text: `${head} REST`, language, truncated: true, chunks: [head, 'REST'], rest: 'REST' }
  },
}))
vi.mock('../../../web/src/api/reply-language', () => ({ replyHoldScript: () => null }))

import { VoiceSpeaker, type PieceRead } from '../../../web/src/voice/voice-speaker'
import { VoiceAnswer } from '../../../web/src/voice/voice-answer'
import { SpeakError, type SpokenReply, type TtsEngineId } from '../../../web/src/api/voice'
import type { VoiceEvent, VoiceState } from '../../../web/src/voice/conversation-machine'
import { log } from '../../../web/src/utils/log'

/** The device's own voices, made on it (device-voice.ts reads with no other kind). */
const DEVICE_VOICES = ['en-US', 'zh-CN'].map((lang) => ({ name: '', lang, localService: true }))

/** Web Audio whose every buffer plays out at once. */
class QuickContext {
  state: AudioContextState = 'running'
  currentTime = 0
  destination = {}
  createAnalyser() { return { fftSize: 2048, connect() {}, getFloatTimeDomainData(buf: Float32Array) { buf.fill(0) } } }
  decodeAudioData() { return Promise.resolve({ duration: 1 }) }
  createBufferSource() {
    const s = { onended: null as (() => void) | null, buffer: null, connect() {}, start() { setTimeout(() => s.onended?.(), 0) }, stop() {} }
    return s
  }
  createOscillator() { return { type: 'sine', frequency: { value: 0 }, connect() {}, start() {}, stop() {}, onended: null } }
  createGain() {
    const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }
    return { gain: param, connect() {}, disconnect() {} }
  }
  resume() { return Promise.resolve() }
}

const reads: PieceRead[] = []
let speaker: VoiceSpeaker
/** No waiting for a server that is away (broken-piece.test.ts has that): a failure here is final. */
const waits = { awayMs: 0, everyMs: 1 }
/** Times the speaker said it stopped a reply part way. */
let cutOffs = 0
/** The last of them came after some of the reply was read. */
let begun: boolean | null = null

function open(engine: TtsEngineId = 'elevenlabs', byLanguage: Record<string, TtsEngineId> = {}): VoiceSpeaker {
  speaker = new VoiceSpeaker(new QuickContext() as unknown as AudioContext, engine, undefined, byLanguage, undefined, { onRead: (read) => reads.push(read), onCutOff: (cut) => { cutOffs++; begun = cut.begun }, waits })
  return speaker
}

beforeEach(() => {
  server = healthy
  cutOffs = 0
  calls.length = 0
  reads.length = 0
  clock = 0
  // The device's own voice: says each piece at once, with no voice to name.
  vi.stubGlobal('speechSynthesis', { getVoices: () => DEVICE_VOICES, cancel() {}, speak(u: { onend?: () => void }) { setTimeout(() => u.onend?.(), 0) } })
  vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; voice = null; onend: (() => void) | null = null; onerror = null; constructor(readonly text: string) {} })
})

afterEach(() => { speaker?.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** Sentence n of an answer, in Chinese. */
const Z = (n: number) => `\u8fd9\u662f\u7b2c${n}\u53e5\u8bdd\u3002`
const zh = (turn: number, ...ns: number[]): SpokenReply => ({ text: ns.map(Z).join(''), language: 'zh-CN', truncated: false, chunks: ns.map(Z), turn })
const en = (turn: number, ...chunks: string[]): SpokenReply => ({ text: chunks.join(' '), language: 'en-US', truncated: false, chunks, turn })
/** Queue a reply and wait until all of it was said. */
const say = async (reply: SpokenReply) => { expect(await speaker.enqueue(reply)).toBe('done') }

/** The voices a turn was read by, in order, a run of the same one counted once. */
function voicesOf(turn: number): string[] {
  const all = reads.filter((r) => r.turn === turn).map((r) => `${r.engine}/${r.voice}`)
  return all.filter((voice, i) => i === 0 || voice !== all[i - 1])
}

/**
 * The rule of this file. A turn is read by one voice; it changes only where the
 * test broke the voice it had (`breaks` times at most), and never goes back to a
 * voice it left (no A, B, A).
 */
function expectOneVoice(turn: number, pieces: number, voices: string[], breaks = 0): void {
  const runs = voicesOf(turn)
  const told = `turn ${turn} was read by ${runs.join(' -> ')}`
  expect(reads.filter((r) => r.turn === turn), told).toHaveLength(pieces)
  expect(runs.length, told).toBeLessThanOrEqual(1 + breaks)
  expect(new Set(runs).size, `${told}: back to a voice it left`).toBe(runs.length)
  expect(runs, told).toEqual(voices)
}

interface Row {
  name: string
  /** The conversation's engine and the languages with a voice of their own (GET /voice/status at open). */
  conversation?: [TtsEngineId, Record<string, TtsEngineId>]
  server: Partial<FakeServer>
  script: () => Promise<void>
  /** Each turn: its id, how many pieces were read, and the voices in order. */
  turns: [number, number, string[]][]
  /** Voices the script broke (0: every turn has exactly one voice). */
  breaks?: number
  also?: () => void
}

const rows: Row[] = [
  {
    // The report this file exists for. Before the pin, turn 1 was MAIN then LOCAL.
    name: 'the first sentence arrives while the local voice loads: all of that reply by the engine behind it, the next reply by the local voice',
    server: { localReady: (call) => call >= 2 },
    script: async () => {
      await say(zh(1, 1, 2, 3, 4))
      await say(zh(2, 5, 6, 7))
    },
    turns: [[1, 4, [MAIN]], [2, 3, [LOCAL]]],
    also: () => {
      // Only a turn's first piece goes unpinned; the rest name what read it.
      expect(calls.map((c) => c.engine)).toEqual([undefined, 'elevenlabs', 'elevenlabs', 'elevenlabs', undefined, 'qwen', 'qwen'])
      expect(calls.map((c) => c.voice)).toEqual([undefined, 'voice-main', 'voice-main', 'voice-main', undefined, 'voice-local', 'voice-local'])
    },
  },
  {
    name: 'nobody chose a cloud voice and the local voice does not come: the first reply is not read by any other voice, the next one asks it again',
    conversation: ['device', { zh: 'qwen' }],
    server: { eleven: () => null, localReady: (call) => call >= 2 },
    script: async () => {
      await say(zh(1, 1, 2, 3))
      expect(reads).toEqual([])
      expect([cutOffs, begun]).toEqual([1, false])
      await say(zh(2, 4, 5))
    },
    turns: [[2, 2, [LOCAL]]],
    // Turn 1 asked the server once (no waiting in this file), and nothing more of it was asked for.
    also: () => expect(calls).toHaveLength(3),
  },
  {
    name: 'the server refuses piece 2 (502): the device says it and the rest, never the server voice again in that reply',
    server: { local: () => false, fails: (call) => (call === 2 ? new SpeakError('The engine refused the piece', 502, false, 'tts_failed') : null) },
    script: async () => {
      await say(en(1, 'One.', 'Two.', 'Three.', 'Four.'))
      await say(en(2, 'Five.', 'Six.'))
    },
    turns: [[1, 4, [MAIN, DEVICE]], [2, 2, [MAIN]]],
    breaks: 1,
  },
  {
    name: 'the local voice cannot go on at piece 3: the reading ends there, no other voice goes on, and the next reply asks it again',
    server: { dies: (call, engine) => engine === 'qwen' && call === 3 },
    script: async () => {
      const warn = vi.spyOn(log, 'warn')
      await say(zh(1, 1, 2, 3, 4, 5))
      // A piece of the same reply that comes later (after a tool call) is not read either.
      await say(zh(1, 6))
      expect([cutOffs, begun]).toEqual([1, true])
      expect(warn.mock.calls.filter((c) => /did not answer: the rest/.test(String(c[1])))).toHaveLength(1)
      await say(zh(2, 7, 8))
      // Said again without a replay (what a hold kept): still not read. Replay asks for the whole of it again.
      await speaker.say(zh(1, 5, 6))
      speaker.reopen(1)
      await speaker.say(zh(1, 1, 2, 3))
    },
    turns: [[1, 5, [LOCAL]], [2, 2, [LOCAL]]],
    also: () => {
      expect(calls.map((c) => c.engine)).toEqual([undefined, 'qwen', 'qwen', undefined, 'qwen', 'qwen', 'qwen', 'qwen'])
      expect(speaker.currentEngine).toBe('elevenlabs')
    },
  },
  {
    name: 'a voice the reply left answers again (the settings changed twice mid-reply): that piece is not played, the device says the rest',
    // Another voice is configured at piece 2 only, so a pin to the one before is ignored each time.
    server: { local: () => false, eleven: (call) => ({ voice: call === 2 ? 'voice-zh' : 'voice-main' }) },
    script: async () => { await say(zh(1, 1, 2, 3, 4)) },
    turns: [[1, 4, [MAIN, ZH_VOICE, DEVICE]]],
    breaks: 2,
    also: () => expect(calls).toHaveLength(3),
  },
  ...[false, true].map((dropsPin): Row => ({
    name: `the server restarts mid-reply and has not checked the local voice yet (${dropsPin ? 'an older one: its other voice answers' : 'it answers 503'}): the reading ends there, no other voice is heard`,
    server: { local: (call) => call < 3 || call > 3, dropsPin },
    script: async () => {
      await say(zh(1, 1, 2, 3, 4))
      expect(cutOffs).toBe(1)
      await say(zh(2, 5))
    },
    turns: [[1, 2, [LOCAL]], [2, 1, [LOCAL]]],
    also: () => expect(calls).toHaveLength(4),
  })),
  {
    name: '"OK." then Chinese, with a Chinese voice of its own configured: the voice that said "OK." reads all of it; a reply that starts in Chinese gets the Chinese voice',
    server: { local: () => false, eleven: () => ({ voice: 'voice-main', voiceZh: 'voice-zh' }) },
    script: async () => {
      void speaker.enqueue(en(1, 'OK.'))
      await say(zh(1, 1, 2, 3))
      await say(zh(2, 4, 5))
    },
    turns: [[1, 4, [MAIN]], [2, 2, [ZH_VOICE]]],
    also: () => expect(calls[1]).toMatchObject({ language: 'zh-CN', engine: 'elevenlabs', voice: 'voice-main' }),
  },
  {
    name: '"OK." then Chinese, with the local voice ready: the engine that said "OK." reads all of it',
    server: {},
    script: async () => {
      void speaker.enqueue(en(1, 'OK.'))
      await say(zh(1, 1, 2, 3))
      await say(en(2, 'It is live.', 'Nothing is left.'))
    },
    // An English reply and a Chinese one sound like the same person.
    turns: [[1, 4, [LOCAL]], [2, 2, [LOCAL]]],
  },
  {
    name: 'an idle gap and a stop inside a reply (its queue ran out during a tool call): the pieces after it are read by the same voice',
    server: { localReady: (call) => call >= 3 },
    script: async () => {
      await say(zh(1, 1, 2))
      expect(speaker.idle).toBe(true)
      await say(zh(1, 3))
      speaker.stop()
      await say(zh(1, 4, 5))
    },
    turns: [[1, 5, [MAIN]]],
  },
  {
    name: 'Replay: the reply is read again by the voice it was first heard in, its first piece included',
    server: { localReady: (call) => call >= 4 },
    script: async () => {
      await say(zh(1, 1, 2, 3))
      await say(zh(2, 4, 5))
      // Replay of turn 1, long after the local voice came up.
      expect(await speaker.say(zh(1, 1, 2, 3))).toBe('done')
    },
    turns: [[1, 6, [MAIN]], [2, 2, [LOCAL]]],
    also: () => expect(calls.slice(5).map((c) => c.engine)).toEqual(['elevenlabs', 'elevenlabs', 'elevenlabs']),
  },
  {
    // From the production log of the report: the local voice takes about 30 s to load after voice mode opens.
    name: 'the real sequence: piece 1 asked 11 s after voice mode opened, 15 more pieces over three minutes in four replies',
    server: { localReady: () => clock >= 30_000 },
    script: async () => {
      const at: [number, number[]][] = [[1, [11, 14, 19, 26, 33, 41]], [2, [75, 79, 84, 92]], [3, [121, 126, 133]], [4, [170, 176, 183]]]
      let n = 0
      for (const [turn, seconds] of at) {
        for (const s of seconds) {
          clock = s * 1000
          await say(zh(turn, ++n))
        }
      }
      expect(n).toBe(16)
    },
    turns: [[1, 6, [MAIN]], [2, 4, [LOCAL]], [3, 3, [LOCAL]], [4, 3, [LOCAL]]],
  },
]

describe('one reply, one voice', () => {
  it.each(rows)('$name', async (row) => {
    server = { ...healthy, ...row.server }
    open(...(row.conversation ?? ['elevenlabs', {}]))
    await row.script()
    for (const [turn, pieces, voices] of row.turns) expectOneVoice(turn, pieces, voices, row.breaks ?? 0)
    // No piece was read outside the turns the row names.
    expect([...new Set(reads.map((r) => r.turn))]).toEqual(row.turns.map(([turn]) => turn))
    row.also?.()
  })

  // A talk-over holds the answer and a take with no words lets it go on: the piece read again and the rest keep the turn's voice.
  it('an answer held and gone on with is still read by its one voice, named on every piece asked again', async () => {
    server = { ...healthy, localReady: (call) => call >= 2 }
    open()
    const done = speaker.enqueue(zh(1, 1, 2, 3))
    // Held before its first piece sounds (the fetch is on its way), then let go.
    expect(speaker.hold()).toBe(true)
    expect(speaker.resume()).toBe(true)
    expect(await done).toBe('done')
    // The piece asked before the hold was never played (the usual engine had it while the local voice loaded); asked
    // again, the local voice reads it, and every piece after it names that voice. Each piece read is still of turn 1
    // (a held piece that lost its turn was a turn of nobody).
    expectOneVoice(1, 3, [LOCAL])
    expect(calls.at(-1)).toMatchObject({ engine: 'qwen', voice: 'voice-local' })
  })

  it('a reply that names no turn is a turn of its own', async () => {
    server = { ...healthy, localReady: (call) => call >= 2 }
    open()
    const bare = (...ns: number[]): SpokenReply => ({ text: ns.map(Z).join(''), language: 'zh-CN', truncated: false, chunks: ns.map(Z) })
    await say(bare(1, 2, 3))
    await say(bare(4, 5))
    const turns = [...new Set(reads.map((r) => r.turn))]
    expect(turns).toHaveLength(2)
    expectOneVoice(turns[0]!, 3, [MAIN])
    expectOneVoice(turns[1]!, 2, [LOCAL])
  })

  it('the voices of old turns are dropped, the newest kept', async () => {
    server = { ...healthy, localReady: (call) => call >= 2 }
    open()
    // Turn 1 is read by MAIN (the local voice loads); 40 more turns push it out.
    await say(zh(1, 1))
    for (let turn = 2; turn <= 41; turn++) await say(zh(turn, turn))
    reads.length = 0
    calls.length = 0
    await say(zh(1, 1))
    await say(zh(41, 41, 42))
    // Forgotten: turn 1 is asked for unpinned again. Turn 41 still names its voice.
    expect(calls.map((c) => c.engine)).toEqual([undefined, 'qwen', 'qwen'])
  })
})

describe('every piece read is logged once, without its words', () => {
  it('piece read: the session, the turn, the engine, the voice and the length', async () => {
    const info = vi.spyOn(log, 'info')
    server = { ...healthy, localReady: () => false, fails: (call) => (call === 4 ? new SpeakError('down', 502, false, 'tts_failed') : null) }
    speaker = new VoiceSpeaker(new QuickContext() as unknown as AudioContext, 'elevenlabs', undefined, {}, undefined, { sessionId: () => 'session-one-voice' })
    await say(zh(7, 1, 2))
    await say(zh(8, 3, 4))
    const lines = info.mock.calls.filter((c) => c[1] === 'piece read')
    expect(lines.map((c) => c[0])).toEqual(['voice', 'voice', 'voice', 'voice'])
    expect(lines.map((c) => c[2])).toEqual([
      { sessionId: 'session-one-voice', turn: 7, engine: 'elevenlabs', voice: 'voice-main', chars: Z(1).length },
      { sessionId: 'session-one-voice', turn: 7, engine: 'elevenlabs', voice: 'voice-main', chars: Z(2).length },
      { sessionId: 'session-one-voice', turn: 8, engine: 'elevenlabs', voice: 'voice-main', chars: Z(3).length },
      { sessionId: 'session-one-voice', turn: 8, engine: 'device', voice: '', chars: Z(4).length },
    ])
  })
})

describe('the answer reader names the turn on everything it hands out', () => {
  const SID = 'session-one-voice'
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)) }
  const quiet = async () => { await settle(); await vi.waitFor(() => expect(speaker.idle).toBe(true)); await settle() }

  /** The hook's wiring, without the machine: every piece and reply the answer hands on is said. */
  function conversation(speak = true) {
    const handed: SpokenReply[] = []
    const state: VoiceState = { phase: 'waiting', heard: false, lastHeard: null, lastSpoken: null, error: null, take: 1, turn: true } as VoiceState
    const answer: VoiceAnswer = new VoiceAnswer({
      sessionId: () => SID, state: () => state, gen: () => 1,
      dispatch: (event: VoiceEvent) => {
        if ((event.type !== 'piece' && event.type !== 'reply') || !event.spoken) return
        const words = answer.wordsFor(event.spoken)!
        handed.push(words)
        if (speak) void speaker.enqueue(words)
      },
    })
    const delta = (text: string, msgId: string) => answer.onDelta({ sessionId: SID, delta: text, msgId })
    const result = (text: string) => answer.onResult({ sessionId: SID, result: text })
    return { answer, handed, delta, result }
  }

  it('two answers through the reader and the speaker: each is read by one voice, and Replay by the last one\'s', async () => {
    server = { ...healthy, localReady: (call) => call >= 2 }
    open()
    const { answer, handed, delta, result } = conversation()
    answer.sent()
    for (const n of [1, 2, 3]) delta(Z(n), 'm1')
    result([1, 2, 3].map(Z).join(''))
    await quiet()
    answer.sent()
    for (const n of [4, 5]) delta(Z(n), 'm2')
    result([4, 5].map(Z).join(''))
    await quiet()
    const turns = [...new Set(handed.map((r) => r.turn))]
    expect(turns).toHaveLength(2)
    expect(turns.every((turn) => typeof turn === 'number')).toBe(true)
    expectOneVoice(turns[0]!, 3, [MAIN])
    expectOneVoice(turns[1]!, 2, [LOCAL])
    // Replay: the last turn's words, with its turn, so its voice.
    const replay = answer.last()!
    expect(replay.turn).toBe(turns[1])
    expect(await speaker.say(replay)).toBe('done')
    expectOneVoice(turns[1]!, 4, [LOCAL])
  })

  // A message sent into a turn that still runs is answered in that turn: skipped, nothing was read and nothing said why.
  it('the local voice broke off, and the person sends the next message while the turn runs: its answer is read', async () => {
    server = { ...healthy, dies: (call, engine) => engine === 'qwen' && call === 2 }
    open()
    const { answer, handed, delta } = conversation()
    answer.sent((turn) => speaker.reopen(turn))
    for (const n of [1, 2]) { delta(`${Z(n)}\n`, 'm1'); await quiet() }
    expect(cutOffs).toBe(1)
    expect(reads).toHaveLength(1)
    answer.sent((turn) => speaker.reopen(turn))
    // The rest of the message it broke off in is not picked up again; the answer to the new words is read.
    delta(`${Z(9)}\n`, 'm1')
    for (const n of [3, 4]) delta(Z(n), 'm2')
    answer.onToolUse({ sessionId: SID })
    await quiet()
    expect(handed.some((r) => r.text.includes(Z(9)))).toBe(false)
    expect(new Set(handed.map((r) => r.turn)).size).toBe(1)
    expectOneVoice(handed[0]!.turn!, handed.length - 1, [LOCAL])
    // A voice that breaks off again says so again.
    server = { ...server, dies: () => true }
    delta(Z(5), 'm3')
    answer.onToolUse({ sessionId: SID })
    await quiet()
    expect(cutOffs).toBe(2)
  })

  // "OK." alone has no clear language: asked for alone it got the English voice, and as the
  // turn's first piece it pinned the Chinese answer after the tool call to that voice.
  it.each([
    ['the local voice', {}, LOCAL],
    ['a Chinese voice of its own', { local: () => false, eleven: () => ({ voice: 'voice-main', voiceZh: 'voice-zh' }) }, ZH_VOICE],
  ] as [string, Partial<FakeServer>, string][])('"OK.", a tool call, then the answer in Chinese: the answer is read by %s, whatever said "OK."', async (_name, set, voice) => {
    server = { ...healthy, ...set }
    open()
    const { answer, handed, delta, result } = conversation()
    answer.sent()
    delta('OK. ', 'm1')
    answer.onToolUse({ sessionId: SID })
    await quiet()
    for (const n of [1, 2, 3]) delta(Z(n), 'm2')
    result([1, 2, 3].map(Z).join(''))
    await quiet()
    expect(handed[0]).toMatchObject({ text: 'OK.', language: 'en-US' })
    expect(handed[0]!.turn).toBeUndefined()
    const turns = [...new Set(handed.slice(1).map((r) => r.turn))]
    expect(turns).toHaveLength(1)
    expectOneVoice(turns[0]!, handed.length - 1, [voice])
    // Replay is the answer's turn too.
    expect(answer.last()).toMatchObject({ language: 'zh-CN', turn: turns[0] })
  })

  it('pieces, the rest line, a run of kept pieces, Replay and a result read whole all carry their turn', async () => {
    const { answer, handed, delta, result } = conversation(false)
    // A streamed turn that was cut at a rule: two pieces and the rest line.
    answer.sent()
    delta('First part is here. ', 'm1')
    delta('Second part.\n---\nDetail.', 'm1')
    result('First part is here. Second part.\n---\nDetail.')
    await settle()
    expect(handed.map((r) => r.text)).toEqual(['First part is here.', 'Second part.', 'REST'])
    const turn = handed[0]!.turn
    expect(typeof turn).toBe('number')
    expect(handed.map((r) => r.turn)).toEqual([turn, turn, turn])
    // Pieces kept while the person had the floor, said as one run; and Replay.
    expect(answer.wordsFor('First part is here. Second part.')).toMatchObject({ chunks: ['First part is here.', 'Second part.'], turn })
    expect(answer.last()).toMatchObject({ chunks: ['First part is here.', 'Second part.', 'REST'], turn })
    // Nothing of the next answer streamed: read whole, a turn of its own.
    answer.sent()
    result('All tests passed.')
    await settle()
    const whole = handed.at(-1)!
    expect(whole.text).toBe('All tests passed.')
    expect(typeof whole.turn).toBe('number')
    expect(whole.turn).not.toBe(turn)
    expect(answer.last()!.turn).toBe(whole.turn)
    // A result with no send and no stream at all (the session's own turn, its events missed) is a turn too.
    result('Another answer.')
    await settle()
    const unseen = handed.at(-1)!
    expect(unseen.text).toBe('Another answer.')
    expect(typeof unseen.turn).toBe('number')
    expect([turn, whole.turn]).not.toContain(unseen.turn)
  })
})
