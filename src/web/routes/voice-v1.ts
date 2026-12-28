/**
 * /api/v1 voice output: the words voice mode says and the speech it plays, for
 * every client (the web's voice mode, and the phone's).
 *
 *   GET  /voice/status              → { engine, engines: [{ id, available, reason?, model?, voice?, state? }], byLanguage?, speed, ack, ackHold }
 *                                     (`?warm=ack` also readies the acknowledgement's model, never the local voice)
 *   POST /voice/warmup              → the same status, at once; loads the local voice in the background
 *   GET  /voice/settings            → { speed, usual, min, max, follows }: how fast answers are read, and whether the voice in use keeps to it (`follows`)
 *   PUT  /voice/settings { speed? } → the same, with `was` when it changed; heard from the next sentence on
 *   POST /voice/ack    { text, before?, said?, busy?, sessionId?, messageId? }
 *                                   → { kind: 'work' | 'answer' | 'none', say: { text, language, truncated, chunks } | null, failed?, reachedMsAgo?, unreached? }
 *   POST /voice/spoken { text, piece?, language? }
 *                                   → { text, language, truncated, chunks, rest? } | { text: null }
 *   POST /voice/speak  { text, language?, previousText?, nextText?, stream?, engine?, voice? }
 *                                   → 200 audio/mpeg (ElevenLabs, streamed as it is made) or audio/wav (the local voice, whole);
 *                                     with stream: true the local voice answers audio/L16 as it is made.
 *                                     Headers: X-Walnut-Tts-Engine (`<engine>/<model>`), X-Walnut-Tts-Voice, X-Walnut-Tts-Cached,
 *                                     X-Walnut-Tts-Speed (the speed it is heard at: `tts.speed`, read at every piece)
 *   POST /sessions/:id/voice/cut { heard }
 *                                   → { ok: true }: the person cut the reading of this session's answer short
 *
 * `ack` is the short sentence heard while the session starts on the message (src/core/sessions/voice-ack.ts);
 * `ack: true` in the status says a model here can write it. A client asks for it beside the send, says it only
 * once the session has the message, and sends with the `voice-reply` hint's `acked` argument.
 *
 * A client that cannot hear when that is (the phone) names the `sessionId`, with the send's `messageId`, or
 * without one for the message that started the session: the answer then waits until the session has it (at
 * most ACK_HOLD_MS, src/core/sessions/voice-ack-hold.ts) and says how long ago that was (`reachedMsAgo`); when
 * it did not in time, or the message asks the session for its own first sentence, `say` is null with `unreached: true`. `ackHold: true` in the status says this server
 * does that; a client that needs it never asks, and never sends `voiceAcked`, without it.
 *
 * `spoken` turns a reply into what is said (src/core/tts/spoken-text.ts: the part
 * before `---`, no code, tables or paths, about 40 seconds at most) and cuts it in
 * pieces (`rest`, only when truncated, is the rest-on-screen line it appended); a
 * client then asks `speak` for each piece, the next one while the first plays.
 * `piece: true` marks one part of an answer still streaming (the web reads the
 * answer sentence by sentence as it is written): cleaned the same way, with no
 * length budget and no rest line. `language` (a BCP-47 tag) says which language the
 * answer is said in, so the rest line matches what was said (a client reading a
 * streamed Chinese answer whose detail is English). With `engine: "device"` the client speaks the pieces with its own system
 * voice and never calls `speak`.
 *
 * Chinese may have an engine of its own (the experimental local voice, which reads
 * English too: src/core/tts/local-voice.ts); `byLanguage` names it for each language
 * once it is set up. A piece asked for while the model loads waits for it. The first
 * piece of an answer it cannot read in time fails, or, for a user who chose ElevenLabs,
 * is read by that (the local voice then has 8 s, `engine` its own full deadline). `warmup`, called when voice mode opens, loads that model before the
 * first Chinese sentence (and sets it up the first time), waiting a moment to
 * adopt a warm one so its answer can name it; status does the setup part too.
 *
 * `stream: true` (a client that plays raw PCM as it arrives): a piece the local
 * voice reads comes as `audio/L16; rate=<hz>; channels=1` (RFC 2586: signed
 * 16-bit big-endian samples, no header), each chunk as the model makes it. Its
 * first audio has the local voice's budget (8 s, of which 2.5 s once the model
 * started the piece), else `engine` reads the piece as without it; once audio
 * went out a failure only ends the response early (the reader's fetch fails,
 * since the chunked body is cut). The cache keeps the whole piece as WAV, so a
 * cached one answers `audio/wav`, whole. Without `stream` nothing changes.
 *
 * One reply, one voice: `speak` picks the engine for each piece on its own, so a
 * reply whose first sentence came while the local voice still loaded would be read
 * by two voices. Its answer names what read the piece (`X-Walnut-Tts-Engine`, and
 * `X-Walnut-Tts-Voice`: the voice id, percent-encoded), and a client sends those
 * back as `engine` (`elevenlabs` or `qwen`) and `voice` with every later piece of
 * the same reply. `engine: "elevenlabs"`: that engine alone, nothing behind it,
 * even for a Chinese piece the local voice could read. `engine: "qwen"`: the local
 * voice alone, asked again once when it fails soon, then an error (at once when it is off, or not
 * checked yet after a restart): the answer it began is not finished by another voice, so the
 * client ends the reading there and says so. `voice` counts only with
 * `engine: "elevenlabs"`, and only while its settings still name that voice (its
 * voice or its Chinese voice); the pinned voice then reads every language. Any other pin
 * the server cannot hold (the engine is not set up any more, an engine it does
 * not know) is ignored, and the headers say what read the piece instead. Without
 * the two fields nothing changes.
 *
 * `cut`: the person stopped the reading of a session's answer (talked over it, or a tap), and
 * `heard` is what was read aloud before that (a string, may be empty, at most 4,000 characters). It
 * only notes the cut (src/core/sessions/voice-cut.ts); the session's next message, from anyone,
 * carries the `voice-interrupted` hint with the end of `heard`, once, so its next answer does not
 * assume they heard the rest. `404 not_found` for a session this server does not know. On the cloud
 * companion the call is carried to the Mac like any other and also noted on the companion under
 * the same id (web/v1-forward/proxy.ts), since either box may prepare that next message.
 *
 * Errors: `bad_request` (400), `tts_unavailable` (503: no engine on this server, or
 * the engine cannot be reached; the client falls back to its own voice), `tts_quota`
 * (503: the cloud voice's credits are used up), `tts_failed` (502).
 * Every upstream call has a deadline (SPEAK_DEADLINE_MS each engine), so no request pins a connection.
 *
 * Frozen-contract note: additive (docs/reference/api-v1.md).
 */

