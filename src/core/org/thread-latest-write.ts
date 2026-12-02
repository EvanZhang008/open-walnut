/**
 * The two titles of a thread as the store writes them (experiment threads_reply_is_card; the reader
 * of the width is lib/thread-latest.ts). Called by threads-model.ts updateThread, so every door that
 * writes a thread (a card line, a status answer, the thread_update op) keeps one rule:
 *  - `latest`, the one line of what is newest, is written cut to LATEST_MAX width units (a card
 *    line's own over-long one is told so after the turn: reply-card-told.ts `latest`), with its time; a
 *    write that only moves it is no news (its change time and its writer stay, so his list does not
 *    re-sort each turn); a write that changes the description and gives none removes it (threads-model.ts
 *    setReply), so the card falls back on the new description's first sentence, never an old line over new words;
 *  - the subject (`title`) a session gives is taken once per thread (`titleTaken`); later ones are
 *    not written (their caller tells the session to put what is new in `latest`). His own rename,
 *    a split and a merge change it as before.
 * Off: nothing here writes, and every title goes on as before. Pure but for the switch.
 */
import { cutToWidth, LATEST_MAX } from '../../lib/thread-latest.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';

/** What a session is told when its second title for a thread was not written. */
export const TITLE_KEPT = 'Walnut keeps the subject a thread was first given, so a new title is not written: put what is new in latest="..." (one short line), and the rest in the reply itself.';

/** The latest line a write gives, cut to the cap; '' clears it. Nothing changes when it says what it says already. Pure. */
export function applyLatest(next: OrgThread, cur: OrgThread, latest: string | undefined, at: string): void {
  if (latest === undefined) return;
  const line = latest.trim() ? cutToWidth(latest, LATEST_MAX) : '';
  // The same line again (a new description took it off: setReply): it stays, with its own time.
  if (line === (cur.latest ?? '')) { if (line) { next.latest = line; if (cur.latest_at) next.latest_at = cur.latest_at; } return; }
  if (line) { next.latest = line; next.latest_at = at; } else { delete next.latest; delete next.latest_at; }
}

/** A session's title for this thread is not written: the switch is on and the thread's subject was taken already. Pure but for the switch. */
export function titleKept(cur: Pick<OrgThread, 'titleTaken'>, by: ThreadWriter): boolean {
  return by !== 'human' && replyIsCardNow() && !!cur.titleTaken;
}

/** A session's title was written: the subject is taken from now on (with the switch on). Pure but for the switch. */
export function noteTitleTaken(next: OrgThread, by: ThreadWriter, at: string): void {
  if (by !== 'human' && replyIsCardNow()) next.titleTaken = at;
}

const SKIP = new Set(['latest', 'latest_at', 'updatedAt', 'by']);

/** Whether `next` differs from `cur` only in its latest line (and who wrote last). Pure. */
export function onlyLatestMoved(cur: OrgThread, next: OrgThread): boolean {
  if ((cur.latest ?? '') === (next.latest ?? '')) return false;
  const a = cur as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !SKIP.has(k)));
  return [...keys].every((k) => a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
