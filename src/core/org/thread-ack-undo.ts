/**
 * His Acknowledge taken back (Undo on a box or card greyed by it, web/src/components/org/ack-stay.ts).
 *
 * Each press of his that changes a thread (one box's Acknowledge, "Acknowledge n replies", the card's
 * Acknowledge, whichever way the store files it: read marks, a close, Acknowledged) is recorded on the
 * thread as what it changed (`ackUndo`): every field of the thread and every field of a message that
 * the press moved, as it was before and as the press left it. The Undo names the press by its time and
 * the boxes it named, and restores only what that press changed, and of that only what still stands as
 * the press left it: a field anyone wrote since (the node's new words, its state, Walnut's own close
 * after the stay) keeps that write. So a second Undo finds no record and changes nothing, an Undo of a
 * press the server never filed finds none either, and a box read by an earlier press stays read (its
 * own record, never touched by this one). One part of a newer press goes with an older one's Undo: the
 * card's end. A box he unreads leaves the card not read whole, so the close (or Acknowledged) that a
 * newer press on its last box brought goes back, and the boxes that press read stay read.
 *
 * A press that sent the thread to Acknowledged (ack_means_known), while it is still Acknowledged at
 * that press (no news, no newer press since), also takes back what hangs on it since: Walnut's mark
 * that nothing is open (`ackDone`), the node's or Walnut's placement of it (`ackPlaced`), and the
 * close that placement made (`place: closed`, thread-ack.ts ackPlace). A close the node was told of
 * (`closed.told`) still counts as the press's own close.
 *
 * The store takes the record after every wrapper of its write ran (threads-store.ts mutateThreads
 * `last`), so the latest line, the request replies it marked acted on and the decision id are in it,
 * and it puts the Undo back in the same place: no wrapper sees the Undo as a new move (no push, no
 * new decision id, no new entry time).
 *
 * A thread the press's own write merged into another or moved away keeps no record, and one merged or
 * moved since is no longer the card he pressed: its Undo is refused (undoPress, `undone: false`). The
 * merged record and the moved pointer never carry the field (thread-merged-record.ts, threads-model.ts).
 *
 * What a record holds while it lives: the values the press changed, as they were. Mostly ids, times
 * and marks, but also node text the press removed: the option labels and the ask of a card it closed,
 * the latest line it took off. Kept because the close deletes them, and an id alone could not put them
 * back. Never his own words (a message is diffed field by field; only its read mark moves).
 *
 * Records are kept ACK_UNDO_MS after the press, at most ACK_UNDO_MAX per thread; once out of reach
 * none is served (recordsShown), none is undone (pressRecord), and every write of the node drops it from
 * what is stored, on either store (withoutStaleRecords, threads-store.ts mutateThreads). A reader is
 * sent only each record's time and boxes. An older release spreads the unknown field and keeps it
 * unread (normalizeThread), so a file it wrote reads the same. Pure.
 *
 * A record is the exact way back for the minutes a slip is noticed in. An Acknowledge of any age goes
 * back by what it left on the replies themselves (unreadAgain; 2026-12-25, the user: "if I change it from
 * ack back"): each named reply loses his act, so its status is his to read again, and a card that had
 * ended opens. By name ("Mark unread" in a message's menu), or, for a press whose record is gone, every
 * reply that press read (its act has the press's time).
 */
import type { OrgThread } from './threads-model.js';
import type { ThreadWriter } from './thread-message-types.js';
import { mergedAway } from './thread-merged-record.js';
import { ackAnswersOn } from './thread-answer-ack.js';
import { reopened } from './thread-closed-by.js';
import { cardView, exchangesOf } from './thread-view.js';
import type { AckUndoTarget, AckUndo, AckUndoField } from './thread-mark-types.js';
import { actedOn, replyBox, requestsOf, sayingNow, stillHis, type RequestThread, type ThreadReply, type UnreadWas } from './thread-requests.js';
import { personsReply } from './thread-answer-facts.js';
import { replyKeyOf } from './thread-reply-view.js';
export type { AckUndoTarget, AckUndo, AckUndoField } from './thread-mark-types.js';