import { endForGoneClient } from '../client-gone.js'
import { Readable, pipeline } from 'node:stream'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { prepareSpokenPiece, prepareSpokenText } from '../../core/tts/spoken-text.js'
import { enginesFor, isTtsError, speakWithFallback, ttsStatus, voiceUsed, PIN_ENGINE_IDS, SPEAK_DEADLINE_MS, type VoicePin } from '../../core/tts/index.js'
import { SPEED_MAX, SPEED_MIN, voiceSpeed } from '../../core/tts/speed.js'
import { kickLocalVoice } from '../../core/tts/local-voice.js'
import { VOICE_CUT_HEARD_MAX, noteVoiceCut } from '../../core/sessions/voice-cut.js'
import { voiceAckAvailable, warmVoiceAck, writeVoiceAck } from '../../core/sessions/voice-ack.js'
import { whenSessionHasIt } from '../../core/sessions/voice-ack-hold.js'
import type { Config } from '../../core/types.js'
import { isFollower } from '../../core/server-role.js'
import { emitConfigChanged } from '../../core/config-broadcast.js'

export const voiceV1Router = Router()

/** Longest reply `spoken` takes, and longest piece `speak` takes (a piece is a sentence or two). */
const MAX_REPLY_CHARS = 200_000
const MAX_PIECE_CHARS = 2_000
/** Longest voice id a pin may name (ElevenLabs' are 20 characters). */
const MAX_VOICE_CHARS = 200

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

