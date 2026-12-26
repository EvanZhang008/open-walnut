/**
 * The local voice (src/core/tts/local-voice.ts): a zh* or en* piece goes to
 * Qwen3-TTS only with the experiment on, on an Apple Silicon Mac, once the model
 * is set up; every other piece, and every piece with the experiment off, is read
 * exactly as before. The first piece of an answer the local voice cannot read goes to
 * the usual engine; an answer it began has nothing behind it.
 * A client may pin a piece to the engine and voice that read an earlier piece of
 * the same reply (one reply, one voice): the matrix of what a pin does is here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../../../src/core/types.js'
import { clearTtsCache, enginesFor, pinEngines, speakWithFallback, ttsStatus, voiceUsed, type VoicePin } from '../../../src/core/tts/index.js'
import { _resetLocalVoiceForTest, qwenEngineFor, qwenModel, qwenPort, qwenVoice, zhEngineChoice, type LocalVoiceFacts } from '../../../src/core/tts/local-voice.js'
import { QWEN_TTS_DEFAULT_MODEL, QWEN_TTS_DEFAULT_PORT, QWEN_TTS_DEFAULT_VOICE, QWEN_TTS_SPEAKERS_MODEL, type QwenTtsEngine } from '../../../src/core/tts/engine-qwen.js'
import { ELEVENLABS_DEFAULT_VOICE } from '../../../src/core/tts/engine-elevenlabs.js'
import { TtsError, type TtsEngine, type TtsRequest } from '../../../src/core/tts/types.js'

const cfg = (tts: Config['tts'] = {}, experimental: Record<string, boolean> = {}): Config => ({ tts, experimental } as Config)
const ON = { local_chinese_voice: true }
/** The user chose ElevenLabs: a key alone sends nothing (cloud-voice-consent.test.ts). */
const KEY = { engine: 'elevenlabs', elevenlabs_api_key: 'k' } as const

const readyFacts = (over: Partial<LocalVoiceFacts> = {}): LocalVoiceFacts => ({
  appleSilicon: true,
  setup: { state: 'ready', model: QWEN_TTS_DEFAULT_MODEL },
  voiceOff: null,
  ...over,
})

afterEach(() => {
  clearTtsCache()
  _resetLocalVoiceForTest()
})

