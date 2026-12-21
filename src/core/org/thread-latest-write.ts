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
import { cutToWidth, LATEST_MAX, oneLineOf } from '../../lib/thread-latest.js';
import { cutEnd, headOutOfMarkup } from '../text-cut.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { explicitOpenNow } from './thread-agent-files-switch.js';
import { THREAD_DESCRIPTION_MAX } from './threads-model-facts.js';
import { clipTo } from './thread-answer-max.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';

/** What a session is told when its second title for a thread was not written. */
export const TITLE_KEPT = 'Walnut keeps the subject a thread was first given, so a new title is not written: put what is new in latest="..." (one short line), and the rest in the reply itself.';

/** The latest line a write gives, cut to the cap; '' clears it. Nothing changes when it says what it says already. Pure. */
export function applyLatest(next: OrgThread, cur: OrgThread, latest: string | undefined, at: string): void {
  if (latest === undefined) return;
  const line = latest.trim() ? cutToWidth(latest, LATEST_MAX) : '';
  // The same line again: it stays. Over new words (a new description took it off: setReply) it is said
  // of them, so it takes this write's time, or the card reads it as older than they are and drops it
  // (thread-reply-card-model.ts latestLine; 2026-12-10 live slot review, M3b); else it keeps its own.
  if (line === (cur.latest ?? '')) {
    if (line) { next.latest = line; const over = next.replyAt !== cur.replyAt; if (over) next.latest_at = at; else if (cur.latest_at) next.latest_at = cur.latest_at; }
    return;
  }
  if (line) { next.latest = line; next.latest_at = at; } else { delete next.latest; delete next.latest_at; }
  // threads_explicit_open: whether this write cut it, kept beside it (thread-label-check.ts tldrCut).
  if (line && explicitOpenNow()) next.latestCut = line !== oneLineOf(latest); else delete next.latestCut;
}

/** A write's description (OrgThread.description, threads_explicit_open), cut to its cap; '' clears it; undefined leaves it. Mutates `next`. Pure. */
export function applyDescription(next: OrgThread, description: string | undefined): void {
  if (description === undefined) return;
  if (description.trim()) next.description = clipTo(description, THREAD_DESCRIPTION_MAX); else delete next.description;
}

/**
 * threads_explicit_open: a node's write of a closed thread's TL;DR and description alone (`latest`,
 * `description`, nothing else) goes on whoever closed it, as the thread's own label: it reopens
 * nothing, moves no state, says nothing new to him (2026-12-18: of 56 closed threads of one task,
 * 1 held its own line, and every rule of a closed card refused the node's write of one). A thread
 * merged or moved away lives on elsewhere and is written there. Pure but for the switch.
 */
export function closedLabelOnly(cur: OrgThread, patch: { latest?: unknown; description?: unknown } & Record<string, unknown>, by: ThreadWriter): boolean {
  if (!explicitOpenNow() || by === 'human' || !cur.closed || cur.movedTo) return false;
  return labelKeysOnly(patch);
}
const labelKeysOnly = (patch: Record<string, unknown>): boolean => {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined && patch[k] !== null);
  return keys.length > 0 && keys.every((k) => k === 'latest' || k === 'description');
};

/**
 * The thread a node's write of only a TL;DR or description names: a thread merged into another is its own card in his
 * closed list ("Merged into ..."), so the write is its own label, never the thread it went into, which every other
 * write of a merged id reaches (threadIdNow). Undefined: resolve the id as usual. mug2hgcj-8252 2026-12-18: 22 such
 * writes for merged threads overwrote 8 open parents' TL;DRs. Pure.
 */
export function labelOwnId(file: Pick<ThreadsFile, 'threads'>, id: string, body: Record<string, unknown>, by: ThreadWriter): string | undefined {
  if (!explicitOpenNow() || by === 'human' || !labelKeysOnly(body)) return undefined;
  const t = file.threads.find((x) => x.id === id);
  return t?.closed && t.mergedInto && !t.movedTo ? id : undefined;
}

/** That write: the TL;DR and the description, its change time and close kept (no news). Pure. */
export function writeClosedLabel(cur: OrgThread, patch: { latest?: string; description?: string }, at: string): OrgThread {
  const next = { ...cur };
  applyLatest(next, cur, patch.latest, at);
  applyDescription(next, patch.description);
  return next;
}

/**
 * threads_explicit_open: a node's close by a call (not a card line, which carries its latest= anyway)
 * of a thread with no TL;DR names one, so every closed thread keeps a line of its own: the refusal
 * says how, or null. Walnut's own closes and his are never held. Pure but for the switch.
 */