const SID_RE = /^[A-Za-z0-9_-]+$/

function optionalString(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.slice(0, max) : undefined
}

/** The leader hears when any session got a message; a follower answering alone may not, so it never offers to wait for it. */
async function voiceStatusBody(config: Config): Promise<Record<string, unknown>> {
  const ack = await voiceAckAvailable(config)
  return { ...ttsStatus(config), ack, ackHold: ack && !isFollower() }
}

voiceV1Router.get('/voice/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getConfig } = await import('../../core/config-manager.js')
    const config = await getConfig()
    // Sets the local voice up the first time it is chosen; never waits for it.
    void kickLocalVoice(config)
    if (req.query.warm === 'ack') void warmVoiceAck(config)
    res.json(await voiceStatusBody(config))
  } catch (err) { next(err) }
})

/** Voice mode opened: load the local voice now, so the first sentence finds it warm. */
voiceV1Router.post('/voice/warmup', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getConfig } = await import('../../core/config-manager.js')
    const config = await getConfig()
    void warmVoiceAck(config)
    await kickLocalVoice(config, { warm: true })
    res.json(await voiceStatusBody(config))
  } catch (err) { next(err) }
})

/** `follows`: what reads answers here keeps to the speed (ElevenLabs does not). */
function settingsBody(config: Config) {
  const { engine, byLanguage } = ttsStatus(config)
  return { speed: voiceSpeed(config), usual: 1, min: SPEED_MIN, max: SPEED_MAX, follows: ![engine, ...Object.values(byLanguage ?? {})].includes('elevenlabs') }
}

voiceV1Router.get('/voice/settings', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getConfig } = await import('../../core/config-manager.js')
    res.json(settingsBody(await getConfig()))
  } catch (err) { next(err) }
})

/** How answers are read. Every piece reads the settings anew (`speak`), so nothing else is to be told. */
voiceV1Router.put('/voice/settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // The config is the leader's; one kept here would never reach it.
    if (isFollower()) {
      sendError(res, 503, 'needs_leader', 'How answers are read is kept on the primary Walnut: it cannot be changed here')
      return
    }
    const { speed } = (req.body ?? {}) as { speed?: unknown }
    if (speed !== undefined && !(typeof speed === 'number' && speed >= SPEED_MIN && speed <= SPEED_MAX)) {
      sendError(res, 400, 'bad_request', `speed must be a number from ${SPEED_MIN} to ${SPEED_MAX} (1 is the voice's own)`)
      return
    }
    const { getConfig, updateConfig } = await import('../../core/config-manager.js')
    const was = voiceSpeed(await getConfig())
    if (speed === undefined || speed === was) {
      res.json(settingsBody(await getConfig()))
      return
    }
    await updateConfig({ tts: { speed } })
    log.web.info('voice settings changed', { speed, was })
    const config = await getConfig()
    // An open page's own voice (the browser's) follows at once; the server's voice reads the settings at every piece.
    emitConfigChanged(config, ['web-ui'], { source: 'api' })
    res.json({ ...settingsBody(config), was: { speed: was } })
  } catch (err) { next(err) }
})

