/**
 * What a merge must keep, read on the file as the store would write it (every message filed: thread-requests-write.ts
 * withRequests), never on the bare merge. Each message of his and of the node on either card (a first post, a reply, a
 * summary no reply says) stands on the card that stays as a message of its own, by its id where it has one, with the
 * same words and the same status (thread-status5.ts): words inside another message do not count, and unread stays unread,
 * read stays read, a decision that waits still waits. And the merge writes no words of its own but its one message
 * (merge-message.ts): any other text that is on neither card and says what a kept message says is a copy. Asked before a merge Walnut makes (organize/guards.ts). Pure.
 */
import { messageStatus, statusItemsOf, type MessageStatus5, type Status5Thread } from './thread-status5.js';
import { descriptionOf, earlierNoteOf, splitEarlier } from './thread-reply-view.js';
import { norm } from './thread-text-stands.js';
import { FIRST_MARKS, withRequests } from './thread-requests-write.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { answerTo, cardSays } from './thread-said.js';
import { namedFile, unsaidNow } from './which-message-name.js';
import { withoutMergeSaid } from './merge-message.js';

/** What a merge would do to a message: it is on the card no more, its status is another, or its words stand there twice. */
export interface MergeLoss { what: 'gone' | 'status' | 'copy'; words: string }

interface Said { id?: string; words: string; status: MessageStatus5 }

/** Every message of the node on `t`, and his own first post, with its status at `now`. */
function saidOn(t: OrgThread, now: number): Said[] {
  const s = t as unknown as Status5Thread;
  const items = statusItemsOf(s);
  const out = items.flatMap((x): Said[] => (x.reply ? [{ ...(x.key ? { id: x.key } : {}), words: norm(x.reply.r.text), status: messageStatus(x.item, now) }] : []));
  const own = norm(splitEarlier(descriptionOf(t) ?? '').head);
  // A summary no reply says is a message of its own too: unread when the rule has an item for it.
  if (own && t.state !== 'needs' && unsaidNow(t)) {
    out.push({ words: own, status: items.some((x) => x.boxes?.includes('description')) ? 'read' : 'acknowledged' });
  }
  return out.filter((x) => x.words);
}

/** Every text `t` holds, as stored. */
function textsOf(t: OrgThread): string[] {
  const replies = [t.opener, ...t.messages].flatMap((m) => (m as { replies?: Array<{ text?: string }> } | undefined)?.replies ?? []);
  return [cardSays(t)?.text, t.replyWhole, t.replyEarlier, descriptionOf(t), earlierNoteOf(t), t.opener?.text, ...t.messages.map((m) => answerTo(m)?.text), ...replies.map((r) => r.text)].flatMap((x) => (x?.trim() ? [norm(x)] : []));
}

/** `after`, a merge of `before` not stored yet, as the store writes one (threads-store.ts mergeThread, a write that only moves things): every message numbered and filed. Pure. */
export const asStored = <F extends Pick<ThreadsFile, 'taskId' | 'threads'>>(before: F, after: F, now: number): ThreadsFile =>
  namedFile<ThreadsFile>(before as unknown as ThreadsFile, before as unknown as ThreadsFile, withRequests(before as unknown as ThreadsFile, after as unknown as ThreadsFile, { node: before.taskId, marks: FIRST_MARKS, at: new Date(now).toISOString(), move: {} }).file);

/** The first thing the merge of `from` into `into` loses, `stays` the card that stays as the store would write it; null when it keeps everything. */
export function mergeLoss(from: OrgThread, into: OrgThread, stays: OrgThread, now: number): MergeLoss | null {
  const kept = withoutMergeSaid(stays, from.id);
  for (const m of [...into.messages, ...from.messages]) {
    if (!kept.messages.some((x) => x.id === m.id && x.text === m.text)) return { what: 'gone', words: m.text };
  }
  // Of the kept card only what is filed: words its summary alone holds would be on no message of it.
  const after = saidOn(kept, now).filter((x) => x.id), before = [...saidOn(into, now), ...saidOn(from, now)];
  for (const was of before) {
    const same = after.filter((x) => x.words === was.words && (was.id === undefined || x.id === was.id));
    const its = same.find((x) => x.status === was.status) ?? same[0];
    if (!its) return { what: 'gone', words: was.words };
    if (its.status !== was.status) return { what: 'status', words: was.words };
  }
  const times = (all: readonly Said[], words: string): number => all.filter((x) => x.words === words).length;
  const twice = after.find((x) => times(after, x.words) > times(before, x.words));
  if (twice) return { what: 'copy', words: twice.words };
  // The parts of a text that was there are its own words apart (a note an older card still holds), and its head cut to the summary's room is its own too.
  const texts = [from, into].flatMap(textsOf);
  const parts = new Set([from, into].flatMap((t) => [descriptionOf(t), cardSays(t)?.text].flatMap((x) => { const p = splitEarlier(x ?? ''); return [p.head, p.note].flatMap((y) => (y ? [norm(y)] : [])); })));
  const stood = (x: string): boolean => parts.has(x) || texts.some((b) => b === x || (x.endsWith('\u2026') && b.startsWith(x.slice(0, -1).trimEnd())));
  const copy = textsOf(kept).filter((x) => !stood(x)).find((x) => after.some((m) => m.words !== x && x.includes(m.words)));
  return copy === undefined ? null : { what: 'copy', words: copy };
}
