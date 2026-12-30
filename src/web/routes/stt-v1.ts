/**
 * /api/v1 speech-to-text — one endpoint the phone can call from anywhere.
 *
 *   POST /stt/transcribe  { audio: base64, format, language? }
 *     → 200 { text, durationMs, via: 'primary' | 'bridge' | 'local' | 'openai' }
 *   POST /stt/draft       the take so far, while it is recorded
 *   POST /stt/warmup      a take began: load the engine now
 *   GET  /stt/vocab             → { words }            (Wave 3, A)
 *   POST /stt/vocab { word }    → { added, word, reason? }
 *
 * The engines are tried in order (sttEngines, src/core/feature-route.ts).
 *
 * Primary box (!CLOUD_MODE): run the configured local engine directly
 * (whisper-server / whisper-cpp / sherpa / openai, in src/core/stt), and nothing
 * else: a hosted API hears a recording only as the engine the person chose.
 *
 * Error codes: `bad_request` (400), `too_large` (413), `bad_audio` (422 — this
 * recording is undecodable, so retrying the same bytes cannot help), and
 * `stt_unavailable` (503 — the service cannot answer right now, try later).
 * `bad_audio` is additive: an older server answers 503 for the same case and the
 * client's attempt ceiling still retires it, just more slowly.
 *
 * Cloud box: relay the audio over the daemon bridge to the primary box
 * ('__local__' dials out from the Mac) and let its engine transcribe; when the
 * Mac is unreachable (bridge down, relay error, or audio too big for a bridge
 * frame) use the companion's own engine (the Qwen3-ASR it installs for itself,
 * src/core/stt/auto-setup.ts), or a hosted API when that is the engine chosen in
 * the companion's own config (a key alone is no choice). None available → 503 with a clear message, so the
 * phone can tell the user why voice input is offline.
 *
 * Frozen-contract note: additive (docs/reference/api-v1.md).
 */

import { endForGoneClient } from '../client-gone.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { log } from '../../logging/index.js'
import type { Config } from '../../core/types.js'
import type { FeatureAttempt, FeatureEngine } from '../../core/feature-route.js'
import { resolveSecret } from '../../model/providers/secret.js'

export const sttV1Router = Router()

const ALLOWED_FORMATS = new Set(['webm', 'wav', 'mp3', 'ogg', 'mp4', 'm4a', 'flac', 'caf'])
// Bridge WS frames are capped at 4MB (security audit) — leave headroom for
// the JSON envelope. Bigger audio skips the relay and goes straight to the
// companion's own engine.
const BRIDGE_MAX_AUDIO_B64 = 3 * 1024 * 1024
const BRIDGE_STT_TIMEOUT_MS = 100_000
/** A live draft is worth waiting for only while the person still talks. */
const BRIDGE_DRAFT_TIMEOUT_MS = 15_000

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

/**
 * The engine's failure, in words a phone can show.
 *
 * The iOS app renders this string verbatim in a TWO-LINE caption above the
 * composer. It used to be the engine's raw stderr, and a real screenshot from
 * the simulator (2026-08-31) showed the composer displaying
 * "Voice unavailable: Command failed: ffmpeg -y -i /var/folders/ph/qftcnrr…" —
 * forty lines of ffmpeg build configuration, truncated mid-path, as the entire
 * explanation for a recording the app was holding on to.
 *
 * Two rules, no status or code change (the frozen v1 shape is untouched, and the
 * raw text still goes to the server log where it is actually useful):
 *  - A DECODE failure gets a real sentence. Its cause is always the same and it
 *    is not the service's fault: an m4a whose recording was killed before
 *    AVAudioRecorder wrote the `moov` atom is a file no engine can ever read, so
 *    "try again later" would be a lie.
 *  - Anything else must PROVE it is a human sentence to be shown at all.
 *
 * That second rule is an allowlist, and it started life as a denylist of the
 * shapes we had seen (`Command failed`, `ffmpeg`, `/var/…`, `http://`). An
 * adversarial pass found seven realistic engine strings that walked straight
 * through it, every one reachable from the engines in `src/core/stt`:
 * `Error: connect ECONNREFUSED 127.0.0.1:8080`, a raw OpenAI 401 JSON body (which
 * can carry a redacted key fragment), `sherpa: /data/models/encoder.onnx missing`
 * (a directory the denylist did not list), a Windows path, `signal killed, core
 * dumped (pid 48213)`, and so on. A denylist of machine shapes can never be
 * complete, because it has to enumerate every future engine's diagnostics. The
 * set of things worth SHOWING is small and stable, so that is what gets
 * enumerated instead: prose. Everything else becomes the generic sentence, which
 * costs the user nothing they could have acted on.
 */
