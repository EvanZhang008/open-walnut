/**
 * Voice recording store — the durable backbone of "voice input never loses data".
 *
 * Every /api/stt/transcribe call saves the raw audio to disk BEFORE the engine
 * runs, then writes the transcription result (or error) next to it. If the
 * browser drops the response (tab close, main-thread starvation aborting the
 * fetch), the text still exists here and the UI can list/re-insert/re-transcribe
 * it later via /api/stt/recordings.
 *
 * Layout:
 *   <WALNUT_HOME>/tmp/stt-recordings/<iso-ts>.<format>   raw audio
 *   <WALNUT_HOME>/tmp/stt-recordings/<iso-ts>.json       metadata + result/error
 *
 * Under tmp/ because these are machine-local binary blobs (kept within the
 * stt.keep_recordings limits, voice-retention.ts): never worth syncing. The old
 * location was `homedir()/.open-walnut/stt-debug` — a hardcoded home that
 * ignored WALNUT_HOME, so test runs and ephemeral child servers wrote into the
 * REAL user directory. tmp/ is gitignored, so nothing here reaches sync.
 * Pre-existing stt-debug/ dirs are left alone (also gitignored); old recordings
 * simply stop being listed.
 */

import { mkdir, writeFile, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { TMP_DIR } from '../../constants.js';
import { VOICE_CONVERSATION_SOURCE } from './open-mics.js';
import type { SttResult } from './types.js';

// Computed lazily (not at module load) so a test that redirects WALNUT_HOME
// — or mocks constants.js — is honoured rather than frozen at import time.
function dir(): string {
  return join(TMP_DIR, 'stt-recordings');
}
// IDs are the ISO-timestamp basename (colons/dots → dashes). Strict allowlist —
// these become file paths, so anything else would be a traversal vector.
const ID_RE = /^[0-9A-Za-z-]+$/;
const AUDIO_EXTS = ['webm', 'mp4', 'ogg', 'wav', 'mp3', 'm4a', 'flac'];

/** Shadow (secondary) engine outcome — text or error, never both. */
export interface SecondaryResult {
  engine: string;
  text?: string;
  durationMs?: number;
  error?: string;
}

export interface RecordingMeta {
  id: string;
  timestamp: string;
  format: string;
  language: string;
  audioSizeBytes: number;
  /** Name of the engine that produced `result` (e.g. "mlx", "whisper-server") */
  engine?: string;
  /** Present when transcription succeeded */
  result?: SttResult;
  /** Present when the engine threw */
  error?: string;
  /** Present when a shadow engine (stt.secondary_engine) also ran */
  secondary?: SecondaryResult;
  /** Where the dictation came from: the page it was made on, and the browser or app. */
  surface?: string;
  userAgent?: string;
}

export function recordingsDir(): string {
  return dir();
}

let lastTaken = 0;
/** The time a recording is named by: two saved in the same millisecond get two names, never one file. */
function takenAt(): Date {
  lastTaken = Math.max(Date.now(), lastTaken + 1);
  return new Date(lastTaken);
}

/** Persist raw audio before transcription. Returns the recording id + path. */
export async function saveRecordingAudio(
  audioBase64: string,
  format: string,
): Promise<{ id: string; audioPath: string }> {
  await mkdir(dir(), { recursive: true });
  const id = takenAt().toISOString().replace(/[:.]/g, '-');
  const audioPath = join(dir(), `${id}.${format}`);
  await writeFile(audioPath, Buffer.from(audioBase64, 'base64'));
  return { id, audioPath };
}

/**
 * Write (or overwrite) the metadata/result JSON for a recording.
 * Returns the stamped timestamp — the epoch token a later shadow merge must
 * present so it can't attach to a NEWER primary result (Redo re-runs).
 */
export async function writeRecordingResult(
  id: string,
  meta: Omit<RecordingMeta, 'id' | 'timestamp'> & { timestamp?: string },
): Promise<string> {
  if (!ID_RE.test(id)) throw new Error(`Invalid recording id: ${id}`);
  await mkdir(dir(), { recursive: true });
  const stamped = { timestamp: new Date().toISOString(), ...meta };
  await writeFile(join(dir(), `${id}.json`), JSON.stringify(stamped, null, 2));
  void import('./voice-retention.js').then((m) => m.scheduleVoiceRetention(), () => {});
  if (meta.result?.text) void import('./learn-from-sends.js').then((m) => m.noteDictation(meta.result!.text, Date.now(), { kind: 'recording', id }), () => {});
  return stamped.timestamp;
}

/**
 * Merge a shadow engine's result into an existing recording's metadata.
 * Read-merge-write (not overwrite): the shadow runs AFTER the primary result
 * was written, and must never clobber it. No-op if the metadata JSON is
 * missing/unreadable — a shadow result without its primary recording is noise.
 *
 * `expectTimestamp` (the token writeRecordingResult returned) makes the merge
 * epoch-safe: if the recording was re-written since (a Redo re-ran the primary),
 * this stale shadow silently drops instead of attaching to the wrong result.
 */
export async function writeRecordingSecondary(
  id: string,
  secondary: SecondaryResult,
  expectTimestamp?: string,
): Promise<void> {
  if (!ID_RE.test(id)) throw new Error(`Invalid recording id: ${id}`);
  const path = join(dir(), `${id}.json`);
  let existing: Record<string, unknown>;
  try {
    existing = JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    return;
  }
  if (expectTimestamp && existing.timestamp !== expectTimestamp) return;
  await writeFile(path, JSON.stringify({ ...existing, secondary }, null, 2));
}

/** A recording id is its ISO time with `:` and `.` as `-`: that time, or undefined for another id. */
export function recordingIdTime(id: string): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(id);
  return m ? `${m[1]}:${m[2]}:${m[3]}.${m[4]}Z` : undefined;
}