describe('which engine reads a Chinese piece', () => {
  it('the experiment off: nothing changes, whatever tts.zh_engine says', () => {
    for (const zh of [undefined, 'qwen', 'device', 'elevenlabs'] as const) {
      expect(zhEngineChoice(cfg({ ...KEY, zh_engine: zh }), true)).toBeNull()
      const pick = enginesFor(cfg({ ...KEY, zh_engine: zh }), 'zh-CN', { facts: readyFacts() })
      expect(pick.engine?.id).toBe('elevenlabs')
      expect(pick.fallback).toBeNull()
    }
    const status = ttsStatus(cfg(KEY), readyFacts())
    expect(status.byLanguage).toBeUndefined()
    expect(status.engines.find((e) => e.id === 'qwen')).toMatchObject({ available: false, state: 'off' })
  })

  it('the experiment off: ElevenLabs named for Chinese alone reads Chinese and nothing else', () => {
    const chosen = cfg({ elevenlabs_api_key: 'k', zh_engine: 'elevenlabs' })
    expect(ttsStatus(chosen, readyFacts())).toMatchObject({ engine: 'device', byLanguage: { zh: 'elevenlabs' } })
    expect(enginesFor(chosen, 'zh-CN', { facts: readyFacts() }).engine?.id).toBe('elevenlabs')
    expect(enginesFor(chosen, 'en-US', { facts: readyFacts() }).engine).toBeNull()
    // The device was named for everything: that stands.
    expect(ttsStatus(cfg({ elevenlabs_api_key: 'k', engine: 'device', zh_engine: 'elevenlabs' }), readyFacts())).not.toHaveProperty('byLanguage')
  })

  it('on: an Apple Silicon Mac picks qwen for an unset zh_engine; elsewhere it is today\'s engine', () => {
    expect(zhEngineChoice(cfg({}, ON), true)).toBe('qwen')
    expect(zhEngineChoice(cfg({ zh_engine: 'qwen' }, ON), false)).toBeNull()
    expect(zhEngineChoice(cfg({ zh_engine: 'device' }, ON), true)).toBe('device')
    expect(zhEngineChoice(cfg({ zh_engine: 'elevenlabs' }, ON), false)).toBe('elevenlabs')
    const linux = ttsStatus(cfg(KEY, ON), readyFacts({ appleSilicon: false }))
    expect(linux.engines.find((e) => e.id === 'qwen')).toMatchObject({ available: false, state: 'unsupported', reason: expect.stringMatching(/Apple Silicon/) })
    expect(linux.byLanguage).toBeUndefined()
    expect(enginesFor(cfg(KEY, ON), 'zh-CN', { facts: readyFacts({ appleSilicon: false }) }).engine?.id).toBe('elevenlabs')
  })

  it('on and set up: Chinese and English pieces go to qwen with the usual engine behind the first; other languages stay', () => {
    const facts = readyFacts()
    const zh = enginesFor(cfg(KEY, ON), 'zh-CN', { facts })
    expect(zh.engine?.id).toBe('qwen')
    expect(zh.engine).toMatchObject({ model: QWEN_TTS_DEFAULT_MODEL, voice: QWEN_TTS_DEFAULT_VOICE })
    expect(zh.fallback?.id).toBe('elevenlabs')
    expect(enginesFor(cfg(KEY, ON), 'zh', { facts }).engine?.id).toBe('qwen')
    expect(enginesFor(cfg(KEY, ON), 'en-US', { facts })).toMatchObject({ engine: { id: 'qwen' }, fallback: { id: 'elevenlabs' } })
    for (const lang of [undefined, 'ja-JP']) {
      const other = enginesFor(cfg(KEY, ON), lang, { facts })
      expect(other.engine?.id).toBe('elevenlabs')
      expect(other.fallback).toBeNull()
    }
    // No ElevenLabs key: qwen still reads Chinese, and nothing stands behind it (the device does).
    expect(enginesFor(cfg({}, ON), 'zh-CN', { facts })).toMatchObject({ engine: { id: 'qwen' }, fallback: null })
  })

  it('byLanguage names the local voice as soon as it is set up; beside a chosen ElevenLabs only once its model answers', () => {
    const facts = readyFacts()
    // Loading: the status says so. The chosen ElevenLabs reads meanwhile.
    const loading = ttsStatus(cfg(KEY, ON), facts)
    expect(loading.engine).toBe('elevenlabs')
    expect(loading.byLanguage).toBeUndefined()
    expect(loading.engines.find((e) => e.id === 'qwen')).toMatchObject({ id: 'qwen', available: true, state: 'loading', languages: ['zh', 'en'], model: QWEN_TTS_DEFAULT_MODEL, voice: 'Uncle_Fu' })
    // Nobody chose a cloud voice: the first words wait for the local one, a saved key or not.
    for (const tts of [{}, { elevenlabs_api_key: 'k' }]) {
      expect(ttsStatus(cfg(tts, ON), facts)).toMatchObject({ engine: 'device', byLanguage: { zh: 'qwen', en: 'qwen' } })
    }
    // It could not start: the device's own voice, not a wait for something that will not come.
    _resetLocalVoiceForTest()
    qwenEngineFor(cfg({}, ON), (() => ({ id: 'qwen', model: QWEN_TTS_DEFAULT_MODEL, voice: 'Uncle_Fu', ready: false, startError: 'no python' })) as never)
    expect(ttsStatus(cfg({}, ON), facts).byLanguage).toBeUndefined()
    // Ready: named for both.
    _resetLocalVoiceForTest()
    qwenEngineFor(cfg({}, ON), (() => ({ id: 'qwen', model: QWEN_TTS_DEFAULT_MODEL, voice: 'Uncle_Fu', ready: true, startError: null })) as never)
    expect(ttsStatus(cfg(KEY, ON), facts)).toMatchObject({ engine: 'elevenlabs', byLanguage: { zh: 'qwen', en: 'qwen' } })
    expect(ttsStatus(cfg({}, ON), facts)).toMatchObject({ engine: 'device', byLanguage: { zh: 'qwen', en: 'qwen' } })
    expect(ttsStatus(cfg(KEY, ON), facts).engines.find((e) => e.id === 'qwen')).toMatchObject({ state: 'ready' })
  })

  it('on but not ready (setting up, failed, another model, voice off here): today\'s engine reads it', () => {
    const cases: Array<[Partial<LocalVoiceFacts>, string]> = [
      [{ setup: { state: 'installing', model: QWEN_TTS_DEFAULT_MODEL, percent: 40 } }, 'setting-up'],
      [{ setup: { state: 'failed', model: QWEN_TTS_DEFAULT_MODEL, error: 'no network' } }, 'failed'],
      [{ setup: { state: 'ready', model: 'mlx-community/other' } }, 'setting-up'],
      [{ voiceOff: 'Voice is off on this isolated server' }, 'unsupported'],
    ]
    for (const [over, state] of cases) {
      const facts = readyFacts(over)
      expect(enginesFor(cfg(KEY, ON), 'zh-CN', { facts })).toMatchObject({ engine: { id: 'elevenlabs' }, fallback: null })
      const status = ttsStatus(cfg(KEY, ON), facts)
      expect(status.engines.find((e) => e.id === 'qwen')).toMatchObject({ available: false, state })
      expect(status.byLanguage).toBeUndefined()
    }
    expect(ttsStatus(cfg(KEY, ON), readyFacts(cases[0][0])).engines.find((e) => e.id === 'qwen')).toMatchObject({ percent: 40, reason: 'Setting up the local voice (40%)' })
  })

  it('an answer the local voice began has nothing behind it, in either language', () => {
    const facts = readyFacts()
    for (const lang of ['zh-CN', 'en-US']) {
      expect(enginesFor(cfg(KEY, ON), lang, { facts }, { engine: 'qwen' })).toMatchObject({ engine: { id: 'qwen' }, fallback: null })
    }
  })

  it('another speaker picked by name keeps the model that has it, and reads Chinese only', () => {
    const picked = cfg({ ...KEY, qwen_voice: 'Dylan' }, ON)
    expect(qwenModel(picked)).toBe(QWEN_TTS_SPEAKERS_MODEL)
    const facts = readyFacts({ setup: { state: 'ready', model: QWEN_TTS_SPEAKERS_MODEL } })
    expect(enginesFor(picked, 'zh-CN', { facts }).engine).toMatchObject({ id: 'qwen', voice: 'Dylan' })
    expect(enginesFor(picked, 'en-US', { facts })).toMatchObject({ engine: { id: 'elevenlabs' }, fallback: null })
    // The default speaker named outright is the default voice; a Base model has no other.
    expect(qwenModel(cfg({ qwen_voice: 'Uncle_Fu' }, ON))).toBe(QWEN_TTS_DEFAULT_MODEL)
    expect(qwenVoice(cfg({ qwen_voice: 'Dylan', qwen_model: QWEN_TTS_DEFAULT_MODEL }, ON))).toBe('Uncle_Fu')
  })

  it('zh_engine device or elevenlabs: Chinese is read by that one', () => {
    expect(enginesFor(cfg({ ...KEY, zh_engine: 'device' }, ON), 'zh-CN', { facts: readyFacts() })).toEqual({ engine: null, fallback: null })
    expect(ttsStatus(cfg({ ...KEY, zh_engine: 'device' }, ON), readyFacts()).byLanguage).toEqual({ zh: 'device' })
    expect(enginesFor(cfg({ ...KEY, engine: 'device', zh_engine: 'elevenlabs' }, ON), 'zh-CN', { facts: readyFacts() }).engine?.id).toBe('elevenlabs')
    expect(ttsStatus(cfg({ ...KEY, zh_engine: 'elevenlabs' }, ON), readyFacts()).engines.find((e) => e.id === 'qwen')).toMatchObject({ state: 'not-chosen' })
  })
})