export function sttEngineNotice(raw: string): string {
  if (isUndecodableAudio(raw)) return DAMAGED_AUDIO_NOTICE
  const firstLine = raw.split('\n').map((s) => s.trim()).find(Boolean) ?? ''
  if (!isPlainProse(firstLine)) return 'Transcription failed'
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine
}

const DAMAGED_AUDIO_NOTICE =
  "That recording is damaged and can't be transcribed — it was cut off before it finished saving"

/**
 * Did the engine tell us this AUDIO is unreadable (as opposed to the engine or
 * the box being unwell)? ffmpeg says so in these words when an m4a has no `moov`
 * atom, which is what an app killed mid-recording leaves behind.
 */
function isUndecodableAudio(raw: string): boolean {
  return /moov atom not found|Invalid data found when processing input|Error opening input/i.test(raw)
}

/**
 * Is this ONE line a plain human sentence, safe to show a phone user as-is?
 *
 * Written as a whitelist of shape, deliberately conservative: a false negative
 * costs a slightly vaguer notice (the log still has everything), while a false
 * positive puts a stack frame, a temp path, or a redacted API key on someone's
 * lock screen. When in doubt, no.
 *
 * The rules, each earned by a real or probed leak:
 *  1. Length and word bounds: prose, not a dump or a token.
 *  2. Only letters, digits, spaces and ordinary sentence punctuation. This one
 *     rule removes JSON bodies, Windows and POSIX paths, URLs, bracketed ffmpeg
 *     tags, and `key=value` diagnostics in a single stroke — no enumeration.
 *  3. No bare identifiers that only a machine reads: hex/pointer literals,
 *     `host:port`, errno/signal names, pids, `sk-…` key fragments.
 *  4. Must contain at least two words of two or more letters, so a lone token
 *     ("ECONNREFUSED", "EPIPE") cannot pass as a sentence.
 */
