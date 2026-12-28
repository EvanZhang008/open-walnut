/**
 * Which voice reads a reply aloud, and the speech it made recently.
 *
 * `config.tts.engine` names the engine; unset means the client's own system voice
 * (`device`), so voice mode speaks on a fresh install with nothing set up. ElevenLabs
 * reads only for a user who named it, never because it has a key (engine-elevenlabs.ts).
 *
 * Speech is cached by engine, model, voice and words: Replay, a second tab and the
 * phone reading the same answer cost one request, not three (a cloud voice is paid
 * per character).
 *
 * Chinese can have an engine of its own (`tts.zh_engine`); the experimental local
 * voice (local-voice.ts) reads English too, so a Chinese answer and an English one
 * sound like the same person. When it fails the first piece of an answer, ElevenLabs
 * reads that answer for a user who named it for everything; for anyone else the piece
 * waits and then fails. Once it has begun an answer, no other voice goes on with it.
 *
 * A client may pin the engine and voice of a piece (`VoicePin`): it pins every
 * piece of a reply to what read its first one, so one reply is never read by two
 * voices (the local voice still loading at the first sentence, then ready).
 */

import type { Config } from '../types.js';
import { elevenLabsAccountKey } from '../elevenlabs-key.js';
import { cloudVoiceChosen, createElevenLabsEngine, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_DEFAULT_VOICE } from './engine-elevenlabs.js';
import type { QwenTtsEngine } from './engine-qwen.js';
import { TtsError, type TtsAudio, type TtsEngine, type TtsEngineId, type TtsRequest } from './types.js';
import { registerMemoryHolder } from '../observability/memory-ledger.js';
import {
  kickLocalVoice, localVoiceFacts, localVoiceReads, localVoiceStatus, localVoiceUsable, qwenEngineFor, retireLocalVoiceUnlessChosen, zhEngineChoice,
  type LocalVoiceFacts, type LocalVoiceStatus,
} from './local-voice.js';
import { log } from '../../logging/index.js';
import { l16ToWav, parseL16 } from './pcm.js';
import { atSpeed, voiceSpeed } from './speed.js';

export { TtsError } from './types.js';
export type { TtsEngineId } from './types.js';

export interface TtsEngineStatus {
  id: TtsEngineId;
  available: boolean;
  /** Why it is not available, in one sentence. */
  reason?: string;
  model?: string;
  voice?: string;
}

export interface TtsStatus {
  /** The engine voice mode uses now. */
  engine: TtsEngineId;
  engines: Array<TtsEngineStatus | LocalVoiceStatus>;
  /** The languages read by another engine than `engine` (`zh` and `en`: the local voice), while that holds. */
  byLanguage?: Record<string, TtsEngineId>;
  /** How fast answers are read, 1 as the voice makes it (`tts.speed`). */
  speed: number;
}

const elevenLabsKey = elevenLabsAccountKey;

/** What each engine can do on this server, and which one is in use. */
export function ttsStatus(config: Config, facts: LocalVoiceFacts = localVoiceFacts()): TtsStatus {
  const key = elevenLabsKey(config);
  const elevenlabs: TtsEngineStatus = {
    id: 'elevenlabs',
    available: !!key && cloudVoiceChosen(config),
    model: config.tts?.elevenlabs_model || ELEVENLABS_DEFAULT_MODEL,
    voice: config.tts?.elevenlabs_voice_id || ELEVENLABS_DEFAULT_VOICE,
    ...(!key ? { reason: 'No ElevenLabs API key in Settings' } : cloudVoiceChosen(config) ? {} : { reason: 'Not chosen in Settings: it would send the words read aloud to ElevenLabs' }),
  };
  const device: TtsEngineStatus = { id: 'device', available: true };
  const engine = usualEngineId(config);
  const qwen = localVoiceUsable(config, facts) ? qwenEngineFor(config) : null;
  const local = localVoiceStatus(config, facts, qwen);
  const zh = zhEngineFor(config, engine, facts, qwen);
  const own = zh === 'qwen' ? local.languages : ['zh'];
  return { engine, speed: voiceSpeed(config), engines: [elevenlabs, device, local], ...(zh !== engine ? { byLanguage: Object.fromEntries(own.map((l) => [l, zh])) } : {}) };
}