/** A stand-in engine maker that records what it was made with. */
type Made = { model?: string; voice?: string; port?: number; shutdown: ReturnType<typeof vi.fn>; setVoice: (v: string) => void }
const maker = (made: Made[]) => ((c: { model?: string; voice?: string; port?: number }) => {
  const e: Made & { id: 'qwen' } = { id: 'qwen', model: c.model, voice: c.voice, port: c.port, shutdown: vi.fn(), setVoice(v) { e.voice = v } }
  made.push(e)
  return e as unknown as QwenTtsEngine
}) as never

describe('the local voice engine is kept across requests', () => {
  it('the same config: the same engine; another voice: the same engine and daemon, even one still loading; another model: the old daemon retires', () => {
    const made: Made[] = []
    const make = maker(made)
    const speakers = { qwen_model: QWEN_TTS_SPEAKERS_MODEL }
    const a = qwenEngineFor(cfg({ ...speakers, qwen_voice: 'Eric' }, ON), make)
    expect(qwenEngineFor(cfg({ ...speakers, qwen_voice: 'Eric' }, ON), make)).toBe(a)
    const b = qwenEngineFor(cfg({ ...speakers, qwen_voice: 'Dylan' }, ON), make)
    expect(b).toBe(a)
    expect(b.voice).toBe('Dylan')
    expect(made).toHaveLength(1)
    expect(made[0].shutdown).not.toHaveBeenCalled()
    qwenEngineFor(cfg({ qwen_voice: 'Dylan', qwen_model: 'mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit' }, ON), make)
    expect(made[0].shutdown).toHaveBeenCalledTimes(1)
    expect(made).toHaveLength(2)
    expect(made.map((e) => e.voice)).toEqual(['Dylan', 'Dylan'])
  })

  it('turning the experiment off (or picking another engine) retires the running daemon on the next read', () => {
    const made: Made[] = []
    qwenEngineFor(cfg({}, ON), maker(made))
    enginesFor(cfg(KEY, ON), 'zh-CN', { facts: readyFacts() })
    expect(made[0].shutdown).not.toHaveBeenCalled()
    enginesFor(cfg(KEY, {}), 'en-US', { facts: readyFacts() })
    expect(made[0].shutdown).toHaveBeenCalledTimes(1)
    // Retired once: the next read starts nothing and retires nothing again.
    enginesFor(cfg(KEY, {}), 'zh-CN', { facts: readyFacts() })
    expect(made[0].shutdown).toHaveBeenCalledTimes(1)
    qwenEngineFor(cfg({}, ON), maker(made))
    enginesFor(cfg({ ...KEY, zh_engine: 'device' }, ON), 'zh-CN', { facts: readyFacts() })
    expect(made[1].shutdown).toHaveBeenCalledTimes(1)
  })
})