/** How long a press can be taken back (ms): longer than the web's stay (ACK_STAY_MS), so its Undo never outlives its record. */
export const ACK_UNDO_MS = 15 * 60_000;
/** The most press records one thread keeps. */
export const ACK_UNDO_MAX = 8;

/** Fields never recorded: the thread's identity, its messages (recorded one by one) and the records themselves. */
const SKIP = new Set(['id', 'messages', 'ackUndo']);
/** What hangs on an Acknowledged press, taken back with it. */
const HANGS_ON_ACK = ['ackDone', 'ackPlaced'] as const;

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/**
 * `v` with every object's keys in one order. A read rebuilds some fields with its own key order
 * (normalizeThread writes `entriesRead` as opener, description; a press spreads the new mark after the
 * old ones), so a field compared as text read as written by someone else and its Undo kept it
 * (2026-12-09: the opening post of a card whose update he had read earlier stayed read after Undo).
 */
function keyed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(keyed);
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, keyed(o[k])]));
}
/** A value as text, the same for the same value whatever order its keys were written in. */
const json = (v: unknown): string => (v === undefined ? '\u0000' : JSON.stringify(keyed(v)));
/** A close compared without the mark that the node was told of it. */
const comparable = (k: string, v: unknown): unknown => {
  if (k !== 'closed' || !v || typeof v !== 'object') return v;
  const { told: _told, ...rest } = v as Record<string, unknown>;
  return rest;
};
const same = (k: string, a: unknown, b: unknown): boolean => json(comparable(k, a)) === json(comparable(k, b));

function diff(a: Record<string, unknown>, b: Record<string, unknown>, skip: ReadonlySet<string>): Record<string, AckUndoField> {
  const out: Record<string, AckUndoField> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip.has(k) || json(a[k]) === json(b[k])) continue;
    out[k] = { ...(a[k] !== undefined ? { was: a[k] } : {}), ...(b[k] !== undefined ? { now: b[k] } : {}) };
  }
  return out;
}

const NO_SKIP: ReadonlySet<string> = new Set(['id']);

/** Merged into another thread, or moved to another node (threads-model.ts movedAway): no longer the card he pressed. */
const goneAway = (t: Pick<OrgThread, 'closed' | 'mergedInto' | 'movedTo'>): boolean => mergedAway(t) || (!!t.closed && !!t.movedTo);

/** The records of a list still in reach at `at` (ms ago at most ACK_UNDO_MS). */
function inReach(list: readonly AckUndo[] | undefined, at: string | number): AckUndo[] {
  const now = typeof at === 'number' ? at : Date.parse(at);
  return (Array.isArray(list) ? list : []).filter((r) => r && typeof r.at === 'string' && now - Date.parse(r.at) <= ACK_UNDO_MS);
}

/** `t` as a reader gets it: each record in reach, only its time and the boxes it named (what an Undo names). Pure. */
export function recordsShown<T extends OrgThread>(t: T, now: number = Date.now()): T {
  if (!t.ackUndo) return t;
  // No `fields`: a copy written back from a read keeps no record its Undo could find (validAckUndo drops it).
  const shown = inReach(t.ackUndo, now).map((r) => ({ at: r.at, boxes: r.boxes }) as AckUndo);
  const { ackUndo: _all, ...rest } = t;
  return (shown.length ? { ...rest, ackUndo: shown } : rest) as T;
}

/**
 * `after` (the thread as his press at `at` left it) with that press recorded against `before`: the
 * boxes it named (`boxes`, none for the card's own) and every field it changed. `after` itself when
 * the press changed nothing. Pure.
 */
export function recordPress(before: OrgThread, after: OrgThread, at: string, boxes: readonly string[]): OrgThread {
  // Merged or moved away by the same write (a join that waited on his decision): no press an Undo could take back.
  if (goneAway(after)) return after.ackUndo ? withRecords(after, []) : after;
  const fields = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, SKIP);
  const was = new Map(before.messages.map((m) => [m.id, m]));
  const messages: Record<string, Record<string, AckUndoField>> = {};
  for (const m of after.messages) {
    const w = was.get(m.id);
    if (!w) continue;
    const d = diff(w as unknown as Record<string, unknown>, m as unknown as Record<string, unknown>, NO_SKIP);
    if (Object.keys(d).length) messages[m.id] = d;
  }
  const kept = inReach(before.ackUndo, at);
  if (!Object.keys(fields).length && !Object.keys(messages).length) return kept.length === (before.ackUndo?.length ?? 0) ? after : withRecords(after, kept);
  const rec: AckUndo = { at, boxes: [...boxes], fields, ...(Object.keys(messages).length ? { messages } : {}) };
  return withRecords(after, [...kept, rec].slice(-ACK_UNDO_MAX));
}

