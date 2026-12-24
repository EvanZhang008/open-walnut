/**
 * Older threads brought to today's shape, once, for the whole store (thread-one-shape-run.ts runs it; the user,
 * 2026-12-24: one full migration, all present ones become Acknowledged, nothing for him to press). Pure.
 *
 * Step `told`: a message the store calls `working` becomes an update that only tells, acknowledged at its own time
 * (thread-requests.ts saysAsKept). Its words stay to the letter, and nothing else on the thread changes with it.
 *
 * One shape is news he never had: the newest words of a thread the node handed back (answered, needs) only tell, with no
 * later words of the node and nothing of him after them. They become a plain update, his to read. Told by stored
 * facts only, never by what the words say. Where a read mark stands after them they stay told, and are counted.
 *
 * A thread adds up when every other stored field is as it was, and what he has to read is what he had and those; a
 * question they answer no longer counts as one without an answer.
 */
import { actedOn, hisOwnAct, isTold, requestsOf, sayingNow, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';

export const COUNTED = ['threads', 'messages', 'characters', 'unread', 'decisions', 'unanswered', 'requests_wip', 'working'] as const;
export type ShapeCounts = Record<(typeof COUNTED)[number], number>;
export const NO_COUNTS: Readonly<ShapeCounts> = { threads: 0, messages: 0, characters: 0, unread: 0, decisions: 0, unanswered: 0, requests_wip: 0, working: 0 };
export const added = (a: ShapeCounts, b: ShapeCounts): ShapeCounts => Object.fromEntries(COUNTED.map((k) => [k, a[k] + b[k]])) as ShapeCounts;

type Raw = Record<string, unknown>;
type Head = { replies?: unknown; answer?: { text?: string; at?: string }; text?: string; at?: string; readAt?: string };
const headsOf = (t: unknown): Head[] => { const x = t as { opener?: unknown; messages?: readonly unknown[] } | null; return [x?.opener, ...(Array.isArray(x?.messages) ? x.messages : [])].filter((h): h is Head => !!h && typeof h === 'object'); };
/** A thread's messages of the node as the store holds them, whatever build wrote them. */
const storedReplies = (t: unknown): Raw[] => headsOf(t).flatMap((h) => (Array.isArray(h.replies) ? h.replies as Raw[] : [])).filter((r) => !!r && typeof r === 'object');
const repliesOf = (t: OrgThread): ThreadReply[] => headsOf(t).flatMap((h) => validReplies(h.replies));

/** One thread in numbers: the texts stored on it, and what it asks of him at `now` (an open one). `kept`: the same thread as the store holds it. */
export function countThread(t: OrgThread, kept: unknown, now: number): ShapeCounts {
  const replies = repliesOf(t);
  const texts = [...headsOf(t).flatMap((h) => [h.text, h.answer?.text]), ...replies.flatMap((r) => [r.text, r.ask]), t.reply, t.description, t.ask];
  const items = t.closed ? [] : statusItemsOf(t as unknown as Status5Thread);
  const said = (s: string): number => items.filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === s).length;
  return {
    threads: 1, messages: headsOf(t).length + replies.length, characters: texts.reduce((n, x) => n + (typeof x === 'string' ? x.length : 0), 0),
    unread: said('read'), decisions: said('decide'), unanswered: items.filter((x) => 'owed' in x && !!x.owed).length,
    requests_wip: t.closed ? 0 : requestsOf(t as unknown as RequestThread).filter((r) => r.status === 'working').length,
    working: storedReplies(kept).filter((r) => r.kind === 'working').length,
  };
}

const after = (a: string | undefined, than: string): boolean => !!a && Date.parse(a) > Date.parse(than);
const since = (a: string | undefined, than: string): boolean => !!a && Date.parse(a) >= Date.parse(than);

/**
 * The words `t` was handed back with, when they only tell: null when other words of the node came later, or a message or
 * a press of his did. `marked`: a read mark no press of his explains stands after them.
 */
function handedBack(t: OrgThread): { reply: ThreadReply; marked: boolean } | null {
  if (t.closed || t.movedTo || t.mergedInto || (t.state !== 'answered' && t.state !== 'needs')) return null;
  const all = repliesOf(t).filter((r) => r.text.trim());
  const newest = all.reduce<ThreadReply | null>((a, r) => (!a || r.at > a.at || (r.at === a.at && r.filedAt >= a.filedAt) ? r : a), null);
  if (!newest || !isTold(newest) || actedOn(newest)) return null;
  const { at } = newest;
  // Newer words of the node that no reply holds: the summary, an answer's slot, the first post.
  if (after(t.replyAt, at) || after(t.opener?.at, at) || t.messages.some((m) => after(m.answer?.at, at))) return null;
  if (after(t.reactedAt, at) || t.messages.some((m) => after(m.at, at)) || all.some((r) => hisOwnAct(r.acted?.how) && since(r.acted!.at, at))) return null;
  return { reply: newest, marked: !!t.known || [t.entriesRead?.description, t.entriesRead?.opener, ...t.messages.map((m) => m.readAt), ...all.map((r) => actedOn(r)?.at)].some((x) => since(x, at)) };
}

