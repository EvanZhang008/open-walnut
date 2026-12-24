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
 * The STORED thread is what is written, with only those fields of those messages put anew: a reader leaves out what it
 * cannot take (a message with no time, a kind it does not know), and that must not go with the write.
 *
 * A thread adds up when every other stored field is as it was, and what he has to read is what he had and those; a
 * question they answer no longer counts as one without an answer.
 */
import { actedOn, hisOwnAct, isTold, requestsOf, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';

export const COUNTED = ['threads', 'messages', 'characters', 'unread', 'decisions', 'unanswered', 'requests_wip', 'working'] as const;
export type ShapeCounts = Record<(typeof COUNTED)[number], number>;
export const NO_COUNTS: Readonly<ShapeCounts> = { threads: 0, messages: 0, characters: 0, unread: 0, decisions: 0, unanswered: 0, requests_wip: 0, working: 0 };
export const added = (a: ShapeCounts, b: ShapeCounts): ShapeCounts => Object.fromEntries(COUNTED.map((k) => [k, a[k] + b[k]])) as ShapeCounts;

export type Raw = Record<string, unknown>;
const isRaw = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x);
type Head = { replies?: unknown; answer?: { text?: string; at?: string }; text?: string; at?: string; readAt?: string };
const headsOf = (t: unknown): Head[] => { const x = t as { opener?: unknown; messages?: readonly unknown[] } | null; return [x?.opener, ...(Array.isArray(x?.messages) ? x.messages : [])].filter((h): h is Head => !!h && typeof h === 'object'); };
/** A thread's messages of the node as the store holds them, whatever build wrote them. */
const storedReplies = (t: unknown): Raw[] => headsOf(t).flatMap((h) => (Array.isArray(h.replies) ? h.replies as Raw[] : [])).filter((r) => !!r && typeof r === 'object');
const repliesOf = (t: OrgThread): ThreadReply[] => headsOf(t).flatMap((h) => validReplies(h.replies));

/**
 * One thread in numbers: the texts the store holds on it (`kept`), read by nobody, so what no reader takes is counted
 * too; and what it asks of him at `now` (an open one), as a reader takes it (`t`, none when none does).
 */
export function countThread(kept: unknown, t: OrgThread | undefined, now: number): ShapeCounts {
  const heads = headsOf(kept), replies = storedReplies(kept), top = (kept ?? {}) as Raw;
  const texts = [...heads.flatMap((h) => [h.text, h.answer?.text]), ...replies.flatMap((r) => [r.text, r.ask]), top.reply, top.description, top.ask];
  const items = !t || t.closed ? [] : statusItemsOf(t as unknown as Status5Thread);
  const said = (s: string): number => items.filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === s).length;
  return {
    threads: 1, messages: heads.length + replies.length, characters: texts.reduce<number>((n, x) => n + (typeof x === 'string' ? x.length : 0), 0),
    unread: said('read'), decisions: said('decide'), unanswered: items.filter((x) => 'owed' in x && !!x.owed).length,
    requests_wip: !t || t.closed ? 0 : requestsOf(t as unknown as RequestThread).filter((r) => r.status === 'working').length,
    working: replies.filter((r) => r.kind === 'working').length,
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
/** A stored thread with each of its heads (the first post, his messages) as `f` gives it. */
const withHeads = (t: Raw, f: (h: Raw) => Raw): Raw => ({
  ...t, ...(isRaw(t.opener) ? { opener: f(t.opener) } : {}), ...(Array.isArray(t.messages) ? { messages: t.messages.map((m: unknown) => (isRaw(m) ? f(m) : m)) } : {}),
});

/** What the change makes of a stored thread. */
export interface Shaped {
  /** The stored thread with only what its messages say put anew: every other field, one no reader takes too, is the stored one. */
  made: Raw;
  /** Whether `made` says anything `kept` did not. */
  changes: boolean;
  /** The message that is his to read now. */
  back?: string;
  /** One that would be, but for a read mark. */
  marked?: string;
}
/** `kept`, a thread as the store holds it, in today's shape; `t`: the same thread as a reader takes it (none: no reader does, and only `working` is put right). */
export function shaped(kept: unknown, t: OrgThread | undefined): Shaped {
  const hit = t ? handedBack(t) : null;
  const his = hit && !hit.marked ? hit.reply : null;
  let changes = false;
  const reply = (r: unknown): unknown => {
    if (!isRaw(r)) return r;
    const back = !!his && refOf(r) === refOf(his) && r.at === his.at;
    if (r.kind !== 'working' && !back) return r;
    changes = true;
    const { kind: _kind, told: _told, acted, ...rest } = r;
    if (back) return { ...rest, kind: 'update' };
    return { ...rest, kind: 'update', told: true, ...(acted !== undefined || typeof r.at !== 'string' ? (acted === undefined ? {} : { acted }) : { acted: { at: r.at, how: 'told' } }) };
  };
  const made = withHeads(kept as Raw, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.map(reply) } : h));
  return { made, changes, ...(his ? { back: refOf(his) } : {}), ...(hit?.marked ? { marked: refOf(hit.reply) } : {}) };
}

