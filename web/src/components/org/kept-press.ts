/**
 * What a page that ended left kept (api/kept-writes.ts), as the thread cards of this page show it: his
 * press goes from here, his words are not in their box as if never sent, and one the server refuses is
 * said on its card until he acts there again (kept beside it, so a reload says it too).
 */
import { forgetRefusals, keepRefusal, keepUnsent, keptWrites, notSentOf, resumeKeptWrites, TakenBack, type KeptEnd, type KeptWrite } from '@/api/kept-writes';
import '@/api/session-send';
import { wsClient } from '@/api/ws';
import { ApiError } from '@/api/api-error';
import { errorBodyCode } from '@/api/coming-back-codes';
import { draftKeysWith, draftSentBack, markDraftSent, readDraft, settleSentDraft, shownDraft, unmarkDraftSent } from '@/utils/drafts';
import { KEPT_ATTACHMENTS_PREFIX } from '@/utils/kept-attachments-key';
import type { OrgThreadSkip } from '@/api/org-threads';
import { log } from '@/utils/log';
import { QUESTION_CHANGED } from '../../../../src/core/org/box-ref';
import { SAYS_WHY } from './thread-follow-up-send';
import { readNothing } from './org-threads-state';
import { failureWords, LATE_WORDS, type WriteFailure } from './thread-write-failure';
import { wordsIn, wordsToField } from './words-taken-back';

/** The words one kept write carries, as each of its boxes keeps them. */
const wordsOf = (w: KeptWrite): string => { const b = w.body ?? {}; return String(b.message ?? b.text ?? b.freeText ?? '').trim(); };
interface HeldDraft { key: string; text: string; mark: number; /** The pictures kept beside the words, which go with them. */ files?: string }
/** The drafts whose words are on their way, by write: a box does not show them. */
const hidden = new Map<string, HeldDraft[]>();

const filesKey = (key: string): string => KEPT_ATTACHMENTS_PREFIX + key;
function takeFiles(key: string): string | undefined {
  try { const kept = localStorage.getItem(filesKey(key)) ?? undefined; localStorage.removeItem(filesKey(key)); return kept; } catch { return undefined; }
}
function putFilesBack(d: HeldDraft): void {
  try { if (d.files && localStorage.getItem(filesKey(d.key)) === null) localStorage.setItem(filesKey(d.key), d.files); } catch { /* storage off */ }
}

function hideWords(w: KeptWrite): void {
  const said = wordsOf(w);
  if (hidden.has(w.id) || !said || !w.drafts) return;
  // The draft is his words alone; the message may hold the option he pressed, or his files, in front of them.
  const keys = w.drafts.flatMap((of) => draftKeysWith(of).filter((k) => k === of || k.startsWith(`${of}:`))).filter((key) => { const text = readDraft(key).trim(); return !!text && said.endsWith(text); });
  hidden.set(w.id, keys.map((key) => { const text = readDraft(key), files = w.pictures || w.body?.imageRefs ? takeFiles(key) : undefined; return { key, text, mark: markDraftSent(key, text), ...(files ? { files } : {}) }; }));
}

const listeners = new Set<(node: string | undefined) => void>();
/** `fn` after a kept write of an earlier page was answered, with the node of its card. */
export function onRefusedLate(fn: (node: string | undefined) => void): void { listeners.add(fn); }

/** Why each thread's last late press was refused; read from the store once, then kept in step here. */
let refusals: Map<string, WriteFailure> | null = null;
function refusalsNow(): Map<string, WriteFailure> {
  // `other`: his words' own failures are said by their box, which may be gone with the question it answered.
  refusals ??= new Map(keptWrites().flatMap((w) => (w.refused && w.thread ? [[w.thread, { how: 'other', why: w.refused.why }] as const] : [])));
  return refusals;
}
/** A press of his an earlier page kept, which the server refused: said on its card. */
export const refusedLate = (thread: string): WriteFailure | null => refusalsNow().get(thread) ?? null;
/** He acts on the thread now: true when a late refusal was said there, which goes. */
export function actedOn(thread: string): boolean {
  // Another tab's too: it is kept for the next page.
  forgetRefusals(thread);
  return refusalsNow().delete(thread);
}

