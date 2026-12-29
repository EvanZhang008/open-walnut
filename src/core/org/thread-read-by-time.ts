/**
 * Step `read_by_time`: words of the node that only a guess calls read, a message of his having come long enough after them to have read
 * them (thread-view.ts readAfter), get a mark that says so. The guess is to go (2026-12-29: read is what a record says he read), and
 * without the mark every such old answer would come back to him unread at once.
 *
 * Found by reading the thread twice with the readers every page uses, as it is and with that rule off (withoutTimeRule): what is read
 * only the first time, a closed card as if it were open, for his reopen or news opens it again. They are words with no reply of their
 * own (an answer kept on his message, a first post, a card's summary), and words a reply beside them records as read: the page goes by
 * that reply, but what is news on the card, the sweep and the close Walnut makes by itself still ask the old mark. Words whose own
 * reply says he has not read them, a decision that waits or one put aside get none: they are his still, and are named (`unread_by_record`).
 *
 * The mark is the one those words have today, so the page says the same word of them as before: on an answer the time of the
 * message of his that read it (`readAt`, as recordReaction writes it), on a first post or a summary its own time
 * (`entriesRead`, as thread-done-marks.ts writes it for words nobody pressed). It lasts for as long as the words stay where they are. An answer with a
 * number, no reply and no mark that it was filed (`answerFiled`) does not: the next write of its node files it as a new reply, his to
 * read, with this step as without it. Those are named (`next_write_files`).
 *
 * Held to on each thread, else it stays as it is and is named: what he sees is the same now and after the next ordinary write, and with
 * the rule off it is what it was with it on. Made again whenever there are more. Ids and numbers in the report, never a word. Pure.
 */