describe('the local voice config is checked before it reaches a child process', () => {
  it('a model that is not an mlx-community repo falls back to the default', () => {
    for (const bad of ['evil/model', 'mlx-community/../../etc', 'mlx-community/a b', '--help', 'mlx-community/x;rm']) {
      expect(qwenModel(cfg({ qwen_model: bad }, ON))).toBe(QWEN_TTS_DEFAULT_MODEL)
    }
    expect(qwenModel(cfg({ qwen_model: 'mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit' }, ON))).toBe('mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit')
    expect(qwenModel(cfg({}, ON))).toBe(QWEN_TTS_DEFAULT_MODEL)
  })

  it('a port outside 1024-65535, or one a speech daemon uses, falls back to the default', () => {
    for (const bad of [7893, 7894, 80, 0, 70_000, 7990.5, -1]) {
      expect(qwenPort(cfg({ qwen_port: bad }, ON))).toBe(QWEN_TTS_DEFAULT_PORT)
    }
    expect(qwenPort({ tts: { qwen_port: 7990 }, stt: { mlx_port: 7990 } } as Config)).toBe(QWEN_TTS_DEFAULT_PORT)
    expect(qwenPort({ tts: { qwen_port: 7991 }, stt: { cleanup_port: 7991 } } as Config)).toBe(QWEN_TTS_DEFAULT_PORT)
    expect(qwenPort(cfg({ qwen_port: '7990' as unknown as number }, ON))).toBe(QWEN_TTS_DEFAULT_PORT)
    expect(qwenPort(cfg({ qwen_port: 7990 }, ON))).toBe(7990)
    expect(qwenPort(cfg({}, ON))).toBe(QWEN_TTS_DEFAULT_PORT)
    // The engine is made with the checked values.
    const made: Made[] = []
    qwenEngineFor(cfg({ qwen_port: 7893, qwen_model: 'evil/model' }, ON), maker(made))
    expect(made[0]).toMatchObject({ port: QWEN_TTS_DEFAULT_PORT, model: QWEN_TTS_DEFAULT_MODEL })
  })
})

function fakeEngine(id: 'qwen' | 'elevenlabs', answer: (req: TtsRequest) => Promise<Uint8Array>, extra: Partial<TtsEngine> = {}): TtsEngine & { calls: string[]; reqs: TtsRequest[] } {
  const calls: string[] = []
  const reqs: TtsRequest[] = []
  return {
    id, model: `${id}-model`, voice: `${id}-voice`, calls, reqs, ...extra,
    async synthesize(req) {
      calls.push(req.text)
      reqs.push(req)
      const bytes = await answer(req)
      return { mime: id === 'qwen' ? 'audio/wav' : 'audio/mpeg', body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } }) }
    },
  }
}

