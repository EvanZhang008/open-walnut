/**
 * A take whose box goes away while it is recorded or heard (another view, another task, a closed panel) is heard all the same, and
 * its words go in the draft the box wrote: in the box that shows this draft by then, else in the kept draft itself, so the next
 * such box has them. What it had shown of them as a live preview is replaced, not written twice. Until then that preview was all
 * that stayed, with no sign that the rest was missing.
 *
 * The clip is in this browser's own storage till its words have landed (kept-voice.ts). Walnut away: it is asked again. A reload
 * goes on with it. One that cannot be made words stays with the recordings, and the person is told. A draft the person let go of since
 * they spoke gets none: what was said for it is with the recordings alone.
 */
import { saveRecording } from '@/api/stt';
import { notifyAppUpdate } from '@/components/layout/useAppUpdateActions';
import { blobToBase64 } from '@/utils/blob-base64';
import { withLeftWords } from '@/utils/dictation-landing';
import { discardedAfter, shownDraft, writeDraft } from '@/utils/drafts';
import { log } from '@/utils/log';
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { clipOf, dropVoice, hearVoice, keepVoice, NO_WORDS, VoiceUnheard, type KeptVoice, type VoiceClip } from './kept-voice';

/** The preview of its words the box held as it went, and where; null: none. */
export type LeftPreview = { words: string; start: number } | null;
/** Puts the words in a box on the page; false: not now (an input method composes in it, its own take runs). */
export type LandsLeft = (words: string, shown: LeftPreview) => boolean;
interface Left { /** The draft its words go in; null: in none, the person's own text stands for them. */ key: string | null; shown: LeftPreview; voice: KeptVoice; /** When he began to speak. */ since: number }

const STORE = 'walnut.left-takes.v1', LOCK = 'walnut-left-take:';
const AGAIN_MS = [3_000, 10_000, 30_000, 60_000], REFUSED = 'It could not be put with the recordings. Walnut tries again when the page next opens.', BOX_BUSY_MS = 400;
const boxes = new Map<string, Set<LandsLeft>>();

/** A box that shows the draft `key` takes the words itself: its caret and what is typed in it stay. */
export function onLeftWords(key: string, lands: LandsLeft): () => void {
  const set = boxes.get(key) ?? new Set();
  boxes.set(key, set.add(lands));
  return () => { set.delete(lands); if (!set.size && boxes.get(key) === set) boxes.delete(key); };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const kept = (): Left[] => { try { const all: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]'); return Array.isArray(all) ? (all as Left[]) : []; } catch { return []; } };
/** Whether the browser's storage took it. */
const keep = (change: (all: Left[]) => Left[]): boolean => { try { const all = change(kept()); if (all.length) localStorage.setItem(STORE, JSON.stringify(all)); else localStorage.removeItem(STORE); return true; } catch { return false; } };
const forget = (x: Left): void => { keep((all) => all.filter((y) => y.voice.clip !== x.voice.clip)); void dropVoice(x.voice); };

async function land({ key, shown, since }: Left, words: string): Promise<void> {
  if (key === null) return;
  for (let set = boxes.get(key); set?.size && !discardedAfter(key, since); set = boxes.get(key)) {
    if ([...set].some((lands) => lands(words, shown))) return;
    await wait(BOX_BUSY_MS);
  }
  if (!discardedAfter(key, since)) writeDraft(key, withLeftWords(shownDraft(key), words, shown).text);
}

/** It cannot be made words: its recording goes with the others, unless the server has it. Where it is now, for the person. */
async function toRecordings(x: Left, why: string): Promise<string> {
  const blob = x.voice.recordingId ? null : await clipOf(x.voice);
  if (!x.voice.recordingId && !blob) return 'Its recording is no longer in this browser.';
  if (blob) await saveRecording(await blobToBase64(blob, 'audio blob'), x.voice.format, x.shown?.words ?? '', x.voice.language, why);
  return 'The recording is in Settings, Voice, Recent recordings.';
}

async function hear(x: Left): Promise<void> {
  for (let n = 0; ; n++) {
    try {
      await land(x, await hearVoice(x.voice, (id) => { x.voice.recordingId = id; keep((all) => all.map((y) => (y.voice.clip === x.voice.clip ? x : y))); }));
      log.info('stt', `the words of a take whose box went are heard (${x.voice.secs}s)`, { draftKey: x.key ?? undefined });
      break;
    } catch (err) {
      const why = err instanceof VoiceUnheard ? err.message : null;
      if (why === NO_WORDS && !x.shown) break;
      // Walnut away, or the recording could not be put with the others: both are tried again.
      const where = why === null ? null : await toRecordings(x, why).catch(() => (n > AGAIN_MS.length ? REFUSED : null));
      if (where === null) { await wait(AGAIN_MS[Math.min(n, AGAIN_MS.length - 1)]!); continue; }
      log.warn('stt', `a take whose box went was not made words: ${why}`, { draftKey: x.key ?? undefined, recordingId: x.voice.recordingId });
      notifyAppUpdate({ kind: 'operation-error', toastReason: 'failure', severity: 'error', persistent: false, dedupKey: `left-take:${x.voice.clip}`, title: 'Some of what you said could not be made words', body: where });
      if (where === REFUSED) return;
      break;
    }
  }
  forget(x);
}

/** One page has each: another page of this browser goes on with it only once this one is gone. */
async function own(x: Left, left: boolean): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) { if (!left) await hear(x); return; }
  await locks.request(LOCK + x.voice.clip, async () => { if (!left || kept().some((y) => y.voice.clip === x.voice.clip)) await hear(x); });
}

/** The box of the draft `key` went, and this take with it (`key` null: what the person made of its preview stands, and only the recording is kept). */
export async function keepLeftTake(key: string | null, clip: VoiceClip & { startedAt?: number }, shown: LeftPreview): Promise<void> {
  const since = clip.startedAt ?? Date.now() - clip.secs * 1000;
  const x: Left = { key, shown, voice: await keepVoice(clip, '', ''), since };
  // Not on the disk (storage off or full): then a reload would lose it, and is told so.
  const release = keep((all) => [...all, x]) ? undefined : holdUnsavedWork(() => ({ what: 'Words you said', where: 'A message box', lostOn: 'both' }));
  void own(x, false).finally(release);
}

/** What a page that ended left of them. Once a page. */
let resumed = false;
export function resumeLeftTakes(): void {
  if (resumed) return;
  resumed = true;
  for (const x of kept()) void own(x, true);
}