import { isRaw, movedAs, storedReplies, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { summaryHost } from './thread-reply-view.js';
import { isPointerThread, type RequestThread } from './thread-requests.js';
import { DECISION_KEY, messageStatus, OPENER_KEY, saysSummary, status5Of, statusItemsOf, SUMMARY_KEY, summaryUnsaid, type Served5, type Status5Thread } from './thread-status5.js';
import { afterNextWrite, opened, outlastsNextWrite, seesOf } from './thread-step-check.js';
import { standsIn } from './thread-text-stands.js';
import { saidBy, unrecordedOf } from './thread-unrecorded.js';
import { carriedNoteText, exchangesOf, hasUnseenAnswer, inOneRead, joinedNoteUnread, readsWhatCameBefore, summaryAt, summaryUnread, withoutTimeRule, type ThreadExchange } from './thread-view.js';
import { knownAsReceipts, type OrgThread, type ThreadMessage } from './threads-model.js';

/** Of a card whose marks do not hold all at once: how many of them are tried one by one. Each try reads the whole card, on the server's loop. */
export const TRIES = 12;
/** `would_change`: he would see something else now. `next_write`: after the next ordinary write. `still_guessed`: with the rule off he would see something else all the same, now or then. `too_many`: its marks do not hold all at once, and it has more than TRIES. */
export const NOT_MARKED = ['would_change', 'next_write', 'still_guessed', 'too_many'] as const;
type Left = (typeof NOT_MARKED)[number];
export interface ReadByTime {
  made: Raw;
  /** The words that got their mark, by what a press on them names: his message they are kept on, `opener`, or `description` (the summary, where no answer and no first post is that). */
  marked: string[];
  left?: Left;
  /** Words the rule calls read whose own reply says he has not, by the same names: no mark, his still. */
  unread_by_record: string[];
  /** Answers that got a receipt of their own only because the first one on the card ends what an older mark on it (`known`) said of them. */
  receipts: string[];
  /** Of the words the rule reads, the answers the next write of the node files as a new reply, his to read, marked or not. */
  next_write_files: string[];
}

type Exchange = ThreadExchange<ThreadMessage>;
const keyOf = (x: Exchange): string => (x.opener ? OPENER_KEY : x.messages.at(-1)!.id);
const numbered = (m: object | undefined): boolean => (m as { req?: number } | undefined)?.req !== undefined;

/** What of the open thread `t` he has read, by the readers of the older marks. A summary that is an answer or the first post is that one, and goes by no mark of the node's (summaryUnread); SUMMARY_KEY is one of its own, or the note a merge put under it. */
function readOf(t: OrgThread): Set<string> {
  const xs = exchangesOf(t), host = summaryHost(t, xs, undefined, true), note = joinedNoteUnread(t), unread = summaryUnread(t);
  const out = new Set(xs.flatMap((x) => (x.known ? [keyOf(x)] : [])));
  if (host && unread && !note) out.delete(keyOf(host));
  return note || (unread && !host) ? out : out.add(SUMMARY_KEY);
}
/** What of it only the time rule reads. */
function byTimeOnly(t: OrgThread): string[] {
  const without = withoutTimeRule(() => readOf(t));
  return [...readOf(t)].filter((k) => !without.has(k));
}

/** The words of `t` no stored reply records, by the same names. Those of before numbers have none: what a reader takes for their replies is made of the old marks themselves. */
function unrecorded(t: OrgThread): Set<string> {
  const its = t as unknown as Status5Thread, out = new Set(unrecordedOf(its as unknown as RequestThread).map((u) => u.under));
  for (const m of t.messages) if (m.answer && !numbered(m)) out.add(m.id);
  if (t.opener && !numbered(t.opener)) out.add(OPENER_KEY);
  return summaryUnsaid(its) || ![t.opener, ...t.messages].some(numbered) ? out.add(SUMMARY_KEY) : out;
}
/**
 * Whether a reply that records the words `key` of `t` says they are his still: unread, waiting for his answer, or put aside. The one in
 * their own box (or the decision that stands), else any of the thread. None records those in `bare`, though one may say a part of them.
 */
function hisStill(t: OrgThread, xs: readonly Exchange[], key: string, items: readonly Served5[], bare: ReadonlySet<string>, now: number): boolean {
  const x = xs.find((e) => keyOf(e) === key), said = x?.answer ?? x?.opener;
  if (bare.has(key) || x?.messages.some((m) => bare.has(m.id))) return false;
  // A summary that is one of those is told by it; then the note under it is what is left. Only a reply that says the whole of the words records them.
  const note = !x && summaryHost(t, xs, undefined, true) ? carriedNoteText(t) ?? '' : undefined, own = new Set([DECISION_KEY, ...(x?.opener ? [OPENER_KEY] : x?.messages.map((m) => m.id) ?? [])]);
  const replies = items.filter(({ reply }) => { const r = reply!.r; return said ? saidBy(said, r) : note === undefined ? saysSummary(t as unknown as Status5Thread, r.text) : standsIn(note, r.text); });
  const here = replies.filter((i) => i.boxes?.some((b) => own.has(b)));
  return (here.length ? here : replies).some((i) => messageStatus(i.item, now) !== 'acknowledged');
}

/** When he sent the message that read the answer of `x`: the first of those `after` it with which the readers call it read. Each is asked of the answer alone, and the newest so far decides, so few are asked. */
function readerOf(x: Exchange, after: readonly ThreadMessage[]): string | undefined {
  const ups: ThreadMessage[] = [];
  for (const m of after) if (readsWhatCameBefore(m) && !(ups.length && m.at <= ups.at(-1)!.at)) ups.push(m);
  const reads = ({ id, at }: ThreadMessage): boolean => exchangesOf({ messages: [...x.messages, { id, at, text: '' }] } as unknown as OrgThread)[0]!.known;
  let from = 0, to = ups.length;
  while (from < to) { const mid = (from + to) >> 1; if (reads(ups[mid]!)) to = mid; else from = mid + 1; }
  return ups[from]?.at;
}

/** `t` with the mark of its own on each of the words `keys`; those no message of his is found to have read get none. */
function withMarks(t: OrgThread, keys: readonly string[]): OrgThread {
  const on = new Set(keys), at = new Map<string, string>(), entries: NonNullable<OrgThread['entriesRead']> = {}, place = new Map(t.messages.map((m, i) => [m.id, i]));
  if (on.has(SUMMARY_KEY) && summaryAt(t)) entries.description = summaryAt(t)!;
  for (const x of exchangesOf(t)) {
    if (!on.has(keyOf(x))) continue;
    if (x.opener) { entries.opener = x.opener.at; continue; }
    const readAt = readerOf(x, t.messages.slice(place.get(keyOf(x))! + 1));
    if (readAt) for (const m of x.messages) at.set(m.id, readAt);
  }
  const its = Object.keys(entries).length ? { ...t, entriesRead: { ...t.entriesRead, ...entries } } : t;
  // What an old mark on the card says of the other answers ends with the first receipt on one: each gets its own first, as in every write.
  return !at.size ? its : { ...its, messages: knownAsReceipts(t).messages.map((m) => { const readAt = at.get(m.id); return m.answer && readAt && !(m.readAt && m.readAt > readAt) ? { ...m, readAt } : m; }) };
}

/** All the page says of `t`, and what of it he has read but for `his`. An answer kept on a press of his has no status, and the page goes by the old marks for it (web request-each.ts). */
function pageOf(t: OrgThread, his: ReadonlySet<string>, now: number): string {
  return inOneRead(() => {
    const says = status5Of(t as unknown as Status5Thread, now), { boxes, unrecorded } = says;
    return JSON.stringify([seesOf(t, now, says), boxes, unrecorded, exchangesOf(t).filter((e) => e.answer && e.messages.some((m) => !numbered(m))).map((e) => e.known), [...readOf(opened(t))].filter((k) => !his.has(k))]);
  });
}

/** Each way `t` can stand: as it is, and a closed one as if it were open. */
const stands = (t: OrgThread): OrgThread[] => (t.closed ? [t, opened(t)] : [t]);
/** What is otherwise with the marks (`is`) than without them (`was`), with the rule on; and with `gone`, with it off. */
function otherwise(was: OrgThread, is: OrgThread, his: ReadonlySet<string>, now: number, gone: boolean): Left | undefined {
  const page = (x: OrgThread): string => pageOf(x, his, now), after = stands(is).map((x) => afterNextWrite(x, now));
  for (const [i, x] of stands(is).entries()) {
    const old = stands(was)[i]!, on = page(old);
    if (page(x) !== on || hasUnseenAnswer(x) !== hasUnseenAnswer(old)) return 'would_change';
    if (!outlastsNextWrite(old, x, now, after[i])) return 'next_write';
    // The next write too: words another message seems to say already may get one of their own there, read or not as the old marks say.
    if (gone && withoutTimeRule(() => page(x) + page(afterNextWrite(x, now))) !== on + page(after[i]!)) return 'still_guessed';
  }
  return undefined;
}

export function marksReadByTime(kept: Raw, read: ReadBy, now: number): ReadByTime {
  const out: ReadByTime = { made: kept, marked: [], unread_by_record: [], receipts: [], next_write_files: [] }, t = read(kept);
  if (!t || isPointerThread(t)) return out;
  const open = opened(t), found = byTimeOnly(open);
  if (!found.length) return out;
  const bare = unrecorded(open), xs = exchangesOf(open);
  // A decision only its card keeps, and the replies of a thread from before numbers, are made up by the reader: none is a record.
  const nameOf = (r: { name?: unknown; at?: unknown }): string => `${r.name} ${r.at}`, there = new Set(storedReplies(t).map(nameOf));
  const items = statusItemsOf(open as unknown as Status5Thread).filter((i) => i.reply && there.has(nameOf(i.reply.r))), his = new Set(found.filter((k) => hisStill(open, xs, k, items, bare, now)));
  out.unread_by_record = [...his];
  out.next_write_files = open.messages.filter((m) => found.includes(m.id) && bare.has(m.id) && numbered(m) && (m as { answerFiled?: string }).answerFiled === undefined).map((m) => m.id);

  type Made = { made: Raw; is: OrgThread; keys: string[] };
  const put = ({ made, is, keys }: Made, more: readonly string[]): Made => {
    const from = opened(is), next = movedAs(made, from as unknown as Raw, withMarks(from, more) as unknown as Raw);
    // A key no reader takes stays in what is stored.
    if (isRaw(kept.entriesRead) && isRaw(next.entriesRead)) next.entriesRead = { ...kept.entriesRead, ...next.entriesRead };
    return { made: next, is: read(next) ?? is, keys: [...keys, ...more] };
  };
  const rest = (m: Made): string[] => byTimeOnly(opened(m.is)).filter((k) => !his.has(k) && !m.keys.includes(k));
  const none: Made = { made: kept, is: t, keys: [] };
  // Every mark at once; one of them may show another is needed (the note under a summary, then the answer that summary is).
  let it = none;
  for (let more = rest(it); more.length; more = rest(it)) it = put(it, more);
  let left = otherwise(t, it.is, his, now, true);
  if (left && it.keys.length > 1) {
    if (it.keys.length > TRIES) left = 'too_many';
    else {
      // One by one, for one of them may make another needless; one that changes what he sees is passed by.
      const all = it.keys;
      it = none;
      for (const key of all) if (rest(it).includes(key)) { const next = put(it, [key]); if (!otherwise(t, next.is, his, now, false)) it = next; }
      if (!rest(it).length) left = otherwise(t, it.is, his, now, true);
    }
  }
  if (left) return { ...out, left };
  const on = new Set(xs.filter((x) => it.keys.includes(keyOf(x))).flatMap((x) => x.messages.map((m) => m.id))), was = new Map(open.messages.map((m) => [m.id, m.readAt]));
  return { ...out, made: it.made, marked: it.keys, receipts: it.is.messages.filter((m) => m.readAt !== was.get(m.id) && !on.has(m.id)).map((m) => m.id) };
}

type On = { node: string; thread: string };
type OnWords = On & { reply: string };
/** Words marked on open and on closed cards, each by its thread and what it is kept on (ReadByTime.marked); the threads that stay as they are, with why; and by the same names what else is told of each (ReadByTime). */
export interface ReadByTimeReport { marked: number; threads: number; open: OnWords[]; closed: OnWords[]; left: Array<On & { why: Left }>; unread_by_record: OnWords[]; receipts: OnWords[]; next_write_files: OnWords[] }
export function readByTimeOf(threads: ReadonlyArray<{ at: On; is: { made: Raw; byTime?: ReadByTime } }>): ReadByTimeReport {
  const its = threads.flatMap(({ at, is }) => (is.byTime ? [{ at, b: is.byTime, closed: isRaw(is.made.closed) }] : []));
  const list = (of: (b: ReadByTime) => readonly string[], among = its): OnWords[] => among.flatMap(({ at, b }) => of(b).map((reply) => ({ ...at, reply })));
  const marked = (closed: boolean) => list((b) => b.marked, its.filter((x) => x.closed === closed)), open = marked(false), closed = marked(true);
  return {
    marked: open.length + closed.length, threads: its.filter((x) => x.b.marked.length).length, open, closed, left: its.flatMap(({ at, b }) => (b.left ? [{ ...at, why: b.left }] : [])),
    unread_by_record: list((b) => b.unread_by_record), receipts: list((b) => b.receipts), next_write_files: list((b) => b.next_write_files),
  };
}