async function bytesOf(body: ReadableStream<Uint8Array>): Promise<number[]> {
  return [...new Uint8Array(await new Response(body).arrayBuffer())]
}

describe('a piece the local voice cannot read goes to the usual engine', () => {
  it('unreachable, too slow or refused: the fallback reads it, and the answer says which engine did', async () => {
    for (const err of [new TtsError('still loading', 503, 'tts_unavailable'), new TtsError('took too long', 503, 'tts_unavailable'), new TtsError('answered 500', 502, 'tts_failed')]) {
      clearTtsCache()
      const qwen = fakeEngine('qwen', async () => { throw err })
      const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([9, 9]))
      const out = await speakWithFallback({ engine: qwen, fallback: eleven }, { text: '\u4f60\u597d\u3002', language: 'zh-CN' })
      expect(out.engine.id).toBe('elevenlabs')
      expect(out.mime).toBe('audio/mpeg')
      expect(await bytesOf(out.body)).toEqual([9, 9])
      expect(qwen.calls).toHaveLength(1)
    }
  })

  it('a cancelled request is not read again, and with no fallback the error stands', async () => {
    const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([1]))
    const cancelled = fakeEngine('qwen', async () => { throw new TtsError('cancelled', 499, 'tts_failed') })
    await expect(speakWithFallback({ engine: cancelled, fallback: eleven }, { text: 'a', language: 'zh' })).rejects.toMatchObject({ status: 499 })
    const aborted = new AbortController()
    aborted.abort()
    const down = fakeEngine('qwen', async () => { throw new TtsError('down', 503, 'tts_unavailable') })
    await expect(speakWithFallback({ engine: down, fallback: eleven }, { text: 'b', language: 'zh', signal: aborted.signal })).rejects.toMatchObject({ status: 503 })
    expect(eleven.calls).toEqual([])
    await expect(speakWithFallback({ engine: down, fallback: null }, { text: 'c', language: 'zh' })).rejects.toMatchObject({ code: 'tts_unavailable' })
    await expect(speakWithFallback({ engine: null, fallback: null }, { text: 'd' })).rejects.toMatchObject({ status: 503 })
  })

  it('with nothing behind it, the local voice is asked once more, and only it', async () => {
    let n = 0
    const once = fakeEngine('qwen', async () => { if (++n === 1) throw new TtsError('model error', 502, 'tts_failed'); return new Uint8Array([5]) })
    const out = await speakWithFallback({ engine: once, fallback: null }, { text: 'again', language: 'zh-CN' })
    expect(out.engine.id).toBe('qwen')
    expect(await bytesOf(out.body)).toEqual([5])
    expect(once.calls).toHaveLength(2)
    const down = fakeEngine('qwen', async () => { throw new TtsError('down', 503, 'tts_unavailable') })
    await expect(speakWithFallback({ engine: down, fallback: null }, { text: 'gone', language: 'zh-CN' })).rejects.toMatchObject({ code: 'tts_unavailable' })
    expect(down.calls).toHaveLength(2)
    const eleven = fakeEngine('elevenlabs', async () => { throw new TtsError('down', 503, 'tts_unavailable') })
    await expect(speakWithFallback({ engine: eleven, fallback: null }, { text: 'paid', language: 'en-US' })).rejects.toMatchObject({ code: 'tts_unavailable' })
    expect(eleven.calls).toHaveLength(1)
  })

  it('the model\'s load and the piece ahead are not the piece\'s own time: its budget starts once both are done', async () => {
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    // Held twice in a row, each longer than the budget; then its own work, well within it.
    const qwen = fakeEngine('qwen', async (req) => {
      for (let i = 0; i < 2; i++) { const held = wait(250); req.queuedBehind!(held); await held }
      await wait(50)
      if (req.signal!.aborted) throw new TtsError('cancelled', 499, 'tts_failed')
      return new Uint8Array([3])
    }, { fallbackBudgetMs: 150, fitsBudget: () => true })
    const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([1]))
    expect((await speakWithFallback({ engine: qwen, fallback: eleven }, { text: 'held', language: 'zh-CN' })).engine.id).toBe('qwen')
  })

  it('the local voice\'s audio is cached under its own engine and voice, apart from the fallback\'s', async () => {
    let n = 0
    const qwen = fakeEngine('qwen', async () => new Uint8Array([++n]))
    const first = await speakWithFallback({ engine: qwen, fallback: null }, { text: 'x', language: 'zh-CN' })
    expect(first).toMatchObject({ cached: false, mime: 'audio/wav' })
    expect(await bytesOf(first.body)).toEqual([1])
    const again = await speakWithFallback({ engine: qwen, fallback: null }, { text: 'x', language: 'zh-CN' })
    expect(again.cached).toBe(true)
    expect(await bytesOf(again.body)).toEqual([1])
    const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([7]))
    expect((await speakWithFallback({ engine: eleven, fallback: null }, { text: 'x', language: 'zh-CN' })).cached).toBe(false)
  })

  it('the local voice has its own budget, and the fallback keeps a full deadline of its own', async () => {
    // The local voice hangs until its budget runs out.
    const qwen = fakeEngine('qwen', (req) => new Promise((_resolve, reject) => {
      req.signal!.addEventListener('abort', () => reject(new TtsError('The voice request was cancelled', 499, 'tts_failed')))
    }), { fallbackBudgetMs: 150, fitsBudget: () => true })
    // The fallback takes longer than that budget, well within its own deadline.
    const eleven = fakeEngine('elevenlabs', async (req) => {
      await new Promise((r) => setTimeout(r, 300))
      expect(req.signal!.aborted).toBe(false)
      return new Uint8Array([5])
    })
    const t0 = Date.now()
    const out = await speakWithFallback({ engine: qwen, fallback: eleven }, { text: '\u4f60\u597d\u3002', language: 'zh-CN' }, 2_000)
    expect(out.engine.id).toBe('elevenlabs')
    expect(await bytesOf(out.body)).toEqual([5])
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400)
    expect(qwen.reqs[0].deadlineMs).toBe(150)
    expect(eleven.reqs[0].deadlineMs).toBe(2_000)
  })

  it('a piece too long for the local voice\'s budget goes to the fallback without asking it', async () => {
    const qwen = fakeEngine('qwen', async () => new Uint8Array([1]), { fallbackBudgetMs: 8_000, fitsBudget: (t) => t.length <= 60 })
    const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([2]))
    const long = '\u4eca'.repeat(61)
    const out = await speakWithFallback({ engine: qwen, fallback: eleven }, { text: long, language: 'zh-CN' })
    expect(out.engine.id).toBe('elevenlabs')
    expect(qwen.calls).toEqual([])
    expect(eleven.reqs[0].deadlineMs).toBe(20_000)
    // Short enough: the local voice reads it. With nothing behind it, even a long one is its own, with the whole deadline.
    expect((await speakWithFallback({ engine: qwen, fallback: eleven }, { text: '\u4eca'.repeat(60), language: 'zh-CN' })).engine.id).toBe('qwen')
    expect((await speakWithFallback({ engine: qwen, fallback: null }, { text: long, language: 'zh-CN' })).engine.id).toBe('qwen')
    expect(qwen.reqs.at(-1)!.deadlineMs).toBe(20_000)
  })

  it('an engine that does not answer within the deadline is tts_unavailable, not a cancel', async () => {
    const slow = fakeEngine('elevenlabs', (req) => new Promise((_r, reject) => {
      req.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    await expect(speakWithFallback({ engine: slow, fallback: null }, { text: 'x' }, 100)).rejects.toMatchObject({ status: 503, code: 'tts_unavailable' })
  })
})

describe('a pinned piece: the engine a client names reads it (one reply, one voice)', () => {
  const installing: Partial<LocalVoiceFacts> = { setup: { state: 'installing', model: QWEN_TTS_DEFAULT_MODEL, percent: 40 } }
  type Case = [string, Config, string | undefined, VoicePin | undefined, Partial<LocalVoiceFacts>, string | null, string | null]
  const cases: Case[] = [
    // name, config, language, pin, facts, engine, fallback
    ['no pin, Chinese, the local voice set up: it reads first, the usual engine behind it', cfg(KEY, ON), 'zh-CN', undefined, {}, 'qwen', 'elevenlabs'],
    ['elevenlabs, Chinese, the local voice set up: elevenlabs alone, nothing behind it', cfg(KEY, ON), 'zh-CN', { engine: 'elevenlabs' }, {}, 'elevenlabs', null],
    ['qwen, Chinese: the local voice alone, no other voice behind the answer it began', cfg(KEY, ON), 'zh-CN', { engine: 'qwen' }, {}, 'qwen', null],
    ['elevenlabs, English: the engine it has anyway', cfg(KEY, ON), 'en-US', { engine: 'elevenlabs' }, {}, 'elevenlabs', null],
    ['no pin, English: the same voice as Chinese', cfg(KEY, ON), 'en-US', undefined, {}, 'qwen', 'elevenlabs'],
    ['qwen, English: the local voice alone', cfg(KEY, ON), 'en-US', { engine: 'qwen' }, {}, 'qwen', null],
    ['qwen, Japanese: the local voice reads none, and no other voice goes on for it', cfg(KEY, ON), 'ja-JP', { engine: 'qwen' }, {}, null, null],
    ['elevenlabs, but its key is gone: ignored, the local voice reads Chinese', cfg({}, ON), 'zh-CN', { engine: 'elevenlabs' }, {}, 'qwen', null],
    ['elevenlabs, its key gone, Japanese: no engine (the device speaks)', cfg({}, ON), 'ja-JP', { engine: 'elevenlabs' }, {}, null, null],
    ['qwen, but the experiment is off now: no other voice goes on', cfg(KEY, {}), 'zh-CN', { engine: 'qwen' }, {}, null, null],
    ['qwen, but its setup is not checked yet (a restart mid-answer): no other voice goes on', cfg(KEY, ON), 'zh-CN', { engine: 'qwen' }, installing, null, null],
    ['elevenlabs, Chinese, the device chosen for Chinese: the pin brings no server voice back', cfg({ ...KEY, zh_engine: 'device' }, ON), 'zh-CN', { engine: 'elevenlabs' }, {}, null, null],
    ['elevenlabs, the device as usual engine and elevenlabs for Chinese: Chinese only', cfg({ ...KEY, engine: 'device', zh_engine: 'elevenlabs' }, ON), 'zh-CN', { engine: 'elevenlabs' }, {}, 'elevenlabs', null],
    ['elevenlabs, the device as usual engine, English: the device speaks', cfg({ ...KEY, engine: 'device', zh_engine: 'elevenlabs' }, ON), 'en-US', { engine: 'elevenlabs' }, {}, null, null],
    ['a voice with no engine is no pin', cfg(KEY, ON), 'zh-CN', { voice: 'voice-main' }, {}, 'qwen', 'elevenlabs'],
  ]
  it.each(cases)('%s', (_name, config, language, pin, facts, engine, fallback) => {
    const got = enginesFor(config, language, { facts: readyFacts(facts) }, pin)
    expect([got.engine?.id ?? null, got.fallback?.id ?? null]).toEqual([engine, fallback])
  })

  it('pinEngines alone: elevenlabs is taken from either place, and a pin to it that cannot be held changes nothing; qwen is held or nothing reads', () => {
    const qwen = fakeEngine('qwen', async () => new Uint8Array([1]))
    const eleven = fakeEngine('elevenlabs', async () => new Uint8Array([2]))
    const both = { engine: qwen, fallback: eleven }
    expect(pinEngines(both, { engine: 'elevenlabs' })).toEqual({ engine: eleven, fallback: null })
    expect(pinEngines({ engine: eleven, fallback: null }, { engine: 'elevenlabs' })).toEqual({ engine: eleven, fallback: null })
    expect(pinEngines(both, { engine: 'qwen' })).toEqual({ engine: qwen, fallback: null })
    const other = { engine: eleven, fallback: null }
    expect(pinEngines(other, { engine: 'qwen' })).toEqual({ engine: null, fallback: null })
    expect(pinEngines(both)).toBe(both)
    const local = { engine: qwen, fallback: null }
    expect(pinEngines(local, { engine: 'elevenlabs' })).toBe(local)
    const none = { engine: null, fallback: null }
    expect(pinEngines(none, { engine: 'elevenlabs' })).toBe(none)
  })

  /** The voice ElevenLabs was asked for, from the request's address. */
  function elevenFetch(asked: string[]): typeof fetch {
    return (async (url: string | URL) => {
      asked.push(String(url).split('/text-to-speech/')[1]!.split('/')[0]!)
      return new Response(new Uint8Array([asked.length]), { headers: { 'content-type': 'audio/mpeg' } })
    }) as typeof fetch
  }
  const VOICES = { ...KEY, elevenlabs_voice_id: 'voice-main', elevenlabs_voice_id_zh: 'voice-zh' }

  it('a pinned voice reads every language, only while the settings still name it', async () => {
    const asked: string[] = []
    const read = async (language: string, pin: VoicePin | undefined, tts: Config['tts'] = VOICES) => {
      const engines = enginesFor(cfg(tts, {}), language, { facts: readyFacts(), fetchImpl: elevenFetch(asked) }, pin)
      const out = await speakWithFallback(engines, { text: `words ${asked.length}`, language })
      await bytesOf(out.body)
      // What the route's header names is what the engine was asked for.
      expect(voiceUsed(out.engine, language)).toBe(asked.at(-1))
      return asked.at(-1)
    }
    // No pin: each language its own voice, as before.
    expect(await read('zh-CN', undefined)).toBe('voice-zh')
    expect(await read('en-US', undefined)).toBe('voice-main')
    // "OK." was read by the main voice: the Chinese that follows is too. And the other way round.
    expect(await read('zh-CN', { engine: 'elevenlabs', voice: 'voice-main' })).toBe('voice-main')
    expect(await read('en-US', { engine: 'elevenlabs', voice: 'voice-zh' })).toBe('voice-zh')
    // A voice the settings no longer name is never asked for: the engine picks.
    expect(await read('zh-CN', { engine: 'elevenlabs', voice: 'voice-gone' })).toBe('voice-zh')
    expect(await read('en-US', { engine: 'elevenlabs', voice: 'voice-gone' })).toBe('voice-main')
    // Pinned to the local voice, which is off here: no other voice goes on for it.
    await expect(read('zh-CN', { engine: 'qwen', voice: 'voice-main' })).rejects.toMatchObject({ code: 'tts_unavailable' })
    // A voice with no engine pinned does not count.
    expect(await read('zh-CN', { voice: 'voice-main' })).toBe('voice-zh')
    // No voice set: the default voice is the one the settings name.
    expect(await read('zh-CN', { engine: 'elevenlabs', voice: ELEVENLABS_DEFAULT_VOICE }, { ...KEY, elevenlabs_voice_id_zh: 'voice-zh' })).toBe(ELEVENLABS_DEFAULT_VOICE)
  })

  it('the cache keys on the voice that read the piece: a pinned voice never answers with another voice\'s audio', async () => {
    const asked: string[] = []
    const speakOnce = async (pin?: VoicePin) => {
      const engines = enginesFor(cfg(VOICES, {}), 'zh-CN', { facts: readyFacts(), fetchImpl: elevenFetch(asked) }, pin)
      const out = await speakWithFallback(engines, { text: 'same words', language: 'zh-CN' })
      return { cached: out.cached, bytes: await bytesOf(out.body) }
    }
    const main: VoicePin = { engine: 'elevenlabs', voice: 'voice-main' }
    expect(await speakOnce(main)).toEqual({ cached: false, bytes: [1] })
    // The same words unpinned are the Chinese voice's: made anew, not the main voice's audio.
    expect(await speakOnce()).toEqual({ cached: false, bytes: [2] })
    // Replay, pinned: each from its own entry.
    expect(await speakOnce(main)).toEqual({ cached: true, bytes: [1] })
    expect(await speakOnce({ engine: 'elevenlabs', voice: 'voice-zh' })).toEqual({ cached: true, bytes: [2] })
    expect(asked).toEqual(['voice-main', 'voice-zh'])
  })

  it('the local voice still loading: unpinned the piece falls to the usual engine; pinned to that engine, the local voice is not asked at all', async () => {
    const asked: string[] = []
    const loading = { id: 'qwen', model: QWEN_TTS_DEFAULT_MODEL, voice: QWEN_TTS_DEFAULT_VOICE, ready: false, startError: null, calls: 0, setVoice() {}, shutdown() {},
      async synthesize() { loading.calls++; throw new TtsError('The local voice is still loading', 503, 'tts_unavailable') } }
    qwenEngineFor(cfg(KEY, ON), (() => loading) as never)
    const deps = { facts: readyFacts(), fetchImpl: elevenFetch(asked) }
    const first = await speakWithFallback(enginesFor(cfg(KEY, ON), 'zh-CN', deps), { text: 'one', language: 'zh-CN' })
    expect(first.engine.id).toBe('elevenlabs')
    expect(loading.calls).toBe(1)
    const pin: VoicePin = { engine: first.engine.id, voice: voiceUsed(first.engine, 'zh-CN') }
    for (const text of ['two', 'three']) {
      const next = await speakWithFallback(enginesFor(cfg(KEY, ON), 'zh-CN', deps, pin), { text, language: 'zh-CN' })
      expect([next.engine.id, voiceUsed(next.engine, 'zh-CN')]).toEqual([pin.engine, pin.voice])
    }
    expect(loading.calls).toBe(1)
  })
})