function isPlainProse(line: string): boolean {
  if (line.length < 4 || line.length > 300) return false
  // Rule 2. Note what is NOT here: / \ { } [ ] " ' < > = | @ $ # % ^ * ` ~ + _
  if (!/^[A-Za-z0-9 ,.!?;:()'’\-—…]+$/u.test(line)) return false
  // An apostrophe is fine ("couldn't"), a quote-delimited value is not.
  if (/'.*'/.test(line)) return false
  // Rule 3.
  if (/\b(0x[0-9a-f]+|[0-9a-f]{8,})\b/i.test(line)) return false
  if (/\b\d{1,3}(\.\d{1,3}){3}\b|\b\d{2,5}:\d{1,5}\b|\bport \d+\b/i.test(line)) return false
  if (/\b(E[A-Z]{3,}|SIG[A-Z]{2,})\b/.test(line)) return false
  // Diagnostic vocabulary. Not "rude words" — words that only ever appear when a
  // process is describing its own death, which a user cannot act on.
  if (/\b(pid|errno|exit|exited|code|status|signal|stack|traceback|segmentation|stderr|stdout|spawn)\b/i.test(line)) return false
  if (/\bsk-/i.test(line)) return false
  // Any standalone 3+ digit number: HTTP statuses, ports, pids, sample rates,
  // byte counts. `mlx daemon returned 500: detail` is machine talk that no other
  // rule here catches, and no sentence a user can act on needs a number this big.
  if (/\b\d{3,}\b/.test(line)) return false
  // A `tool: message` prefix (`ffprobe: could not find codec parameters`) names an
  // implementation detail the user has no relationship with, and the tool it names
  // is the part most likely to change under them.
  if (/^[A-Za-z0-9][A-Za-z0-9.\-]*:/.test(line)) return false
  // Rule 4.
  return (line.match(/\b[A-Za-z]{2,}\b/g) ?? []).length >= 2
}

/**
 * The whole answer for a failed transcription: status, code AND sentence.
 *
 * Splitting `bad_audio` out of `stt_unavailable` is what stops the phone
 * re-uploading a file this route has already called damaged. The iOS classifier
 * reads any 4xx as a verdict ABOUT the audio and any 5xx as transport, so the
 * old blanket 503 meant an unfinalized m4a had to grind through the client's
 * whole 6-attempt ceiling before it could leave "transcription pending"; a 422
 * retires it in two. `stt_unavailable` keeps its exact meaning (the service
 * cannot answer right now), which is what it always should have meant.
 *
 * Additive per the route header, and compatible in both directions: an older
 * server still answers 503 and the client's attempt ceiling still covers it; an
 * older phone treats 422 as an ordinary server error and preserves the audio.
 */
export function sttEngineFailure(raw: string): { status: number; code: string; message: string } {
  if (isUndecodableAudio(raw)) {
    return { status: 422, code: 'bad_audio', message: DAMAGED_AUDIO_NOTICE }
  }
  return { status: 503, code: 'stt_unavailable', message: sttEngineNotice(raw) }
}

/**
 * The cloud companion has no key of its own, so what the phone is told depends
 * entirely on what happened to the relay. Each sentence states only what this
 * box actually observed.
 */
export function noKeyNotice(
  relayOutcome: 'not-attempted' | 'unreachable' | 'declined',
): string {
  switch (relayOutcome) {
    case 'unreachable':
      return 'Your Mac is offline — transcription resumes when it reconnects'
    case 'declined':
      // The Mac was there and could not do it. Do NOT blame the connection.
      return "Your Mac couldn't transcribe that recording — it kept the audio, so you can try again"
    case 'not-attempted':
      // Too big for a bridge frame, so the Mac was never asked and its
      // reachability is unknown to us. Reaching the Mac would not help either:
      // this path is skipped by SIZE, not by connectivity.
      return 'That recording is too long to send to your Mac from the cloud, and this server has no voice model of its own yet'
  }
}

/** The companion's own voice model is still downloading. */
export function installingNotice(): string {
  return 'The voice model is still being installed on the cloud server. Your recording is kept, try again in a few minutes'
}

/** `forceLanguage`: the text is to be written in `language` (the web's stop word, read once more as English: SttRequest). */
interface SttInput { audio: string; format: string; language?: string; forceLanguage?: true }

/** The take (or a draft of it) heard on the Mac's engine, relayed by its daemon over the bridge. */
async function relayToMac(input: SttInput & { preview?: true; noContext?: true }, timeoutMs: number): Promise<SttOutput> {
  let relayed: { ok?: unknown; text?: unknown; durationMs?: unknown; language?: unknown; error?: unknown }
  try {
    const { bridgeRequest } = await import('../ws/bridge-registry.js')
    relayed = await bridgeRequest('__local__', 'stt', { ...input }, timeoutMs)
  } catch (err) {
    // BridgeOfflineError / timeout: expected while the Mac sleeps.
    throw new SttRelayError('unreachable', err instanceof Error ? err.message : String(err))
  }
  if (relayed.ok === true && typeof relayed.text === 'string') {
    // `language`: only a Mac whose Walnut says which one its engine read in sends it.
    return { text: relayed.text, durationMs: typeof relayed.durationMs === 'number' ? relayed.durationMs : 0, ...heardLanguage(relayed.language) }
  }
  // The Mac answered and said no. Its words travel as they are, so a verdict
  // about the audio stays one: the relay is transport, not a relabel.
  throw new SttRelayError('declined', typeof relayed.error === 'string' ? relayed.error : 'The Mac could not transcribe it')
}

/**
 * The relay's answer, given up once the Mac it went to sleeps (leader/mac-heard.ts), when this box can hear the take
 * itself: a Mac that fell asleep a moment after it was heard still counted as answering, and the take waited out the
 * whole relay, 100 s (2026-12-30).
 */
async function whileMacAwake(stt: Config['stt'], relay: Promise<SttOutput>): Promise<SttOutput> {
  if (!stt?.engine) return relay
  const { unlessMacSleeps } = await import('../../core/leader/mac-heard.js')
  const heard = await unlessMacSleeps(relay)
  if (!heard) throw new SttRelayError('unreachable', 'the Mac fell asleep with it')
  return heard
}

interface SttOutput { text: string; durationMs?: number; language?: string }

/** The language an engine says it read in, as a field of an answer: nothing when it did not say. */
function heardLanguage(language: unknown): { language?: string } {
  return typeof language === 'string' && language !== '' ? { language } : {}
}

/** The leader was asked: it could not be reached, or it answered and could not transcribe. */
class SttRelayError extends Error {
  constructor(readonly outcome: 'unreachable' | 'declined', message: string) {
    super(message)
  }
}

/**
 * The engines this server tries, in order (docs/plan/walnut-servers-everywhere.md,
 * "Feature with fallbacks"). `id` is the `via` the phone gets.
 *
 *   follower (the companion): the leader over the bridge (`bridge`), then an engine
 *     set up on this box (`local`, config.stt, never the Mac's: config.yaml is
 *     machine-local), or the hosted API when this box's engine is that (`openai`);
 *   primary: its own engine (`primary`), the hosted API when the person chose that.
 *
 * The hosted API never stands behind another engine: the recording is what the person
 * said, and leaves their machines only when they chose so (engine-openai.ts). A take
 * no engine could hear stays saved, to be tried again.
 */
export function sttEngines(config: Config, follower: boolean): Array<FeatureEngine<SttInput, SttOutput>> {
  const stt = config.stt
  const engines: Array<FeatureEngine<SttInput, SttOutput>> = []
  if (follower) {
    engines.push({
      id: 'bridge',
      // Bigger audio skips the relay: one bridge frame could not carry it. So does a take this box
      // can hear itself while the Mac does not answer (it just fell asleep: leader/mac-heard.ts),
      // which would wait out the whole relay before its own engine is asked.
      async unavailable(input) {
        if (input.audio.length > BRIDGE_MAX_AUDIO_B64) return 'too-big'
        if (!stt?.engine) return null
        const { macAnswersNow } = await import('../../core/leader/mac-heard.js')
        return await macAnswersNow() ? null : MAC_SILENT
      },
      run: (input) => whileMacAwake(stt, relayToMac(input, BRIDGE_STT_TIMEOUT_MS)),
    })
  }
  engines.push({
    id: follower ? 'local' : 'primary',
    // A primary always asks its engine (its "not set up" is the sentence to show).
    async unavailable() {
      if (!follower) return null
      if (stt?.engine === 'openai') return 'hosted'
      if (stt?.engine) return null
      // No engine yet: the voice model may be installing on its own (auto-setup.ts).
      const { getQwenSetupStatus } = await import('../../core/stt/auto-setup.js')
      return getQwenSetupStatus().state === 'installing' ? 'installing' : 'not-set-up'
    },
    async run(input) {
      const { transcribeAudio } = await import('../../core/stt/index.js')
      return transcribeAudio(config, input)
    },
  })
  const key = resolveSecret(stt?.openai_api_key) ?? ''
  engines.push({
    id: 'openai',
    unavailable: () => (!key ? 'no-key' : stt?.engine !== 'openai' ? NOT_CHOSEN : !follower ? 'already-tried' : null),
    async run(input) {
      const { createOpenAiEngine } = await import('../../core/stt/engine-openai.js')
      return createOpenAiEngine({ stt, apiKey: key, baseUrl: stt?.openai_base_url, model: stt?.openai_model }).transcribe(input)
    },
  })
  return engines
}

const NOT_CHOSEN = 'not-chosen'
/** The Mac left a ping unanswered: not asked. */
const MAC_SILENT = 'mac-silent'

/**
 * A key is saved and the hosted API is not the engine: it used to be asked here on its own, so the
 * sentence says where to choose it. Null for everyone else. The cloud server (the one that tries a
 * `local` engine) reads its own settings, not the Mac's.
 */
export function chooseOpenAiHint(attempts: FeatureAttempt[]): string | null {
  return attempts.some((a) => a.id === 'openai' && a.reason === NOT_CHOSEN)
    ? `To use OpenAI, choose it in ${attempts.some((a) => a.id === 'local') ? 'the cloud server\'s own ' : ''}Settings, Voice`
    : null
}

/**
 * The sentence when no engine answered. An engine that really ran and failed
 * speaks for itself; otherwise only what the relay showed is claimed (noKeyNotice).
 */
function unavailableNotice(attempts: FeatureAttempt[]): string {
  const hint = chooseOpenAiHint(attempts)
  return hint ? `${whatFailed(attempts)}. ${hint}` : whatFailed(attempts)
}

function whatFailed(attempts: FeatureAttempt[]): string {
  const failed = attempts.find((a) => a.outcome === 'failed' && !(a.error instanceof SttRelayError))
  if (failed) return sttEngineNotice(failed.reason)
  if (attempts.some((a) => a.id === 'local' && a.outcome === 'skipped' && a.reason === 'installing')) {
    return installingNotice()
  }
  const relay = attempts.find((a) => a.id === 'bridge')
  const outcome = relay?.error instanceof SttRelayError ? relay.error.outcome : relay?.reason === MAC_SILENT ? 'unreachable' : 'not-attempted'
  return noKeyNotice(outcome)
}

sttV1Router.post('/stt/transcribe', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { audio, format, language } = (req.body ?? {}) as {
      audio?: unknown; format?: unknown; language?: unknown
    }
    if (typeof audio !== 'string' || audio === '') {
      sendError(res, 400, 'bad_request', 'audio (base64 string) is required')
      return
    }
    if (typeof format !== 'string' || !ALLOWED_FORMATS.has(format)) {
      sendError(res, 400, 'bad_request', `format must be one of: ${[...ALLOWED_FORMATS].join(', ')}`)
      return
    }
    if (audio.length > 25 * 1024 * 1024) {
      sendError(res, 413, 'too_large', 'Audio too large (max 25MB base64)')
      return
    }
    const lang = typeof language === 'string' && language !== '' ? language : undefined
    const since = Date.now()
    const { ingestAudio, saveText } = await import('../../core/stt/voice-archive.js')
    const recording = await ingestAudio({ audio, format })
    const { deferVoiceReplication, startVoiceArchiveReplication } = await import('../../core/stt/voice-archive-replication.js')
    await startVoiceArchiveReplication()
    deferVoiceReplication(recording.id)

    // The engines in order (routeFeature): the leader's, this server's own, a hosted API.
    const { getConfig } = await import('../../core/config-manager.js')
    const { routeFeature } = await import('../../core/feature-route.js')
    const config = await getConfig()
    const result = await routeFeature(sttEngines(config, CLOUD_MODE), { audio, format, language: lang },
      (err) => isUndecodableAudio(err instanceof Error ? err.message : String(err)))
    const tried = result.attempts.map((a) => `${a.id}:${a.outcome}`)
    if (result.ok) {
      const output = result.output as { text: string; engine?: string; model?: string }
      await saveText(recording.id, output.text, result.via, {
        ...(output.engine ? { engine: output.engine } : {}), ...(output.model ? { model: output.model } : {}), ...(lang ? { language: lang } : {}), ms: Date.now() - since,
      })
      void import('../../core/stt/voice-retention.js').then((m) => m.scheduleVoiceRetention(), () => {})
      deferVoiceReplication(recording.id)
      log.web.info('stt transcribed', { recordingId: recording.id, via: result.via, chars: result.output.text.length, tried })
      res.json({ text: result.output.text, durationMs: result.output.durationMs ?? 0, via: result.via, recordingId: recording.id })
      return
    }
    // Raw text to the log (where the ffmpeg command line is worth having), one
    // readable sentence to the phone, and a 4xx when the audio itself is the
    // problem, so the phone stops retrying a file an engine just called damaged.
    if (result.verdict) {
      const failure = sttEngineFailure(result.verdict.reason)
      log.web.warn('stt transcribe: the audio is undecodable', { via: result.verdict.id, message: result.verdict.reason, tried })
      sendError(res, failure.status, failure.code, failure.message)
      return
    }
    log.web.warn('stt transcribe failed', { attempts: result.attempts.map(({ id, outcome, reason }) => ({ id, outcome, reason })) })
    sendError(res, 503, 'stt_unavailable', unavailableNotice(result.attempts))
  } catch (err) {
    next(err)
  }
})

