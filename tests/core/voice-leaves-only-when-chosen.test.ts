/**
 * What the user says and hears leaves their machines only when they chose the service by name
 * (2026-12-26: a saved ElevenLabs key had it read answers aloud whenever the local voice was not
 * ready, and a saved OpenAI key had it hear every recording the local engine could not). Anything
 * in the voice code that asks something else than this machine is listed here with what lets it:
 * a new one fails until it has a choice of its own, asked right before it sends.
 * Reading aloud has its own cases: tests/core/tts/cloud-voice-consent.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../../src/core/types.js'
import { createOpenAiEngine, openAiChosen } from '../../src/core/stt/engine-openai.js'
import { getOrCreateEngine } from '../../src/core/stt/index.js'
import { sttEngines } from '../../src/web/routes/stt-v1.js'

const KEY = 'made-up-key'
type Stt = NonNullable<Config['stt']>
const LOCAL: (Stt['engine'] | undefined)[] = [undefined, 'qwen', 'mlx', 'whisper-cpp', 'whisper-server', 'sherpa-onnx']
const conf = (stt: Partial<Stt>): Config => ({ stt: { openai_api_key: KEY, ...stt } }) as Config

afterEach(() => { vi.unstubAllGlobals() })

describe('a recording and OpenAI', () => {
  it('a saved key alone never makes it an engine to try, on the main machine or the cloud one', async () => {
    for (const follower of [false, true]) {
      for (const engine of LOCAL) {
        const hosted = sttEngines(conf({ engine }), follower).find((e) => e.id === 'openai')!
        expect(await hosted.unavailable!({ audio: '', format: 'wav' }), `${engine} ${follower}`).toBe('not-chosen')
      }
    }
    // Chosen: the cloud machine asks it here; the main one asks it as its engine, not twice.
    const on = (follower: boolean) => sttEngines(conf({ engine: 'openai' }), follower).find((e) => e.id === 'openai')!.unavailable!({ audio: '', format: 'wav' })
    expect(await on(true)).toBeNull()
    expect(await on(false)).toBe('already-tried')
  })

  it('the engine itself refuses right before its one upload, however it was reached', async () => {
    const sent = vi.fn(async () => new Response(JSON.stringify({ text: 'heard' })))
    vi.stubGlobal('fetch', sent)
    const take = { audio: Buffer.from('ID3 made-up audio').toString('base64'), format: 'mp3' }
    for (const engine of LOCAL) {
      expect(openAiChosen({ engine, openai_api_key: KEY })).toBe(false)
      await expect(createOpenAiEngine({ stt: { engine, openai_api_key: KEY }, apiKey: KEY }).transcribe(take)).rejects.toThrow(/not chosen in Settings/)
    }
    expect(sent).not.toHaveBeenCalled()
    for (const stt of [{ engine: 'openai' }, { engine: 'mlx', secondary_engine: 'openai' }] as Stt[]) {
      expect((await createOpenAiEngine({ stt, apiKey: KEY, baseUrl: 'http://127.0.0.1:9' }).transcribe(take)).text).toBe('heard')
    }
    expect(sent).toHaveBeenCalledTimes(2)
  })
})

const root = path.resolve(import.meta.dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
function filesUnder(at: string): string[] {
  const full = path.join(root, at)
  if (!fs.existsSync(full)) return []
  if (fs.statSync(full).isFile()) return [at]
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || /Tests$/.test(e.name) ? [] : filesUnder(path.join(at, e.name))))
    .filter((f) => /\.(ts|tsx|js|mjs|swift)$/.test(f) && !/\.test\./.test(f))
}
/** The code of a file, without its comments. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

/** Every place the server's voice code lives. */
const VOICE = [
  'src/core/stt', 'src/core/tts', 'src/core/audio-capture.ts', 'src/core/audio-transcriber.ts',
  ...filesUnder('src/core/sessions').filter((f) => /\/voice-[^/]*$/.test(f)),
  ...filesUnder('src/web/routes').filter((f) => /\/(stt|voice|audio)[^/]*$/.test(f)),
].flatMap(filesUnder)

/**
 * A request that is not plainly to this machine (`http://127.0.0.1:...`), a call of an AI model, or
 * a way to make one that hides the request: an SDK's transcription, another HTTP client, curl.
 */