/**
 * The engine a Chinese piece is read with now. The local voice is named as soon as it is
 * set up, its model loaded or not: the first words wait for it. Beside ElevenLabs, which
 * the user named, only once it answers: that one reads meanwhile.
 */
function zhEngineFor(config: Config, engine: TtsEngineId, facts: LocalVoiceFacts, local: Pick<QwenTtsEngine, 'ready' | 'startError'> | null): TtsEngineId {
  const choice = zhEngineChoice(config, facts.appleSilicon);
  if (choice === 'qwen') return local?.ready || (local && engine === 'device' && !local.startError) ? 'qwen' : engine;
  if (choice === 'elevenlabs') return elevenLabsKey(config) ? 'elevenlabs' : 'device';
  return choice ?? engine;
}

/** The engine every piece uses unless its language has one of its own. */
function usualEngineId(config: Config): TtsEngineId {
  // Named without its key, it gives way to the device's own voice rather than to silence.
  return config.tts?.engine === 'elevenlabs' && elevenLabsKey(config) ? 'elevenlabs' : 'device';
}

/**
 * `voice`: a pinned voice, which then reads every language. Only one these
 * settings still name (the voice, or the Chinese voice): a voice id from a
 * request is never passed on to ElevenLabs as it came, and with any other the
 * engine picks as without it.
 */
function elevenLabsEngine(config: Config, deps: { fetchImpl?: typeof fetch; baseUrl?: string }, voice?: string): TtsEngine | null {
  const key = elevenLabsKey(config);
  if (!key || !cloudVoiceChosen(config)) return null;
  const own = config.tts?.elevenlabs_voice_id;
  const ownZh = config.tts?.elevenlabs_voice_id_zh;
  const pinned = voice && [own || ELEVENLABS_DEFAULT_VOICE, ownZh].includes(voice) ? voice : null;
  return createElevenLabsEngine({
    config,
    apiKey: key,
    model: config.tts?.elevenlabs_model,
    ...(pinned ? { voice: pinned } : { voice: own, voiceZh: ownZh }),
    ...deps,
  });
}

/** The server-side engine voice mode uses now, or null when the client speaks itself. `voice`: a pinned voice. */
export function serverEngine(config: Config, deps: { fetchImpl?: typeof fetch; baseUrl?: string } = {}, voice?: string): TtsEngine | null {
  return usualEngineId(config) === 'elevenlabs' ? elevenLabsEngine(config, deps, voice) : null;
}

/** The engine for a piece in `language`, and the one that reads it when that one fails. */
export interface PieceEngines {
  engine: TtsEngine | null;
  fallback: TtsEngine | null;
}

/** The server engines a piece can be pinned to (`device` is the client's own voice). */
export const PIN_ENGINE_IDS = ['elevenlabs', 'qwen'] as const;
export type PinEngineId = (typeof PIN_ENGINE_IDS)[number];

/**
 * The engine, and its voice, a client wants a piece read with: what read the
 * first piece of the same reply. `voice` counts only with `engine: 'elevenlabs'`
 * (the local voice has one voice, the one its settings name).
 */
export interface VoicePin {
  engine?: PinEngineId;
  voice?: string;
}

/**
 * `engines` held to a pin. `elevenlabs`: that engine alone, nothing behind it,
 * also where another engine would read the piece first (a Chinese piece with the
 * local voice ready). `qwen`: the local voice alone too: the answer it began is
 * never finished by another voice (the client stops there and says so), so when
 * it cannot read this piece (turned off, or its setup not checked yet after a
 * restart) no engine does. An `elevenlabs` pin that cannot be held is no pin.
 */
export function pinEngines(engines: PieceEngines, pin?: VoicePin): PieceEngines {
  if (pin?.engine === 'qwen') return { engine: engines.engine?.id === 'qwen' ? engines.engine : null, fallback: null };
  if (pin?.engine !== 'elevenlabs') return engines;
  const pinned = [engines.engine, engines.fallback].find((e) => e?.id === 'elevenlabs');
  return pinned ? { engine: pinned, fallback: null } : engines;
}

