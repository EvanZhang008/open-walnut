/**
 * The words voice mode reads aloud go to ElevenLabs only for a user who chose it by name
 * (`tts.engine` or, for Chinese, `tts.zh_engine`), whatever path a piece takes to get there.
 *
 * 2026-12-26: a saved key alone made ElevenLabs the engine of every piece the local voice did not
 * read, so answers were sent out while it loaded, was slow or failed. The user had saved the key for
 * comparing dictation, and had never been asked.
 *
 * Every request is caught by a stand-in fetch and the global one is refused: nothing leaves here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enginesFor, serverEngine, speakWithFallback, ttsStatus, type VoicePin } from '../../../src/core/tts/index.js'
import { cloudVoiceChosen, createElevenLabsEngine } from '../../../src/core/tts/engine-elevenlabs.js'
import { _resetLocalVoiceForTest, type LocalVoiceFacts } from '../../../src/core/tts/local-voice.js'
import { QWEN_TTS_DEFAULT_MODEL } from '../../../src/core/tts/engine-qwen.js'
import type { Config } from '../../../src/core/types.js'

const KEY = 'sk_made_up'
const conf = (tts: Record<string, unknown>, local = true) => ({ tts: { elevenlabs_api_key: KEY, ...tts }, experimental: { local_chinese_voice: local } }) as unknown as Config
const facts = (state: 'ready' | 'idle' | 'failed' | 'installing', appleSilicon = true) => ({ appleSilicon, voiceOff: null, setup: { state, model: QWEN_TTS_DEFAULT_MODEL } }) as unknown as LocalVoiceFacts

let sent: string[]
const caught = (async (url: string, init: RequestInit) => {
  sent.push(`${url} ${String(init.body)}`)
  return new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'audio/mpeg' } })
}) as unknown as typeof fetch

beforeEach(() => {
  sent = []
  _resetLocalVoiceForTest()
  // The local voice's daemon is not there, and nothing else may be asked either.
  vi.stubGlobal('fetch', (async (url: unknown) => { if (String(url).includes('elevenlabs')) sent.push(String(url)); throw new Error('no network here') }) as unknown as typeof fetch)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); _resetLocalVoiceForTest() })

const NOT_CHOSEN: [string, Record<string, unknown>][] = [
  ['nothing named', {}],
  ['the device named', { engine: 'device' }],
  ['the local voice named for Chinese', { zh_engine: 'qwen' }],
  ['the device named for Chinese', { zh_engine: 'device' }],
  ['a voice and a model of ElevenLabs saved', { elevenlabs_voice_id: 'v1', elevenlabs_voice_id_zh: 'v2', elevenlabs_model: 'm' }],
  ['an engine this version does not know', { engine: 'ElevenLabs' }],
]
const PINS: (VoicePin | undefined)[] = [undefined, { engine: 'elevenlabs' }, { engine: 'elevenlabs', voice: 'v1' }, { engine: 'qwen' }]

describe('a saved key is no choice', () => {
  it.each(NOT_CHOSEN)('%s: no engine that could send, in any language, state or pin', (_name, tts) => {
    for (const local of [true, false]) {
      for (const state of ['ready', 'idle', 'failed', 'installing'] as const) {
        for (const apple of [true, false]) {
          const config = conf(tts, local)
          expect(ttsStatus(config, facts(state, apple)).engine).toBe('device')
          expect(serverEngine(config, { fetchImpl: caught })).toBeNull()
          for (const language of ['zh-CN', 'en-US', 'ja-JP', undefined]) {
            for (const pin of PINS) {
              // Not `installing` on a Mac with nothing set up: that would start a setup.
              if (state !== 'ready' && apple && local) continue
              const { engine, fallback } = enginesFor(config, language, { fetchImpl: caught, facts: facts(state, apple) }, pin)
              expect([engine?.id, fallback?.id]).not.toContain('elevenlabs')
            }
          }
        }
      }
    }
    expect(sent).toEqual([])
  })

  it('nor one saved in the environment', () => {
    vi.stubEnv('ELEVENLABS_API_KEY', KEY)
    const config = { experimental: { local_chinese_voice: true } } as unknown as Config
    expect(ttsStatus(config, facts('ready')).engine).toBe('device')
    expect(enginesFor(config, 'ja-JP', { fetchImpl: caught, facts: facts('ready') }).engine).toBeNull()
  })

  it('the engine itself refuses, right before its one request, however it was reached', async () => {
    for (const [, tts] of NOT_CHOSEN) {
      const engine = createElevenLabsEngine({ config: conf(tts), apiKey: KEY, fetchImpl: caught })
      for (const language of ['zh-CN', 'en-US', undefined]) {
        await expect(speakWithFallback({ engine: null, fallback: engine }, { text: 'x', language })).rejects.toMatchObject({ code: 'tts_unavailable' })
        await expect(speakWithFallback({ engine, fallback: null }, { text: 'Private words.', language })).rejects.toMatchObject({ status: 503, code: 'tts_unavailable' })
      }
    }
    expect(sent).toEqual([])
  })
})

describe('chosen by name', () => {
  it('for everything: it reads every language, with the words around the piece', async () => {
    const config = conf({ engine: 'elevenlabs' }, false)
    expect(ttsStatus(config, facts('idle')).engine).toBe('elevenlabs')
    await speakWithFallback(enginesFor(config, 'en-US', { fetchImpl: caught, facts: facts('idle') }), { text: 'Hello there.', language: 'en-US', previousText: 'Before.' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('Before.')
  })

  it('for Chinese only: no other language, and no words around the piece', async () => {
    const config = conf({ zh_engine: 'elevenlabs' })
    expect(cloudVoiceChosen(config, 'zh-CN')).toBe(true)
    for (const other of ['en-US', 'ja-JP', '', null]) expect(cloudVoiceChosen(config, other)).toBe(false)
    expect(enginesFor(config, 'en-US', { fetchImpl: caught, facts: facts('ready') }).engine).toBeNull()
    await speakWithFallback(enginesFor(config, 'zh-CN', { fetchImpl: caught, facts: facts('ready') }), { text: '\u4f60\u597d\u3002', language: 'zh-CN', previousText: 'English before.' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toContain('English before.')
    const engine = createElevenLabsEngine({ config, apiKey: KEY, fetchImpl: caught })
    await expect(engine.synthesize({ text: 'Hello.' })).rejects.toMatchObject({ code: 'tts_unavailable' })
    expect(sent).toHaveLength(1)
  })
})

describe('one door out', () => {
  const root = path.resolve(import.meta.dirname, '../../..')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? (e.name === 'node_modules' ? [] : files(p)) : /\.(ts|tsx|swift)$/.test(e.name) ? [p] : []
  })
  const holders = (re: RegExp) => ['src', 'web/src', 'ios-native/Walnut', 'desktop'].flatMap((d) => files(path.join(root, d)))
    .filter((f) => re.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f)).sort()

  it('only the engine\'s file asks a speech service, and it asks the choice before its one request', () => {
    // A new cloud voice names its address here, with a choice of its own asked before it sends.
    expect(holders(/\/v1\/text-to-speech\/|\/audio\/speech\b|texttospeech\.googleapis|tts\.speech\.microsoft|polly\.[a-z0-9-]*\.?amazonaws|SynthesizeSpeech/)).toEqual(['src/core/tts/engine-elevenlabs.ts'])
    const text = fs.readFileSync(path.join(root, 'src/core/tts/engine-elevenlabs.ts'), 'utf8')
    expect(text.match(/await doFetch\(|await fetch\(/g)).toHaveLength(1)
    const body = text.slice(text.indexOf('async synthesize('))
    expect(body.indexOf('if (!cloudVoiceChosen(')).toBeGreaterThan(0)
    expect(body.indexOf('if (!cloudVoiceChosen(')).toBeLessThan(body.indexOf('await doFetch('))
  })
})