/** The one sentence said while the session starts on the message (voice-ack.ts). Asked beside the send, never before it. */
voiceV1Router.post('/voice/ack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { text, before, said, busy, sessionId, messageId } = (req.body ?? {}) as Record<string, unknown>
    const words = optionalString(text, MAX_PIECE_CHARS)
    if (!words) {
      sendError(res, 400, 'bad_request', 'text (non-empty string) is required')
      return
    }
    if (said !== undefined && !(Array.isArray(said) && said.every((s) => typeof s === 'string'))) {
      sendError(res, 400, 'bad_request', 'said must be a list of strings')
      return
    }
    if (sessionId !== undefined && !(typeof sessionId === 'string' && SID_RE.test(sessionId))) {
      sendError(res, 400, 'bad_request', 'Invalid session id')
      return
    }
    if (messageId !== undefined && !(typeof messageId === 'string' && SID_RE.test(messageId) && sessionId !== undefined)) {
      sendError(res, 400, 'bad_request', 'messageId must be the id of a message to sessionId')
      return
    }
    // Waited for beside the writing, so the slower of the two is all the person waits.
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    const has = sessionId ? whenSessionHasIt({ sessionId, messageId: messageId as string | undefined }, undefined, gone.signal) : null
    const { getConfig } = await import('../../core/config-manager.js')
    const ack = await writeVoiceAck(await getConfig(), {
      words,
      before: typeof before === 'string' ? before : undefined,
      said: (said as string[] | undefined)?.slice(-5),
      busy: busy === true,
    })
    const body = { kind: ack.kind, say: ack.say, ...(ack.failed ? { failed: true } : {}) }
    // Nothing to say: no reason to wait.
    if (!has || !ack.say) {
      gone.abort()
      res.json(body)
      return
    }
    const at = await has
    if (at === null) log.web.info('voice ack not said: the session did not get the message in time, or says its own', { sessionId, messageId })
    res.json(at === null ? { ...body, say: null, unreached: true } : { ...body, reachedMsAgo: Math.max(0, Date.now() - at) })
  } catch (err) { next(err) }
})

voiceV1Router.post('/voice/spoken', (req: Request, res: Response) => {
  const { text, piece, language } = (req.body ?? {}) as { text?: unknown; piece?: unknown; language?: unknown }
  if (typeof text !== 'string') {
    sendError(res, 400, 'bad_request', 'text (string) is required')
    return
  }
  if (language !== undefined && (typeof language !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,2}$/.test(language))) {
    sendError(res, 400, 'bad_request', 'language must be a BCP-47 tag such as zh-CN')
    return
  }
  if (piece !== undefined && typeof piece !== 'boolean') {
    sendError(res, 400, 'bad_request', 'piece must be a boolean')
    return
  }
  if (text.length > MAX_REPLY_CHARS) {
    sendError(res, 400, 'bad_request', `text is longer than ${MAX_REPLY_CHARS} characters`)
    return
  }
  const spoken = piece ? prepareSpokenPiece(text) : prepareSpokenText(text, undefined, language as string | undefined)
  res.json(spoken ?? { text: null })
})

