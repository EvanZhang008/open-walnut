/**
 * STT (Speech-to-Text) API client.
 */

import { apiGet, apiPost, apiDelete } from './client';
import { asDeadlineError } from '../utils/request-failure';
import { deadlineSignal } from '../utils/deadline-signal';
import { UploadAttemptError, isTransientUploadError, withUploadRetry } from './upload-retry';

/** How long a clip waits for a Walnut that does not answer (a deploy's restart takes seconds) before it fails. */
export const CLIP_RESEND_BUDGET_MS = 60_000;

/** `fetch`, with a deadline that fired named TimeoutError in every engine (WebKit says AbortError). */
async function sttFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    throw asDeadlineError(err, init.signal);
  }
}

export interface TranscribeResult {
  text: string;
  durationMs: number;
  debugAudioPath?: string;
  /** Server-side stored recording id — audio survives even if this response is lost */
  recordingId?: string;
  /** Seconds of the take heard while it recorded (stt-take-ahead.ts); the stop heard only the rest. */
  heardAheadSec?: number;
  /** Engine time the parts heard while it recorded took; `durationMs` is the stop's own. */
  aheadEngineMs?: number;
}

export interface VoiceRecording {
  id: string;
  timestamp: string;
  format: string;
  language: string;
  audioSizeBytes: number;
  /** Engine that produced `result` (e.g. "mlx", "whisper-server") */
  engine?: string;
  result?: { text: string; durationMs: number };
  error?: string;
  /** Shadow engine's take on the same audio (stt.secondary_engine A/B) */
  secondary?: { engine: string; text?: string; durationMs?: number; error?: string };
}

/** The voice model the server installs for itself (src/core/stt/auto-setup.ts). */
export interface QwenSetupStatus {
  state: 'idle' | 'skipped' | 'installing' | 'ready' | 'failed';
  runtime?: string;
  message?: string;
  percent?: number;
  error?: string;
  retryAt?: string;
}

export interface SttStatus {
  engine: string | null;
  available: boolean;
  error?: string;
  setup?: QwenSetupStatus;
}

export interface DetectionItem {
  name: string;
  found: boolean;
  path?: string;
  version?: string;
  error?: string;
}

export interface GgmlModel {
  name: string;
  path: string;
  sizeBytes: number;
}

export interface Recommendation {
  engine: 'whisper-cpp' | 'sherpa-onnx' | 'openai';
  reason: string;
  modelPath?: string;
  missingSteps: string[];
}

/** The Walnut-managed Qwen3-ASR (MLX) environment on the server. */
export interface MlxDetection {
  venvPath: string;
  pythonPath: string;
  /** The venv's python exists and imports mlx_audio. */
  ready: boolean;
  /** The default model's weights are in the Hugging Face cache. */
  modelCached: boolean;
}

export interface DetectionResult {
  /** The server's platform (the engine runs there, not in the browser). */
  platform: { os: string; arch: string };
  ffmpeg: DetectionItem;
  whisperCli: DetectionItem;
  whisperServer: DetectionItem;
  sherpaOnnxNode: DetectionItem;
  homebrew: DetectionItem;
  uv: DetectionItem;
  python3: DetectionItem;
  mlx: MlxDetection;
  models: GgmlModel[];
  vadModel?: GgmlModel | null;
  recommendation: Recommendation | null;
}

export interface SetupEvent {
  type: 'progress' | 'log' | 'done' | 'error';
  message?: string;
  percent?: number;
  path?: string;
}

export interface ModelCatalogEntry {
  name: string;
  displayName: string;
  label: string;
  filename: string;
  sizeBytes: number;
  description: string;
  languageNote: string;
}

export interface AutoConfigResult {
  success: boolean;
  engine: string;
  config: Record<string, string>;
  status: { available: boolean; error?: string };
}

/**
 * Budget for any pass whose text the user is waiting on: the stop's final
 * pass, a Retry, a Redo from history. Far above the 20s a live PREVIEW gets,
 * because a local engine may be loading its model (measured 54s under load on
 * 2026-09-28, and that stop failed with "signal timed out" at 20s while the
 * server went on to transcribe it anyway).
 */
export const FINAL_PASS_TIMEOUT_MS = 120_000;

/**
 * The deadline for a clip of `bytes`: a long take takes longer to hear (24 min of
 * speech took the local engine 60 s on 2026-11-20). FINAL_PASS_TIMEOUT_MS, plus
 * 10 s per MB, which is about a minute of the web recorder's audio.
 */