/** A draft is the take so far, at most about 70 s of the phone's 16 kHz PCM. */
const DRAFT_MAX_AUDIO_B64 = 3 * 1024 * 1024

/**
 * POST /api/v1/stt/draft { audio, format, language?, forceLanguage?, configuredLanguage?, noContext?, final? } → { text, durationMs, language?, final? }
 * The words of a take still being recorded, for the phone's voice mode to show
 * in its box while the person talks (the web's /api/stt/draft). A preview only:
 * nothing is kept, and the take's own /stt/transcribe is what gets sent. The
 * user's own engine only: never the hosted API (a draft every second or two
 * would bill them for words nobody sends). On the companion it rides the relay
 * to the Mac as a preview pass (a short one: the phone asks one at a time and
 * stops after two failures), but only to a Mac daemon that carries the flag
 * ('stt-preview-v1'); an older one would hand the Mac a full pass instead. A
 * relayed draft cannot be dropped once the Mac runs it, so the take's own words
 * may wait for the one draft still running there. The Mac's daemon comes from
 * the Mac server's own build, so its flag means that server reads it.
 * `noContext` (the web's stop word: a clip of one short word) is honoured by this
 * server's own engine, and rides the relay to the Mac's (a Mac whose Walnut is older
 * hears the clip with the vocabulary, as before).
 * `language` in the answer: the language the engine says it read in, in the engine's own name
 * for it ("English", "Cantonese"), when it says (Qwen3-ASR does). The web's stop word reads a
 * clip again as English when a first read was in another language: the engine's guess on half
 * a second of sound is often wrong. An engine or an older server that does not say leaves it out.
 * `forceLanguage` (with a `language` the request names itself, never the one from the settings):
 * the text is to be written in that language. That second read of the stop word is its only
 * caller: a language named without it is a hint, which this server's Linux engine leaves to the
 * model as a dictation's is (the Mac's engine writes in any language named). It goes to this
 * server's own engine and rides the relay to the primary's; a primary whose Walnut is older drops
 * it: a Mac's engine writes in the language named all the same, a Linux one reads the clip as it
 * did the first time, so the second read adds nothing there until that Walnut updates.
 * `final` (the phone's voice mode hears a take while its closing pause is waited out, as the
 * web's /api/stt/draft): the text may be the message itself, so every check of a finished take
 * runs, none a preview skips. The answer says `final: true`; one without it is from a server
 * that predates this, and the phone hears the finished take instead.
 */