voiceV1Router.post('/voice/speak', async (req: Request, res: Response, next: NextFunction) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const text = optionalString(body.text, MAX_PIECE_CHARS + 1)
  if (!text) {
    sendError(res, 400, 'bad_request', 'text (non-empty string) is required')
    return
  }
  if (text.length > MAX_PIECE_CHARS) {
    sendError(res, 400, 'bad_request', `text is longer than ${MAX_PIECE_CHARS} characters: ask /voice/spoken for pieces`)
    return
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    sendError(res, 400, 'bad_request', 'stream must be a boolean')
    return
  }
  for (const field of ['engine', 'voice'] as const) {
    if (body[field] !== undefined && typeof body[field] !== 'string') {
      sendError(res, 400, 'bad_request', `${field} must be a string`)
      return
    }
  }
  // An engine this server does not know (a newer client's) is no pin, like one it no longer has.
  const pinned = PIN_ENGINE_IDS.find((id) => id === body.engine)
  const pin: VoicePin | undefined = pinned ? { engine: pinned, voice: optionalString(body.voice, MAX_VOICE_CHARS) } : undefined
  // Each engine has a deadline of its own (speakWithFallback); this one is the client's.
  const abort = new AbortController()
  // The client went away (voice mode stopped, the person talked over it): stop paying for audio.
  res.on('close', () => { if (!res.writableEnded) abort.abort() })
  const since = Date.now()
  try {
    const { getConfig } = await import('../../core/config-manager.js')
    const language = optionalString(body.language, 20)
    const config = await getConfig()
    const engines = enginesFor(config, language, {}, pin)
    if (!engines.engine) {
      sendError(res, 503, 'tts_unavailable', 'No voice engine on this server: the device speaks with its own voice')
      return
    }
    const audio = await speakWithFallback(engines, {
      text,
      language,
      previousText: optionalString(body.previousText, MAX_PIECE_CHARS),
      nextText: optionalString(body.nextText, MAX_PIECE_CHARS),
      signal: abort.signal,
      speed: voiceSpeed(config),
      ...(body.stream === true ? { stream: true } : {}),
    }, SPEAK_DEADLINE_MS)
    const engine = audio.engine
    res.status(200)
    res.setHeader('Content-Type', audio.mime)
    // no-transform: compression and proxies pass each chunk on as it comes.
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('X-Walnut-Tts-Engine', `${engine.id}/${engine.model}`)
    // Encoded: a voice name from the settings may hold what a header cannot.
    const voice = voiceUsed(engine, language)
    res.setHeader('X-Walnut-Tts-Voice', encodeURIComponent(voice))
    res.setHeader('X-Walnut-Tts-Cached', audio.cached ? '1' : '0')
    res.setHeader('X-Walnut-Tts-Speed', String(audio.speed))
    res.flushHeaders()
    log.web.info('tts speak', { engine: engine.id, model: engine.model, voice, ...(pin ? { pin: pin.engine } : {}), chars: text.length, speed: audio.speed, cached: audio.cached, firstMs: Date.now() - since, mime: audio.mime })
    const stream = Readable.fromWeb(audio.body as import('node:stream/web').ReadableStream<Uint8Array>)
    // pipeline, not pipe: a client that goes away destroys the source too, which
    // cancels the engine's stream (the daemon stops the piece, the engine is free).
    // A source that breaks destroys the response: audio already went out, so no
    // fallback now, the response just ends short (its chunked body cut).
    pipeline(stream, res, (err) => {
      if (err && !abort.signal.aborted) log.web.warn('tts stream broke', { engine: engine.id, chars: text.length, error: err instanceof Error ? err.message : String(err) })
      // Cut short either way: pipeline only destroys the response, it never ends it.
      if (err) endForGoneClient(res)
    })
  } catch (err) {
    if (res.headersSent) { res.destroy(); return endForGoneClient(res) }
    if (abort.signal.aborted && !res.writable) return endForGoneClient(res)
    if (isTtsError(err)) {
      log.web.warn('tts failed', { code: err.code, status: err.status, message: err.message })
      sendError(res, err.status === 499 ? 503 : err.status, err.code, err.message)
      return
    }
    next(err)
  }
})

/** The reading of this session's answer was cut: note what was heard, for its next message's hint. */
voiceV1Router.post('/sessions/:id/voice/cut', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.id ?? '')
    if (!SID_RE.test(sessionId)) {
      sendError(res, 400, 'bad_request', 'Invalid session id')
      return
    }
    const { heard, id } = (req.body ?? {}) as { heard?: unknown; id?: unknown }
    if (typeof heard !== 'string') {
      sendError(res, 400, 'bad_request', 'heard (string, may be empty) is required')
      return
    }
    if (heard.length > VOICE_CUT_HEARD_MAX) {
      sendError(res, 400, 'bad_request', `heard is longer than ${VOICE_CUT_HEARD_MAX} characters: send its end`)
      return
    }
    const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
    const record = await getSessionByClaudeId(sessionId)
    // A replica answering alone may hold no record of a session on another machine: it notes the
    // cut for the sends it prepares itself, and the leader is the one that says a session is unknown.
    if (!record && !isFollower()) {
      sendError(res, 404, 'not_found', `Session not found: ${sessionId}`)
      return
    }
    // `id`: the id the companion noted this cut under before it carried the call here (v1-forward/proxy.ts).
    noteVoiceCut(record?.claudeSessionId ?? sessionId, heard, Date.now(), typeof id === 'string' ? id : undefined)
    res.json({ ok: true })
  } catch (err) { next(err) }
})
