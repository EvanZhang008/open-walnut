/**
 * STT (Speech-to-Text) module entry point.
 *
 * Factory function creates the appropriate engine based on config.
 */

import { chineseHearingWins, mayBeTranslated } from './context-language.js';
import fs from 'node:fs';
import { readFile, rename, copyFile, rm, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { WALNUT_HOME, STT_VOCAB_FILE } from '../../constants.js';
import type { Config } from '../types.js';
import { normalizeLang } from '../ui-language.js';
import type { SttEngine, SttRequest, SttResult } from './types.js';
import { resolveSecret } from '../../model/providers/secret.js';
import { log } from '../../logging/index.js';
import { createSherpaEngine } from './engine-sherpa.js';
import { createOpenAiEngine } from './engine-openai.js';
import { createWhisperCppEngine } from './engine-whisper-cpp.js';
import { createWhisperServerEngine } from './engine-whisper-server.js';
import { createMlxEngine } from './engine-mlx.js';
import { createQwenEngine } from './engine-qwen.js';
import { writeRecordingSecondary } from './recordings.js';
import { vocabWords } from './vocab.js';
import { voiceOffHere } from './voice-here.js';
import { noteTakeHeard } from './voice-state.js';

export type { SttEngine, SttRequest, SttResult } from './types.js';
export { STT_ENGINE_SENDS } from './sends-by-engine.js';

type SttSection = NonNullable<Config['stt']>;
type EngineName = NonNullable<SttSection['engine']>;

/** Options of an engine made for one caller (Voice Accuracy's own whisper-cli). */
export interface EngineOptions {
  /** whisper-cpp: kill whisper-cli after this long (default 0, no limit). */
  timeoutMs?: number;
  /** whisper-cpp: kill whisper-cli when the request's signal aborts (default: ignored). */
  abortOnSignal?: boolean;
}

/** Create an STT engine from config. Returns null if not configured. */
export function createEngine(config: Config): SttEngine | null {
  const stt = config.stt;
  if (!stt?.engine) return null;
  return createEngineByName(stt.engine, stt);
}

/**
 * Create a specific engine from the shared stt config section. The primary and
 * the secondary (shadow) engine both resolve through here — they share the same
 * per-engine fields, only the engine NAME differs.
 */
export function createEngineByName(engine: EngineName, stt: SttSection, opts: EngineOptions = {}): SttEngine | null {
  switch (engine) {
    case 'sherpa-onnx':
      return createSherpaEngine({
        modelDir: stt.sherpa_model_dir ?? '',
        modelType: stt.sherpa_model_type ?? 'sense_voice',
      });
    case 'openai':
      return createOpenAiEngine({
        stt,
        apiKey: resolveSecret(stt.openai_api_key) ?? '',
        baseUrl: stt.openai_base_url,
        model: stt.openai_model,
      });
    case 'whisper-cpp':
      return createWhisperCppEngine({
        binaryPath: stt.whisper_cpp_path ?? 'whisper-cli',
        modelPath: stt.whisper_cpp_model ?? '',
        vadModelPath: stt.whisper_cpp_vad_model,
        prompt: stt.whisper_cpp_prompt,
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts.abortOnSignal ? { abortOnSignal: true } : {}),
      });
    case 'whisper-server':
      return createWhisperServerEngine({
        binaryPath: stt.whisper_server_path ?? 'whisper-server',
        modelPath: stt.whisper_server_model ?? stt.whisper_cpp_model ?? '',
        vadModelPath: stt.whisper_server_vad_model ?? stt.whisper_cpp_vad_model,
        prompt: stt.whisper_server_prompt ?? stt.whisper_cpp_prompt,
        port: stt.whisper_server_port,
        idleTtlMs: stt.whisper_server_idle_ttl_minutes
          ? stt.whisper_server_idle_ttl_minutes * 60_000
          : undefined,
      });
    case 'qwen':
      return createQwenEngine(stt);
    case 'mlx':
      return createMlxEngine({
        pythonPath: stt.mlx_python_path ?? '',
        model: stt.mlx_model,
        port: stt.mlx_port,
        idleTtlMs: stt.mlx_idle_ttl_minutes
          ? stt.mlx_idle_ttl_minutes * 60_000
          : undefined,
      });
    default:
      log.stt.warn(`Unknown STT engine: ${engine}`);
      return null;
  }
}