sttV1Router.post('/stt/draft', async (req: Request, res: Response, next: NextFunction) => {
  const gone = new AbortController()
  res.on('close', () => { if (!res.writableFinished) gone.abort() })
  let drafted: (() => void) | undefined
  try {
    const { audio, format, language, forceLanguage, configuredLanguage, noContext, final } = (req.body ?? {}) as { audio?: unknown; format?: unknown; language?: unknown; forceLanguage?: unknown; configuredLanguage?: unknown; noContext?: unknown; final?: unknown }
    const asFinished = final === true
    if (typeof audio !== 'string' || audio === '') {
      sendError(res, 400, 'bad_request', 'audio (base64 string) is required')
      return
    }
    if (typeof format !== 'string' || !ALLOWED_FORMATS.has(format)) {
      sendError(res, 400, 'bad_request', `format must be one of: ${[...ALLOWED_FORMATS].join(', ')}`)
      return
    }
    if (audio.length > DRAFT_MAX_AUDIO_B64) {
      sendError(res, 413, 'too_large', 'Draft audio too large (max 3MB base64)')
      return
    }
    const { getConfig } = await import('../../core/config-manager.js')
    const { routeFeature } = await import('../../core/feature-route.js')
    const { isFollower } = await import('../../core/server-role.js')
    const follower = isFollower()
    const config = await getConfig()
    // The phone names its own language or none. The web asks for the one set for dictation here
    // (`configuredLanguage`), as its own takes are heard; a language it names still wins.
    const named = typeof language === 'string' && language !== '' ? language : undefined
    const lang = named ?? (configuredLanguage === true && config.stt?.language ? config.stt.language : undefined)
    // Only a language the request names itself is forced, and only when it asks so (the stop word's second read).
    const forced = forceLanguage === true && named !== undefined
    if (!follower && config.stt?.engine === 'openai') {
      sendError(res, 503, 'stt_unavailable', 'Live words need a voice engine on your own machine')
      return
    }
    const { bridgeHasCapability } = await import('../ws/bridge-registry.js')
    const previewRelay = follower && bridgeHasCapability('__local__', 'stt-preview-v1')
    const engines = sttEngines(config, follower)
      .filter((engine) => engine.id !== 'openai' && (engine.id !== 'bridge' || previewRelay))
      .map((engine) => ({
        ...engine,
        run: engine.id === 'bridge'
          // The Mac's engine, told it is a draft, and to hear it without the vocabulary when asked (its daemon carries both).
          ? (input: SttInput) => whileMacAwake(config.stt, relayToMac({ ...input, ...(asFinished ? {} : { preview: true as const }), ...(noContext === true ? { noContext: true as const } : {}) }, BRIDGE_DRAFT_TIMEOUT_MS))
          // This server's own engine: a preview pass (or a finished take's), dropped when the phone stops waiting.
          : async (input: SttInput) => {
              const { transcribeAudio } = await import('../../core/stt/index.js')
              // A clip of one short word (the web's stop word) asks to be heard without the vocabulary.
              return transcribeAudio(config, { ...input, preview: !asFinished, signal: gone.signal }, noContext === true ? { noContext: true } : {})
            },
      }))
    if (!follower) {
      // A piece of a take heard ahead waits while a draft runs (take-ahead.ts).
      const { noteLiveDraft } = await import('../../core/stt/take-ahead.js')
      drafted = noteLiveDraft()
    }
    const result = await routeFeature(engines, { audio, format, language: lang, ...(forced ? { forceLanguage: true as const } : {}) })
    if (gone.signal.aborted) return endForGoneClient(res)
    if (result.ok) {
      res.json({ text: result.output.text, durationMs: result.output.durationMs ?? 0, ...heardLanguage(result.output.language), ...(asFinished ? { final: true } : {}) })
      return
    }
    sendError(res, 503, 'stt_unavailable', unavailableNotice(result.attempts))
  } catch (err) {
    if (gone.signal.aborted) return endForGoneClient(res)
    next(err)
  } finally {
    drafted?.()
  }
})