function lateWords(w: KeptWrite, err: unknown): string {
  // Which of his picks it was: the question he picked it on is gone from the card.
  const pick = w.body?.threadPick;
  if (typeof pick === 'string' && pick && (err instanceof Error && err.message === QUESTION_CHANGED)) return `Not sent: you picked "${pick}" while Walnut was away, and this asks you something else now.`;
  if (err instanceof Error && (SAYS_WHY.test(err.message) || err.message === LATE_WORDS)) return err.message;
  if (err instanceof ApiError && errorBodyCode(err.body) === 'thread_changed') return LATE_WORDS;
  return failureWords(err);
}
/** Why what he sent on `thread` last did not go, where the server said why. */
export function whyNotSent(thread: string): string {
  const last = notSentOf(thread), says = last && (last.err instanceof ApiError || (last.err instanceof Error && (SAYS_WHY.test(last.err.message) || last.err.message === LATE_WORDS)));
  return says ? lateWords(last.w, last.err) : 'Not sent. Try again.';
}

function ended(w: KeptWrite, end: KeptEnd): void {
  const drafts = hidden.get(w.id) ?? [];
  hidden.delete(w.id);
  // Taken, but the box he read was written anew meanwhile (`skipped`): it is his to read again.
  if (end.ok && w.method === 'PATCH' && readNothing((end.answer as { skipped?: OrgThreadSkip[] } | null)?.skipped, (w.body?.ack_answers as unknown[] | undefined)?.length ?? 1)) end = { ok: false, err: new Error(LATE_WORDS) };
  // A voice no engine heard stays kept with its recording, for him to try again (kept-writes.ts unheardWrites): no words of it go back to a box.
  if (end.ok || w.unheard) for (const d of drafts) settleSentDraft(d.key, d.text, d.mark);
  else {
    for (const d of drafts) {
      // Words typed there since stay, the refused ones in front of them.
      const typed = shownDraft(d.key);
      putFilesBack(d);
      unmarkDraftSent(d.key, d.mark);
      draftSentBack(d.key, d.text, d.mark, undefined, typed.trim() && typed.trim() !== d.text.trim() ? typed : undefined);
    }
    // He took it back himself: his words are in their field again, and there is nothing to tell him.
    const back = end.err instanceof TakenBack;
    // A pick alone leaves nothing behind: its question asks him again.
    const pickAlone = wordsIn(w).trim() === w.body?.threadPick && !w.pictures?.length && !w.body?.imageRefs;
    if (back && !drafts.length && wordsIn(w).trim() && !pickAlone && !wordsToField(w, undefined)) keepUnsent(w, 'Taken back');
    if (!back) {
      log.warn('kept-press', 'a press kept from an earlier page was refused', { id: w.id, threadId: w.thread, path: w.path, error: String(end.err) });
      const why = lateWords(w, end.err);
      if (w.thread) { keepRefusal(w, why); refusalsNow().set(w.thread, { how: 'other', why }); }
      tellHim({ id: w.id, why, said: typeof w.body?.threadPick === 'string' ? '' : wordsOf(w) });
    }
  }
  for (const fn of [...listeners]) fn(w.node);
}

/** One he made before this page that was refused: said in a notice too (LateRefusals.tsx), for its card may be out of sight, or a letter's. */
export interface LateRefusal { id: string; why: string; said: string }
let teller: ((r: LateRefusal) => void) | null = null;
const untold: LateRefusal[] = [];
function tellHim(r: LateRefusal): void { if (teller) teller(r); else untold.push(r); }
export function onLateRefusal(fn: (r: LateRefusal) => void): () => void {
  teller = fn;
  for (const r of untold.splice(0)) fn(r);
  return () => { if (teller === fn) teller = null; };
}

let started = false;
/** Once per page, as the console starts and before it draws a box; a pop-out leaves it to the console. */
export function startKeptPresses(): void {
  if (started) return;
  started = true;
  for (const w of keptWrites()) if (!w.refused) hideWords(w);
  resumeKeptWrites(ended);
  // A tab closed while this one was open leaves its own to this one.
  wsClient.onConnectionChange?.((state) => { if (state === 'connected') resumeKeptWrites(ended); });
}
