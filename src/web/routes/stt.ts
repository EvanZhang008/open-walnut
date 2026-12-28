/**
 * STT (Speech-to-Text) API routes.
 */

import { endForGoneClient } from '../client-gone.js';
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { unlink, stat, readFile, appendFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { WALNUT_HOME, STT_VOCAB_FILE } from '../../constants.js';
import { getConfig, updateConfig } from '../../core/config-manager.js';
import { transcribeAudio, runShadowTranscription, createEngine, getOrCreateEngine, ensureSttVocabMigrated, prewarmSttEngines, type SttEngine, type SttResult } from '../../core/stt/index.js';
import { saveRecordingAudio, writeRecordingResult, listRecordings, readRecordingAudio } from '../../core/stt/recordings.js';
import { createWhisperCppEngine } from '../../core/stt/engine-whisper-cpp.js';
import { startMicRecording, stopMicRecording, isMicRecording, MAX_RECORD_MS } from '../../core/stt/mic-record.js';
import { mediaHold } from '../../core/stt/media-hold-runtime.js';
import { cleanupTranscript, warmupCleanup, isCleanupAvailable } from '../../core/stt/cleanup-mlx.js';
import { detectSystem } from '../../core/stt/detect.js';
import { installViaBrew, downloadGgmlModel, MODEL_CATALOG, VAD_MODEL, getModelDir, SHERPA_MODEL_CATALOG, downloadSherpaModel, getSherpaModelDir, findSherpaModels, BREW_PACKAGES, type SetupEvent } from '../../core/stt/setup.js';
import { setupMlxEnv, downloadMlxModel, isAllowedMlxModel, DEFAULT_MLX_MODEL } from '../../core/stt/setup-mlx.js';
import { bootPolicy } from '../../core/boot-policy.js';
import { noteSttVocabWritten, vocabWords } from '../../core/stt/vocab.js';
import { NeedsLeaderError } from '../../core/replication/needs-leader.js';
import { COPY_AS_OF_HEADER } from '../../core/replication/kinds/gate.js';
import { finishTake, hearRest, hearWavIn, holdUntilText, noteLiveDraft, TAKE_ID, MAX_TAKE_BYTES, type TakeResult } from '../../core/stt/take-ahead.js';
import { log } from '../../logging/index.js';
import { removeTree } from '../../utils/remove-tree.js';

export const sttRouter = Router();

export const ALLOWED_FORMATS = new Set(['webm', 'wav', 'mp3', 'ogg', 'mp4', 'm4a', 'flac']);

/** The largest whole clip sent as raw bytes: about two hours of the Mac app recorder (1.7 MB a minute), as a take heard ahead. */
export const STT_CLIP_RAW_LIMIT = MAX_TAKE_BYTES;

/** The fields of a raw-bytes clip, from its query string (the body is the audio). */
function fieldsOfRawClip(query: Request['query']): { format?: string; language?: string; model?: string; surface?: string; take?: string } {
  const one = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return { format: one(query.format), language: one(query.language), model: one(query.model), surface: one(query.surface), take: one(query.take) };
}

/**
 * POST /api/stt/transcribe
 * Body: { audio: string (base64), format: string, language?: string, model?: string }
 *   or the clip itself as application/octet-stream, with format, language, model
 *   and surface in the query (the web recorder: no base64, no size cap that a take reaches)
 *   model — optional: ggml model filename to use for a one-shot whisper-cli retry
 *           (bypasses the configured engine, useful for comparing models)
 *   take  — optional (raw bytes only): the id the clip was appended under while it
 *           recorded (stt-takes.ts). When its pieces were heard ahead and the clip
 *           is that take, only the rest is heard now; otherwise the whole clip.
 * Response: { text: string, durationMs: number, debugAudioPath?: string, heardAheadSec?: number, aheadEngineMs?: number }
 *   (with a take, durationMs is the stop's own engine time and aheadEngineMs the pieces')
 */
sttRouter.post('/transcribe', express.json({ limit: '35mb' }), async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Raw bytes (the web recorder's whole clip, any length) carry their fields in
    // the query; JSON carries them with the base64 audio.
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    const fields = raw ? fieldsOfRawClip(req.query) : req.body;
    const { format, language, model } = fields;
    const audio: unknown = raw ? (raw.length ? raw.toString('base64') : '') : fields.audio;
    // Where the dictation came from, kept with the recording for accuracy work.
    const origin = {
      ...(typeof fields.surface === 'string' && fields.surface ? { surface: fields.surface.slice(0, 100) } : {}),
      ...(req.get('user-agent') ? { userAgent: String(req.get('user-agent')).slice(0, 200) } : {}),
    };
    if (!audio || typeof audio !== 'string') {
      res.status(400).json({ error: 'Missing or invalid "audio" field (base64 string expected)' });
      return;
    }
    if (!format || typeof format !== 'string') {
      res.status(400).json({ error: 'Missing or invalid "format" field' });
      return;
    }
    if (!ALLOWED_FORMATS.has(format)) {
      res.status(400).json({ error: `Unsupported audio format: ${format}` });
      return;
    }

    // Limit size of the JSON lane: ~25MB base64 ≈ ~18MB raw (raw bytes are bounded by their parser)
    if (!raw && audio.length > 25 * 1024 * 1024) {
      res.status(413).json({ error: 'Audio too large (max 25MB base64)' });
      return;
    }

    const config = await getConfig();
    const effectiveLanguage = language || config.stt?.language;
    const sttReq = { audio, format, language: effectiveLanguage };

    // Persist the audio BEFORE transcription — if the engine hangs or the
    // browser drops the response, the recording (and later its result) survive
    // and are recoverable via GET /api/stt/recordings.
    const saved = await saveRecordingAudio(audio, format).catch((e: unknown) => {
      log.stt.warn(`Failed to persist recording audio: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });

    let result: SttResult | TakeResult;

    if (model && typeof model === 'string') {
      // Retry with a specific model via one-shot whisper-cli (doesn't touch whisper-server daemon)
      const catalogEntry = MODEL_CATALOG.find(m => m.name === model);
      if (!catalogEntry) {
        res.status(404).json({ error: `Unknown model: ${model}` });
        return;
      }
      const modelPath = join(getModelDir(), catalogEntry.filename);
      try { await stat(modelPath); } catch {
        res.status(404).json({ error: `Model not downloaded: ${model}` });
        return;
      }
      const cliPath = config.stt?.whisper_cpp_path || 'whisper-cli';
      const engine = createWhisperCppEngine({
        binaryPath: cliPath,
        modelPath,
        vadModelPath: config.stt?.whisper_cpp_vad_model,
        prompt: config.stt?.whisper_cpp_prompt,
      });
      const { available, error } = await engine.isAvailable();
      if (!available) {
        res.status(500).json({ error: `whisper-cli not available: ${error}` });
        return;
      }
      log.stt.info(`Retry transcription with model: ${model} (via whisper-cli)`);
      result = await engine.transcribe(sttReq);
    } else {
      try {
        // The part heard while it recorded (take-ahead.ts), when the clip is that take.
        const take = raw && typeof fields.take === 'string' && TAKE_ID.test(fields.take) ? fields.take : null;
        const current = take ? getOrCreateEngine(config) : null;
        result = !take ? await transcribeAudio(config, sttReq) : await holdUntilText(take, async () => {
          const ahead = await finishTake(take, raw!, {
            format, language: effectiveLanguage,
            engine: current ? { name: current.name, ...(current.model ? { model: current.model } : {}) } : null,
          }).catch((e: unknown) => {
            log.stt.warn(`Take ${take}: the part heard ahead could not be used (${e instanceof Error ? e.message : String(e)}); hearing the whole clip`);
            return null;
          });
          return (ahead && await hearRest(take, ahead, hearWavIn(effectiveLanguage, config))) || await transcribeAudio(config, sttReq);
        });
      } catch (engineErr) {
        // Record the failure next to the saved audio so the recordings list
        // shows WHY this one has no text (and offers re-transcribe).
        if (saved) {
          await writeRecordingResult(saved.id, {
            format,
            language: effectiveLanguage || 'auto',
            audioSizeBytes: Math.round(audio.length * 3 / 4),
        ...origin,
            error: engineErr instanceof Error ? engineErr.message : String(engineErr),
          }).catch(() => {});
          // The clip is stored: its id lets Retry hear it again in place, with no
          // upload (a long take's base64 does not fit /save).
          const message = engineErr instanceof Error ? engineErr.message : String(engineErr);
          log.stt.error(`Transcription failed, recording ${saved.id} kept for retry: ${message}`);
          res.status(500).json({ error: message, recordingId: saved.id });
          return;
        }
        throw engineErr;
      }
    }

    if (saved) {
      const stamp = await writeRecordingResult(saved.id, {
        format,
        language: effectiveLanguage || 'auto',
        audioSizeBytes: Math.round(audio.length * 3 / 4),
        ...origin,
        // Model-override retries run one-shot whisper-cli; otherwise the configured engine
        engine: model ? 'whisper-cpp' : getOrCreateEngine(config)?.name,
        result,
      }).catch(() => undefined);
      log.stt.info(`Recording saved: ${saved.audioPath}`);
      // Shadow engine (A/B during engine transition): runs after the primary
      // result is stored, never blocks or fails this response. Skipped for
      // explicit model-override retries — those are already a comparison run.
      if (!model) void runShadowTranscription(config, sttReq, saved.id, stamp).catch(() => {});
    }

    res.json({ ...result, debugAudioPath: saved?.audioPath, recordingId: saved?.id });
  } catch (err) {
    next(err);
  }
});

/**
 * Draft size ladder, deliberately tight. A draft fires every 2 SECONDS from a
 * live recording, so it is the one upload on this server that a single client
 * repeats indefinitely — and `express.json` parses on the shared event loop,
 * where a multi-MB body is measured in seconds that every other route waits out
 * ("no sync blocking on the event loop", CLAUDE.md).
 *
 *   4MB   client cap per draft slice   (useSpeechToText DRAFT_MAX_BYTES)
 *   5MB   audio string refused here    (below, before any decode)
 *   6MB   JSON body refused by express (mounted in server.ts BEFORE the generic
 *         15mb parser, because express.json skips an already-parsed body, so the
 *         first mount wins — a route-scoped parser alone is a no-op in
 *         production and 15mb was what a runaway client actually reached)
 *
 * 6mb is 1.5x the client cap, so a legitimate draft always fits and a runaway
 * one is rejected on its Content-Length in about a millisecond. Raising these
 * numbers is the wrong repair for a big draft: the client must send less.
 */
const DRAFT_BODY_LIMIT = '6mb';
const DRAFT_MAX_AUDIO_BASE64 = 5 * 1024 * 1024;

/**
 * POST /api/stt/draft
 * Live-draft transcription of an IN-PROGRESS recording: the browser sends the
 * audio captured so far every couple of seconds and shows the returned text as
 * a grey preview while the user is still speaking. Deliberately lightweight:
 * no recording persisted, no shadow engine, no history entry — the final
 * /transcribe on mic release is the authoritative pass.
 * Body: { audio: string (base64), format: string, language?: string, final?: boolean }
 *   final: its text may be the message itself (voice mode hears a take while its pause is waited
 *   out, web/src/voice/hear-ahead.ts): every check of a finished take runs, none a preview skips.
 * Answers { text, durationMs, audioMs? }; audioMs: how long the clip is once decoded.
 */
sttRouter.post('/draft', express.json({ limit: DRAFT_BODY_LIMIT }), async (req: Request, res: Response, next: NextFunction) => {
  // The browser drops a draft the moment it is superseded (every stop aborts
  // the preview in flight). Tell the engine, so the orphan does not take a
  // model turn ahead of the stop's own pass.
  const gone = new AbortController();
  // A piece of a take heard ahead waits while a draft runs (take-ahead.ts).
  const drafted = noteLiveDraft();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  try {
    const { audio, format, language, final } = req.body;
    if (!audio || typeof audio !== 'string' || !format || !ALLOWED_FORMATS.has(format)) {
      res.status(400).json({ error: 'Missing/invalid audio or format' });
      return;
    }
    // Refused BEFORE the engine sees it (no decode, no temp file, no spawn): a
    // draft this size means the client's own window bound has failed, and the
    // cheapest possible answer is what keeps that failure off the event loop.
    // `code` is here so the client can tell a payload rejection (never retry the
    // same bytes) from a transient one.
    if (audio.length > DRAFT_MAX_AUDIO_BASE64) {
      log.stt.warn(`Draft rejected: audio too large (${audio.length} base64 bytes, cap ${DRAFT_MAX_AUDIO_BASE64})`);
      res.status(413).json({ error: 'Draft audio too large', code: 'draft_too_large' });
      return;
    }
    const config = await getConfig();
    const result = await transcribeAudio(config, {
      audio, format, language: language || config.stt?.language, signal: gone.signal, preview: final !== true,
    });
    res.json({ text: result.text, durationMs: result.durationMs, ...(result.audioMs !== undefined ? { audioMs: result.audioMs } : {}) });
  } catch (err) {
    // Nobody is listening for this answer, so there is nothing to report.
    if (gone.signal.aborted) return endForGoneClient(res);
    next(err);
  } finally {
    drafted();
  }
});

/**
 * POST /api/stt/warmup
 * Fired by the browser the moment recording starts, so the engine loads while
 * the user is still talking instead of in front of the first draft. Idempotent
 * and fire-and-forget: a warm engine returns immediately.
 */
sttRouter.post('/warmup', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getConfig();
    await prewarmSttEngines(config);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/save
 * Persist a recording WITHOUT transcribing it. Used by segment-committed
 * dictation, where the browser already assembled the final text from committed
 * segments plus the tail pass: transcribing the full clip again server-side
 * would cost seconds purely to write history. This stores the audio and the
 * client's text so the recordings list, Redo, and re-transcribe all still work.
 * Also stores a recording whose final pass FAILED (`error`), with whatever
 * text the user already had (possibly none), so the audio is never lost.
 * `surface` and `durationMs` are kept as /transcribe keeps them.
 * Body: { audio: string (base64), format: string, text: string, language?: string, error?: string, surface?: string, durationMs?: number }
 */
sttRouter.post('/save', express.json({ limit: '35mb' }), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { audio, format, text, language, error, surface, durationMs } = req.body;
    if (!audio || typeof audio !== 'string' || !format || !ALLOWED_FORMATS.has(format) || typeof text !== 'string'
      || (error !== undefined && typeof error !== 'string')) {
      res.status(400).json({ error: 'Missing/invalid audio, format, or text' });
      return;
    }
    if (audio.length > 25 * 1024 * 1024) {
      res.status(413).json({ error: 'Audio too large (max 25MB base64)' });
      return;
    }
    const config = await getConfig();
    const saved = await saveRecordingAudio(audio, format);
    await writeRecordingResult(saved.id, {
      format,
      language: language || config.stt?.language || 'auto',
      audioSizeBytes: Math.round(audio.length * 3 / 4),
      engine: getOrCreateEngine(config)?.name,
      // A failure with no text is a failed row (the list offers Redo); a
      // failure after a draft keeps the draft as the row's text.
      ...(text || !error ? { result: { text, durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0 } } : {}),
      ...(typeof surface === 'string' && surface ? { surface: surface.slice(0, 100) } : {}),
      ...(req.get('user-agent') ? { userAgent: String(req.get('user-agent')).slice(0, 200) } : {}),
      ...(error ? { error: error.slice(0, 500) } : {}),
    });
    res.json({ recordingId: saved.id, debugAudioPath: saved.audioPath });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/cleanup
 * Polish a transcript with the local cleanup model: strip fillers (呃/嗯),
 * stutters, and false starts without rewording anything. Guardrails run
 * server-side (cleanup-guard.ts) and the ORIGINAL text is returned whenever
 * the model's output is rejected or the daemon is unavailable, so callers can
 * apply the response unconditionally.
 * Body: { text: string } → { text, applied, reason?, durationMs }
 */
sttRouter.post('/cleanup', express.json({ limit: '1mb' }), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { text } = req.body;
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Missing/invalid text' });
      return;
    }
    const config = await getConfig();
    const result = await cleanupTranscript(config, text);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/cleanup/warmup
 * Fire-and-forget model preload, called when a dictation starts so the ~4s
 * load happens while the user is still speaking. 200 even when cleanup is not
 * configured (mlx-lm missing) — warmup must never break recording.
 */
sttRouter.post('/cleanup/warmup', async (_req: Request, res: Response) => {
  const config = await getConfig();
  const avail = await isCleanupAvailable(config);
  if (avail.available) void warmupCleanup(config).catch(err => log.stt.warn(`cleanup warmup failed: ${err}`));
  res.json({ ok: true, available: avail.available, ...(avail.error ? { error: avail.error } : {}) });
});

/**
 * Global dictation: walnut records the Mac's microphone itself, so any thin
 * client (Hammerspoon hotkey, Alfred, curl) can dictate without holding a
 * macOS mic permission of its own.
 *
 * POST /api/stt/dictation/start → { recording: true }
 * POST /api/stt/dictation/stop  → { text, durationMs, recordingId? } (transcribed like /transcribe)
 * GET  /api/stt/dictation       → { recording: boolean }
 */
/** The server recorder's hold, one id per recording: no renewals, so it lasts as long as a recording may. */
let serverMicHold: string | null = null;
const SERVER_MIC_HOLD_MS = MAX_RECORD_MS + 30_000;

/** The server recorder's microphone is closed: its hold ends, once. */
function releaseServerMic(holdId: string | null): void {
  if (!holdId) return;
  if (serverMicHold === holdId) serverMicHold = null;
  void mediaHold().release(holdId).catch(() => {});
}

sttRouter.get('/dictation', (_req: Request, res: Response) => {
  res.json({ recording: isMicRecording() });
});

sttRouter.post('/dictation/start', async (_req: Request, res: Response) => {
  try {
    const recording = await startMicRecording();
    // This machine's own microphone listens: its music holds off until the stop.
    const holdId = `server-mic-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    serverMicHold = holdId;
    void mediaHold().hold(holdId, 'server-mic', SERVER_MIC_HOLD_MS).catch(() => {});
    // The recorder may end by itself (ffmpeg dies, the cap): its microphone is closed then, whenever the stop is called.
    void recording.exited.then(() => releaseServerMic(holdId));
    res.json({ recording: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

sttRouter.post('/dictation/stop', express.json(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { audioBase64 } = await stopMicRecording().finally(() => releaseServerMic(serverMicHold));
    const config = await getConfig();
    const language = (req.body?.language as string | undefined) || config.stt?.language;
    const sttReq = { audio: audioBase64, format: 'wav', language };

    // Same persistence contract as /transcribe: audio saved first, result (or
    // failure) recorded next to it, so dictations appear in the mic history.
    const saved = await saveRecordingAudio(audioBase64, 'wav').catch(() => null);
    let result: SttResult;
    try {
      result = await transcribeAudio(config, sttReq);
    } catch (engineErr) {
      if (saved) {
        await writeRecordingResult(saved.id, {
          format: 'wav', language: language || 'auto',
          audioSizeBytes: Math.round(audioBase64.length * 3 / 4),
          error: engineErr instanceof Error ? engineErr.message : String(engineErr),
        }).catch(() => {});
      }
      throw engineErr;
    }
    if (saved) {
      await writeRecordingResult(saved.id, {
        format: 'wav', language: language || 'auto',
        audioSizeBytes: Math.round(audioBase64.length * 3 / 4),
        engine: getOrCreateEngine(config)?.name,
        result,
      }).catch(() => {});
    }
    res.json({ ...result, recordingId: saved?.id });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/stt/recordings?limit=20
 * List recent voice recordings (newest first) with their transcription
 * results/errors — the recovery surface when a response never reached the UI.
 */
sttRouter.get('/recordings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    res.json({ recordings: await listRecordings(limit) });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/recordings/:id/transcribe
 * Re-run transcription on a stored recording (audio is read from disk —
 * the browser doesn't need to still hold it).
 */
sttRouter.post('/recordings/:id/transcribe', express.json(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params as { id: string };
    const stored = await readRecordingAudio(id);
    if (!stored) {
      res.status(404).json({ error: `Recording not found: ${id}` });
      return;
    }
    const config = await getConfig();
    const effectiveLanguage = (typeof req.body?.language === 'string' && req.body.language) || config.stt?.language;
    log.stt.info(`Re-transcribing stored recording: ${id}`);
    const result = await transcribeAudio(config, {
      audio: stored.audio,
      format: stored.format,
      language: effectiveLanguage,
    });
    const stamp = await writeRecordingResult(id, {
      format: stored.format,
      language: effectiveLanguage || 'auto',
      audioSizeBytes: Math.round(stored.audio.length * 3 / 4),
      engine: getOrCreateEngine(config)?.name,
      result,
    }).catch(() => undefined);
    // Re-run the shadow too, so the stored comparison reflects the same audio
    // pass; the epoch stamp keeps a slow older shadow from attaching to it.
    void runShadowTranscription(config, {
      audio: stored.audio,
      format: stored.format,
      language: effectiveLanguage,
    }, id, stamp).catch(() => {});
    res.json({ ...result, recordingId: id });
  } catch (err) {
    next(err);
  }
});

// ── Vocabulary management ──
// STT_VOCAB_FILE (config/share/stt-vocab.txt) is derived from WALNUT_HOME, NOT a
// hardcoded homedir join, so ephemeral servers and tests with a redirected data
// dir never touch the real file. The one-time move out of the WALNUT_HOME root
// lives in core/stt/index.ts (ensureSttVocabMigrated) — the same guard the
// transcription path uses, so whichever runs first does the move.

/**
 * The vocab file path as shown to a client: RELATIVE to WALNUT_HOME
 * (`config/share/stt-vocab.txt`). Deliberately not absolute — the UI only needs
 * to tell the user where the list lives, and a mobile/cloud client displaying
 * the Mac's `/Users/<name>/…` prefix is both wrong for it and needless
 * filesystem-layout disclosure over the API.
 */
const VOCAB_DISPLAY_PATH = relative(WALNUT_HOME, STT_VOCAB_FILE);

/**
 * Read the custom vocabulary. Shared by /api/stt/vocab and /api/v1. A server that
 * keeps the Mac's copy answers the Mac's words once it holds them, and `copyAsOf`
 * says when they were the Mac's (replication/kinds/stt-vocab.ts); null: this
 * server's own file.
 */
export async function readSttVocab(): Promise<{ words: string[]; path: string; copyAsOf: number | null }> {
  // Turned off for this replica: the Mac's words alone, never this server's own file.
  await (await import('../../core/replication/kinds/gate.js')).assertCopyKept('stt-vocab');
  const copied = await (await import('../../core/replication/kinds/stt-vocab.js')).readSttVocabCopy();
  if (copied) return { words: copied.words, path: VOCAB_DISPLAY_PATH, copyAsOf: copied.asOf };
  await ensureSttVocabMigrated();
  let raw = '';
  try { raw = await readFile(STT_VOCAB_FILE, 'utf-8'); } catch { /* file doesn't exist yet */ }
  return { words: vocabWords(raw), path: VOCAB_DISPLAY_PATH, copyAsOf: null };
}

/**
 * Add one word to the vocabulary file (case-insensitive dedup). Shared by
 * /api/stt/vocab and /api/v1. Returns added:false when already present.
 * Where the reads answer the Mac's copy, the word needs the Mac: written to this
 * server's own file it would never show.
 */
export async function addSttVocabWord(word: string): Promise<{ added: boolean; word: string; reason?: string }> {
  const trimmed = word.trim();
  const gate = await import('../../core/replication/kinds/gate.js');
  if (gate.keepsCopies('stt-vocab') && await gate.copyKindOff('stt-vocab')) throw new NeedsLeaderError('stt_vocab_writes_need_mac');
  if (await (await import('../../core/replication/kinds/stt-vocab.js')).readSttVocabCopy()) {
    throw new NeedsLeaderError('stt_vocab_writes_need_mac');
  }
  await ensureSttVocabMigrated();

  // Read existing file
  let raw = '';
  try { raw = await readFile(STT_VOCAB_FILE, 'utf-8'); } catch { /* file doesn't exist yet */ }

  // Check for duplicate
  const existing = raw.split('\n').map(l => l.trim().toLowerCase());
  if (existing.includes(trimmed.toLowerCase())) {
    return { added: false, word: trimmed, reason: 'already exists' };
  }

  // Append (ensure newline before). appendFile won't create config/share/ for
  // us, and on a box that never had a vocab file it may not exist yet.
  await mkdir(dirname(STT_VOCAB_FILE), { recursive: true });
  const prefix = raw.endsWith('\n') || raw === '' ? '' : '\n';
  await appendFile(STT_VOCAB_FILE, `${prefix}${trimmed}\n`);
  noteSttVocabWritten();
  log.stt.info(`Added vocab word: "${trimmed}"`);
  return { added: true, word: trimmed };
}

/**
 * GET /api/stt/vocab
 * Read the custom vocabulary file.
 */
sttRouter.get('/vocab', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { words, path, copyAsOf } = await readSttVocab();
    if (copyAsOf !== null) res.setHeader(COPY_AS_OF_HEADER, String(copyAsOf));
    res.json({ words, path });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/vocab
 * Add a word to the vocabulary file.
 * Body: { word: string }
 */
sttRouter.post('/vocab', express.json(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { word } = req.body;
    if (!word || typeof word !== 'string' || !word.trim()) {
      res.status(400).json({ error: 'Missing "word" field' });
      return;
    }
    res.json(await addSttVocabWord(word));
  } catch (err) {
    next(err);
  }
});

/**
 * Self-heal a missing `stt:` section when the machine plainly HAS a working
 * local engine.
 *
 * Voice input is the one setting whose loss is invisible: the mic just goes
 * grey and says "not configured", which reads as "this box was never set up".
 * When config.yaml is rebuilt without `stt:` (a git-sync merge deleted the
 * file, 2026-07-25) the engine is gone but whisper-cli/whisper-server and the
 * downloaded models are all still on disk — so the config is recoverable from
 * the filesystem alone. Detection is exactly what the Settings "auto-configure"
 * button already does; doing it automatically turns a dead mic into a hiccup.
 *
 * Only ever WRITES when no engine is configured at all, so it can never
 * override a deliberate choice (including `openai` or a hand-picked model).
 * Returns the healed engine, or null when nothing local was found.
 */
async function tryAutoHealSttConfig(): Promise<SttEngine | null> {
  // Qwen is the default. Once this server has set it up, it is the engine to
  // restore; while it is still installing (or will retry), an older Whisper on
  // disk must not take its place. A server that never ran the setup (skipped,
  // or not started) heals from Whisper as before.
  const { getQwenSetupStatus, isIsolatedServer } = await import('../../core/stt/auto-setup.js');
  const setup = getQwenSetupStatus();
  if (setup.state === 'ready') {
    const existing = await getConfig();
    await updateConfig({ stt: { ...existing.stt, engine: 'qwen' } });
    log.stt.warn('STT config was missing — restored the installed Qwen3-ASR');
    return getOrCreateEngine(await getConfig());
  }
  if (setup.state === 'installing') return null;
  // The first failures are usually the network; after a few, a working Whisper beats a dead mic.
  if (setup.state === 'failed' && (setup.attempts ?? 1) < 3) return null;
  // Boot has not reached the install yet (it starts a moment after listening).
  if (setup.state === 'idle' && bootPolicy('stt-auto-setup') && !(await isIsolatedServer())) {
    const { hostFacts, planQwen } = await import('../../core/stt/qwen-plan.js');
    if (planQwen(hostFacts()).runtime !== 'none') return null;
  }
  const detection = await detectSystem();
  const rec = detection.recommendation;
  // Only local engines are self-healable — `openai` needs a key we can't invent.
  if (!rec || rec.engine !== 'whisper-cpp' || rec.missingSteps.length > 0) return null;

  const modelPath = rec.modelPath ?? detection.models[0]?.path;
  if (!modelPath) return null;

  // Prefer whisper-server when its binary exists: it keeps the model resident,
  // which is what makes repeat dictation fast. Falls back to one-shot CLI.
  const useServer = detection.whisperServer.found;
  const existing = await getConfig();
  const healed = useServer
    ? {
        engine: 'whisper-server' as const,
        whisper_server_path: detection.whisperServer.path ?? 'whisper-server',
        whisper_server_model: modelPath,
        whisper_server_vad_model: detection.vadModel?.path,
        whisper_cpp_path: detection.whisperCli.path ?? 'whisper-cli',
        whisper_cpp_model: modelPath,
        whisper_cpp_vad_model: detection.vadModel?.path,
      }
    : {
        engine: 'whisper-cpp' as const,
        whisper_cpp_path: detection.whisperCli.path ?? 'whisper-cli',
        whisper_cpp_model: modelPath,
        whisper_cpp_vad_model: detection.vadModel?.path,
      };

  await updateConfig({ stt: { ...existing.stt, ...healed } });
  log.stt.warn('STT config was missing — auto-healed from detected local engine', {
    engine: healed.engine,
    model: modelPath,
  });
  return getOrCreateEngine(await getConfig());
}

/**
 * GET /api/stt/status
 * Response: { engine: string | null, available: boolean, error?: string }
 */
sttRouter.get('/status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getConfig();
    // The voice model this server installs for itself (auto-setup.ts).
    const { getQwenSetupStatus } = await import('../../core/stt/auto-setup.js');
    const setup = getQwenSetupStatus();
    let engine = getOrCreateEngine(config);
    if (!engine) {
      if (setup.state === 'installing') {
        res.json({ engine: null, available: false, error: 'The voice model is still being installed', setup });
        return;
      }
      // Nothing configured — but this box may already have whisper installed
      // (e.g. the config was lost). Recover instead of greying out the mic.
      engine = await tryAutoHealSttConfig().catch(() => null);
      if (!engine) {
        res.json({ engine: null, available: false, error: 'No STT engine configured', setup });
        return;
      }
    }
    const status = await engine.isAvailable();
    res.json({ engine: engine.name, ...status, setup });
  } catch (err) {
    next(err);
  }
});

/** POST /api/stt/qwen-setup/retry: try a failed voice model install again now. */
sttRouter.post('/qwen-setup/retry', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { retryQwenAutoSetup, isIsolatedServer, getQwenSetupStatus } = await import('../../core/stt/auto-setup.js');
    await retryQwenAutoSetup({ isolated: await isIsolatedServer(), userAsked: true });
    res.json({ setup: getQwenSetupStatus() });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/stt/detect
 * Scan system for available STT engines, binaries, and models.
 */
sttRouter.get('/detect', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await detectSystem();
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * The setup step a POST /api/stt/setup body asks for, or an error message.
 * Every step is an async generator of SetupEvents; `signal` aborts the ones
 * that can stop cleanly (downloads, the Python env) when the client leaves.
 */
function setupSteps(body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<SetupEvent> | string {
  const { action } = body;
  if (action === 'install_brew_pkg') {
    const { pkg } = body;
    if (!pkg || typeof pkg !== 'string') return 'Missing "pkg" field';
    // Only allow known safe packages
    if (!BREW_PACKAGES.has(pkg)) return `Package not allowed: ${pkg}`;
    return installViaBrew(pkg);
  }
  if (action === 'download_ggml_model') {
    const { model } = body;
    if (!model || typeof model !== 'string') return 'Missing "model" field';
    const catalogEntry = MODEL_CATALOG.find(m => m.name === model);
    if (!catalogEntry) return `Unknown model: ${model}. Available: ${MODEL_CATALOG.map(m => m.name).join(', ')}`;
    return downloadGgmlModel(catalogEntry.url, getModelDir(), catalogEntry.filename, { signal });
  }
  if (action === 'download_vad_model') {
    return downloadGgmlModel(VAD_MODEL.url, getModelDir(), VAD_MODEL.filename, { signal });
  }
  if (action === 'download_sherpa_model') {
    const { model } = body;
    if (!model || typeof model !== 'string') return 'Missing "model" field';
    const catalogEntry = SHERPA_MODEL_CATALOG.find(m => m.name === model);
    if (!catalogEntry) return `Unknown sherpa model: ${model}`;
    return downloadSherpaModel(catalogEntry);
  }
  if (action === 'setup_mlx_env') return setupMlxEnv({ signal });
  if (action === 'download_mlx_model') {
    const { model } = body;
    if (model !== undefined && !isAllowedMlxModel(model)) return `Model not allowed: ${String(model)}`;
    return downloadMlxModel({ signal, model: (model as string | undefined) ?? DEFAULT_MLX_MODEL });
  }
  return `Unknown action: ${String(action)}`;
}

/**
 * POST /api/stt/setup
 * SSE stream for installing binaries, creating the MLX Python env, or
 * downloading models.
 * Body: { action: 'install_brew_pkg', pkg } | { action: 'download_ggml_model', model }
 *     | { action: 'download_vad_model' } | { action: 'download_sherpa_model', model }
 *     | { action: 'setup_mlx_env' } | { action: 'download_mlx_model', model? }
 *
 * Streaming is the whole point, so the response must never be buffered: the
 * compression middleware buffers a brotli/gzip stream until res.end(), which
 * held every progress event of a 1.6 GB download back until it finished (the
 * bar sat at 0% throughout). `no-transform` opts out of compression and of any
 * proxy transform, and each event is flushed as it is written.
 */
sttRouter.post('/setup', express.json(), async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // The tab closed (or the client aborted): stop the work nobody will see. Not
  // `req.on('close')`, which fires as soon as the request BODY is consumed.
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });

  const send = (data: SetupEvent | Record<string, unknown>) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
    (res as Response & { flush?: () => void }).flush?.();
  };

  try {
    const steps = setupSteps((req.body ?? {}) as Record<string, unknown>, gone.signal);
    if (typeof steps === 'string') {
      send({ type: 'error', message: steps });
    } else {
      // No break on abort: leaving the loop would return() the generator and
      // kill the step. A step that takes the signal stops itself; a brew
      // install deliberately runs to the end (see installViaBrew), and send()
      // is a no-op once the client is gone.
      for await (const event of steps) send(event);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.stt.error(`Setup failed: ${msg}`);
    send({ type: 'error', message: msg });
  }

  if (gone.signal.aborted) log.stt.info(`Setup "${String(req.body?.action)}" ended after the client went away`);
  if (!res.writableEnded) res.end();
});

/**
 * DELETE /api/stt/models/:name
 * Delete a downloaded ggml model file.
 */
sttRouter.delete('/models/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Route param is always a single string; the express types widen it to a union.
    const { name } = req.params as { name: string };
    const catalogEntry = MODEL_CATALOG.find(m => m.name === name);
    if (!catalogEntry) {
      res.status(404).json({ error: `Unknown model: ${name}` });
      return;
    }

    const modelPath = join(getModelDir(), catalogEntry.filename);
    try {
      await stat(modelPath);
    } catch {
      res.status(404).json({ error: `Model file not found: ${catalogEntry.filename}` });
      return;
    }

    // If this model is the currently active one, clear config
    const config = await getConfig();
    if (config.stt?.whisper_cpp_model?.includes(catalogEntry.filename) ||
        config.stt?.whisper_cpp_model?.includes(name)) {
      await updateConfig({ stt: { ...config.stt, whisper_cpp_model: undefined } });
    }

    await unlink(modelPath);
    log.stt.info(`Deleted model: ${modelPath}`);
    res.json({ deleted: name });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/activate-model
 * Switch the active whisper-cpp model.
 * Body: { model: string } — catalog name like "ggml-base.en"
 */
sttRouter.post('/activate-model', express.json(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { model, engine: reqEngine } = req.body;
    if (!model || typeof model !== 'string') {
      res.status(400).json({ error: 'Missing "model" field' });
      return;
    }

    const catalogEntry = MODEL_CATALOG.find(m => m.name === model);
    if (!catalogEntry) {
      res.status(404).json({ error: `Unknown model: ${model}` });
      return;
    }

    const modelPath = join(getModelDir(), catalogEntry.filename);
    try {
      await stat(modelPath);
    } catch {
      res.status(404).json({ error: `Model file not found. Download it first.` });
      return;
    }

    const config = await getConfig();
    const targetEngine = reqEngine === 'whisper-server' ? 'whisper-server' : 'whisper-cpp';

    if (targetEngine === 'whisper-server') {
      const serverPath = config.stt?.whisper_server_path || 'whisper-server';
      await updateConfig({
        stt: {
          ...config.stt,
          engine: 'whisper-server',
          whisper_server_path: serverPath,
          whisper_server_model: modelPath,
        },
      });
    } else {
      const whisperPath = config.stt?.whisper_cpp_path || 'whisper-cli';
      await updateConfig({
        stt: {
          ...config.stt,
          engine: 'whisper-cpp',
          whisper_cpp_path: whisperPath,
          whisper_cpp_model: modelPath,
        },
      });
    }

    log.stt.info(`Activated model: ${model} → ${modelPath} (engine=${targetEngine})`);
    res.json({ activated: model, path: modelPath });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/stt/sherpa-models
 * List downloaded sherpa-onnx models.
 */
sttRouter.get('/sherpa-models', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const models = await findSherpaModels();
    res.json({ models });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/activate-sherpa
 * Activate a sherpa-onnx model.
 * Body: { model: string } — catalog name like "sense-voice-zh-en"
 */
sttRouter.post('/activate-sherpa', express.json(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { model } = req.body;
    if (!model || typeof model !== 'string') {
      res.status(400).json({ error: 'Missing "model" field' });
      return;
    }

    const catalogEntry = SHERPA_MODEL_CATALOG.find(m => m.name === model);
    if (!catalogEntry) {
      res.status(404).json({ error: `Unknown sherpa model: ${model}` });
      return;
    }

    const modelDir = join(getSherpaModelDir(), catalogEntry.dirName);
    try {
      await stat(join(modelDir, catalogEntry.files[0].localName));
    } catch {
      res.status(404).json({ error: `Model not downloaded. Download it first.` });
      return;
    }

    const config = await getConfig();
    await updateConfig({
      stt: {
        ...config.stt,
        engine: 'sherpa-onnx',
        sherpa_model_dir: modelDir,
        sherpa_model_type: catalogEntry.modelType,
      },
    });

    log.stt.info(`Activated sherpa model: ${model} → ${modelDir}`);
    res.json({ activated: model, path: modelDir, modelType: catalogEntry.modelType });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/stt/sherpa-models/:name
 * Delete a downloaded sherpa-onnx model directory.
 */
sttRouter.delete('/sherpa-models/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name } = req.params;
    const catalogEntry = SHERPA_MODEL_CATALOG.find(m => m.name === name);
    if (!catalogEntry) {
      res.status(404).json({ error: `Unknown sherpa model: ${name}` });
      return;
    }

    const modelDir = join(getSherpaModelDir(), catalogEntry.dirName);
    try {
      await stat(modelDir);
    } catch {
      res.status(404).json({ error: `Model directory not found` });
      return;
    }

    // If active, clear config
    const config = await getConfig();
    if (config.stt?.sherpa_model_dir === modelDir) {
      await updateConfig({ stt: { ...config.stt, sherpa_model_dir: undefined } });
    }

    await removeTree(modelDir, { mustExist: true });
    log.stt.info(`Deleted sherpa model: ${modelDir}`);
    res.json({ deleted: name });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/stt/auto-config
 * Detect system → pick best engine → save config → verify.
 */
sttRouter.post('/auto-config', express.json(), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const detection = await detectSystem();
    const rec = detection.recommendation;

    if (!rec || rec.missingSteps.length > 0) {
      res.status(400).json({
        error: 'Cannot auto-configure: prerequisites missing',
        recommendation: rec,
        detection,
      });
      return;
    }

    // Apply recommended config
    if (rec.engine === 'whisper-cpp') {
      const whisperPath = detection.whisperCli.path ?? 'whisper-cli';
      const modelPath = rec.modelPath ?? detection.models[0]?.path;
      if (!modelPath) {
        res.status(400).json({ error: 'No model found to auto-configure' });
        return;
      }

      const vadPath = detection.vadModel?.path;
      const existingConfig = await getConfig();
      await updateConfig({
        stt: {
          ...existingConfig.stt,
          engine: 'whisper-cpp',
          whisper_cpp_path: whisperPath,
          whisper_cpp_model: modelPath,
          whisper_cpp_vad_model: vadPath,
        },
      });

      // Verify the engine works
      const config = await getConfig();
      const engine = createEngine(config);
      const status = engine ? await engine.isAvailable() : { available: false, error: 'Engine creation failed' };

      res.json({
        success: status.available,
        engine: 'whisper-cpp',
        config: { whisper_cpp_path: whisperPath, whisper_cpp_model: modelPath, whisper_cpp_vad_model: vadPath },
        status,
      });
    } else {
      res.status(400).json({
        error: `Auto-config for "${rec.engine}" requires manual configuration`,
        recommendation: rec,
      });
    }
  } catch (err) {
    next(err);
  }
});

// Audio persistence lives in src/core/stt/recordings.ts — every transcription
// (and its result/error) is stored under <WALNUT_HOME>/tmp/stt-recordings/ and
// exposed via GET /api/stt/recordings for recovery.