/**
 * POST /api/v1/stt/warmup {} → { ok: true }, at once. A take began on the phone: the engine is
 * loaded in the background while the person talks (a load takes 4 to 19 s, measured 2026-12-23,
 * and the engine leaves memory when idle), as the web's /api/stt/warmup. The companion carries
 * it to the Mac; while the Mac is away it warms the engine set up here, if one is.
 */
sttV1Router.post('/stt/warmup', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getConfig } = await import('../../core/config-manager.js')
    const { isFollower } = await import('../../core/server-role.js')
    const config = await getConfig()
    if (!isFollower() || config.stt?.engine) {
      const { prewarmSttEngines } = await import('../../core/stt/index.js')
      void prewarmSttEngines(config).catch((err: unknown) => log.stt.warn('voice engine warm-up failed', { error: err instanceof Error ? err.message : String(err) }))
    }
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

// ── Custom vocabulary (Wave 3) ───────────────────────────────────────────────
// The Mac's word list. The companion carries both calls to the Mac while it
// answers (v1-forward/policy.ts); while it is away the box answers the Mac's
// words from its copy once it holds one (with `x-walnut-copy-as-of`), and a word
// added there needs the Mac (routes/stt.ts addSttVocabWord). The internal
// route's `path` field is still dropped — where the file sits is the serving
// box's business, not a paired device's.

