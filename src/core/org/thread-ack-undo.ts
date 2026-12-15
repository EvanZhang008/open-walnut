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
 * own record, never touched by this one).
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
 */
import type { OrgThread } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';

/** How long a press can be taken back (ms): longer than the web's stay (ACK_STAY_MS), so its Undo never outlives its record. */
export const ACK_UNDO_MS = 15 * 60_000;
/** The most press records one thread keeps. */
export const ACK_UNDO_MAX = 8;

/** One field a press changed: its value before (`was`) and after (`now`); a key that is absent was absent. */
export interface AckUndoField { was?: unknown; now?: unknown }

/** One press of his, as recorded: its time, the boxes it named (none: the card's own), and what it changed. */
export interface AckUndo {
  at: string;
  boxes: string[];
  fields: Record<string, AckUndoField>;
  /** Per message id: the message fields it changed (its read mark). */
  messages?: Record<string, Record<string, AckUndoField>>;
}

/** What an Undo names: the press's time, and the boxes it named (left out: whichever press has that time). */
export interface AckUndoTarget { at: string; boxes?: readonly string[] }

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
export function pressRecord(t: OrgThread, target: AckUndoTarget, now: number = Date.now()): AckUndo | undefined {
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
    return w?.acted !== undefined ? { ...rest, acted: w.acted } : rest;
  });
}

/** A field the press changed and something else changed since: the parts the press alone changed, back by name (a request's replies). */
function partBack(k: string, cur: unknown, f: AckUndoField): unknown {
  if (k === 'replies') return repliesBack(cur, f.was, f.now);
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
  if (f && has(f, 'was')) o[k] = f.was; else delete o[k];
}

/**
 * `t` with the press `target` names taken back: each field and read mark it changed, back as it was,
 * where it still stands as the press left it. `undone`: false when `t` holds no such record (taken back
 * already, never filed, or out of reach), and `t` is returned as it is. `reopened`: the press's close is
 * gone; `told`: the node had been told of what the press did (its close, or Acknowledged). Pure.
 */
export function undoPress(t: OrgThread, target: AckUndoTarget, now: number = Date.now()): { thread: OrgThread; undone: boolean; reopened: boolean; told: boolean } {
  const rec = goneAway(t) ? undefined : pressRecord(t, target, now);
  if (!rec) return { thread: t, undone: false, reopened: false, told: false };
  const out = { ...t } as unknown as Record<string, unknown>;
  const cur = t as unknown as Record<string, unknown>;
  for (const [k, f] of Object.entries(rec.fields)) if (same(k, cur[k], f.now)) put(out, k, f); else if (has(f, 'now') && (k === 'opener' || k === 'replies')) out[k] = partBack(k, cur[k], f);
  // Acknowledged by this press and still Acknowledged at it (no news cleared it, no newer press set
  // it again): what Walnut or the node hung on it since goes with it, its close by placement too.
  const ack = rec.fields.ackedAt;
  const ackHeld = !!ack && has(ack, 'now') && same('ackedAt', cur.ackedAt, ack.now);
  if (ackHeld) {
    const placedClosed = t.ackPlaced?.to === 'closed' && !!t.closed && !(rec.fields.closed && has(rec.fields.closed, 'now'));
    for (const k of HANGS_ON_ACK) put(out, k, rec.fields[k]);
    if (placedClosed) put(out, 'closed', rec.fields.closed);
  }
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

/** The line the node hears when he took back an Acknowledge it was told of. */
export function undoLine(t: Pick<OrgThread, 'id' | 'title'>): string {
  return `- He took back his Acknowledge of thread ${t.id} ${JSON.stringify(t.title)}: it is open for him again, as it was before; there is nothing to place.`;
}
