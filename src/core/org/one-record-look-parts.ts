/**
 * What the look at one record per message (one-record-look.ts) needs that this release has not yet: the
 * list a card will draw (threadItems), when a question stands by itself (askStands), which reply is a
 * first post's own, and how two texts are compared. Read by the look alone; the release that reads
 * threads so has these in their own files, and this one goes. Pure.
 */
import { newReplyId, type OrgThread as StoredThread } from './threads-model.js';
import type { AskOption } from '../user-status.js';
import { actSettlesDecision, isPointerThread, replyPlace, validReplies as valid, type ThreadReply as Stored } from './thread-requests.js';
import { decidesNow, messageStatus, type MessageStatus5, type StatusItem, type Status5Thread } from './thread-status5.js';
import { hisOpener } from './thread-view.js';
import { liveHeld } from './held-marks.js';
import { standsIn } from './thread-text-stands.js';
import { EARLIER_HEADS, EARLIER_NOTE, flat } from './thread-reply-view.js';
import { isOpenerCopy, type ReplySnooze } from './thread-message-fields.js';

/** A thread with the mark a later release puts on one it stored so. */
export type OrgThread = StoredThread & { listed?: string };
/** A stored reply with the fields a later release adds. */
export type ThreadReply = Stored & { choices?: AskOption[]; handedTo?: string[]; placed?: true; write?: string; snoozed?: ReplySnooze };
export const validReplies = valid as (rs: unknown) => ThreadReply[];

/** What the reading runs under: the switches as they are. The release reads his old marks as they were written, whatever those say. */
export const asWritten = <T>(fn: () => T): T => fn();

type HeadOf = { req?: number; reqNode?: string; replies?: unknown } | undefined;
export const replyIn = (h: HeadOf, name: string): string => `${h?.reqNode ?? ''}/${h?.req ?? ''} ${name}`;
/** The answers the node corrected since, each by its request and name, with when the right one was written: the wrong one is no message any more, but for one said again since. Pure. */
export const correctedIn = (heads: readonly HeadOf[]): Map<string, string> =>
  new Map(heads.flatMap((h) => validReplies(h?.replies).flatMap((r, _i, all) => (r.replaces && !all.some((x) => x.name === r.replaces && x.at > r.at) ? [[replyIn(h, r.replaces), r.at] as const] : []))));

type AskPlace = { state?: string; closed?: unknown; askedIn?: { answered?: unknown }; foldedUnder?: unknown };
/** A question of the node still waits on him: until he answers it, or the task that asked settles it. Pure. */
export function askStands(r: ThreadReply, t: AskPlace): boolean {
  const aside = (!!t.askedIn && !t.askedIn.answered) || (t.state !== 'needs' && !!t.foldedUnder);
  return r.kind === 'ask' && !t.closed && !t.askedIn?.answered && !actSettlesDecision(r.acted?.how) && !aside;
}

/** The earlier notes at a summary's end, each whole and without its head, the newest first: a note is one message, its paragraphs together. Pure. */
export const notesIn = (summary: string): string[] => (EARLIER_NOTE.exec(summary)?.[0].split(EARLIER_HEADS) ?? []).map((x) => x.trim()).filter(Boolean);

/** A text as it is compared: on one line, its paragraphs as written, and each of those on one line. */
interface Words { line: string; parts: string[]; held: ReadonlySet<string> }
let kept: Map<string, Words> | null = null;
const wordsOf = (text: string): Words => {
  const had = kept?.get(text);
  if (had) return had;
  const parts = text.split(/\n[^\S\n]*\n/).filter((p) => p.trim());
  const now = { line: flat(text), parts, held: new Set(parts.map(flat)) };
  kept?.set(text, now);
  return now;
};
/** The texts one comparison has made ready, for the next part of the same work. */
export type WordsKept = Map<string, Words>;
/** `f`, with each text it compares made ready once: a thread of a hundred messages is compared pair by pair. */
export function comparing<T>(f: () => T, words: WordsKept = new Map()): T {
  if (kept) return f();
  kept = words;
  try { return f(); } finally { kept = null; }
}
export const lineOf = (text: string): string => wordsOf(text).line;
export const paragraphsOf = (text: string): string[] => wordsOf(text).parts;
/** `words` hold every paragraph of `part` whole, white space alone aside: never a part of one ("No" is not in "Nothing changed"). */
export function says(words: string, part: string): boolean {
  const [a, b] = [wordsOf(words), wordsOf(part)];
  if (a.line === b.line) return true;
  for (const p of b.held) if (!a.held.has(p)) return false;
  return true;
}

/** `text`'s paragraphs that none of `said` holds. */
export const unsaid = (text: string, said: readonly string[]): string => paragraphsOf(text).filter((p) => !said.some((s) => says(s, p))).join('\n\n').trim();


type Posted = { at: string; sid?: string };

/**
 * The reply that is a first post's own message: its copy, else the one the write that opened the
 * thread stored with it (the same moment, the same session; its decision first, however it was worded
 * again since). What names the first post (its id, its snooze) means that reply. None for his own first words. Pure.
 */
export function openingReply<R extends { at?: string; sid?: string; kind?: string; from?: string; filedAt?: string }>(post: (Posted & { by?: string; replies?: readonly R[] }) | undefined): R | undefined {
  const copy = post?.replies?.find(isOpenerCopy);
  if (copy || !post || post.by === 'human') return copy;
  const one = (post.replies ?? []).filter((r) => (r.filedAt === post.at || r.at === post.at) && (!r.sid || !post.sid || r.sid === post.sid));
  // An older note that write carried stands before its words (thread-one-record.ts).
  return one.find((r) => r.kind === 'ask') ?? one[one.length - 1];
}