// GET /api/v1/stt/vocab — the custom vocabulary word list.
sttV1Router.get('/stt/vocab', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { readSttVocab } = await import('./stt.js')
    const { words, copyAsOf } = await readSttVocab()
    if (copyAsOf !== null) res.setHeader('x-walnut-copy-as-of', String(copyAsOf))
    res.json({ words })
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/stt/vocab { word } — add one word (case-insensitive dedup).
sttV1Router.post('/stt/vocab', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { word } = (req.body ?? {}) as { word?: unknown }
    if (!word || typeof word !== 'string' || !word.trim()) {
      sendError(res, 400, 'bad_request', 'word (non-empty string) is required')
      return
    }
    const { addSttVocabWord } = await import('./stt.js')
    res.json(await addSttVocabWord(word))
  } catch (err) {
    next(err)
  }
})

// Body-parser overflow (PayloadTooLargeError) must come back in the frozen
// v1 error shape — the phone keys retry/preserve UX off `error.code`, and the
// generic errorHandler's `{ error: "request entity too large" }` isn't it.
// Mounted at APP level (server.ts) scoped to /api/v1/stt/transcribe: the
// overflow fires in the app-level body parser BEFORE this router is entered,
// and Express skips routers (3-arg layers) entirely while in error mode, so
// a router-internal error handler would never see it.
export function sttPayloadTooLargeHandler(
  err: Error, _req: Request, res: Response, next: NextFunction,
): void {
  if ((err as { type?: string }).type === 'entity.too.large') {
    sendError(res, 413, 'too_large', 'Audio too large for one request (max 35MB body)')
    return
  }
  next(err)
}