/** How a message of the node is named in the answer and found again: its id, else its place in its thread. */
const refOf = (r: { id?: unknown; name?: unknown } | undefined): string => String(r?.id ?? r?.name);
const withReply = (t: OrgThread, at: ThreadReply, put: ThreadReply): OrgThread => {
  const head = <H,>(h: H): H => { const rs = (h as Head).replies; return Array.isArray(rs) && rs.includes(at) ? { ...h, replies: rs.map((r) => (r === at ? put : r)) } : h; };
  return { ...t, messages: t.messages.map(head), ...(t.opener ? { opener: head(t.opener) } : {}) };
};

export interface Shaped { thread: OrgThread; /** The message that is his to read now. */ back?: string; /** One that would be, but for a read mark. */ marked?: string }
/** `t` as the store reads it (its words that only tell are named so by the reader), with the words it was handed back with his to read. */
export function shaped(t: OrgThread): Shaped {
  const hit = handedBack(t);
  if (!hit) return { thread: t };
  if (hit.marked) return { thread: t, marked: refOf(hit.reply) };
  return { thread: withReply(t, hit.reply, sayingNow(hit.reply, { kind: 'update' })), back: refOf(hit.reply) };
}

const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted((x as Raw)[k])])) : x);
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Something that does not add up, in fixed words and numbers, never one of the thread's. */
export interface ShapeFault { what: string; before?: number; after?: number }

/**
 * What does not add up between a thread as stored (`kept`) and as it is to be stored (`made`). Each message is held
 * against the stored one itself, not against how this build reads it: a reader that lost something would hide it.
 */
export function faultsOf(kept: unknown, made: OrgThread, back: string | undefined, before: ShapeCounts, now: ShapeCounts): ShapeFault[] {
  const want: ShapeCounts = { ...before, working: 0, unread: before.unread + (back ? 1 : 0) };
  // Words that are his to read now answer the question they stand under, and its Request waits on him, not on the node.
  const answers = (k: (typeof COUNTED)[number]): boolean => !!back && now[k] < want[k] && (k === 'unanswered' || (k === 'requests_wip' && now[k] === want[k] - 1));
  const out: ShapeFault[] = COUNTED.filter((k) => now[k] !== want[k] && !answers(k)).map((k) => ({ what: k, before: before[k], after: now[k] }));
  const was = storedReplies(kept), is = storedReplies(made);
  if (was.length !== is.length) return [...out, { what: 'messages of the node', before: was.length, after: is.length }];
  const told = new Set<string>();
  was.forEach((r, i) => {
    const { kind, told: mark, acted, ...rest } = r, { kind: kindNow, told: markNow, acted: actNow, ...restNow } = is[i]!;
    if (!same(rest, restNow)) told.add('a field of a message');
    const his = !!back && refOf(is[i]) === back;
    if (kind !== 'working' && !his) { if (!same([kind, mark, acted], [kindNow, markNow, actNow])) told.add('a message that was not working'); return; }
    if (kindNow !== 'update' || markNow !== (his ? undefined : true)) told.add('what a message says');
    if (!same(actNow, his ? undefined : acted ?? { at: r.at, how: 'told' })) told.add('the act on a message');
  });
  return [...out, ...[...told].map((what) => ({ what }))];
}

/**
 * `t` with what the change did taken back: each message of the node that still reads as the change left it (`made`) gets
 * what it was before (`was`); one written on since stays, and so does all that is new. No other field was the change's.
 */
export function takenBack(t: OrgThread, was: OrgThread, made: OrgThread): { thread: OrgThread; back: number; kept: number } {
  const old = new Map(repliesOf(was).map((r) => [refOf(r), r])), left = new Map(repliesOf(made).map((r) => [refOf(r), r]));
  let thread = t, back = 0, kept = 0;
  for (const h of headsOf(t)) for (const r of (Array.isArray(h.replies) ? h.replies as ThreadReply[] : [])) {
    const [o, m] = [old.get(refOf(r)), left.get(refOf(r))];
    if (!o || !m || same(o, m)) continue;
    if (same(r, m)) { thread = withReply(thread, r, o); back++; } else kept++;
  }
  return { thread, back, kept };
}