export function finalPassTimeoutMs(bytes: number): number {
  return FINAL_PASS_TIMEOUT_MS + Math.ceil(Math.max(0, bytes) / (1024 * 1024)) * 10_000;
}

/** Transcribe audio via server STT engine (authoritative, stored server-side). */
export async function transcribeAudio(
  /** The clip: base64, or the recorder's own Blob, sent as raw bytes (any length). */
  audio: string | Blob,
  format: string,
  language?: string,
  /** Optional model override — retry with a specific ggml model via whisper-cli */
  model?: string,
  /** A caller's own cancel, where it was said when not the page (a plugin: `plugin:<id>`), and the take id it was uploaded under while it recorded. */
  opts: { signal?: AbortSignal; surface?: string; take?: string } = {},
): Promise<TranscribeResult> {
  const limitMs = finalPassTimeoutMs(typeof audio === 'string' ? audio.length * 0.75 : audio.size);
  // The page it was said on (a session, a plugin's composer), kept with the recording.
  const surface = (opts.surface ?? location.pathname).slice(0, 100);
  // Each try has the whole deadline, so one that failed late takes nothing from the next. A try the
  // deadline ended is not sent again: Walnut has the clip and still hears it.
  const timedOut = new AbortController();
  const tries = opts.signal ? AbortSignal.any([opts.signal, timedOut.signal]) : timedOut.signal;
  const inTime = async (send: (signal: AbortSignal) => Promise<Response>): Promise<TranscribeResult> => {
    const deadline = deadlineSignal(limitMs);
    try {
      return await readTranscript(await send(opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline));
    } catch (err) {
      if (deadline.aborted) timedOut.abort();
      throw err;
    }
  };
  // A restart may fall on the stop: the clip is sent again once Walnut answers, instead of a red Retry.
  return withUploadRetry(() => inTime((signal) => typeof audio === 'string'
    ? sttFetch('/api/stt/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio, format, language, model, surface }),
      signal,
    })
    : sttFetch(`/api/stt/transcribe?${new URLSearchParams({ format, surface, ...(language ? { language } : {}), ...(model ? { model } : {}), ...(opts.take ? { take: opts.take } : {}) })}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: audio,
      signal,
    })), { signal: tries, budgetMs: CLIP_RESEND_BUDGET_MS });
}

/** A proxy's answers while Walnut restarts behind it: the clip is sent again, as when nobody answers. */
const RESTARTING_STATUS = new Set([502, 503, 504]);

async function readTranscript(res: Response): Promise<TranscribeResult> {
  if (!res.ok) {
    let message = res.statusText;
    let recordingId: string | undefined;
    try {
      const data = await res.json();
      if (data.error) message = data.error;
      if (typeof data.recordingId === 'string') recordingId = data.recordingId;
    } catch { /* use statusText */ }
    throw new SttTranscribeError(message, recordingId, RESTARTING_STATUS.has(res.status));
  }
  return res.json();
}

/** A failed final pass; `recordingId` when the server kept the clip, so Retry hears it again in place. */
export class SttTranscribeError extends UploadAttemptError {
  constructor(message: string, readonly recordingId?: string, restarting = false) {
    super(message, restarting);
    this.name = 'SttTranscribeError';
  }
}

/**
 * Statuses that say the PAYLOAD is the problem: too big (413), a format the
 * engine won't take (415), or well-formed bytes it refused to process (422).
 * Re-posting the same bytes cannot change any of those answers.
 */
const NON_RETRYABLE_DRAFT_STATUS = new Set([413, 415, 422]);

/**
 * A /api/stt/draft rejection, carrying whether sending the SAME bytes again
 * could ever succeed.
 *
 * Why this exists: the draft loop used to throw a generic Error, so its caller
 * could not tell "the engine was busy, try next tick" from "this body will be
 * rejected forever". It retried either way, which on 2026-09-01 turned one 413
 * into a request every 2s, each one bigger than the last, for as long as the
 * user kept talking.
 */
export class SttDraftError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SttDraftError';
    this.status = status;
    this.retryable = !NON_RETRYABLE_DRAFT_STATUS.has(status);
  }
}

/**
 * Should the draft loop keep asking after this failure? Anything that is not a
 * payload rejection (a 5xx, a dropped connection, an abort, a timeout) is worth
 * one more tick — the next tick's bytes are different audio anyway.
 */
export function isRetryableDraftFailure(err: unknown): boolean {
  return !(err instanceof SttDraftError) || err.retryable;
}

/**
 * Walnut was away: nobody answered, or a proxy said so while it restarts. The same audio is worth
 * sending again; an engine that failed on it (a 500) is not away.
 */
export function isAwayDraftFailure(err: unknown): boolean {
  return err instanceof SttDraftError ? RESTARTING_STATUS.has(err.status) : isTransientUploadError(err);
}

/**
 * The words a failed transcription shows the user. The raw messages name the
 * mechanism, not the problem: "signal timed out" is an AbortSignal's, and
 * "draft transcription failed: 500: fetch failed" is two layers of plumbing
 * around "the engine went away".
 */
export function sttFailureMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  // The browser's own timeout, or the server's call to the engine timing out
  // (Node's words for it, relayed as the error text).
  if (name === 'TimeoutError' || /timed out|aborted due to timeout/i.test(msg)) return 'Transcription timed out';
  // Chromium says "Failed to fetch", WebKit "Load failed": the server never answered.
  if (name === 'TypeError' && /failed to fetch|load failed|networkerror/i.test(msg)) return "Couldn't reach Walnut to transcribe";
  // The server's own call to the local engine failed at the connection level.
  const detail = err instanceof SttDraftError ? msg.replace(/^draft transcription failed: \d+:?\s*/, '') : msg;
  if (!detail || /fetch failed|connection lost/i.test(detail)) return 'The transcription engine stopped responding';
  return detail;
}

/**
 * Live-draft transcription of the audio captured so far (recording still in
 * progress). Cheap fire-and-forget preview: no recording saved server-side.
 * Rejections arrive as SttDraftError so the caller can retire the lane instead
 * of re-posting a body the server will never accept.
 */
export async function draftTranscribe(
  audioBase64: string,
  format: string,
  language?: string,
  signal?: AbortSignal,
  /** Its text may be what is sent (voice/hear-ahead.ts): heard with every check of a finished take. */
  final = false,
): Promise<{ text: string; durationMs: number; /** How long the clip is once decoded, where the engine says. */ audioMs?: number }> {
  const res = await sttFetch('/api/stt/draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audio: audioBase64, format, language, ...(final ? { final } : {}) }),
    signal: signal ?? deadlineSignal(20_000),
  });
  if (!res.ok) throw new SttDraftError(res.status, `draft transcription failed: ${res.status}${await refusalWords(res)}`);
  return res.json();
}

/** The server's own words for a refusal, as `: words` (`error` is text, or `{ message }` on the v1 routes); empty when it sent none: the status is enough. */
async function refusalWords(res: Response): Promise<string> {
  try {
    const error: unknown = (await res.json())?.error;
    const words = typeof error === 'string' ? error : (error as { message?: unknown } | null)?.message;
    return typeof words === 'string' && words ? `: ${words}` : '';
  } catch { return ''; }
}

/**
 * The words of a short clip that is never the user's message (voice mode's stop word), written
 * by the user's own engine only: this route refuses a hosted engine, which would bill for a
 * clip per noise in the room, and keeps nothing. With them, the language the engine says it read
 * the clip in (its own name for it, such as "English"), when the engine and the server say.
 * `language`: read as this one (an ISO code) instead of the one set for dictation, and written in it whatever
 * the engine would pick (`forceLanguage`: a language named without it is a hint, which an engine may leave to
 * its model as it does a dictation's). Rejects with SttDraftError.
 */
export async function ownEngineTranscribe(audioBase64: string, format: string, signal: AbortSignal, language?: string): Promise<{ text: string; language?: string }> {
  const res = await sttFetch('/api/v1/stt/draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Heard in the language set for dictation, as every take of the web is (the route itself takes no language from the settings),
    // and without the vocabulary as context: with it the engine writes nothing for a clip of one short word.
    body: JSON.stringify({ audio: audioBase64, format, configuredLanguage: true, noContext: true, ...(language ? { language, forceLanguage: true } : {}) }),
    signal,
  });
  if (!res.ok) throw new SttDraftError(res.status, `the clip was not read: ${res.status}${await refusalWords(res)}`);
  const data = await res.json() as { text?: string; language?: unknown };
  return { text: data.text ?? '', ...(typeof data.language === 'string' && data.language ? { language: data.language } : {}) };
}

/**
 * Ask the server to load the STT engine now, so it happens while the user is
 * still talking rather than in front of the first draft. Fire-and-forget.
 */
export function warmupStt(): void {
  void fetch('/api/stt/warmup', { method: 'POST' }).catch(() => {});
}

/**
 * Persist a finished recording plus the text the client already assembled from
 * committed segments — no server-side transcription. Keeps the recordings
 * history/Redo working when the final text never went through /transcribe.
 */
export async function saveRecording(
  audioBase64: string,
  format: string,
  text: string,
  language?: string,
  /** The final pass failed: stored beside the audio so history can say why. */
  error?: string,
  /** The page it was said on, and what the engine took, kept with the recording. */
  origin: { surface?: string; durationMs?: number } = {},
): Promise<{ recordingId: string; debugAudioPath: string }> {
  const res = await sttFetch('/api/stt/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audio: audioBase64, format, text, language, ...(error ? { error } : {}), ...origin }),
    signal: deadlineSignal(30_000),
  });
  if (!res.ok) throw new Error(`save recording failed: ${res.status}`);
  return res.json();
}

// ── Vocabulary ──

export function fetchVocab(): Promise<{ words: string[]; path: string }> {
  return apiGet<{ words: string[]; path: string }>('/api/stt/vocab');
}

export function addVocabWord(word: string): Promise<{ added: boolean; word: string; reason?: string }> {
  return apiPost<{ added: boolean; word: string; reason?: string }>('/api/stt/vocab', { word });
}

export function fetchSttStatus(): Promise<SttStatus> {
  return apiGet<SttStatus>('/api/stt/status');
}

/** Start the voice model install now (after picking Qwen, or after a failure). */
export function retryQwenSetup(): Promise<{ setup: QwenSetupStatus }> {
  return apiPost<{ setup: QwenSetupStatus }>('/api/stt/qwen-setup/retry', {});
}

// ── Voice recording history (server-side, survives lost responses) ──

export function fetchRecordings(limit = 20): Promise<{ recordings: VoiceRecording[] }> {
  return apiGet<{ recordings: VoiceRecording[] }>(`/api/stt/recordings?limit=${limit}`);
}

/** Re-transcribe a stored recording server-side (audio read from disk). */
export function retranscribeRecording(id: string, language?: string): Promise<TranscribeResult> {
  return apiPost<TranscribeResult>(
    `/api/stt/recordings/${encodeURIComponent(id)}/transcribe`,
    { language },
    { timeoutMs: FINAL_PASS_TIMEOUT_MS },
  );
}

export function fetchSttDetection(): Promise<DetectionResult> {
  return apiGet<DetectionResult>('/api/stt/detect');
}

/**
 * Start a setup action (brew install, Python env, model download) via SSE and
 * call onEvent for each event as it arrives. Without a signal the call gives up
 * after an hour (the longest step, the Qwen3-ASR download, allows 60 minutes).
 */
export async function startSetup(
  action: string,
  params: Record<string, string>,
  onEvent: (event: SetupEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await sttFetch('/api/stt/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
    signal: signal ?? deadlineSignal(3_600_000),
  });

  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = await res.json();
      if (data.error) message = data.error;
    } catch { /* use statusText */ }
    onEvent({ type: 'error', message });
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    onEvent({ type: 'error', message: 'No response body' });
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // Parse SSE lines
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? ''; // Keep incomplete last line

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try {
          const event = JSON.parse(line.slice(6)) as SetupEvent;
          onEvent(event);
        } catch { /* skip malformed */ }
      }
    }
  }

  // Process any remaining buffer
  if (buffer.startsWith('data: ')) {
    try {
      const event = JSON.parse(buffer.slice(6)) as SetupEvent;
      onEvent(event);
    } catch { /* skip */ }
  }
}

export function autoConfigStt(): Promise<AutoConfigResult> {
  return apiPost<AutoConfigResult>('/api/stt/auto-config');
}

export function deleteModel(name: string): Promise<void> {
  return apiDelete(`/api/stt/models/${encodeURIComponent(name)}`);
}

export function activateModel(model: string, engine?: 'whisper-cpp' | 'whisper-server'): Promise<{ activated: string; path: string }> {
  return apiPost<{ activated: string; path: string }>('/api/stt/activate-model', { model, engine });
}

// ── Sherpa-onnx model catalog ──────────────────────────

export interface SherpaModelCatalogEntry {
  name: string;
  displayName: string;
  modelType: 'sense_voice' | 'whisper' | 'paraformer';
  description: string;
  languageNote: string;
  sizeBytes: number;
}

export const SHERPA_MODEL_CATALOG: SherpaModelCatalogEntry[] = [
  { name: 'sense-voice-zh-en', displayName: 'SenseVoice (zh/en/ja/ko)', modelType: 'sense_voice', description: 'Best multilingual, fast & accurate', languageNote: 'zh, en, ja, ko, yue', sizeBytes: 84_000_000 },
  { name: 'paraformer-zh', displayName: 'Paraformer (Chinese)', modelType: 'paraformer', description: 'Fast Chinese transcription', languageNote: 'Chinese', sizeBytes: 232_000_000 },
  { name: 'whisper-tiny.en', displayName: 'Whisper Tiny (English)', modelType: 'whisper', description: 'Tiny English-only, very fast', languageNote: 'English only', sizeBytes: 60_000_000 },
  { name: 'whisper-base.en', displayName: 'Whisper Base (English)', modelType: 'whisper', description: 'Good English accuracy', languageNote: 'English only', sizeBytes: 120_000_000 },
];

export function activateSherpaModel(model: string): Promise<{ activated: string; path: string; modelType: string }> {
  return apiPost<{ activated: string; path: string; modelType: string }>('/api/stt/activate-sherpa', { model });
}

export function deleteSherpaModel(name: string): Promise<void> {
  return apiDelete(`/api/stt/sherpa-models/${encodeURIComponent(name)}`);
}

export function fetchSherpaModels(): Promise<{ models: { name: string; dirName: string; path: string }[] }> {
  return apiGet<{ models: { name: string; dirName: string; path: string }[] }>('/api/stt/sherpa-models');
}

/** Qwen3-ASR, the MLX engine's default model (mirrors DEFAULT_MLX_MODEL on the server). */
export const DEFAULT_MLX_MODEL = 'mlx-community/Qwen3-ASR-1.7B-8bit';
export const MLX_MODEL = {
  name: DEFAULT_MLX_MODEL,
  displayName: 'Qwen3-ASR 1.7B (8-bit)',
  // The hub repo's total (2,467,859,030 bytes), shown as the 2.3 GB it takes on disk.
  sizeLabel: '2.3 GB',
  description: 'Chinese, English and mixed speech',
} as const;

/** Known model catalog — mirrored from server for UI display */
export const MODEL_CATALOG: ModelCatalogEntry[] = [
  { name: 'ggml-tiny', displayName: 'Tiny', label: 'Tiny (75 MB)', filename: 'ggml-tiny.bin', sizeBytes: 75_000_000, description: 'Fastest, basic accuracy', languageNote: 'Multilingual' },
  { name: 'ggml-tiny.en', displayName: 'Tiny (English)', label: 'Tiny English (75 MB)', filename: 'ggml-tiny.en.bin', sizeBytes: 75_000_000, description: 'Fastest, English optimized', languageNote: 'English only' },
  { name: 'ggml-base', displayName: 'Base', label: 'Base (142 MB)', filename: 'ggml-base.bin', sizeBytes: 142_000_000, description: 'Fast, good for general use', languageNote: 'Multilingual' },
  { name: 'ggml-base.en', displayName: 'Base (English)', label: 'Base English (148 MB)', filename: 'ggml-base.en.bin', sizeBytes: 148_000_000, description: 'Fast, English optimized', languageNote: 'English only' },
  { name: 'ggml-small', displayName: 'Small', label: 'Small (466 MB)', filename: 'ggml-small.bin', sizeBytes: 466_000_000, description: 'Good accuracy, balanced speed', languageNote: 'Multilingual' },
  { name: 'ggml-small.en', displayName: 'Small (English)', label: 'Small English (466 MB)', filename: 'ggml-small.en.bin', sizeBytes: 466_000_000, description: 'Good accuracy, English optimized', languageNote: 'English only' },
  { name: 'ggml-medium', displayName: 'Medium', label: 'Medium (1.5 GB)', filename: 'ggml-medium.bin', sizeBytes: 1_500_000_000, description: 'Balanced speed and accuracy', languageNote: 'Multilingual' },
  { name: 'ggml-medium.en', displayName: 'Medium (English)', label: 'Medium English (1.5 GB)', filename: 'ggml-medium.en.bin', sizeBytes: 1_500_000_000, description: 'Balanced speed and accuracy, English optimized', languageNote: 'English only' },
  { name: 'ggml-large-v2', displayName: 'Large v2', label: 'Large v2 (3 GB)', filename: 'ggml-large-v2.bin', sizeBytes: 3_000_000_000, description: 'High accuracy, slower', languageNote: 'Multilingual' },
  { name: 'ggml-large-v3-turbo', displayName: 'Large v3 Turbo', label: 'Large v3 Turbo (1.6 GB)', filename: 'ggml-large-v3-turbo.bin', sizeBytes: 1_600_000_000, description: 'Best accuracy, distilled for speed', languageNote: 'Multilingual' },
];
