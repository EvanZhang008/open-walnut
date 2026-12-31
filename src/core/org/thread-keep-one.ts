/**
 * One reply left to read on a thread, on his own word (2026-12-23, the user, of 28 cards the node had
 * just answered again in full: "each thread only has 1 message", "clean it up so maybe message still
 * need ack"). The node writes one whole reply first; this reads everything else on the card that he
 * has not read, so the card opens on that one and the rest is behind Load earlier. Nothing is deleted.
 *
 * It rests on his word and nothing less: the caller quotes a message he wrote (hisWordFor), and every
 * reply read this way carries that message (`acted.word`), so it is told apart from his own press for good. An agent still never reads a reply for him by itself
 * ("read is read, not read is not read").
 *
 * Both records of "read" move together: the read marks (each answer's readAt, a node entry's
 * entriesRead) through the one rule every Acknowledge reads by (thread-sweep-batch.ts readOlder), and
 * every reply's own act (thread-requests.ts), the older ones no box draws any more included. The
 * result is checked before it is written: exactly one thing unread on both, or the thread stays as it
 * was (`mixed`). A thread that waits on his decision is never touched (`decides`): his options stay.
 * What came after his message is not what he spoke of: a result said since is his to read, so a thread
 * where one would be read is left alone (`newer`); only the node's "on it" lines go with the rest. The
 * one way past it is his own rule ("each thread only has 1 message and explain all the remaining thing"):
 * the node wrote a later reply that holds everything the earlier ones said, and says so, naming that
 * reply by its time (`covers`). Then what he reads holds it, and only replies older than it go; when
 * another reply came since, so the one kept is not the one named, nothing is covered. A
 * thread with a reply he snoozed is left alone too (`snoozed`): it is to come back.
 *
 * No state, no close, no time a list sorts by: a card neither moves nor closes. Pure.
 */