function metaOf(id: string, raw: Partial<RecordingMeta>): RecordingMeta {
  return {
    id,
    timestamp: raw.timestamp ?? '',
    format: raw.format ?? 'webm',
    language: raw.language ?? 'auto',
    audioSizeBytes: raw.audioSizeBytes ?? 0,
    engine: raw.engine ?? undefined,
    result: raw.result ?? undefined,
    error: raw.error ?? undefined,
    secondary: raw.secondary ?? undefined,
    surface: raw.surface ?? undefined,
  };
}

/** One recording's metadata, or null when it has none (or it does not parse). */
export async function getRecordingMeta(id: string): Promise<RecordingMeta | null> {
  if (!ID_RE.test(id)) return null;
  try {
    return metaOf(id, JSON.parse(await readFile(join(dir(), `${id}.json`), 'utf-8')));
  } catch {
    return null;
  }
}

/** The share of a list that voice mode's recordings with no words may take while there are others: every noise over a spoken answer leaves one. */
const WORDLESS_SHARE = 0.5;
/** No more files than this are read for each place in the list. */
const READ_PER_PLACE = 10;

/** Heard in voice mode, whose mic is always open, and no word found in it: a noise, or someone not understood. (A dictation is somebody who meant to speak.) */
const wordless = (meta: RecordingMeta) => meta.surface === VOICE_CONVERSATION_SOURCE && !meta.error && !!meta.result && !meta.result.text.trim() && !meta.secondary?.text?.trim();

/** List recent recordings, newest first. Voice mode's with no words never take more than half of it from the others. */
export async function listRecordings(limit = 20): Promise<RecordingMeta[]> {
  let files: string[];
  try {
    files = await readdir(dir());
  } catch {
    return [];
  }
  // JSON basenames are ISO timestamps → lexicographic sort == chronological.
  const jsonFiles = files.filter(f => f.endsWith('.json')).sort().reverse().slice(0, limit * READ_PER_PLACE);
  const most = Math.ceil(limit * WORDLESS_SHARE);
  const out: RecordingMeta[] = [], more: RecordingMeta[] = [];
  let noWords = 0;
  for (const jf of jsonFiles) {
    if (out.length === limit) break;
    // Unreadable metadata is skipped.
    const meta = await getRecordingMeta(jf.slice(0, -5));
    if (!meta) continue;
    if (wordless(meta) && ++noWords > most) more.push(meta);
    else out.push(meta);
  }
  // Too few with words to fill the list: it is as long as ever.
  return [...out, ...more.slice(0, limit - out.length)].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** Where a recording's audio file is, with its format, or null. */
export async function recordingAudioPath(id: string): Promise<{ path: string; format: string } | null> {
  if (!ID_RE.test(id)) return null;
  let files: string[];
  try {
    files = await readdir(dir());
  } catch {
    return null;
  }
  const audioFile = files.find(f =>
    f.startsWith(`${id}.`) && AUDIO_EXTS.includes(f.slice(id.length + 1)));
  return audioFile ? { path: join(dir(), audioFile), format: audioFile.slice(id.length + 1) } : null;
}

/** Read a recording's audio back as base64 (for re-transcription). */
export async function readRecordingAudio(
  id: string,
): Promise<{ audio: string; format: string } | null> {
  const found = await recordingAudioPath(id);
  if (!found) return null;
  const buf = await readFile(found.path);
  return { audio: buf.toString('base64'), format: found.format };
}

/** Every recording with its size, for retention (voice-retention.ts). */
export async function inventoryRecordings(): Promise<Array<{ id: string; bytes: number; modifiedMs: number }>> {
  let files: string[];
  try {
    files = await readdir(dir());
  } catch {
    return [];
  }
  const byId = new Map<string, { id: string; bytes: number; modifiedMs: number }>();
  for (const file of files) {
    const dot = file.indexOf('.');
    const id = dot > 0 ? file.slice(0, dot) : '';
    if (!id || !ID_RE.test(id)) continue;
    const info = await stat(join(dir(), file)).catch(() => null);
    if (!info) continue;
    const entry = byId.get(id) ?? { id, bytes: 0, modifiedMs: 0 };
    entry.bytes += info.size;
    entry.modifiedMs = Math.max(entry.modifiedMs, info.mtimeMs);
    byId.set(id, entry);
  }
  return [...byId.values()];
}

/** Remove a recording's audio and metadata. */
export async function discardRecording(id: string): Promise<void> {
  if (!ID_RE.test(id)) return;
  for (const file of await readdir(dir()).catch(() => [] as string[])) {
    if (file.startsWith(`${id}.`)) await unlink(join(dir(), file)).catch(() => {});
  }
}