function withRecords(t: OrgThread, list: AckUndo[]): OrgThread {
  const { ackUndo: _gone, ...rest } = t;
  return list.length ? { ...rest, ackUndo: list } : rest;
}

/** When the first record of `threads` in reach at `now` leaves reach (what a reader is shown changes then); Infinity when none is in reach. Pure. */
export function recordsShownUntil(threads: readonly OrgThread[], now: number = Date.now()): number {
  let until = Infinity;
  for (const t of threads) for (const r of inReach(t.ackUndo, now)) until = Math.min(until, Date.parse(r.at) + ACK_UNDO_MS);
  return until;
}

/** `file` with every record out of reach at `now` dropped (no thread keeps one it can never undo); `file` itself when none is. Pure. */
export function withoutStaleRecords<F extends { threads: OrgThread[] }>(file: F, now: number = Date.now()): F {
  const stale = (t: OrgThread): boolean => !!t.ackUndo && inReach(t.ackUndo, now).length !== t.ackUndo.length;
  if (!file.threads.some(stale)) return file;
  return { ...file, threads: file.threads.map((t) => (stale(t) ? withRecords(t, inReach(t.ackUndo, now)) : t)) };
}

/** The records of a stored `ackUndo` that have the recorded shape and are still in reach at `now`; any other is dropped on read. Pure. */
export function validAckUndo(v: unknown, now: number = Date.now()): AckUndo[] {
  if (!Array.isArray(v)) return [];
  return inReach(v, now).filter((r): r is AckUndo => !!r && typeof r === 'object' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))
    && Array.isArray(r.boxes) && r.boxes.every((b: unknown) => typeof b === 'string') && !!r.fields && typeof r.fields === 'object'
    && (r.messages === undefined || (!!r.messages && typeof r.messages === 'object'))).slice(-ACK_UNDO_MAX);
}

const sameBoxes = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** The record `target` names on `t`, if it still has it in reach at `now`. Pure. */
export function pressRecord(t: OrgThread, target: AckUndoTarget & { at: string }, now: number = Date.now()): AckUndo | undefined {
  return inReach(t.ackUndo, now).find((r) => r.at === target.at && (target.boxes === undefined || sameBoxes(r.boxes, target.boxes)));
}

type Named = { name?: unknown; acted?: unknown };
const namedList = (v: unknown): Named[] | null => (Array.isArray(v) && v.every((r) => !!r && typeof r === 'object') ? v as Named[] : null);

/**
 * A request's replies (a head message's `replies`, the first post's) that changed since the press:
 * each reply the press marked is put back by name where it still holds the press's mark, so a reply
 * the node filed under the same request since stays, and the press is still taken back (round 3, N4).
 * `cur` itself when it holds no list. Pure.
 */
function repliesBack(cur: unknown, was: unknown, left: unknown): unknown {
  const now = namedList(cur);
  const pressed = namedList(left);
  if (!now || !pressed) return cur;
  const before = new Map((namedList(was) ?? []).map((r) => [r.name, r]));
  const after = new Map(pressed.map((r) => [r.name, r]));
  return now.map((r) => {
    const p = after.get(r.name);
    const w = before.get(r.name);
    if (!p || json(r.acted) !== json(p.acted) || json(w?.acted) === json(p.acted)) return r;
    const { acted: _taken, ...rest } = r;
    const back = (w?.acted !== undefined ? { ...rest, acted: w.acted } : rest) as unknown as ThreadReply;
    return sayingNow(back, back);
  });
}