const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted((x as Raw)[k])])) : x);
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Something that does not add up, in fixed words and numbers, never one of the thread's. */
export interface ShapeFault { what: string; before?: number; after?: number }

/** What does not add up between a thread as stored (`kept`) and as it is to be stored (`made`). */
export function faultsOf(kept: unknown, made: Raw, back: string | undefined, before: ShapeCounts, now: ShapeCounts): ShapeFault[] {
  const want: ShapeCounts = { ...before, working: 0, unread: before.unread + (back ? 1 : 0) };
  // Words that are his to read now answer the question they stand under, and its Request waits on him, not on the node.
  const answers = (k: (typeof COUNTED)[number]): boolean => !!back && now[k] < want[k] && (k === 'unanswered' || (k === 'requests_wip' && now[k] === want[k] - 1));
  const out: ShapeFault[] = COUNTED.filter((k) => now[k] !== want[k] && !answers(k)).map((k) => ({ what: k, before: before[k], after: now[k] }));
  const bare = (t: unknown): Raw => withHeads(t as Raw, ({ replies, ...h }) => (Array.isArray(replies) ? h : { ...h, replies }));
  if (!same(bare(kept), bare(made))) out.push({ what: 'a field of the thread' });
  const was = storedReplies(kept), is = storedReplies(made);
  if (was.length !== is.length) return [...out, { what: 'messages of the node', before: was.length, after: is.length }];
  const told = new Set<string>();
  was.forEach((r, i) => {
    const { kind, told: mark, acted, ...rest } = r, { kind: kindNow, told: markNow, acted: actNow, ...restNow } = is[i]!;
    if (!same(rest, restNow)) told.add('a field of a message');
    const his = !!back && refOf(is[i]) === back;
    if (kind !== 'working' && !his) { if (!same([kind, mark, acted], [kindNow, markNow, actNow])) told.add('a message that was not working'); return; }
    if (kindNow !== 'update' || markNow !== (his ? undefined : true)) told.add('what a message says');
    if (!same(actNow, his ? undefined : acted ?? (typeof r.at === 'string' ? { at: r.at, how: 'told' } : undefined))) told.add('the act on a message');
  });
  return [...out, ...[...told].map((what) => ({ what }))];
}

/**
 * The stored thread `t` with what the change did taken back: each message of the node that still is as the change left it
 * (`made`) is what it was before (`was`); one written on since stays, and so does all that is new. No other field was the change's.
 */
export function takenBack(t: Raw, was: Raw, made: Raw): { thread: Raw; back: number; kept: number } {
  const byPlace = (x: Raw): Map<string, Raw> => { const out = new Map<string, Raw>(); withHeads(x, (h) => { for (const r of repliesIn(h)) out.set(placeOf(h, r), r); return h; }); return out; };
  const old = byPlace(was), left = byPlace(made);
  let back = 0, kept = 0;
  const thread = withHeads(t, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.map((r: unknown) => {
    if (!isRaw(r)) return r;
    const [o, m] = [old.get(placeOf(h, r)), left.get(placeOf(h, r))];
    if (!o || !m || same(o, m)) return r;
    if (same(r, m)) { back++; return o; }
    kept++;
    return r;
  }) } : h));
  return { thread, back, kept };
}
const repliesIn = (h: Raw): Raw[] => (Array.isArray(h.replies) ? h.replies.filter(isRaw) : []);
/** A message of the node by where it stands: his message (or the first post) over it, and its own name there. */
const placeOf = (h: Raw, r: Raw): string => JSON.stringify([h.id ?? null, refOf(r)]);