// ── Engine singleton cache ──
//
// DESIGN DECISION: whisper-server spawns a background HTTP daemon (~1.6 GB RAM)
// that keeps the model loaded in GPU memory for fast repeat transcriptions.
// Creating a new engine per request would spawn MULTIPLE daemons — each one
// allocates ~1.6 GB, and 10+ concurrent instances will OOM-crash the machine.
//
// The singleton ensures exactly ONE daemon process exists at any time:
//   1. `configKey()` fingerprints the engine type + model path.
//   2. `getOrCreateEngine()` returns the cached engine if the key matches.
//   3. When config changes (user switches engine or model), the OLD engine's
//      `shutdown()` is called first to kill the daemon before creating a new one.
//
// This pattern also benefits whisper-cpp (avoids redundant binary resolution)
// and openai (reuses the same HTTP client), though the stakes are lower there.

let cachedEngine: SttEngine | null = null;
let cachedEngineKey = '';
// Separate singleton for the shadow engine — same rationale, same lifecycle.
let cachedSecondary: SttEngine | null = null;
let cachedSecondaryKey = '';

function engineKey(engine: string | undefined, s: SttSection | undefined): string {
  if (!engine || !s) return '';
  // Every setting an engine is made from (a changed address or key must not leave the next recording
  // with the old service). Only the prompts are left out: the words come per request, no restart needed.
  return JSON.stringify([engine, s.whisper_server_path, s.whisper_server_model, s.whisper_server_vad_model, s.whisper_server_port, s.whisper_server_idle_ttl_minutes,
    s.whisper_cpp_path, s.whisper_cpp_model, s.whisper_cpp_vad_model, s.openai_api_key, s.openai_base_url, s.openai_model,
    s.sherpa_model_dir, s.sherpa_model_type, s.mlx_python_path, s.mlx_model, s.mlx_port, s.mlx_idle_ttl_minutes, s.qwen_size]);
}

export function getOrCreateEngine(config: Config): SttEngine | null {
  const key = engineKey(config.stt?.engine, config.stt);
  if (cachedEngine && cachedEngineKey === key) return cachedEngine;

  // Config changed — shut down the old engine to release resources (e.g. kill daemon)
  if (cachedEngine?.shutdown) {
    log.stt.info(`STT config changed — shutting down previous ${cachedEngine.name} engine`);
    cachedEngine.shutdown();
  }

  cachedEngine = createEngine(config);
  cachedEngineKey = key;
  return cachedEngine;
}

/** Singleton for the shadow engine (stt.secondary_engine). Null when not set. */
export function getOrCreateSecondaryEngine(config: Config): SttEngine | null {
  const s = config.stt;
  // Same engine as the primary would spawn a SECOND daemon loading the identical
  // model (double RAM/GPU) for a byte-identical comparison — refuse it.
  const secondary = s?.secondary_engine && s.secondary_engine !== s.engine
    ? s.secondary_engine
    : undefined;
  if (s?.secondary_engine && !secondary && cachedSecondaryKey !== '') {
    log.stt.warn(`stt.secondary_engine equals the primary engine (${s.engine}) — shadow disabled`);
  }
  const key = secondary ? engineKey(secondary, s) : '';
  if (cachedSecondary && cachedSecondaryKey === key) return cachedSecondary;

  if (cachedSecondary?.shutdown) {
    log.stt.info(`STT secondary config changed — shutting down previous ${cachedSecondary.name} engine`);
    cachedSecondary.shutdown();
  }

  cachedSecondary = secondary && s ? createEngineByName(secondary, s) : null;
  cachedSecondaryKey = key;
  return cachedSecondary;
}