export function enginesFor(
  config: Config,
  language: string | undefined,
  deps: { fetchImpl?: typeof fetch; baseUrl?: string; facts?: LocalVoiceFacts } = {},
  pin?: VoicePin,
): PieceEngines {
  const { facts = localVoiceFacts(), ...elevenDeps } = deps;
  retireLocalVoiceUnlessChosen(config, facts.appleSilicon);
  const voice = pin?.engine === 'elevenlabs' ? pin.voice : undefined;
  const usual = (): TtsEngine | null => serverEngine(config, elevenDeps, voice);
  const unpinned = (): PieceEngines => {
    if (!localVoiceReads(config, language, facts.appleSilicon)) return { engine: usual(), fallback: null };
    const choice = zhEngineChoice(config, facts.appleSilicon);
    if (choice === 'device') return { engine: null, fallback: null };
    if (choice === 'elevenlabs') return { engine: elevenLabsEngine(config, elevenDeps, voice), fallback: null };
    if (choice === 'qwen') {
      if (localVoiceUsable(config, facts)) return { engine: qwenEngineFor(config), fallback: usual() };
      // Not set up yet: say it the usual way, and get the setup going for the next one.
      void kickLocalVoice(config);
    }
    return { engine: usual(), fallback: null };
  };
  return pinEngines(unpinned(), pin);
}

/** The voice `engine` reads a piece in `language` with: what the cache keys on and the route's header names. */
export function voiceUsed(engine: TtsEngine, language?: string): string {
  return engine.voiceFor?.(language) ?? engine.voice;
}

/** A piece's speech, what read it, and the speed it is heard at. */
export type Spoken = TtsAudio & { cached: boolean; engine: TtsEngine; speed: number };

/** How long an engine may take to start answering a piece, each engine its own. */
export const SPEAK_DEADLINE_MS = 20_000;
/** A failure this soon is tried again: the client waits 60 s in all for a piece to start (web/src/api/voice.ts). */
const RETRY_WITHIN_MS = 15_000;

/**
 * Speak one piece with its engine, and with the fallback when that one cannot
 * (unreachable, too slow, refused). A cancelled request is not retried.
 *
 * Each try has its own deadline: the engine gets its `fallbackBudgetMs` when a
 * fallback stands behind it (and a piece it cannot finish in that goes to the
 * fallback at once), and the fallback gets the whole `deadlineMs` of its own.
 * A streamed piece (`req.stream` to an engine that `streams`) has that budget
 * for its first audio only, counted from when the engine's own earlier piece is
 * done (`queuedBehind`); once audio was passed on there is no fallback, and a
 * stream that breaks just ends (the route logs it).
 *
 * The local voice with nothing behind it (its answer goes on, `pinEngines`) gets
 * one more try before the piece fails: the client then ends the reading there.
 */
export async function speakWithFallback(
  engines: PieceEngines,
  req: TtsRequest,
  deadlineMs = SPEAK_DEADLINE_MS,
): Promise<Spoken> {
  const { engine, fallback } = engines;
  if (!engine) throw new TtsError('No voice engine on this server: the device speaks with its own voice', 503, 'tts_unavailable');
  // A streamed piece plays while the rest is made: its length is no reason to skip the engine.
  const streamed = !!req.stream && !!engine.streams;
  if (fallback && !streamed && engine.fitsBudget?.(req.text) === false) {
    log.web.info('tts piece too long for its engine\'s budget, the fallback reads it', { engine: engine.id, fallback: fallback.id, chars: req.text.length });
    return { ...(await speakWithin(fallback, req, deadlineMs)), engine: fallback };
  }
  const since = Date.now();
  const budget = fallback && engine.fallbackBudgetMs ? Math.min(deadlineMs, engine.fallbackBudgetMs) : deadlineMs;
  try {
    return { ...(await speakWithin(engine, req, budget)), engine };
  } catch (err) {
    if (!(err instanceof TtsError) || err.status === 499 || req.signal?.aborted) throw err;
    if (!fallback) {
      if (engine.id !== 'qwen' || Date.now() - since > RETRY_WITHIN_MS) throw err;
      log.web.warn('tts engine failed, the piece is asked of it once more', { engine: engine.id, code: err.code, message: err.message });
      return { ...(await speakWithin(engine, req, deadlineMs / 2)), engine };
    }
    log.web.warn('tts engine failed, the piece goes to the fallback', { engine: engine.id, fallback: fallback.id, code: err.code, message: err.message });
    return { ...(await speakWithin(fallback, req, deadlineMs)), engine: fallback };
  }
}