import { readOlder, stoodOn, type SweepRead } from './thread-sweep-batch.js';
import { recordPress } from './thread-ack-undo.js';
import { sweepUnseen, type SweepUnseen } from './thread-sweep.js';
import { exchangesOf, nodeShared } from './thread-view.js';
import { statusItemsOf } from './thread-status5.js';
import { waitingDecisions } from './thread-decision-waits.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
import { says, standsIn } from './thread-text-stands.js';
import { asideNow } from './thread-message-fields.js';
import { Edit } from './thread-requests-edit.js';
import { actedOn, isTold, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { coversSaid, requestNamed } from './covers-scope.js';
import { unreadHere } from './unread-here.js';

/** The most threads one call names. */
export const KEEP_ONE_MAX = 50;
/** How long after he wrote it a message of his still asks for this. */
export const HIS_WORD_MS = 24 * 60 * 60_000;
/** How much of his message each reply keeps. */
export const HIS_WORD_CLIP = 80;

/** Why a thread was left as it is. */
export const KEEP_ONE_SKIPS = ['no_thread', 'closed', 'decides', 'none', 'one', 'no_keep', 'newer', 'snoozed', 'mixed'] as const;
export type KeepOneSkip = typeof KEEP_ONE_SKIPS[number];

/** The message of his a call rests on; absent when he presses it himself. */
export interface HisWord { at: string; text: string }
/** One thread to leave with one reply: `keep` names the box kept (a message of his tm-..., "opener", "description"); left out, the newest. `covers`: the time of the reply kept, whose writer says it holds everything the older ones say. */
/** `up_to`, with `covers`: the newest reply its writer had read; one that came after it is not held. */
export interface KeepOneAsk { thread: string; keep?: string; covers?: string; up_to?: string }
export interface KeptOne { thread: string; kept: string; keptAt: string; read: number }

type Kept = { ok: true; thread: OrgThread; kept: SweepUnseen; acks: SweepUnseen[]; read: number } | { ok: false; why: KeepOneSkip };

/** The replies of `t` he has not read, as its card counts them (thread-status5.ts): the node's news, never "on it", never his decision. */
const unreadCount = (t: OrgThread): number => statusItemsOf(t).filter((x) => x.item.author === 'node' && !x.item.decision && !x.item.acted).length;
const waitsOnHim = (t: OrgThread): boolean => waitingDecisions(t).asked.length > 0;
const readable = (r: ThreadReply): boolean => !actedOn(r) && r.kind !== 'ask';

/** The words the box `u` shows. */
export function wordsOf(t: OrgThread, u: SweepUnseen): string {
  if (u.id === 'opener') return t.opener?.text ?? '';
  if (u.id === 'description') return splitEarlier(descriptionOf(t) ?? '').head;
  return exchangesOf(t).find((x) => x.messages.some((m) => m.id === u.id))?.answer?.text ?? '';
}

/** One reply as two places keep it: the same words, or the one inside the other (a summary carries an earlier note under them). */
export const sameWords = (a: string, b: string): boolean => says(a, b) || standsIn(a, b) || standsIn(b, a);

const repliesOf = (t: OrgThread): ThreadReply[] => { const e = new Edit(t); return e.keys().flatMap((k) => e.head(k)?.replies() ?? []); };

/** The one stored reply the box `u` is: exactly its words before words that hold them, said at its time, the newest; else one said at that very time. */
export function replyOfBox(all: readonly ThreadReply[], u: SweepUnseen, words: string): ThreadReply | undefined {
  const news = all.filter(readable);
  const exact = news.filter((r) => says(r.text, words) && says(words, r.text));
  const same = exact.length ? exact : news.filter((r) => sameWords(r.text, words));
  const from = u.id === 'opener' ? 'opener' : u.id === 'description' ? 'summary' : 'answer';
  const rank = (r: ThreadReply): number => (r.at === u.at ? 4 : 0) + (isTold(r) ? 0 : 2) + (r.from === from ? 1 : 0);
  const pool = same.length ? same : news.filter((r) => r.at === u.at);
  return [...pool].sort((x, y) => rank(y) - rank(x) || y.at.localeCompare(x.at))[0];
}

/** Every reply of `t` but `kept` marked read, his decisions aside. */
function actAllBut(t: OrgThread, kept: ThreadReply | undefined, at: string, word: HisWord | undefined): OrgThread {
  const e = new Edit(t);
  const isIt = (r: ThreadReply): boolean => !!kept && r.name === kept.name && r.at === kept.at && r.filedAt === kept.filedAt && r.text === kept.text && r.from === kept.from;
  const acted = { at, how: 'ack' as const, ...(word ? { word: { at: word.at, text: [...word.text].slice(0, HIS_WORD_CLIP).join('') } } : {}) };
  for (const key of e.keys()) {
    const head = e.head(key);
    const replies = head?.replies();
    if (!head || !replies?.some((r) => readable(r) && !isIt(r))) continue;
    head.set({ replies: replies.map((r) => (readable(r) && !isIt(r) ? { ...r, acted } : r)) });
  }
  return e.changed ? e.t : t;
}

/** `t` with one reply left for him to read. Pure. */
export function keepOne(t: OrgThread, shared: ReadonlySet<string>, at: string, now: number, word: HisWord | undefined, ask: Pick<KeepOneAsk, 'keep' | 'covers' | 'up_to'> = {}): Kept {
  const { keep, covers, up_to: upTo } = ask;
  if (t.closed || t.movedTo || t.mergedInto) return { ok: false, why: 'closed' };
  if (waitsOnHim(t)) return { ok: false, why: 'decides' };
  const unseen = sweepUnseen(t, now, shared);
  if (!unseen.length) return { ok: false, why: 'none' };
  const all = repliesOf(t);
  if (all.some((r) => readable(r) && asideNow(r, t.opener, now))) return { ok: false, why: 'snoozed' };
  const boxes = unseen.map((u) => { const words = wordsOf(t, u); return { u, words, reply: replyOfBox(all, u, words) }; });
  // The newest result; an "on it" line only when the card has nothing else.
  const results = boxes.filter((x) => !isTold(x.reply));
  const from = results.length ? results : boxes;
  const newest = from.reduce((a, x) => (x.u.at > a ? x.u.at : a), '');
  // One reply can stand on the card twice (an answer and the summary, the same words at one time): either will do.
  const may = keep === undefined ? from.filter((x) => x.u.at === newest).reverse() : boxes.filter((x) => x.u.id === keep).sort((a, b) => b.u.at.localeCompare(a.u.at)).slice(0, 1);
  if (!may.length) return { ok: false, why: 'no_keep' };
  const was = unreadCount(t);
  if (unseen.length === 1 && was <= 1) return { ok: false, why: 'one' };
  let why: KeepOneSkip = 'mixed';
  for (const kept of may) {
    const rest = boxes.filter((x) => x !== kept);
    const holds = !!covers && Date.parse(covers) === Date.parse(kept.u.at) && !isTold(kept.reply);
    // Said after his message, not the kept reply itself, and not held by it.
    const since = (saidAt: string, text: string): boolean => {
      if (!word || sameWords(text, kept.words)) return false;
      if (holds && upTo && Date.parse(saidAt) > Date.parse(upTo)) return true;
      return Date.parse(saidAt) > Date.parse(word.at) && !(holds && Date.parse(saidAt) < Date.parse(kept.u.at));
    };
    if (rest.some((x) => !isTold(x.reply) && since(x.u.at, x.words)) || all.some((r) => readable(r) && !isTold(r) && r !== kept.reply && since(r.at, r.text))) { why = 'newer'; continue; }
    const next = actAllBut(readOlder(t, rest.map((x) => x.u), at, shared), kept.reply, at, word);
    const left = sweepUnseen(next, now, shared);
    if (left.length !== 1 || left[0]!.id !== kept.u.id || left[0]!.at !== kept.u.at) continue;
    // A thread whose replies were never numbered is counted by its read marks alone (at most the one), and a kept "on it" line counts as none.
    const count = unreadCount(next);
    if (all.length ? count !== (isTold(kept.reply) ? 0 : 1) : count > 1) continue;
    return { ok: true, thread: next, kept: kept.u, acks: rest.map((x) => x.u), read: Math.max(rest.length, was - 1) };
  }
  return { ok: false, why };
}

/**
 * `file` with one reply left on each thread `asks` names, decided from the file as it is (under the
 * node's lock). `read`: one row per thread changed, for the batch's Undo (thread-sweep-batch.ts
 * undoOlderIn). `file` itself when nothing changed. Pure.
 */
export function keepOneIn(file: ThreadsFile, asks: readonly KeepOneAsk[], at: string, now: number, word?: HisWord): { file: ThreadsFile; kept: KeptOne[]; skipped: Array<{ thread: string; why: KeepOneSkip }>; read: SweepRead[] } {
  const shared = nodeShared(file.threads);
  const next = new Map<string, OrgThread>();
  const kept: KeptOne[] = [];
  const skipped: Array<{ thread: string; why: KeepOneSkip }> = [];
  const read: SweepRead[] = [];
  for (const a of asks) {
    const t = file.threads.find((x) => x.id === a.thread);
    if (!t || next.has(a.thread)) { if (!t) skipped.push({ thread: a.thread, why: 'no_thread' }); continue; }
    const r = keepOne(t, shared, at, now, word, a);
    if (!r.ok) { skipped.push({ thread: t.id, why: r.why }); continue; }
    const { ackUndo: _was, ...before } = t;
    const { ackUndo: _now, ...after } = r.thread;
    const record = recordPress(before as OrgThread, after as OrgThread, at, r.acks.map((x) => x.id)).ackUndo?.at(-1);
    if (!record) { skipped.push({ thread: t.id, why: 'none' }); continue; }
    next.set(t.id, r.thread);
    read.push({ task: file.taskId, thread: t.id, acks: r.acks.map(({ id, at: seen }) => ({ id, at: seen })), record, stood: stoodOn(r.thread) });
    kept.push({ thread: t.id, kept: r.kept.id, keptAt: r.kept.at, read: r.read });
  }
  return next.size ? { file: { ...file, threads: file.threads.map((t) => next.get(t.id) ?? t) }, kept, skipped, read } : { file, kept, skipped, read };
}

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

/** The `covers` of a reply that holds everything he has to read on `t` now: the time of the newest of it (unread-here.ts), '' for none. Pure. */
export const coversNow = (t: OrgThread, now: number): string => unreadHere(t, now).read.at(-1)?.at ?? '';

/** The words of a refusal of `covers`. */
const COVERS_FORM = 'covers is the time of the newest reply here your reply holds, as thread_get gives it (its `at`, or reply_at), like "2026-01-02T03:04:05.678Z", or, for one Request alone, the number of his message in it (or its tm- id) and that time, like "#480 2026-01-02T03:04:05.678Z".';

/**
 * Why a reply written now may not say it `covers` what is unread on `t` up to that time, or null. A
 * result came after it, which the writer has not read, so its reply cannot hold it; or the time is no
 * reply's here (the time of the call, say), which would cover one the writer never saw. The time a reader is
 * told to name (coversNow) is always one of them, words with no time of their own too. Pure.
 */
export function coversRefusal(t: OrgThread, now: number, covers: string, reply: string): { stale: boolean; message: string } | null {
  const { ref, time } = coversSaid(covers), named = ref === undefined ? undefined : requestNamed(t, ref);
  if (ref !== undefined && !named) return { stale: false, message: `Not written: covers names ${ref}, no message of his on ${t.id}. ${COVERS_FORM}` };
  // A Request with no time would hold what came after the writer read it.
  if (named && !time) {
    const last = unreadHere(t, now).read.filter((x) => named.holds(x.under)).at(-1)?.at;
    return { stale: false, message: last ? `Not written: covers names ${ref} with no time. Read what he has not read there (thread_get {"id":"${t.id}","unread":true}) and send "covers": "${ref} ${last}".` : `Not written: nothing he has not read is in ${ref}.` };
  }
  if (!ISO_TIME.test(time) || !Number.isFinite(Date.parse(time))) return { stale: false, message: COVERS_FORM };
  const upTo = Date.parse(time);
  const all = repliesOf(t);
  const newestHere = [...all.map((r) => r.at), ...t.messages.map((m) => m.answer?.at), t.replyAt, t.opener?.at, coversNow(t, now)].reduce<string>((a, x) => (x && x > a ? x : a), '');
  if (!newestHere || upTo > Date.parse(newestHere)) return { stale: false, message: `Not written: covers ${covers} is the time of no reply here${newestHere ? `, the newest is of ${newestHere}` : ''}. Read the thread (thread_get {"id":"${t.id}"}) and name the newest reply yours holds.` };
  // Its words stand in the new reply (never the other way round: a piece of a result does not hold it).
  const here = unreadHere(t, now).read.filter((x) => !named || named.holds(x.under));
  const news = here.filter((x) => Date.parse(x.at) > upTo && !standsIn(splitEarlier(x.text).head, reply));
  if (!news.length) return null;
  const at = news.reduce((a, x) => (x.at > a ? x.at : a), '');
  return { stale: true, message: `Not written: a reply he has not read came after ${covers}, at ${at}. Read it (thread_get {"id":"${t.id}","unread":true}), put what he must still know of it into your reply, and send it again with "covers": "${ref === undefined ? '' : `${ref} `}${at}": it folds, and he reads yours alone.` };
}

/** `ask.threads` of a call, or null when it is not one: 1 to KEEP_ONE_MAX items, each `{ thread, keep?, covers? }`. Pure. */
export function parseKeepOne(v: unknown): KeepOneAsk[] | null {
  if (!Array.isArray(v) || !v.length || v.length > KEEP_ONE_MAX) return null;
  const out: KeepOneAsk[] = [];
  for (const x of v) {
    const { thread, keep, covers, up_to } = (x && typeof x === 'object' ? x : {}) as { thread?: unknown; keep?: unknown; covers?: unknown; up_to?: unknown };
    if (typeof thread !== 'string' || !/^th-[a-f0-9]{6,32}$/.test(thread)) return null;
    if (keep !== undefined && !(typeof keep === 'string' && /^(tm-[a-f0-9]{6,32}|opener|description)$/.test(keep))) return null;
    const time = (v: unknown): v is string | undefined => v === undefined || (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)));
    if (!time(covers) || !time(up_to)) return null;
    out.push({ thread, ...(keep !== undefined ? { keep } : {}), ...(covers !== undefined ? { covers } : {}), ...(up_to !== undefined ? { up_to } : {}) });
  }
  return out;
}