export { decidesNow };
/** `t` waits on a decision it holds by reference: its own choices, a letter's or a Board choice's, or a task's held ask. Pure. */
export function holdsDecision(t: OrgThread): boolean {
  const x = t as OrgThread & AskPlace & { heldAsk?: unknown };
  const held = (['letter', 'choice'] as const).some((k) => liveHeld(t, k) && !!(t[k] as { options?: unknown[] } | undefined)?.options?.length);
  return !t.closed && t.state === 'needs' && !(x.askedIn && !x.askedIn.answered) && !!(t.options?.length || held || x.heldAsk);
}
/** `t` waits on his decision and names no question: it asks by its title. Pure. */
const titleAsks = (t: OrgThread): boolean => !(t as { heldAsk?: unknown }).heldAsk && t.state === 'needs' && !t.closed && !t.ask && !t.options?.length && !(t as { reportAsk?: unknown }).reportAsk && !t.letter && !t.choice;
/**
 * Such a thread's asking as a message: the release files that asking as a
 * message with the thread's words (thread-requests.ts asksItself there), this one's own write files none. Pure.
 */
export function withTitleAsk(t: OrgThread, summary: string | undefined): OrgThread {
  const heads = [t.opener, ...t.messages] as Array<HeadOf & { round?: string }>;
  if (!titleAsks(t) || heads.some((h) => validReplies(h?.replies).some((r) => r.kind === 'ask' && askStands(r, t as AskPlace)))) return t;
  const on = heads.map((h) => h?.req !== undefined).lastIndexOf(true);
  if (on < 0) return t;
  const head = heads[on]!, had = validReplies(head.replies);
  const at = t.needsAt ?? t.updatedAt;
  const ask = { id: newReplyId(`${t.id} asks by its title ${at}`), name: `${head.round ?? 'A'}${Math.max(0, ...had.map((r) => replyPlace(r.name))) + 1}`, at, filedAt: at, kind: 'ask', text: summary ?? (hisOpener(t.opener as never) ? '' : t.opener?.text ?? ''), from: 'ask', placed: true } as ThreadReply;
  const put = <T,>(h: T): T => ({ ...h, replies: [...had, ask] });
  return on === 0 ? { ...t, opener: put(t.opener!) } : { ...t, messages: t.messages.map((m, i) => (i === on - 1 ? put(m) : m)) };
}
/**
 * `text` only says the decision `t` holds again (a Board choice's thread opens with its title): he answers it and never
 * acknowledges it. `drawn`: the words of the decision that stands, for a first post that is its title, question and words. Pure.
 */
export function saysDecision(text: string, t: OrgThread, drawn: readonly string[] = []): boolean {
  // One that names no question asks by its title.
  const byTitle = titleAsks(t);
  if (!holdsDecision(t) && !byTitle) return false;
  const asks = byTitle ? [''] : [t.ask, (t as { heldAsk?: { ask?: string } }).heldAsk?.ask].filter((x): x is string => !!x?.trim());
  if ([t.title ?? '', ...asks].some((x) => !!x.trim() && says(x, text))) return true;
  return drawn.some((d) => asks.some((q) => (says(d, q) && says(q, d) ? [[t.title ?? '', q]] : [[t.title ?? '', q, d], [t.title ?? '', d, q]]).some((parts) => standsIn(text, parts.join('\n')))));
}

/** One message of the list: his, or the node's with what its status is read from. */
export interface ThreadItem { at: string; message?: OrgThread['messages'][number]; reply?: ThreadReply; item: StatusItem }
export const itemStatus = (x: Pick<ThreadItem, 'item'>, now: number): MessageStatus5 => messageStatus(x.item, now);

/** The list the card will draw: his messages and the node's as they are stored, each once, in time order. Pure. */
export function threadItems(thread: OrgThread): ThreadItem[] {
  if (isPointerThread(thread)) return [];
  const t = thread as unknown as Status5Thread;
  const out: ThreadItem[] = [];
  const opener = thread.opener as { at: string; by?: string; replies?: ThreadReply[]; snoozed?: ReplySnooze } | undefined;
  const post = openingReply(opener);
  let standing = false;
  const corrected = correctedIn([thread.opener as HeadOf, ...thread.messages as HeadOf[]]);
  const from = (head: HeadOf, first: boolean): void => {
    for (const r of validReplies(head?.replies)) {
      if (r.kind !== 'ask' && corrected.has(replyIn(head, r.name))) continue;
      const snoozed = r.snoozed ?? (first && r.name === post?.name ? opener?.snoozed : undefined);
      const stands = r.kind === 'ask' && askStands(r, t as AskPlace);
      if (stands) standing = true;
      out.push({ at: r.at, reply: r, item: { author: isOpenerCopy(r) && hisOpener(opener) ? 'him' : 'node', kind: r.kind, acted: !!r.acted || (r.kind === 'ask' && !stands), ...(r.kind === 'ask' ? { decision: decidesNow(r, t, stands) } : {}), ...(snoozed ? { snoozed } : {}) } });
    }
  };
  from(opener as HeadOf, true);
  for (const m of thread.messages) {
    out.push({ at: m.at, message: m, item: { author: 'him' } });
    from(m as HeadOf, false);
  }
  // A decision held on the thread with no reply of its own (a letter, a Board choice, a task's held ask).
  if (!standing && holdsDecision(thread)) out.push({ at: thread.needsAt ?? '', item: { author: 'node', kind: 'ask', decision: true } });
  return out.map((x, i) => ({ x, i })).sort((a, b) => a.x.at.localeCompare(b.x.at) || a.i - b.i).map(({ x }) => x);
}
