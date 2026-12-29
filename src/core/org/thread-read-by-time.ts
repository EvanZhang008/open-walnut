/**
 * Step `read_by_time`: words of the node that only a guess calls read, a message of his having come long enough after them to have read
 * them (thread-view.ts readAfter), get a mark that says so. The guess is to go (2026-12-29: read is what a record says he read), and
 * without the mark every such old answer would come back to him unread at once.
 *
 * Found by reading the thread twice with the readers every page uses, as it is and with that rule off (withoutTimeRule): what is read
 * only the first time. A message kept as a reply is never among them, for its own act is all that says he read it (thread-status5.ts).
 * What is: words with no reply of their own, an answer kept on his message, a first post, a card's summary.
 *
 * The mark is the one those words have today, so the page says the same word of them as before: on an answer the time of the
 * message of his that read it (`readAt`, as recordReaction writes it), on a first post or a summary its own time
 * (`entriesRead`, as thread-done-marks.ts writes it for words nobody pressed). The next write files either as read by an older rule (`legacy`).
 *
 * Held to on each thread, else it stays as it is and is named: what he sees is the same now and after the next ordinary write, and with
 * the rule off it is what it was with it on. Made again whenever there are more. Ids and numbers in the report, never a word. Pure.
 */
import { isRaw, movedAs, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { isPointerThread } from './thread-requests.js';
import { OPENER_KEY, status5Of, SUMMARY_KEY, type Status5Thread } from './thread-status5.js';
import { afterNextWrite, opened, outlastsNextWrite, seenAlike, seesOf } from './thread-step-check.js';
import { exchangesOf, joinedNoteUnread, summaryAt, summaryUnread, withoutTimeRule } from './thread-view.js';
import { knownAsReceipts, type OrgThread } from './threads-model.js';

/** `would_change`: he would see something else now. `next_write`: after the next ordinary write. `still_guessed`: with the rule off he would see something else all the same, now or then. */
export const NOT_MARKED = ['would_change', 'next_write', 'still_guessed'] as const;
export interface ReadByTime {
  made: Raw;
  /** The words that got their mark, by what a press on them names: his message they are kept on, `opener`, or `description` (the summary). */
  marked: string[];
  left?: (typeof NOT_MARKED)[number];
  /** Old marks only the rule calls read, passed by: what he sees goes by a reply's own record, read or not (`record`), or he closed the card himself (`his_close`). */
  beside: { record: number; his_close: number };
}

/** What of `t` he has read, by the readers of the older marks. */
function readOf(t: OrgThread): Set<string> {
  const out = new Set(exchangesOf(t).flatMap((x) => (!x.known ? [] : x.opener ? [OPENER_KEY] : [x.messages.at(-1)!.id])));
  return summaryUnread(t) || joinedNoteUnread(t) ? out : out.add(SUMMARY_KEY);
}
/** What of `t` only the time rule reads, the summary last: it may be one of the answers. */
function byTimeOnly(t: OrgThread): string[] {
  const without = withoutTimeRule(() => readOf(t));
  return [...readOf(t)].filter((k) => !without.has(k));
}

/**
 * All the page says of `t`: of an open one, and of one an agent closed as if it were open too, for news opens it again. An answer kept on a
 * press of his has no status, and the page goes by the old marks for it (web request-each.ts).
 */
function pageOf(t: OrgThread, now: number): string {
  return JSON.stringify([t, ...(t.closed && t.closed.by !== 'human' ? [opened(t)] : [])].map((x) => {
    const { boxes, unrecorded } = status5Of(x as unknown as Status5Thread, now);
    return [seesOf(x as OrgThread, now), boxes, unrecorded, exchangesOf(x as OrgThread).filter((e) => e.answer && e.messages.some((m) => m.req === undefined)).map((e) => e.known)];
  }));
}

/** When he sent the message that read the answer under `id`: the first one with which the readers call it read by its time. */
function readerOf(t: OrgThread, id: string): string | undefined {
  const from = t.messages.findIndex((m) => m.id === id) + 1;
  return t.messages.slice(from).find((_m, i) => byTimeOnly({ ...t, messages: t.messages.slice(0, from + i + 1) }).includes(id))?.at;
}

/** `t` with the mark of its own on the words `key`; null when no message of his is found to have read them. */
function withMark(t: OrgThread, key: string): OrgThread | null {
  if (key === OPENER_KEY) return { ...t, entriesRead: { ...t.entriesRead, opener: t.opener!.at } };
  if (key === SUMMARY_KEY) return { ...t, entriesRead: { ...t.entriesRead, description: summaryAt(t)! } };
  const readAt = readerOf(t, key), its = exchangesOf(t).find((x) => x.messages.some((m) => m.id === key))!;
  if (!readAt) return null;
  const on = new Set(its.messages.map((m) => m.id));
  // What an old mark on the card says of the other answers ends with the first receipt on one: each gets its own first, as in every write.
  return { ...t, messages: knownAsReceipts(t).messages.map((m) => (m.answer && on.has(m.id) && !(m.readAt && m.readAt > readAt) ? { ...m, readAt } : m)) };
}

export function marksReadByTime(kept: Raw, read: ReadBy, now: number): ReadByTime {
  const out: ReadByTime = { made: kept, marked: [], beside: { record: 0, his_close: 0 } }, t = read(kept);
  if (!t || isPointerThread(t)) return out;
  if (t.closed?.by === 'human') out.beside.his_close = byTimeOnly(opened(t)).length;
  const keys = byTimeOnly(t);
  if (!keys.length) return out;
  // The next write too: words another message seems to say already may get one of their own there, read or not as the old marks say.
  const page = (x: OrgThread): string => pageOf(x, now), later = (x: OrgThread): string => pageOf(afterNextWrite(x, now), now);
  const without = (x: OrgThread): string => withoutTimeRule(() => page(x) + later(x));
  let made = kept, is = t, sees = without(t);
  for (const key of keys) {
    // A mark on an answer may be the summary's too.
    if (is !== t && !byTimeOnly(is).includes(key)) continue;
    const to = withMark(is, key), next = to && movedAs(made, is as unknown as Raw, to as unknown as Raw), then = next && read(next), now = then && without(then);
    // Where it changes nothing with the rule off, what he sees goes by another record.
    if (!then || !now || now === sees) { out.beside.record++; continue; }
    made = next; is = then; sees = now; out.marked.push(key);
  }
  const left = page(is) !== page(t) || !seenAlike(seesOf(t, now), seesOf(is, now)) ? 'would_change'
    : !outlastsNextWrite(t, is, now) ? 'next_write'
      : sees !== page(t) + later(is) ? 'still_guessed' : undefined;
  return left ? { ...out, marked: [], left } : { ...out, made };
}

type On = { node: string; thread: string };
/** Words marked on open and on closed cards, each by its thread and what it is kept on (ReadByTime.marked); the threads that stay as they are, with why; and how many old marks beside a record were passed by. */
export interface ReadByTimeReport { marked: number; threads: number; open: Array<On & { reply: string }>; closed: Array<On & { reply: string }>; left: Array<On & { why: NonNullable<ReadByTime['left']> }>; beside: ReadByTime['beside'] }
export function readByTimeOf(threads: ReadonlyArray<{ at: On; is: { made: Raw; byTime?: ReadByTime } }>): ReadByTimeReport {
  const its = threads.flatMap(({ at, is }) => (is.byTime ? [{ at, b: is.byTime, closed: isRaw(is.made.closed) }] : [])), sum = (f: (b: ReadByTime) => number): number => its.reduce((n, x) => n + f(x.b), 0);
  const on = (closed: boolean) => its.filter((x) => x.closed === closed).flatMap(({ at, b }) => b.marked.map((reply) => ({ ...at, reply })));
  return {
    marked: sum((b) => b.marked.length), threads: its.filter((x) => x.b.marked.length).length, open: on(false), closed: on(true), left: its.flatMap(({ at, b }) => (b.left ? [{ ...at, why: b.left }] : [])),
    beside: { record: sum((b) => b.beside.record), his_close: sum((b) => b.beside.his_close) },
  };
}