export function closeNeedsTldr(cur: OrgThread, patch: { close?: unknown; latest?: unknown }, by: ThreadWriter, opts: { line?: boolean; author?: boolean }): string | null {
  if (!explicitOpenNow() || !patch.close || by === 'human' || opts.line || (by === 'agent' && !opts.author) || cur.closed) return null;
  if (cur.latest?.trim() || (typeof patch.latest === 'string' && patch.latest.trim())) return null;
  return `Thread ${cur.id} has no TL;DR yet: close it with its tldr in the same call (one line: what it was and how it ended).`;
}

/** Where a head may end: a line's end, or a sentence's (a CJK full stop too). */
const HEAD_END = /\n|[.!?](?=\s)|\u3002/g;

/**
 * The head of a reply's part that `reply` holds (threads_reply_is_card): the part itself when it
 * fits `max`, else its opening (never half a character, a tag or a code fence: text-cut.ts) cut at
 * the last line or sentence end in reach, or a word's end when none is past half of it, with an
 * ellipsis; at most `max` UTF-16 units, as `reply` counts. Pure.
 */
export function replyHead(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = headOutOfMarkup(text.slice(0, cutEnd(text, max - 1)));
  let end = -1;
  for (const m of room.matchAll(HEAD_END)) end = m.index! + (m[0] === '\n' ? 0 : 1);
  if (end < room.length / 2) { const space = Math.max(room.lastIndexOf(' '), room.lastIndexOf('\n')); end = space > room.length / 2 ? space : room.length; }
  return `${room.slice(0, end).trimEnd()}\u2026`;
}

/**
 * A session's title for this thread is not written: the switch is on, the thread's subject was taken
 * already, and the title is neither the one it holds (sent again, nothing to tell) nor its first one
 * (`titleFirst`, trimmed: a node putting back a subject a later title replaced wrongly). The one rule
 * of every door (threads-model.ts updateThread, the thread_update route). Pure but for the switch.
 */
export function titleKept(cur: Pick<OrgThread, 'title' | 'titleTaken' | 'titleFirst'>, by: ThreadWriter, title: string): boolean {
  if (by === 'human' || !replyIsCardNow() || !cur.titleTaken) return false;
  const t = title.trim();
  return t !== cur.title.trim() && t !== (cur.titleFirst ?? '').trim();
}

/**
 * A session's title was written: the subject is taken from now on (with the switch on). The first
 * time, its title is kept as `titleFirst` and the time as `titleTaken`; later (the same or the first
 * title put back) both stay. Pure but for the switch.
 */
export function noteTitleTaken(next: OrgThread, by: ThreadWriter, at: string): void {
  if (by === 'human' || !replyIsCardNow() || next.titleTaken) return;
  next.titleTaken = at;
  next.titleFirst = next.title;
}

const SKIP = new Set(['latest', 'latest_at', 'latestCut', 'updatedAt', 'by']);

/** Whether `next` differs from `cur` only in its latest line (and who wrote last). Pure. */
export function onlyLatestMoved(cur: OrgThread, next: OrgThread): boolean {
  if ((cur.latest ?? '') === (next.latest ?? '')) return false;
  const a = cur as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !SKIP.has(k)));
  return [...keys].every((k) => a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/**
 * The latest line says what is newest under the state it was written with: a write that moves a
 * thread's state and gives no line of its own takes the old one off, so a working or Done card never
 * keeps a decision's "Needs you" line (review round 1, S3 and 1b). One rule for every door (a
 * patch, his message filed in a thread, a moved copy meeting what was written meanwhile, a merge, a
 * split), run on every write of the store (threads-store.ts mutateThreads); a write that gives a
 * line with the move stamps it (updateThread), so a line whose time did not move with the state is
 * the old one. A thread new to the file keeps what it came with. Off: no thread holds a latest line,
 * so nothing changes. Pure.
 */
export function latestFollowsState(before: ThreadsFile, after: ThreadsFile): ThreadsFile {
  // threads_explicit_open: `latest` is the thread's TL;DR, kept current by the node, never taken off by a state move.
  if (explicitOpenNow()) return after;
  const was = new Map(before.threads.map((t) => [t.id, t] as const));
  let moved = false;
  const threads = after.threads.map((t) => {
    const b = was.get(t.id);
    if (!t.latest || !b || b.state === t.state || t.latest_at !== b.latest_at) return t;
    moved = true;
    const { latest: _l, latest_at: _a, ...rest } = t;
    return rest as OrgThread;
  });
  return moved ? { ...after, threads } : after;
}