/** The read marks a press set in one field with others: each it moved goes back where it still stands, a field left empty is gone. */
function marksBack(cur: unknown, was: unknown, left: unknown): unknown {
  const out = { ...(cur as Record<string, unknown> | undefined) };
  const before = (was ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries((left ?? {}) as Record<string, unknown>)) if (json(before[k]) !== json(v) && json(out[k]) === json(v)) { if (before[k] === undefined) delete out[k]; else out[k] = before[k]; }
  return Object.keys(out).length ? out : undefined;
}

/** A field the press changed and something else changed since: the parts the press alone changed, back by name (a request's replies). */
function partBack(k: string, cur: unknown, f: AckUndoField): unknown {
  if (k === 'replies') return repliesBack(cur, f.was, f.now);
  // The opening post's read mark and the update's: each back by itself, whatever the other was read by since.
  if (k === 'entriesRead') return marksBack(cur, f.was, f.now);
  if (k === 'opener' && cur && typeof cur === 'object' && f.now && typeof f.now === 'object') {
    const o = cur as Record<string, unknown>;
    const replies = repliesBack(o.replies, (f.was as Record<string, unknown> | undefined)?.replies, (f.now as Record<string, unknown>).replies);
    return replies === o.replies ? cur : { ...o, replies };
  }
  return cur;
}

/**
 * `m`, a message, with each field a press set on it (`d`, that press's record of the message) standing
 * as the press left it (`now`) again, where `redated(k, cur, left)` says a later write only moved it
 * on: so the Undo of that press recognises its own mark (undoPress puts back only what still stands as
 * the press left it). Never a value the press did not write itself. The message itself when nothing
 * moved. Pure.
 */
export function asPressLeft<M extends object>(m: M, d: Record<string, AckUndoField> | undefined, redated: (k: string, cur: unknown, left: unknown) => boolean): M {
  if (!d) return m;
  const cur = m as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const [k, f] of Object.entries(d)) {
    if (!has(f, 'now') || !redated(k, cur[k], f.now)) continue;
    (out ??= { ...cur })[k] = f.now;
  }
  return (out as M | undefined) ?? m;
}

/** Set `k` of `o` to `f.was`, or take it off when it was absent. */
function put(o: Record<string, unknown>, k: string, f: AckUndoField | undefined): void {
  if (f?.was !== undefined) o[k] = f.was; else delete o[k];
}

/**
 * `h` (a message, or the first post) with each reply under it that the press marked read marked again, where nothing has
 * acted on it since: one the press named by itself, by the message it is under (`id`) or as the thread's summary. By name,
 * for the list has moved on: another press of his on it was taken back (2026-12-25: the Undo of one answer took back both).
 * `was`, `left`: the holder's record of the press. Pure.
 */
function repliesAgain<H extends object>(h: H, id: string, was: unknown, left: unknown, named: ReadonlySet<string>): H {
  const { req, reqNode, replies } = h as { req?: number; reqNode?: string; replies?: ThreadReply[] };
  const pressed = namedList(left), before = namedList(was) ?? [];
  if (!replies || !pressed) return h;
  const own = (x: ThreadReply): boolean => named.has(id) || (x.from === 'summary' && named.has('description')) || (req !== undefined && named.has(replyBox({ req, ...(reqNode ? { node: reqNode } : {}), name: x.name })));
  const next = replies.map((x): ThreadReply => {
    if (actedOn(x) || !own(x)) return x;
    const acted = pressed.find((y) => y.name === x.name)?.acted as ThreadReply['acted'];
    return acted && json(before.find((y) => y.name === x.name)?.acted) !== json(acted) ? { ...x, acted } : x;
  });
  return next.some((x, k) => x !== replies[k]) ? { ...h, replies: next } : h;
}

/** The press `r` closed the card or sent it to Acknowledged, and it still stands so. */
const endHeld = (t: OrgThread, r: AckUndo): boolean => ['closed', 'ackedAt'].some((k) => { const f = r.fields[k]; return !!f && has(f, 'now') && same(k, (t as unknown as Record<string, unknown>)[k], f.now); });

/** The boxes `t` holds unread for him, each with the time it shows. */
const unreadBoxes = (t: OrgThread): Array<{ id: string; at: string }> => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at }));
/** The replies `t` holds unread for him, by the names a press on one of them records. */
const unreadReplies = (t: OrgThread): string[] => requestsOf(t as unknown as RequestThread).flatMap((q) => (q.no === undefined ? [] : q.replies.filter((r) => r.kind !== 'ask' && !actedOn(r)).map((r) => replyBox({ req: q.no!, ...(q.node ? { node: q.node } : {}), name: r.name }))));