/**
 * How long a dictation model must have sat unused before memory pressure takes it: the 10-minute
 * idle exit every speech model server has by default (tests/core/stt-model-idle-ttl.test.ts),
 * which a configured longer idle life (stt.mlx_idle_ttl_minutes) does not hold under pressure.
 */
export const STT_PRESSURE_IDLE_MS = 10 * 60_000;

/**
 * Machine memory pressure (pressure-release.ts): every cached engine idle at least `idleMs` gives
 * its model back; the next recording warms it again (POST /api/stt/warmup). Returns how many let go.
 */
export function releaseIdleSttEngines(idleMs: number): number {
  let released = 0;
  for (const engine of [cachedEngine, cachedSecondary]) {
    try { if (engine?.releaseIfIdle?.(idleMs)) released++; } catch (err) {
      log.stt.warn(`STT release under memory pressure failed for ${engine?.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return released;
}

/**
 * Load the STT models into memory at server startup (stt.prewarm_on_start)
 * instead of on the first dictation — daemon engines pay a 5-15s model load
 * once per boot, and prewarming moves that wait off the user's first
 * utterance. Fire-and-forget: never throws, failures only log (the lazy path
 * still works). Engines without warmup (one-shot CLIs) are skipped.
 */
export async function prewarmSttEngines(config: Config): Promise<void> {
  // A prewarm_on_start copied into an isolated server's data must not load the models there.
  const off = voiceOffHere();
  if (off) {
    log.stt.info(`STT prewarm skipped: ${off}`);
    return;
  }
  const engines = [getOrCreateEngine(config), getOrCreateSecondaryEngine(config)];
  await Promise.all(engines.map(async engine => {
    if (!engine?.warmup) return;
    try {
      const avail = await engine.isAvailable();
      if (!avail.available) {
        log.stt.warn(`STT prewarm skipped for ${engine.name}: ${avail.error}`);
        return;
      }
      const t0 = Date.now();
      await engine.warmup();
      log.stt.info(`STT prewarm: ${engine.name} ready in ${Date.now() - t0}ms`);
    } catch (err) {
      log.stt.warn(`STT prewarm failed for ${engine.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }));
}

// ── Vocabulary file ──
// config/share/stt-vocab.txt — one word per line, # comments.
// Read on each transcription so edits take effect immediately.
// STT_VOCAB_FILE is derived from WALNUT_HOME (NOT a hardcoded homedir join), so
// ephemeral servers and tests with a redirected data dir never touch the real
// file. It lives under config/share/ because a user's proper nouns are the same
// on every device — see the constant's doc comment.

/** Pre-2026-08 location (WALNUT_HOME root, before config/share/ existed). */
const LEGACY_VOCAB_PATH = join(WALNUT_HOME, 'stt-vocab.txt');

let vocabMigration: Promise<void> | null = null;

/**
 * One-time move of the root stt-vocab.txt into config/share/. A plain move —
 * unlike ui-prefs, every line here is portable.
 *
 * Same shape as migrateLegacyMemoryFile() in core/init.ts: only when the old
 * path exists AND the new one doesn't, memoized per process, never throws (a
 * failed move degrades to "no custom vocabulary this transcription", never to a
 * failed transcription). Awaited from the reader rather than run at import time
 * so a test with a redirected WALNUT_HOME still gets its own pass.
 */
async function migrateLegacyVocab(): Promise<void> {
  try {
    if (!fs.existsSync(LEGACY_VOCAB_PATH) || fs.existsSync(STT_VOCAB_FILE)) return;
    await mkdir(dirname(STT_VOCAB_FILE), { recursive: true });
    try {
      await rename(LEGACY_VOCAB_PATH, STT_VOCAB_FILE);
    } catch {
      // EXDEV (separate filesystems) — copy, then drop the original only once
      // the copy landed.
      await copyFile(LEGACY_VOCAB_PATH, STT_VOCAB_FILE);
      await rm(LEGACY_VOCAB_PATH, { force: true });
    }
    log.stt.info('Migrated stt-vocab.txt into config/share/');
  } catch (err) {
    log.stt.warn('stt-vocab migration into config/share/ failed (retried on next access)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Await before the first read/write of the vocab file. Runs at most once per process. */
export function ensureSttVocabMigrated(): Promise<void> {
  vocabMigration ??= migrateLegacyVocab();
  return vocabMigration;
}

/** Test hook: forget the memoized migration so a fresh WALNUT_HOME re-runs it. */
export function _resetSttVocabMigrationForTest(): void {
  vocabMigration = null;
}

/** The vocabulary a transcription is biased with (comma-joined words, '' for none). Exported for tests. */
export async function loadVocabPrompt(): Promise<string> {
  try {
    // A server that keeps the Mac's copy (the companion, a host replica) transcribes
    // with the Mac's words once it holds them, never the file git sync wrote
    // (replication/kinds/stt-vocab.ts); before the first round, its own file.
    const copied = await (await import('../replication/kinds/stt-vocab.js')).readSttVocabCopy();
    if (copied) return copied.words.join(', ');
    // Turned off for this replica: no words rather than this server's own file.
    const gate = await import('../replication/kinds/gate.js');
    if (gate.keepsCopies('stt-vocab') && await gate.copyKindOff('stt-vocab')) return '';
    await ensureSttVocabMigrated();
    return vocabWords(await readFile(STT_VOCAB_FILE, 'utf-8')).join(', ');
  } catch {
    return '';
  }
}

/**
 * Strip a trailing "vocab echo" from a transcription.
 *
 * The vocabulary list is injected as decoder context (whisper --prompt /
 * qwen system_prompt) to bias spelling. On trailing silence the decoder has
 * no acoustic evidence and sometimes copies words straight out of that
 * context, so dictations come back ending in "... Kubernetes, DynamoDB,
 * Walnut" (observed live 2026-08-28). An echo is a comma-separated run of vocab
 * words, so: peel trailing comma-separated vocab words off the end and drop them only if
 * TWO OR MORE were peeled — a single vocab word at the end ("我们管它叫
 * Walnut") is almost always real speech and is kept.
 */
export function stripVocabEcho(text: string, vocabPrompt: string): string {
  const words = vocabPrompt.split(',').map(w => w.trim()).filter(Boolean);
  if (!words.length) return text;
  // Longest first so "Claude Code" wins over "Claude".
  const sorted = [...words].sort((a, b) => b.length - a.length);
  let t = text.trimEnd();
  let peeled = 0;
  for (;;) {
    const base = t.replace(/[\s,，、.。!！?？]+$/u, '');
    // An echo is a LIST: the words it peels are comma-separated. "这个 UI bug" with
    // UI and bug in the context is speech (the context holds common words now).
    if (peeled > 0 && !/[,，、]/u.test(t.slice(base.length))) break;
    const hit = sorted.find(w => base.toLowerCase().endsWith(w.toLowerCase()));
    if (!hit) break;
    const cut = base.slice(0, base.length - hit.length);
    // Word boundary: don't peel "Walnut" out of "MyWalnut".
    if (cut && /[A-Za-z0-9]$/.test(cut)) break;
    t = cut;
    peeled++;
  }
  if (peeled < 2) return text;
  const cleaned = t.replace(/[\s,，、]+$/u, '');
  log.stt.info(`Stripped trailing vocab echo (${peeled} words) from transcription`);
  return cleaned;
}

/**
 * True when the answer holds a run of three or more context terms in a row, in
 * the context's list form: the model read its context back instead of hearing
 * the audio. Qwen3-ASR does it on a 30 s piece of a take (2026-11-08, the user's
 * recordings: 17 of 542 whole takes, one 131 s take lost about 30 s of speech
 * to the 313-character list; heard without the context, none of 53 did). Unlike
 * a trailing echo, the speech it replaced is not in the answer at all, so it
 * cannot be stripped.
 */
export function contextEchoed(text: string, prompt: string): boolean {
  const terms = prompt.split(',').map((w) => w.trim()).filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (terms.length < 3) return false;
  const term = `(?:${terms.join('|')})`;
  return new RegExp(`(?<![\\p{L}\\p{N}])${term}(?:[,，、]\\s*${term}){2,}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * The language recheck hears the clip a second time, so it runs only after a
 * first pass this fast. The takes it was made for were 11 and 14 s (under 2 s of
 * engine time); a 165 s take spoken in English took 10 s and would wait 10 more.
 */
const LANGUAGE_RECHECK_MAX_MS = 5000;

/**
 * After a preview's second hearing stayed English, the speaker is talking
 * English: previews skip that hearing for a minute (2026-11-20, a 7.8 min mock
 * call in English: 78 of its 117 previews were heard twice for nothing).
 * The final whole-clip text is always checked; a hearing that came back
 * Chinese ends the pause.
 */
const ENGLISH_PREVIEW_PAUSE_MS = 60_000;
let englishPreviewsUntil = 0;

/** Tests start from a speaker nobody has heard yet. */
export function _resetLanguageMemoryForTest(): void {
  englishPreviewsUntil = 0;
}

/** Engines that run Qwen3-ASR, whose context is the vocabulary prompt. */
const QWEN_ENGINES = new Set(['qwen', 'mlx']);

export interface TranscribeOptions {
  /**
   * A comparison hearing (Voice Accuracy), not the user's dictation: the live
   * dictation's language memory (englishPreviewsUntil) is neither read nor written.
   */
  comparison?: boolean;
  /**
   * The vocabulary is not added as context (a context the request names itself, or one an
   * engine takes from its own settings, still applies). For a clip that holds one short word
   * (voice mode's stop word): given the vocabulary, the decoder writes nothing for a sound
   * that short. Measured 2026-12-23 on the real page: three clips of a lone "Stop." came back
   * empty with the context (343 characters of it) and as "Stop." without it.
   */
  noContext?: boolean;
}

/** Transcribe audio using the configured engine. */
export async function transcribeAudio(config: Config, req: SttRequest, opts: TranscribeOptions = {}): Promise<SttResult> {
  const engine = getOrCreateEngine(config);
  if (!engine) {
    throw new Error('No STT engine configured. Go to Settings → Voice to set one up.');
  }

  const { available, error } = await engine.isAvailable();
  if (!available) {
    throw new Error(`STT engine "${engine.name}" is not available: ${error}`);
  }

  // Load vocab file as prompt (per-request, no restart needed); Qwen3-ASR also
  // hears the user's own terms (user-terms.ts), which other engines' prompts are not tuned for.
  if (!req.prompt && !opts.noContext) {
    const vocab = await loadVocabPrompt();
    const prompt = QWEN_ENGINES.has(engine.name)
      ? (await import('./user-terms.js')).speechContext(config, vocab ? vocab.split(', ') : [])
      : vocab;
    if (prompt) req = { ...req, prompt };
  }

  log.stt.info(`Transcribing with ${engine.name} (format=${req.format}, lang=${req.language ?? 'auto'}, prompt=${req.prompt ? req.prompt.length + ' chars' : 'none'})`);
  let result = await engine.transcribe(req);
  log.stt.info(`Transcription complete: ${result.text.length} chars in ${result.durationMs}ms`);
  if (req.prompt) {
    // A trailing echo over silence costs nothing to strip; only one left after
    // that sits where speech was.
    result.text = stripVocabEcho(result.text, req.prompt);
    if (contextEchoed(result.text, req.prompt)) {
      // The words in the audio there are gone from this answer, so hear it again
      // without the context: its terms are worth less than the speech.
      log.stt.warn(`Transcription read the context back in place of speech; transcribing again without it`);
      req.signal?.throwIfAborted();
      const plain = await engine.transcribe({ ...req, prompt: undefined });
      result = { ...plain, durationMs: result.durationMs + plain.durationMs };
    } else if (QWEN_ENGINES.has(engine.name) && engine.readsLanguageHint && (!req.language || req.language === 'auto')
      && result.durationMs <= LANGUAGE_RECHECK_MAX_MS && mayBeTranslated(result.text)
      && !(req.preview && !opts.comparison && Date.now() < englishPreviewsUntil)
      && normalizeLang(config.agent?.language) === 'zh') {
      // The user's language setting is Chinese (config agent.language).
      // Qwen3-ASR can write a Chinese speaker's take, or a stretch of it, as an
      // English translation (context-language.ts). Heard again as Chinese it
      // writes what was said; a take spoken in English stays English and the
      // first answer is kept, as it is when this second hearing fails. Only an
      // engine that reads the language named as a hint is asked: one that does
      // not would be sent the same request again (types.ts, `readsLanguageHint`).
      try {
        req.signal?.throwIfAborted();
        // A hint, never a forced language: forced, the Linux engine translates English speech (types.ts).
        const zh = await engine.transcribe({ ...req, language: 'zh', forceLanguage: false });
        const chinese = chineseHearingWins(result.text, zh.text);
        // A comparison hearing is not the speaker talking now: it leaves the live memory alone.
        if (!opts.comparison) englishPreviewsUntil = chinese ? 0 : req.preview ? Date.now() + ENGLISH_PREVIEW_PAUSE_MS : englishPreviewsUntil;
        // Info, not warn: both outcomes are this check working. A take or a
        // ~10 s take-ahead piece spoken in English logs it every time, so at warn
        // a long stretch of English speech would raise a log-spike alarm.
        log.stt.info(chinese
          ? 'Language recheck: an English answer for a user whose language is Chinese came back in Chinese, kept that'
          : 'Language recheck: an English answer for a user whose language is Chinese stayed English, kept the first');
        result = chinese
          ? { ...zh, durationMs: result.durationMs + zh.durationMs }
          : { ...result, durationMs: result.durationMs + zh.durationMs };
      } catch (err) {
        log.stt.warn(`Language recheck failed, kept the first answer: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  // The engine's words are the text: no list rewrites them afterwards
  // (decided 2026-11-09), so the text sent matches what was spoken.
  // Only its read-back of its own context, words never said, goes.
  noteTakeHeard(result.durationMs, result.audioMs);
  return { ...result, engine: engine.name, ...(engine.model ? { model: engine.model } : {}) };
}

/**
 * Run the shadow (secondary) engine on the same audio and attach its result to
 * the stored recording. Fire-and-forget by design: called AFTER the primary
 * result has been sent to the client, and never throws — a shadow failure is
 * recorded in the metadata, not surfaced to the user. The whole point is a
 * zero-risk side-by-side during an engine transition: primary text goes to the
 * chat, the shadow's text shows up in the mic dropdown's history.
 */
export async function runShadowTranscription(
  config: Config,
  req: SttRequest,
  recordingId: string,
  /** Epoch token from writeRecordingResult — a stale shadow (Redo re-ran the
   *  primary meanwhile) drops instead of attaching to the newer result. */
  expectTimestamp?: string,
): Promise<void> {
  let engine: SttEngine | null = null;
  try {
    engine = getOrCreateSecondaryEngine(config);
    if (!engine) return;
    const { available, error } = await engine.isAvailable();
    if (!available) {
      await writeRecordingSecondary(recordingId, { engine: engine.name, error: `not available: ${error}` }, expectTimestamp);
      return;
    }
    if (!req.prompt) {
      const vocab = await loadVocabPrompt();
      if (vocab) req = { ...req, prompt: vocab };
    }
    log.stt.info(`Shadow transcription with ${engine.name} (recording=${recordingId})`);
    const result = await engine.transcribe(req);
    if (req.prompt) result.text = stripVocabEcho(result.text, req.prompt);
    await writeRecordingSecondary(recordingId, {
      engine: engine.name,
      text: result.text,
      durationMs: result.durationMs,
    }, expectTimestamp);
    log.stt.info(`Shadow transcription complete: ${result.text.length} chars in ${result.durationMs}ms (${engine.name})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.stt.warn(`Shadow transcription failed (${engine?.name ?? 'secondary'}): ${msg}`);
    if (engine) {
      await writeRecordingSecondary(recordingId, { engine: engine.name, error: msg }, expectTimestamp).catch(() => {});
    }
  }
}
