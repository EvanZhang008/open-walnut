/**
 * The two titles of a thread as the store writes them (experiment threads_reply_is_card; the reader
 * of the width is lib/thread-latest.ts). Called by threads-model.ts updateThread, so every door that
 * writes a thread (a card line, a status answer, the thread_update op) keeps one rule:
 *  - `latest`, the one line of what is newest, is written cut to LATEST_MAX width units (a card
 *    line's own over-long one is told so after the turn: reply-card-told.ts `latest`), with its time; a
 *    write that only moves it is no news (its change time and its writer stay, so his list does not
 *    re-sort each turn); a write that changes the description and gives none keeps it and takes off only its time
 *    (threads-model.ts setReply), and no write removes one but the node's own empty line;
 *  - the subject (`title`) is any writer's to change, as often as it likes (2026-12-21: freedom first).
 * Off: nothing here writes, and every title goes on as before. Pure but for the switch.
 */
import { cutToWidth, LATEST_MAX, oneLineOf } from '../../lib/thread-latest.js';
import { cutEnd, headOutOfMarkup } from '../text-cut.js';
import { THREAD_DESCRIPTION_MAX } from './threads-model-facts.js';
import { clipTo } from './thread-answer-max.js';
import { lineOver } from './thread-line-over.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';

/** The latest line a write gives, cut to the cap; '' clears it. Nothing changes when it says what it says already. Pure. */
export function applyLatest(next: OrgThread, cur: OrgThread, latest: string | undefined, at: string): void {
  if (latest === undefined) return;
  const line = latest.trim() ? cutToWidth(latest, LATEST_MAX) : '';
  // The same line again: it stays. Over new words (a new description took it off: setReply) it is said
  // of them, so it takes this write's time, or the card reads it as older than they are and drops it
  // (thread-reply-card-model.ts latestLine; 2026-12-10 live slot review, M3b). Nor is one said again after a decision
  // of his the line from before it (lineOver): the node means it now. Else it keeps its own time.
  if (line === (cur.latest ?? '')) {
    if (!line) return;
    next.latest = line;
    const anew = next.replyAt !== cur.replyAt || lineOver(cur);
    if (anew || cur.latest_at) { next.latest_at = anew ? at : cur.latest_at!; delete next.latestSaid; }
    return;
  }
  delete next.latestSaid;
  if (line) { next.latest = line; next.latest_at = at; } else { delete next.latest; delete next.latest_at; }
  // Whether this write cut it, kept beside it (thread-label-check.ts tldrCut).
  if (line) next.latestCut = line !== oneLineOf(latest); else delete next.latestCut;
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
 * merged or moved away lives on elsewhere and is written there. Pure.
 */
export function closedLabelOnly(cur: OrgThread, patch: { latest?: unknown; description?: unknown } & Record<string, unknown>, by: ThreadWriter): boolean {
  if (by === 'human' || !cur.closed || cur.movedTo) return false;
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
  if (by === 'human' || !labelKeysOnly(body)) return undefined;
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

const LATEST_KEYS = ['latest', 'latest_at', 'latestSaid', 'latestCut'];
const WORDS_KEYS = ['title', 'titled', 'titleHeld', 'description', 'descriptionBy'];

/** Whether `next` differs from `cur` in some of `keys` and in nothing else (but who wrote last, and when). Pure. */
function onlyThese(cur: OrgThread, next: OrgThread, keys: readonly string[]): boolean {
  const a = cur as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  const moved = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== 'updatedAt' && k !== 'by' && a[k] !== b[k] && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  return moved.length > 0 && moved.every((k) => keys.includes(k));
}

/** Whether `next` differs from `cur` only in its latest line, or in when it was said (and who wrote last). Pure. */
export const onlyLatestMoved = (cur: OrgThread, next: OrgThread): boolean => ((cur.latest ?? '') !== (next.latest ?? '') || cur.latest_at !== next.latest_at) && onlyThese(cur, next, LATEST_KEYS);

/** Whether `next` is `cur` with only its title or description in his words, or only its description in a node's: the card is tidied, nothing on it is news. Pure. */
export const onlyWordsMoved = (cur: OrgThread, next: OrgThread, by: ThreadWriter): boolean => onlyThese(cur, next, by === 'human' ? WORDS_KEYS : ['description']);