/** `cur` with each recorded change of `d` made again, where the value stands as it was before the press. */
function again<T extends object>(cur: T, d: Record<string, AckUndoField> | undefined): T {
  const out = { ...cur } as Record<string, unknown>;
  for (const [k, f] of Object.entries(d ?? {})) if (same(k, out[k], f.was)) { if (has(f, 'now')) out[k] = f.now; else delete out[k]; }
  return out as T;
}

/**
 * The press `r` made again on `t`, a card it does not end now: the marks it left on the boxes it named,
 * and each of them still unread (the card's close had read it) read on its own. Recorded anew. Pure.
 */
function pressAgain(t: OrgThread, r: AckUndo): OrgThread {
  const named = new Set(r.boxes);
  const { closed: _c, ackedAt: _a, ...fields } = r.fields;
  // A press that ended the card changed the card itself too: of that press only its boxes are made again.
  const marked = endless(r) ? again(t, fields) : named.has('opener') ? again(t, { ...(fields.opener ? { opener: fields.opener } : {}) }) : t;
  const post = fields.opener as { was?: { replies?: unknown }; now?: { replies?: unknown } } | undefined;
  const done = {
    ...marked, ...(marked.opener ? { opener: repliesAgain(marked.opener, 'opener', post?.was?.replies, post?.now?.replies, named) } : {}),
    messages: marked.messages.map((m) => { const d = r.messages?.[m.id]; return repliesAgain(named.has(m.id) ? again(m, d) : m, m.id, d?.replies?.was, d?.replies?.now, named); }),
  };
  // Never words written since: a new update has the box name of the one he read.
  const left = unreadBoxes(done).filter((b) => named.has(b.id) && b.at <= r.at);
  const read = left.length ? ackAnswersOn(done, left, r.at) : null;
  return recordPress(t, read?.ok ? { ...done, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : done, r.at, r.boxes);
}
/** The press left the card open and not Acknowledged. */
const endless = (r: AckUndo): boolean => !['closed', 'ackedAt'].some((k) => r.fields[k] && has(r.fields[k]!, 'now'));

/**
 * The press `rec` on a box taken back on a card that a newer press on another box ended (closed or
 * Acknowledged) as read whole: with that box unread again it is not, so the end goes back too. The newer
 * presses are taken back newest first, then `rec`, then each newer one is made again on the open card, so
 * what they read stays read with an Undo of its own. Null when that does not leave a box of `rec` unread
 * (answered and read again since, say): the card then stays as it ended. Pure.
 */
function backUnderEnd(t: OrgThread, rec: AckUndo): Undone | null {
  const all = t.ackUndo!;
  const newer = all.slice(all.indexOf(rec) + 1);
  if (!rec.boxes.length || !newer.some((r) => endHeld(t, r)) || newer.some((r) => !r.boxes.length)) return null;
  let told = false;
  let cur = t;
  for (const r of [...newer].reverse().concat(rec)) { const b = pressBack(cur, r); cur = b.thread; told ||= b.told; }
  for (const r of newer) cur = pressAgain(cur, r);
  if (cur.closed || cur.ackedAt || ![...unreadBoxes(cur).map((b) => b.id), ...unreadReplies(cur)].some((id) => rec.boxes.includes(id))) return null;
  return { thread: cur, undone: true, reopened: !!t.closed, told };
}

/**
 * Acknowledged by the press `r` and still Acknowledged at it (no news cleared it, no newer press set it
 * again): what Walnut or the node hung on it since goes with it in `out`, its close by placement too.
 * Answers whether it was.
 */
function ackBack(t: OrgThread, r: AckUndo, out: Record<string, unknown>): boolean {
  const ack = r.fields.ackedAt;
  if (!ack || !has(ack, 'now') || !same('ackedAt', t.ackedAt, ack.now)) return false;
  const placedClosed = t.ackPlaced?.to === 'closed' && !!t.closed && !(r.fields.closed && has(r.fields.closed, 'now'));
  for (const k of HANGS_ON_ACK) put(out, k, r.fields[k]);
  if (placedClosed) put(out, 'closed', r.fields.closed);
  return true;
}

/**
 * `t` with the press `target` names taken back: each field and read mark it changed, back as it was,
 * where it still stands as the press left it, or the replies it names marked unread (unreadAgain). `undone`:
 * false when `t` holds neither (taken back already, never filed), and `t` is returned as it is. `reopened`: the press's close is
 * gone; `told`: the node had been told of what the press did (its close, or Acknowledged). Pure.
 */
export function undoPress(t: OrgThread, target: AckUndoTarget, now: number = Date.now(), by: ThreadWriter = 'human'): Undone {
  if (goneAway(t)) return { thread: t, undone: false, reopened: false, told: false };
  const { at, boxes } = target;
  const mark = { at: new Date(now).toISOString(), by };
  if (at === undefined) {
    const named = (r: ThreadReply, name?: string) => !!boxes?.some((b) => b === r.id || b === name);
    return target.undo ? markBack(t, named, by) : unreadAgain(t, named, mark);
  }
  const rec = pressRecord(t, { ...target, at }, now);
  // A record of that press naming other boxes: no press he made.
  if (!rec && inReach(t.ackUndo, now).some((r) => r.at === at)) return { thread: t, undone: false, reopened: false, told: false };
  if (!rec) return unreadAgain(t, (r) => r.acted?.at === at && (r.acted.how === 'ack' || r.acted.how === 'close'), mark);
  return backUnderEnd(t, rec) ?? pressBack(t, rec);
}

type Holder = { id?: string; req?: number; reqNode?: string; replies?: ThreadReply[] };
const headsOf = (t: OrgThread): Holder[] => [...(t.opener ? [t.opener as Holder] : []), ...(t.messages as Holder[])];

/**
 * `t` with each reply `which` picks unread: his act on it gone, however old, or its place among the words that only
 * tell how the work goes (`told`), and the read mark of the same words. `mark` keeps when and by whom. Unread again, they leave no card ended: a close goes, and an Acknowledged one is answered as before it.
 * Never a decision: his answer to one is no Acknowledge. Pure.
 */
function unreadAgain(t: OrgThread, which: (r: ThreadReply, name?: string) => boolean, mark: NonNullable<ThreadReply['unread']>): Undone {
  const times = new Set<string>(), ended = !!t.closed || !!t.ackedAt;
  // Of a card another mark opened, its end: it goes back with the last of them.
  const end = ended ? endOf(t) : headsOf(t).flatMap((m) => m.replies ?? []).find((r) => !r.acted && r.unread?.was?.ended?.updatedAt === t.updatedAt)?.unread!.was!.ended;
  let already: true | undefined;
  const back = <M extends object>(m: M): M => {
    const { req, reqNode, replies } = m as Holder;
    if (!replies) return m;
    const next = replies.map((r) => {
      if (r.kind === 'ask' || !which(r, req === undefined ? undefined : replyBox({ req, ...(reqNode ? { node: reqNode } : {}), name: r.name }))) return r;
      if (!r.acted) { already = true; return r; }
      times.add(r.at);
      const { acted, told, ...rest } = r;
      return { ...rest, unread: { ...mark, was: { acted, ...(told ? { told } : {}), words: replyKeyOf(r.text), ...readHere(t, m as Holder, r), ...(end ? { ended: end } : {}) } } };
    });
    return next.some((r, i) => r !== replies[i]) ? { ...m, replies: next } : m;
  };
  const messages = t.messages.map(back), opener = t.opener && back(t.opener);
  if (!times.size) return { thread: t, undone: false, reopened: false, told: false, ...(already ? { already } : {}) };
  const unread = new Set(exchangesOf(t).flatMap((x) => (x.answer && times.has(x.answer.at) ? x.messages.map((m) => m.id) : [])));
  // A close read everything with no mark on each: open again, what he did not bring back has its own.
  const acted = (at: string | undefined): boolean => ended && !!at && headsOf(t).some((m) => !!m.replies?.some((r) => r.at === at && actedOn(r)));
  const own = { ...(acted(t.opener?.at) ? { opener: t.opener!.at } : {}), ...(acted(t.replyAt) ? { description: t.replyAt! } : {}), ...t.entriesRead };
  const marks = Object.fromEntries(Object.entries(own).filter(([, at]) => !times.has(at)));
  const readAt = (m: OrgThread['messages'][number]): string | undefined => (unread.has(m.id) ? undefined : m.readAt ?? (ended && m.answer ? (m as Holder).replies?.find((r) => r.at === m.answer!.at && actedOn(r))?.acted?.at : undefined));
  const { ackedAt, ackedResult: _r, ackDone: _d, ackPlaced: _p, entriesRead: _e, ...rest } = t;
  const next: OrgThread = {
    ...rest, ...(opener ? { opener } : {}), ...(Object.keys(marks).length ? { entriesRead: marks } : {}),
    messages: messages.map((m) => { const at = readAt(m); if (at === m.readAt) return m; const { readAt: _at, ...bare } = m; return at ? { ...bare, readAt: at } : bare; }),
    ...(ackedAt && t.state === 'pending' ? { state: 'answered' as const } : {}),
  };
  return { thread: t.closed ? reopened(next, t.updatedAt) : next, undone: true, reopened: !!t.closed, told: !!t.closed?.told || !!ackedAt };
}

/** The read marks the words of `r`, under his message `m`, hold on the thread. */
function readHere(t: OrgThread, m: Holder, r: ThreadReply): Pick<UnreadWas, 'readAt' | 'entries'> {
  const readAt = exchangesOf(t).find((x) => x.answer?.at === r.at && x.messages.some((y) => y.id === m.id))?.messages.find((y) => y.id === m.id)?.readAt;
  const entries = Object.entries(t.entriesRead ?? {}).flatMap(([k, at]) => (at === r.at ? [k] : []));
  return { ...(readAt ? { readAt } : {}), ...(entries.length ? { entries } : {}) };
}

/** What ends a thread, and what a mark on it takes off with it (unreadAgain). */
const END = ['closed', 'doneAt', 'lineState', 'state', 'ackedAt', 'ackedResult', 'ackDone', 'ackPlaced', 'updatedAt'] as const;
const endOf = (t: OrgThread): Record<string, unknown> => Object.fromEntries(END.flatMap((k) => (t[k] === undefined ? [] : [[k, t[k]]])));

/**
 * `t` with the unread mark of each reply `which` picks taken back: the reply is what it was (UnreadWas), and a thread
 * the mark opened ends again once nothing on it is his (stillHis) and nothing wrote on it since. By him, or by the one
 * that set it. One read since keeps what read it; one whose words are other words now stays his to read. A mark that
 * does not say what it was (set before 2026-12-26) gives back the act of his own words to that very reply (repliedAfter),
 * and nothing else. All of them or none. Pure.
 */
function markBack(t: OrgThread, which: (r: ThreadReply, name?: string) => boolean, by: ThreadWriter): Undone {
  let refused: Undone['refused'], already: true | undefined, ended: Record<string, unknown> | undefined;
  const read = new Map<string, string>(), entries: Record<string, string> = {};
  const back = <M extends object>(m: M): M => {
    const { id, req, reqNode, replies } = m as Holder;
    if (!replies) return m;
    const next = replies.map((r) => {
      if (!which(r, req === undefined ? undefined : replyBox({ req, ...(reqNode ? { node: reqNode } : {}), name: r.name }))) return r;
      if (r.acted) { already = true; return r; }
      if (!r.unread) return r;
      if (by !== 'human' && by !== r.unread.by) { refused = 'not_yours'; return r; }
      if (r.unread.was && r.unread.was.words !== replyKeyOf(r.text)) { refused ??= 'new_words'; return r; }
      const acted = r.unread.was ? r.unread.was.acted : repliedAfter(t, m as Holder, r);
      if (!acted) { refused ??= 'no_was'; return r; }
      const { unread: { was }, ...rest } = r;
      if (was?.readAt && id) read.set(id, was.readAt);
      for (const k of was?.entries ?? []) entries[k] = r.at;
      ended ??= was?.ended;
      return { ...rest, ...(was?.told ? { told: true as const } : {}), acted };
    });
    return next.some((r, i) => r !== replies[i]) ? { ...m, replies: next } : m;
  };
  const messages = t.messages.map(back), opener = t.opener && back(t.opener);
  const undone = !refused && (opener !== t.opener || messages.some((m, i) => m !== t.messages[i]));
  if (!undone) return { thread: t, undone: false, reopened: false, told: false, ...(refused ? { refused } : already ? { already } : {}) };
  const next: OrgThread = {
    ...t, ...(opener ? { opener } : {}), ...(Object.keys(entries).length ? { entriesRead: { ...t.entriesRead, ...entries } } : {}),
    messages: messages.map((m) => { const at = read.get(m.id); return at && !m.readAt ? { ...m, readAt: at } : m; }),
  };
  const end = ended && !t.closed && !t.ackedAt && t.updatedAt === ended.updatedAt && !stillHis(next as unknown as RequestThread) ? ended as Partial<OrgThread> : undefined;
  return { thread: end ? { ...next, ...end } : next, undone: true, reopened: false, told: false };
}

/**
 * The act of his own first words that read the reply `r` under his message `m`: words sent to that box (`re`) that name
 * it (`reReplies`), or name none and it was the newest of the node's there as he wrote. Never an older one's. Pure.
 */
function repliedAfter(t: OrgThread, m: Holder, r: ThreadReply): ThreadReply['acted'] {
  const newest = (at: string): boolean => !m.replies!.some((x) => x.at > r.at && x.at <= at);
  const w = t.messages.filter((x) => !!m.id && x.re === m.id && x.at > r.at && personsReply(x) && (x.reReplies?.length ? x.reReplies.includes(r.name) : newest(x.at)))
    .sort((a, b) => (a.at < b.at ? -1 : 1))[0];
  return w && { at: w.at, how: 'reply' };
}

/** What an Undo made of the thread (undoPress). */
interface Undone {
  thread: OrgThread; undone: boolean; reopened: boolean; told: boolean;
  /** Each reply it names is that already: nothing to do. */
  already?: true;
  /** A mark not taken back: another set it, the words are other words now, or it does not say what the reply was. */
  refused?: 'not_yours' | 'new_words' | 'no_was';
}

/** `t` with the press `rec` alone taken back (undoPress). */
function pressBack(t: OrgThread, rec: AckUndo): Undone {
  const out = { ...t } as unknown as Record<string, unknown>;
  const cur = t as unknown as Record<string, unknown>;
  for (const [k, f] of Object.entries(rec.fields)) if (same(k, cur[k], f.now)) put(out, k, f); else if (has(f, 'now') && (k === 'opener' || k === 'replies' || k === 'entriesRead')) put(out, k, { was: partBack(k, cur[k], f) });
  const ackHeld = ackBack(t, rec, out);
  if (rec.messages) {
    out.messages = t.messages.map((m) => {
      const d = rec.messages![m.id];
      if (!d) return m;
      const mm = { ...m } as unknown as Record<string, unknown>;
      const now = m as unknown as Record<string, unknown>;
      for (const [k, f] of Object.entries(d)) if (same(k, now[k], f.now)) put(mm, k, f); else if (has(f, 'now') && k === 'replies') mm[k] = partBack(k, now[k], f);
      return mm;
    });
  }
  const left = (t.ackUndo ?? []).filter((r) => r !== rec);
  if (left.length) out.ackUndo = left; else delete out.ackUndo;
  const reopened = !!t.closed && !out.closed;
  const told = (reopened && !!t.closed?.told) || ackHeld;
  return { thread: out as unknown as OrgThread, undone: true, reopened, told };
}

/** The line the node hears when an Acknowledge it was told of is taken back: by him, or by the agent or task that did it, named (never told as his act). Pure. */
export function undoLine(t: Pick<OrgThread, 'id' | 'title'>, by: ThreadWriter = 'human'): string {
  if (by !== 'human') return `- ${by === 'agent' ? 'An agent' : `Task ${by.slice('task:'.length)}`}, not he himself, marked words of thread ${t.id} ${JSON.stringify(t.title)} unread: it is open for him again; there is nothing to place.`;
  return `- He took back his Acknowledge of thread ${t.id} ${JSON.stringify(t.title)}: it is open for him again, as it was before; there is nothing to place.`;
}