/**
 * `speak` that must start answering within `ms` (a streaming engine then goes on;
 * the caller's own signal still ends it). A try cut by its deadline is
 * `tts_unavailable`, never a cancel, so the fallback reads the piece.
 */
async function speakWithin(engine: TtsEngine, req: TtsRequest, ms: number): Promise<Omit<Spoken, 'engine'>> {
  const deadline = new AbortController();
  let timer: NodeJS.Timeout | undefined = setTimeout(() => deadline.abort(), ms);
  let settled = false;
  const signal = req.signal ? AbortSignal.any([req.signal, deadline.signal]) : deadline.signal;
  // Something else holds the engine (its model's load, its own earlier piece): the clock starts again, whole, once all of it is done.
  let holding = 0;
  const queuedBehind = (ahead: Promise<unknown>) => {
    holding++;
    clearTimeout(timer);
    timer = undefined;
    void ahead.catch(() => {}).then(() => {
      if (--holding === 0 && !settled && !deadline.signal.aborted) timer = setTimeout(() => deadline.abort(), ms);
    });
  };
  try {
    const wanted = req.speed ?? 1;
    const speed = engine.ownSpeed?.(wanted) ?? wanted;
    const audio = await speak(engine, { ...req, speed, signal, deadlineMs: ms, queuedBehind });
    return { cached: audio.cached, ...(engine.ownSpeed ? { ...audio, speed } : atSpeed(audio, speed)) };
  } catch (err) {
    if (deadline.signal.aborted && !req.signal?.aborted) {
      throw new TtsError(`The ${engine.id} voice did not answer within ${Math.round(ms / 1000)}s`, 503, 'tts_unavailable');
    }
    throw err;
  } finally {
    settled = true;
    clearTimeout(timer);
  }
}

// ── Cache ──

const CACHE_MAX_BYTES = 16 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 200;
const cache = new Map<string, { mime: string; bytes: Uint8Array }>();
let cacheBytes = 0;
registerMemoryHolder({
  name: 'tts.speech',
  budgetBytes: CACHE_MAX_BYTES,
  read: () => ({ entries: cache.size, bytes: cacheBytes }),
});

function cacheKey(engine: TtsEngine, req: TtsRequest): string {
  return [engine.id, engine.model, voiceUsed(engine, req.language), req.language ?? '', engine.ownSpeed ? req.speed ?? 1 : 1, req.text].join('\u0000');
}

function remember(key: string, mime: string, bytes: Uint8Array): void {
  if (bytes.byteLength > CACHE_MAX_BYTES / 4) return;
  const was = cache.get(key);
  if (was) { cacheBytes -= was.bytes.byteLength; cache.delete(key); }
  cache.set(key, { mime, bytes });
  cacheBytes += bytes.byteLength;
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheBytes -= cache.get(oldest)!.bytes.byteLength;
    cache.delete(oldest);
  }
}

/** For tests. */
export function clearTtsCache(): void {
  cache.clear();
  cacheBytes = 0;
}

/**
 * Speech for one piece: from the cache when these words were said recently,
 * else from the engine, passed on as it arrives and kept once it is whole.
 */
export async function speak(engine: TtsEngine, req: TtsRequest): Promise<TtsAudio & { cached: boolean }> {
  const key = cacheKey(engine, req);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes last.
    cache.delete(key);
    cache.set(key, hit);
    return { mime: hit.mime, cached: true, body: new ReadableStream({ start(c) { c.enqueue(hit.bytes); c.close(); } }) };
  }
  const audio = await engine.synthesize(req);
  const parts: Uint8Array[] = [];
  let size = 0;
  const keep = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      parts.push(chunk);
      size += chunk.byteLength;
      controller.enqueue(chunk);
    },
    // Only a piece that ended whole: a stream that broke or was cancelled never flushes.
    flush() {
      if (size === 0) return;
      const all = new Uint8Array(size);
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.byteLength; }
      // Raw PCM is kept as WAV: a cached piece answers whole, which every client plays.
      const pcm = parseL16(audio.mime);
      if (pcm) remember(key, 'audio/wav', l16ToWav(all, pcm));
      else remember(key, audio.mime, all);
    },
  });
  return { mime: audio.mime, cached: false, body: audio.body.pipeThrough(keep) };
}

export function isTtsError(err: unknown): err is TtsError {
  return err instanceof TtsError;
}
