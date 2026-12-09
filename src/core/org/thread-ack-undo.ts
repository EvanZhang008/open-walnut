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
 * A press that sent the thread to Acknowledged (ack_means_known) also takes back what hangs on it
 * since: Walnut's mark that nothing is open (`ackDone`) and the node's placement of it (`ackPlaced`).
 * A close the node was told of (`closed.told`) still counts as the press's own close.
 *
 * Records are kept ACK_UNDO_MS after the press, at most ACK_UNDO_MAX per thread; an older release
 * spreads the unknown field and keeps it unread (normalizeThread), so a file it wrote reads the same.
 * Pure.
 */
import type { OrgThread } from './threads-model.js';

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
const json = (v: unknown): string => (v === undefined ? '\u0000' : JSON.stringify(v));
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

/** The records of `t` still in reach at `at` (ms ago at most ACK_UNDO_MS). */
function inReach(list: readonly AckUndo[] | undefined, at: string): AckUndo[] {
  const now = Date.parse(at);
  return (Array.isArray(list) ? list : []).filter((r) => r && typeof r.at === 'string' && now - Date.parse(r.at) <= ACK_UNDO_MS);
}

/**
 * `after` (the thread as his press at `at` left it) with that press recorded against `before`: the
 * boxes it named (`boxes`, none for the card's own) and every field it changed. `after` itself when
 * the press changed nothing. Pure.
 */
export function recordPress(before: OrgThread, after: OrgThread, at: string, boxes: readonly string[]): OrgThread {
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

/** The records of a stored `ackUndo` that have the recorded shape; any other is dropped on read. Pure. */
export function validAckUndo(v: unknown): AckUndo[] {
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is AckUndo => !!r && typeof r === 'object' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))
    && Array.isArray(r.boxes) && r.boxes.every((b: unknown) => typeof b === 'string') && !!r.fields && typeof r.fields === 'object'
    && (r.messages === undefined || (!!r.messages && typeof r.messages === 'object'))).slice(-ACK_UNDO_MAX);
}

const sameBoxes = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** The record `target` names on `t`, if it still has it. Pure. */
export function pressRecord(t: OrgThread, target: AckUndoTarget): AckUndo | undefined {
  return (t.ackUndo ?? []).find((r) => r.at === target.at && (target.boxes === undefined || sameBoxes(r.boxes, target.boxes)));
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
export function undoPress(t: OrgThread, target: AckUndoTarget): { thread: OrgThread; undone: boolean; reopened: boolean; told: boolean } {
  const rec = pressRecord(t, target);
  if (!rec) return { thread: t, undone: false, reopened: false, told: false };
  const out = { ...t } as unknown as Record<string, unknown>;
  const cur = t as unknown as Record<string, unknown>;
  for (const [k, f] of Object.entries(rec.fields)) if (same(k, cur[k], f.now)) put(out, k, f);
  // Acknowledged by this press and still so: what Walnut or the node hung on it since goes with it.
  const ack = rec.fields.ackedAt;
  if (ack && has(ack, 'now') && out.ackedAt !== ack.now) for (const k of HANGS_ON_ACK) put(out, k, rec.fields[k]);
  if (rec.messages) {
    out.messages = t.messages.map((m) => {
      const d = rec.messages![m.id];
      if (!d) return m;
      const mm = { ...m } as unknown as Record<string, unknown>;
      const now = m as unknown as Record<string, unknown>;
      for (const [k, f] of Object.entries(d)) if (same(k, now[k], f.now)) put(mm, k, f);
      return mm;
    });
  }
  const left = (t.ackUndo ?? []).filter((r) => r !== rec);
  if (left.length) out.ackUndo = left; else delete out.ackUndo;
  const closed = rec.fields.closed;
  const reopened = !!closed && has(closed, 'now') && !!t.closed && !out.closed;
  const told = (reopened && !!t.closed?.told) || (!!ack && has(ack, 'now') && out.ackedAt !== ack.now);
  return { thread: out as unknown as OrgThread, undone: true, reopened, told };
}

/** The line the node hears when he took back an Acknowledge it was told of. */
export function undoLine(t: Pick<OrgThread, 'id' | 'title'>): string {
  return `- He took back his Acknowledge of thread ${t.id} ${JSON.stringify(t.title)}: it is open for him again, as it was before; there is nothing to place.`;
}