const LEAVES = /\b(?:do)?[fF]etch(?:Impl)?\((?!\s*`http:\/\/127\.0\.0\.1:)|\baudio\.(?:transcriptions|translations|speech)\b|from ['"](?:node:)?(?:https?|http2|undici|axios|got|openai|groq-sdk|ws)['"]|import\(['"](?:node:)?(?:https?|http2|undici|openai|ws)['"]\)|https?\.(?:request|get)\(|new WebSocket\(|['"`]curl\b|\bsendMessage\(|\bcallTextModel\(/g

/** What lets each of them send, how many places in it do, and the words in its code that ask. */
const LET: Record<string, { sends: number; why: string; asks?: RegExp }> = {
  'src/core/stt/engine-openai.ts': { sends: 1, why: 'the engine the user chose for dictation', asks: /if \(!openAiChosen\([\s\S]*await fetch\(/ },
  'src/core/tts/engine-elevenlabs.ts': { sends: 1, why: 'the voice the user chose for answers', asks: /if \(!cloudVoiceChosen\([\s\S]*await doFetch\(/ },
  'src/core/stt/compare/elevenlabs.ts': { sends: 1, why: 'Voice Accuracy: its own upload tick, asked by the registry (tests/core/stt-compare-consent.test.ts)' },
  'src/core/stt/compare/engines.ts': { sends: 2, why: 'Voice Accuracy: the text engines and the judge, the same tick' },
  'src/core/stt/compare/model-call.ts': { sends: 2, why: 'Voice Accuracy: how the two above ask a model' },
  'src/core/stt/setup.ts': { sends: 2, why: 'downloads a model: sends nothing of the user' },
  'src/core/stt/setup-mlx.ts': { sends: 1, why: 'lists the files of a model to download: sends nothing of the user' },
  'src/core/sessions/voice-ack.ts': { sends: 1, why: 'the short spoken acknowledgement: words of a message on its way to the user\'s own AI, asked of that same AI' },
}

describe('one list of what may leave', () => {
  it('every file of the voice code that asks anything but this machine is on it', () => {
    expect(VOICE.length).toBeGreaterThan(50)
    const found = Object.fromEntries(VOICE.map((f) => [f, code(f).match(LEAVES)?.length ?? 0] as const).filter(([, n]) => n).sort())
    expect(found).toEqual(Object.fromEntries(Object.entries(LET).map(([f, { sends }]) => [f, sends] as const).sort()))
  })

  it('and it sees the usual ways to write one', () => {
    for (const sends of ["await fetch(url)", "client.audio.transcriptions.create({ file })", "import { request } from 'node:https'", "import { request } from 'undici'", "spawn('curl', args)", "new WebSocket(url)", "await sendMessage({"]) {
      expect(sends.match(LEAVES), sends).toHaveLength(1)
    }
    expect('await fetch(`http://127.0.0.1:${port}/inference`, {'.match(LEAVES)).toBeNull()
  })

  it('and asks the user\'s choice first, where it has one of its own', () => {
    for (const [file, { asks }] of Object.entries(LET)) if (asks) expect(code(file), file).toMatch(asks)
  })

  it('no other file of any app names a speech service or a browser\'s networked recognition', () => {
    const SERVICE = /\baudio\.(?:transcriptions|translations|speech)\b|audio\/(?:transcriptions|translations|speech)\b|\/v1\/(?:speech-to-text|text-to-speech)\b|speech\.googleapis|texttospeech\.googleapis|stt\.speech\.microsoft|tts\.speech\.microsoft|api\.deepgram|api\.assemblyai|api\.gladia|api\.rev\.ai|api\.speechmatics|api\.fish\.audio|api\.cartesia|transcribestreaming|StartStreamTranscription|SynthesizeSpeech|(?:webkit)?SpeechRecognition\b|SFSpeechRecognizer/
    const all = ['src', 'web/src', 'ios-native', 'desktop', 'desktop-windows/src', 'packages', 'plugin-store'].flatMap(filesUnder)
    expect(all.filter((f) => SERVICE.test(code(f))).sort()).toEqual([
      'src/core/stt/compare/elevenlabs.ts', 'src/core/stt/engine-openai.ts', 'src/core/tts/engine-elevenlabs.ts',
    ])
  })
})

it('the phone reads aloud only with a voice of iOS itself, never one another app installed', () => {
  const app = filesUnder('ios-native').filter((f) => !/Tests\//.test(f))
  const picks = app.filter((f) => /\bAVSpeechSynthesisVoice\b/.test(code(f)))
  expect(picks).toEqual(['ios-native/Walnut/Core/SpeechOutput.swift'])
  expect(code(picks[0]!)).toMatch(/speechVoices\(\)\.filter \{\s*isSystemVoice\(\$0\.identifier\)/)
  // An utterance with no voice set is spoken by the one iOS picks, any app's: none is made without one.
  for (const file of app) {
    const text = code(file)
    const made = text.match(/\bAVSpeechUtterance\((?:string|attributedString|ssmlRepresentation):/g)?.length ?? 0
    expect(text.match(/guard let voice = (?:SpeechOutput|Self)\.voice\(for: /g)?.length ?? 0, file).toBe(made)
    expect(text.match(/\bAVSpeechUtterance\([^\n]*\n\s*utterance\.voice = voice\n/g)?.length ?? 0, file).toBe(made)
  }
})

it('the OpenAI engine is always made from the settings themselves, never from a choice made up in the code', () => {
  const makers = ['src', 'packages'].flatMap(filesUnder).flatMap((f) => [...code(f).matchAll(/(?<!function )\bcreateOpenAiEngine\(([^)]{0,30})/g)].map((m) => `${f}: ${m[1]!.replace(/\s/g, '')}`)).sort()
  expect(makers.map((m) => m.replace(/stt,.*/, 'stt'))).toEqual(['src/core/stt/index.ts: {stt', 'src/web/routes/stt-v1.ts: {stt'])
})

describe('a changed setting', () => {
  it('a changed service address is where the very next recording goes', () => {
    const at = (openai_base_url: string) => getOrCreateEngine({ stt: { engine: 'openai', openai_api_key: 'made-up', openai_base_url } } as never)
    const first = at('http://127.0.0.1:1/v1')
    expect(at('http://127.0.0.1:1/v1')).toBe(first)
    expect(at('http://127.0.0.1:2/v1')).not.toBe(first)
  })

  it('every setting an engine is made from makes a new one, but the prompts', () => {
    const src = fs.readFileSync('src/core/stt/index.ts', 'utf8')
    const made = src.slice(src.indexOf('export function createEngineByName'), src.indexOf('// \u2500\u2500 Engine singleton cache'))
    const key = src.slice(src.indexOf('function engineKey'), src.indexOf('export function getOrCreateEngine'))
    const reads = [...new Set([...made.matchAll(/(?<!\.)\bstt\.(\w+)/g)].map((m) => m[1]!))].filter((f) => !f.endsWith('_prompt'))
    expect(reads.length).toBeGreaterThan(10)
    expect(reads.filter((f) => !new RegExp(`\\bs\\.${f}\\b`).test(key))).toEqual([])
  })
})
