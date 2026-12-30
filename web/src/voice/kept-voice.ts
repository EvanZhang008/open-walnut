/**
 * The voice of a message sent before its words were ready (api/kept-writes.ts `voice`): the clip is
 * kept in this browser from the press until its words went with the message, so whoever sent it can
 * go on at once and nothing said is lost.
 *
 *  - The write names the clip by a key; the clip itself is in the browser's own storage (a write is
 *    kept in localStorage, which holds no audio) and in this page's memory.
 *  - A pass already under way as Send was pressed is waited for, not run a second time.
 *  - Walnut away: the write waits and is tried again. An engine that could not hear it, or heard no
 *    words, ends it as VoiceUnheard: the clip stays, for Play, Try again and typing it instead.
 *  - The server names the recording it kept: hearing it again then needs no upload.
 *
 * voice/unheard-takes.ts keeps what was said to nobody in particular (a voice conversation), and
 * hands it to Recent recordings; a clip here belongs to one message and leaves with it.
 */
import { retranscribeRecording, transcribeAudio, type TranscribeResult } from '@/api/stt';
import { isTransientUploadError } from '@/api/upload-retry';
import { createKeyedIdbStore } from '@/cache/keyed-idb-store';
import { wordsBetween } from '@/utils/dictation-landing';
import { log } from '@/utils/log';
import { randomId } from '@/utils/random-id';

/** A recording taken off its mic, on its way to being words. */
export interface VoiceClip {
  blob: Blob;
  format: string;
  language?: string;
  /** The id its parts were uploaded under while it recorded (stt-take-ahead.ts). */
  take?: string;
  secs: number;
  /** The pass already hearing it. */
  hearing?: Promise<TranscribeResult>;
}

/** What a kept write says of its voice. */
export interface KeptVoice {
  clip: string;
  format: string;
  language?: string;
  take?: string;
  secs: number;
  /** The server has the recording, under this id. */
  recordingId?: string;
  /** The box's text around the place the words go in. */
  before: string;
  after: string;
  /** What stands for its words in the write (voice/said-now.ts); none: the body's `text` is the whole message. */
  mark?: string;
}

/** It could not be made words, and trying the same again by itself would not help. `message` is for the person. */
export class VoiceUnheard extends Error {}

/** English UI text. */
export const NO_WORDS = 'No words were heard in it.';
export const CLIP_GONE = 'The recording is no longer in this browser.';

interface StoredClip { blob: Blob; updatedAt: number }
/** No age ends one: it leaves with its message, or as the person says so. */
export const clipStore = createKeyedIdbStore<StoredClip>({ dbName: 'walnut-kept-voice', storeName: 'clips', maxRecords: 100 });
/** This page's own, for a browser that stores none (private browsing), and the pass that hears it. */
const here = new Map<string, { blob: Blob; hearing?: Promise<TranscribeResult> }>();

/** Keep `clip` for a message whose text is `before`, its words, `after`. */
export async function keepVoice(clip: VoiceClip, before: string, after: string): Promise<KeptVoice> {
  const key = randomId();
  here.set(key, { blob: clip.blob, ...(clip.hearing ? { hearing: clip.hearing } : {}) });
  // Heard by whoever asks for its words; a failure before that is not an unhandled one.
  void clip.hearing?.catch(() => {});
  await clipStore.housekeep();
  await clipStore.put(key, { blob: clip.blob, updatedAt: Date.now() });
  return {
    clip: key, format: clip.format, secs: clip.secs, before, after,
    ...(clip.language ? { language: clip.language } : {}), ...(clip.take ? { take: clip.take } : {}),
  };
}

/** The recording, to play it. */
export async function clipOf(voice: Pick<KeptVoice, 'clip'>): Promise<Blob | null> {
  return here.get(voice.clip)?.blob ?? (await clipStore.get(voice.clip))?.blob ?? null;
}

/** Its words went, or the person let it go. */
export async function dropVoice(voice: Pick<KeptVoice, 'clip'>): Promise<void> {
  here.delete(voice.clip);
  await clipStore.delete(voice.clip);
}

const storedId = (err: unknown): string | undefined => {
  const id = (err as { recordingId?: unknown } | null)?.recordingId;
  return typeof id === 'string' && id ? id : undefined;
};
const gone = (err: unknown): boolean => (err as { status?: unknown } | null)?.status === 404;

/**
 * The message's whole text, its voice made words. `stored` hears the server's id for the recording.
 * Throws VoiceUnheard when it cannot be, and the failure itself when Walnut was not there.
 */
export async function hearVoice(voice: KeptVoice, stored: (recordingId: string) => void): Promise<string> {
  const mine = here.get(voice.clip);
  const pass = mine?.hearing;
  if (mine) delete mine.hearing;
  let heard: TranscribeResult | null = null;
  try {
    if (pass) heard = await pass;
    else {
      if (voice.recordingId) heard = await retranscribeRecording(voice.recordingId, voice.language).catch((err: unknown) => { if (gone(err)) return null; throw err; });
      if (!heard) {
        const blob = await clipOf(voice);
        if (!blob) throw new VoiceUnheard(CLIP_GONE);
        heard = await transcribeAudio(blob, voice.format, voice.language, undefined, voice.take ? { take: voice.take } : {});
      }
    }
  } catch (err) {
    if (err instanceof VoiceUnheard) throw err;
    const id = storedId(err);
    if (id) stored(id);
    if (isTransientUploadError(err)) throw err;
    const why = err instanceof Error ? err.message : String(err);
    log.warn('stt', `a sent voice was not made words: ${why}`, { clip: voice.clip, recordingId: id ?? voice.recordingId });
    throw new VoiceUnheard(why);
  }
  if (heard.recordingId) stored(heard.recordingId);
  const words = heard.text.trim();
  if (!words) throw new VoiceUnheard(NO_WORDS);
  return wordsBetween(voice, words);
}

/** Tests: a page that ended (what is in the browser's storage stays). */
export function endVoicePageForTest(): void { here.clear(); }
