/**
 * Where held notices wait (held-notices.ts): in memory AND on disk, so a restart never drops what
 * still waits for a session's next message (2026-11-21: three task_send wake=false notes from a lead
 * to one task, held in memory only, were lost to deploys within minutes, nobody was told, and
 * op_result kept answering "applied, delivery held").
 *
 * WALNUT_HOME/cache/held-notices.json (cache/: git sync leaves it out, it is queue state):
 *   { version: 1,
 *     sessions: { <session id>: { <key>: { text, at, whileOpen?, parts?, dropped?, partsAt? } } },
 *     fates:    { <message id>: { state: 'delivered' | 'dropped', at, sid, why?, row? } },
 *     tells?:   [ { callerSid, op, taskId, reason, at, tries, mid?, fromTask?, kind?, subject? } ] }   (senders still to be told)
 * Only the server opens it (openStore, at boot on the leader): a process that never opened it
 * keeps its notices in memory as before and never writes the file. A missing file, or one in a
 * shape this version does not read (an older or a newer release's, set aside first), reads as empty.
 *
 * Notices a message took (pendingHeldNotices) stay in the file until that message is stored, so a
 * restart in between sends them again instead of losing them. A note's fate, by its message id, is
 * kept FATE_KEEP_MS for op_result. A folded notice's render function is not stored: the next part
 * held under its key renders every part again, restored ones included.
 *
 * A task's own note is never lost (2026-11-23, the user: no message is ever lost, at any time, and an
 * error keeps being retried). A part marked `whole` (session-send-core.ts sets it when the sender is a
 * session) is never pushed out by FOLD_PARTS_MAX and never expires by age: it waits until its
 * target's next message, follows the target's session when that changes, and only when the target
 * is gone with nothing going on for it is it dropped, with its sender told (the tell itself is kept
 * here until it is held for the sender, as a `whole` part too, and tried again while that fails, for
 * TELL_KEEP_MS; a tell no live session can take is written on the note's fate instead). What one
 * target holds of whole notes is bounded by WHOLE_HELD_MAX_BYTES: past it a new wake=false note is
 * refused at its send, never cut. A topic's fold (topics/topic-delivery.ts) is `whole` too: the
 * member's read mark moved past its posts, which go back to the topic as unread if it is dropped.
 * A part with a message id (a script's note, his words below a thread, a direction notice) is not
 * pushed out by the cap (neverPushedOut). The words one key holds of such parts not kept whole are
 * bounded by WHOLE_HELD_MAX_BYTES: past it the oldest batched ones keep a line naming them (their
 * words are on a thread or in a chat), a script's note goes with its fate; past
 * HELD_ID_HARD_MAX_BYTES the oldest go, each with its fate (capParts). A batched notice's
 * parts never age out; a script's note does, after HOLD_MAX_MS.
 * Walnut's own status notices keep the age limit and the cap.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import type { ToldVia } from './delivery-ledger.js';
import { QUIET_NOTE_BATCH } from './hold-limits.js';
import { heldNotesVisibleNow } from './held-notes-switch.js';

/** A held notice older than this is dropped unread (never one with a `whole` part): the live list has moved on. */
export const HOLD_MAX_MS = 3 * 24 * 60 * 60_000;
/** Most parts one folded notice keeps; older ones are dropped (the newest say where things stand), never a `whole` one. */
export const FOLD_PARTS_MAX = 12;
/** How long a note's fate is kept for op_result (its call's writes stay in the ledger 30 days). */
export const FATE_KEEP_MS = 7 * 24 * 60 * 60_000;
const FATES_MAX = 2_000;
/**
 * Most bytes of whole notes (a task's, keptWhole) one target holds unread: past it a new wake=false
 * note is refused at its send (quiet-notes.ts holdQuietNote), so one rider never grows past what a
 * CLI takes as one message.
 */
export const WHOLE_HELD_MAX_BYTES = 64 * 1024;
/** What one key holds of parts with an id, cut lines and all: past it the oldest go, each with its fate (capParts). */
export const HELD_ID_HARD_MAX_BYTES = 128 * 1024;
/** What one part's own line costs a rendered notice beyond its words and title (its time, its quote marks). */
const PART_LINE_BYTES = 64;
/** How long a sender's tell is tried again before it is written on the note's fate as not told. */
export const TELL_KEEP_MS = 7 * 24 * 60 * 60_000;
const VERSION = 1;

export interface Held {
  text: string;
  at: number;
  /** Request ids (rq-…): the notice is still worth telling while any of them is unanswered. */
  whileOpen?: string[];
  /** A folded notice (holdFoldedNotice): every part held under its key, oldest first. */
  parts?: unknown[];
  /** Older parts FOLD_PARTS_MAX pushed out: the notice says how many. */
  dropped?: number;
  /**
   * When each part was held, in the order of `parts`, kept only while a part carries no `at` of its
   * own (a riding row is its text alone, the shape every release reads). An older release does not
   * read it and drops it on its next write; each part then reads the notice's `at` (partTimes).
   */
  partsAt?: number[];
  /** How the parts read as one notice. In memory only: never stored. */
  render?: (parts: unknown[], dropped: number) => string;
}

/** What became of a note that waited (op_result reads it by the note's message id). */
export interface NoteFate {
  state: 'delivered' | 'dropped';
  at: number;
  /** The session it waited for. */
  sid: string;
  /** Dropped: why. */
  why?: string;
  /** Delivered: the queued message it rode. */
  row?: string;
}

/** Notices a message took, until it says it carried them (markTold) or did not (release). */
export interface Taken { sid: string; at: number; entries: Array<[string, Held]> }

/** What a part of a folded notice may say about itself (a quiet note's do: quiet-notes.ts). */
export interface PartMeta {
  at?: number; mid?: string; from?: string; task?: string; title?: string;
  /** Its words were taken out by the byte bound; its text now only names where to read them (capParts). */
  cut?: true;
  /** A task's own words: kept whole, never pushed out by the cap, never expired by age (keptWhole). */
  whole?: boolean;
  /** The sending session's task: told there when that session is gone (held-notices-sweep.ts). */
  fromTask?: string;
  /** A sender's tell (held-notices-sweep.ts flushDropTells): the notes it tells of. */
  told?: Array<Pick<DropTell, 'callerSid' | 'mid' | 'reason'> & Partial<DropTell>>;
  /**
   * A quiet note whose sender was told it still waits past its max hold (held-notices.ts
   * tellStillWaiting): when. Stored with the part, so no lap and no restart tells it twice.
   */
  waitTold?: number;
  /**
   * Its sender could not be told it still waits: when and why. Tried again a max hold later (no live
   * session took the tell), or never (`final`: the sender's task is complete).
   */
  waitUntold?: { at: number; why: string; final?: boolean };
  /** A topic's fold (topics/topic-text.ts FoldPart): its posts go back unread when it is dropped. */
  topic?: string;
  /** A quiet note's sender kind (quiet-notes.ts QuietNoteBy): see quietWatched. */
  by?: string;
  /**
   * A batched notice (org/thread-below-notice.ts): it goes on its own (goesAlone) by its own rule,
   * once its key holds `count` parts or its oldest part waited `afterMs`, whichever comes first
   * (batchDue). Every other quiet note goes alone too, by QUIET_NOTE_BATCH.
   */
  batch?: { afterMs: number; count: number };
}

/**
 * What a sender is told about a note of its: it was `dropped` unread, or it is still `waiting` past
 * its max hold for a reason that does not clear by itself (held-notices-sweep.ts QUIET_WAITS).
 */
export type TellKind = 'dropped' | 'waiting';

/** A note whose sender is a session, to tell it about: told by held-notices-sweep.ts flushDropTells. */
export interface DropTell {
  callerSid: string; op: string; taskId: string; reason: string;
  /** Absent: `dropped` (every tell before kinds were kept). */
  kind?: TellKind;
  /** When it was queued, and how many tries failed since (TELL_KEEP_MS bounds the tries). */
  at: number; tries: number;
  /** The dropped note's message id: its fate says so when no session can be told. */
  mid?: string;
  fromTask?: string;
  /**
   * `message`: a message of the sender's (a queue row, or a note that rode one) set aside or voided
   * unsent, told by sessions/undelivered-tell.ts; absent: a wake=false note the hold itself dropped
   * or still holds.
   */
  subject?: 'message';
}

/**
 * The key prefix every quiet note waits under, one key per sender (quiet-notes.ts): a session's
 * wake=false note, a script's no-reply note, or Walnut's own. Each rides its target's next message,
 * or goes on its own once the oldest waited 15 minutes or 10 wait (QUIET_NOTE_BATCH;
 * held-notices-sweep.ts deliverDueQuietNotes); Walnut's own too since 2026-12-13.
 */
export const QUIET_NOTE_KEY = 'quiet-note:';
/**
 * The key a sender's tells wait under (held-notices-sweep.ts flushDropTells): their parts are
 * `whole`, so no age limit or cap drops them. They ride the sender's next message, and never go on
 * their own (nor count toward a quiet note's 10).
 */
export const DROP_TELL_KEY = 'note-dropped';
/** The key Walnut's own wake=false notes wait under (session-send-core.ts: `Walnut (<source>)@<host>`). */
const WALNUT_QUIET_KEY = `${QUIET_NOTE_KEY}Walnut (`;

/** A quiet note Walnut itself made (one held before `by` was kept: by its key): it has no sender to tell. */
export function walnutsOwn(key: string, part: unknown): boolean {
  const by = metaOf(part).by;
  return by === undefined ? key.startsWith(WALNUT_QUIET_KEY) : by === 'walnut';
}

/**
 * Does the quiet lap (held-notices-sweep.ts deliverDueQuietNotes) watch this held part: a quiet
 * note (a session's, a script's or Walnut's own wake=false one), a batched notice, or a sender's
 * tell. The lap sends the notes and a batch on their own when their rule falls due (goesAlone,
 * batchDue), never a tell; it tells a note's sender once it waited past its max hold unsent
 * (2026-11-24: a sender never told), and drops them, told, when their target's task completes.
 * Walnut's riding status notices (wake-policy.ts) are not quiet notes: they ride and wake nothing.
 */
export function quietWatched(key: string, part: unknown): boolean {
  void part;
  return key === DROP_TELL_KEY || key.startsWith(QUIET_NOTE_KEY);
}

/**
 * Does this held part go out on its own once its rule falls due (batchDue): a batched notice
 * (PartMeta.batch, org/thread-below-notice.ts) by its own rule, and a quiet note a session or a script
 * sent by QUIET_NOTE_BATCH (2026-12-11, the user: a held note waits at most 15 minutes, or until 10
 * wait; on 12-10 eight such notes to an idle task waited up to 21 hours, one saying "offsite tomorrow
 * 9am"). Before, from 2026-12-08 (the CEO node: seven turns in one night, each a note sent alone past
 * its one-hour max hold), no note ever went alone. Walnut's own wake=false notes (a title change) go
 * by the same rule since 2026-12-13 (the VP, from the daily audit: three waited 173 to 257 minutes;
 * a held note is a held note). Never a sender's tell, nor a riding status notice: they ride.
 */
export function goesAlone(key: string, part: unknown): boolean {
  void part;
  return key.startsWith(QUIET_NOTE_KEY);
}

/** The rule a part that goes alone goes by: its own batch's, else (a quiet note) QUIET_NOTE_BATCH. */
function ruleOf(part: unknown): { afterMs: number; count: number } {
  return batchOf(part) ?? QUIET_NOTE_BATCH;
}

/** Quiet notes of every sender count together; a batched notice's parts count under their key. */
const NOTES_GROUP = '\u0000notes';

/** A part's batch rule, when it is a batched notice's, kept sane (a hand-edited file). */
function batchOf(part: unknown): { afterMs: number; count: number } | null {
  const b = metaOf(part).batch;
  if (!b || typeof b !== 'object') return null;
  const afterMs = Number.isFinite(b.afterMs) && b.afterMs >= 0 ? b.afterMs : null;
  const count = Number.isInteger(b.count) && b.count >= 1 ? b.count : null;
  return afterMs === null || count === null ? null : { afterMs, count };
}

/** Why a batch held for a session falls due: its number of messages, or its time. */
export type BatchDueWhy = 'batch-count' | 'batch-time';

/**
 * What batchDue looks at: every part that goes alone (default), only the quiet notes (`notes`: their
 * rule is the one that starts a stopped session), or only
 * the batched notices (`batch`).
 */
export type BatchPick = 'any' | 'notes' | 'batch';

/** The k-th smallest of `xs` (its largest when it holds fewer), in one pass: k is a batch's count, small, and this runs on every hold. */
function kthSmallest(xs: readonly number[], k: number): number {
  const keep: number[] = [];
  for (const x of xs) {
    if (keep.length === k && x >= keep[k - 1]!) continue;
    let i = keep.length;
    while (i > 0 && keep[i - 1]! > x) i--;
    keep.splice(i, 0, x);
    if (keep.length > k) keep.pop();
  }
  return keep[keep.length - 1]!;
}

/**
 * When the first batch held for a session falls due (-Infinity: it holds its `count` parts), its
 * reason, how many parts it holds and whether it is the quiet notes' (`notes`); or null when none
 * is held. A batched notice's parts are a batch per key; the quiet notes of every sender are one.
 */
export function batchDue(sid: string, pick: BatchPick = 'any'): { at: number; why: BatchDueWhy; parts: number; notes: boolean } | null {
  const groups = new Map<string, { parts: number; ats: number[]; rule: { afterMs: number; count: number } }>();
  for (const [key, v] of held.get(sid) ?? []) {
    for (const p of v.parts ?? []) {
      if (!goesAlone(key, p)) continue;
      const isNote = batchOf(p) === null;
      if ((pick === 'notes' && !isNote) || (pick === 'batch' && isNote)) continue;
      const g = isNote ? NOTES_GROUP : key;
      const group = groups.get(g) ?? { parts: 0, ats: [], rule: ruleOf(p) };
      groups.set(g, group);
      group.parts++;
      const at = metaOf(p).at ?? v.at;
      if (typeof at === 'number' && Number.isFinite(at)) group.ats.push(at);
    }
  }
  let due: { at: number; why: BatchDueWhy; parts: number; notes: boolean } | null = null;
  for (const [g, { parts, ats, rule }] of groups) {
    if (!ats.length) continue;
    const notes = g === NOTES_GROUP;
    const one = parts >= rule.count
      ? { at: -Infinity, why: 'batch-count' as const, parts, notes }
      : { at: Math.min(...ats) + rule.afterMs, why: 'batch-time' as const, parts, notes };
    if (!due || one.at < due.at) due = one;
  }
  return due;
}

/**
 * When the batched notice held for `sid` fell due, or will (by its count: when its count-th part
 * came; by its time: its oldest part plus its minutes), or null when none is held. For what a log
 * says (held-notices-sweep.ts warnBatchWait), never on the hold path: it reads every part again.
 */
export function batchFellDueAt(sid: string): number | null {
  const due = batchDue(sid, 'batch');
  if (!due) return null;
  if (due.why === 'batch-time') return due.at;
  for (const [key, v] of held.get(sid) ?? []) {
    const parts = (v.parts ?? []).filter((p) => goesAlone(key, p) && batchOf(p) !== null);
    if (parts.length < due.parts) continue;
    const ats = parts.map((p) => metaOf(p).at ?? v.at).filter((at): at is number => typeof at === 'number' && Number.isFinite(at));
    return kthSmallest(ats, ruleOf(parts[0]).count);
  }
  return null;
}

/**
 * When the quiet lap next looks at what is held for a session, or null (it watches nothing there):
 * a batch's due time, or the oldest watched part's max hold, whichever comes first.
 */
export function quietDueAt(sid: string, maxHoldMs: number): number | null {
  const batch = batchDue(sid)?.at ?? null;
  const oldest = oldestQuietAt(sid);
  const hold = oldest === null ? null : oldest + maxHoldMs;
  if (batch === null) return hold;
  return hold === null ? batch : Math.min(batch, hold);
}

export const held = new Map<string, Map<string, Held>>();
export const taken = new Map<number, Taken>();
const fates = new Map<string, NoteFate>();
/** Senders still to be told their note was dropped; `tellsOut`: being told now (still written to the file). */
const tells: DropTell[] = [];
const tellsOut = new Set<DropTell>();

let opened = false;
/** False for a boot that could not read the file: it never writes it (openStore). */
let writable = true;
/** The file was there but could not be read or taken in: what it held is not in memory (storeUnread). */
let readFailed = false;
let loading: Promise<void> | null = null;
let loaded = false;
/** Bumped by a test reset: a write or load of an older generation does nothing. */
let generation = 0;
let writeChain: Promise<unknown> = Promise.resolve();
let queuedWrite: Promise<boolean> | null = null;

function storeFile(): string {
  return path.join(WALNUT_HOME, 'cache', 'held-notices.json');
}

export function metaOf(part: unknown): PartMeta {
  return part && typeof part === 'object' ? part as PartMeta : {};
}

/**
 * A task's own note (its words kept whole and never dropped but for a target that is gone).
 * A part written before the marker existed says so by its sending session (`from`): only a
 * session's note ever carried one.
 */
export function keptWhole(part: unknown): boolean {
  const m = metaOf(part);
  return m.whole === true || (m.whole === undefined && typeof m.from === 'string' && m.from.length > 0);
}

/**
 * A part that is someone's message: kept whole (keptWhole), or carrying its message id (a script's
 * no-reply note, his words below a thread copied to a leader). The fold cap never pushes it out
 * (the byte bound cuts a batched one's words to a line naming them, or pushes a script's out: capParts), or a script's note past its age (expiredByAge): it is delivered, or dropped for a target that is gone
 * (2026-12-12, the Reflection VP's audit: 12 of his thread messages copied to a project lead were
 * pushed out by the cap while the batch waited for the lead). Walnut's own notices (no id, or
 * by 'walnut' with no batch) are still capped and age out.
 */
export function neverPushedOut(part: unknown): boolean {
  if (keptWhole(part)) return true;
  const m = metaOf(part);
  if (typeof m.mid !== 'string' || !m.mid) return false;
  // Walnut's own quiet notes carry an id too (session-send-core.ts) but never go alone: they stay
  // capped and age out. A batched one (his words below a thread) goes by its batch: kept.
  return m.by !== 'walnut' || !!m.batch;
}

/** Bytes of whole notes (a task's, with a message id) waiting for `sid`, in the hold or taken by a message. */
export function wholeBytesHeld(sid: string): number {
  let bytes = 0;
  const add = (entries: Iterable<[string, Held]>) => {
    for (const [, v] of entries) {
      for (const p of v.parts ?? []) {
        const m = metaOf(p) as PartMeta & { text?: unknown };
        if (m.mid && keptWhole(p) && typeof m.text === 'string') bytes += Buffer.byteLength(m.text);
      }
    }
  };
  add(held.get(sid) ?? []);
  for (const t of taken.values()) if (t.sid === sid) add(t.entries);
  return bytes;
}

/**
 * A notice past its age limit that may go: none of its parts is a task's own note nor a batched
 * notice's (his words below a thread, a direction: their batch sends them). A script's note that
 * old goes with its fate: it waited three days on a target that could not take it.
 */
export function expiredByAge(v: Held, now: number): boolean {
  return now - v.at > HOLD_MAX_MS && !(v.parts ?? []).some((p) => keptWhole(p) || (neverPushedOut(p) && !!metaOf(p).batch));
}

/**
 * How many parts a folded notice under `key` keeps: FOLD_PARTS_MAX, but a key listed here keeps its
 * own (12-11, the VP: a leader's batch of his words below goes at 20 messages, org/thread-below-notice.ts).
 */
const FOLD_CAPS: ReadonlyMap<string, number> = new Map([[`${QUIET_NOTE_KEY}threads-below`, 20]]);
export function foldCapOf(key: string): number {
  return FOLD_CAPS.get(key) ?? FOLD_PARTS_MAX;
}

/** The newest `cap` of `all`, but every part that is someone's message kept (neverPushedOut): `out` is what the cap pushes out, oldest first; `kept` says which stay. */
function capParts(all: unknown[], cap: number): { parts: unknown[]; out: unknown[]; kept: boolean[] } {
  let over = all.length - cap;
  // Parts with an id that are not kept whole: never pushed out by the count. What they cost the notice
  // (words, title, a line each) is bounded (WHOLE_HELD_MAX_BYTES), so a rider stays a size a CLI takes
  // as one message (at most about HELD_ID_HARD_MAX_BYTES a key, short parts and cut lines included). Past it, the
  // oldest whose words can be read at their source (a batched part: his words on a thread, a
  // direction in the worker's chat) keep their place and id, their words cut to a line naming them
  // (2026-12-13: 3 of his thread messages copied to a stopped Main, and 38 to a leader on 12-09, had
  // been pushed out unread with nothing left of them). One with no other source (a script's note)
  // goes, with its fate. Past HELD_ID_HARD_MAX_BYTES, cut lines and all, the oldest go too, with
  // their fates (a target that never takes them: the hold never grows without end).
  const idPart = (p: unknown) => neverPushedOut(p) && !keptWhole(p);
  const textBytes = (p: unknown) => {
    const t = (metaOf(p) as { text?: unknown }).text;
    return typeof t === 'string' ? Buffer.byteLength(t) : 0;
  };
  // What a part costs the notice it is rendered into: its words, its title and a line of its own.
  const cost = (p: unknown) => textBytes(p) + Buffer.byteLength(metaOf(p).title ?? '') + PART_LINE_BYTES;
  const words = (p: unknown) => (idPart(p) && !metaOf(p).cut ? cost(p) : 0);
  let overWords = all.reduce<number>((n, p) => n + words(p), 0) - WHOLE_HELD_MAX_BYTES;
  const idTotal = all.reduce<number>((n, p) => n + (idPart(p) ? cost(p) : 0), 0);
  if (over <= 0 && overWords <= 0 && idTotal <= HELD_ID_HARD_MAX_BYTES) return { parts: all, out: [], kept: all.map(() => true) };
  // First the count and the words bound, oldest first; then the hard bound on what is left.
  const staying: Array<{ p: unknown; i: number }> = [];
  const kept: boolean[] = all.map(() => false);
  all.forEach((p, i) => {
    if (over > 0 && !neverPushedOut(p)) { over--; return; }
    const w = words(p);
    if (overWords > 0 && w > 0) {
      overWords -= w;
      if (!metaOf(p).batch) return;
      const stub = cutPart(p);
      // A part already as short as its line keeps its words (the hard bound still counts it).
      if (textBytes(stub) < textBytes(p)) { staying.push({ p: stub, i }); return; }
    }
    staying.push({ p, i });
  });
  let overHard = staying.reduce<number>((n, s) => n + (idPart(s.p) ? cost(s.p) : 0), 0) - HELD_ID_HARD_MAX_BYTES;
  const parts: unknown[] = [];
  for (const s of staying) {
    const b = idPart(s.p) ? cost(s.p) : 0;
    if (overHard > 0 && b > 0) { overHard -= b; continue; }
    kept[s.i] = true;
    parts.push(s.p);
  }
  // What goes is the original part (its fate is recorded by its id), oldest first.
  const out = all.filter((_, i) => !kept[i]);
  return { parts, out, kept };
}

/** A batched part whose words the bound takes out: it keeps its place and id, and a line naming where its words are. */
export function cutPart(part: unknown): unknown {
  const m = metaOf(part);
  const id = typeof m.mid === 'string' ? m.mid.split('@')[0] : '';
  const title = m.title ? `"${[...m.title.replace(/\s+/g, ' ')].slice(0, 120).join('')}"` : '';
  const where = [title, m.task ? `task ${m.task}` : '', id ? `message ${id}` : ''].filter(Boolean).join(', ');
  return { ...(part as object), cut: true, text: `[words cut here to keep this notice short; read them where they were written: ${where}]` };
}

/** A part's own time (a quiet note's, a topic line's), or undefined for one that has none (a riding row's text). */
function ownAt(part: unknown): number | undefined {
  const at = metaOf(part).at;
  return typeof at === 'number' && Number.isFinite(at) ? at : undefined;
}

/** When each part of `v` was held: its own `at`, else the time kept beside it (partsAt), else the notice's. */
export function partTimes(v: Held): number[] {
  const parts = v.parts ?? [];
  const beside = v.partsAt?.length === parts.length ? v.partsAt : undefined;
  return parts.map((p, i) => ownAt(p) ?? beside?.[i] ?? v.at);
}

export function slotOf(sid: string): Map<string, Held> {
  const slot = held.get(sid) ?? new Map<string, Held>();
  held.set(sid, slot);
  return slot;
}

/**
 * Store a folded notice of `all` parts under `key`, the newest foldCapOf(key) kept (and every part
 * that is a task's own note, however many). Returns the parts pushed out (the caller records them
 * dropped). Without a render (two restored halves meeting) the two texts are kept side by side.
 * `allAt` is when each of `all` was held: kept beside the parts while one has no time of its own.
 */
export function setFolded(
  slot: Map<string, Held>, key: string, all: unknown[], droppedBefore: number,
  render: Held['render'], at: number, olderText?: string, allAt?: readonly number[],
): unknown[] {
  const { parts, out, kept } = capParts(all, foldCapOf(key));
  const dropped = droppedBefore + out.length;
  const text = render ? render(parts, dropped) : [olderText, slot.get(key)?.text].filter(Boolean).join('\n\n');
  const partsAt = allAt?.length === all.length && parts.some((p) => ownAt(p) === undefined) ? allAt.filter((_, i) => kept[i]) : undefined;
  slot.set(key, { text, at, parts, dropped, ...(partsAt ? { partsAt } : {}), ...(render ? { render } : {}) });
  return out;
}

/**
 * Put `older` back under `key`: a newer plain notice of the same key wins; a folded one keeps both
 * parts' lists, oldest first, each note (by its message id) once. Returns the parts pushed out.
 */
export function mergeOlder(slot: Map<string, Held>, key: string, older: Held): unknown[] {
  const cur = slot.get(key);
  if (!cur) { slot.set(key, older); return []; }
  if (!older.parts || !cur.parts) return [];
  const ids = new Set(cur.parts.map((p) => metaOf(p).mid).filter(Boolean));
  const keep = older.parts.map((p) => { const mid = metaOf(p).mid; return !mid || !ids.has(mid); });
  const kept = older.parts.filter((_, i) => keep[i]);
  const keptAt = partTimes(older).filter((_, i) => keep[i]);
  return setFolded(slot, key, [...kept, ...cur.parts], (older.dropped ?? 0) + (cur.dropped ?? 0),
    cur.render ?? older.render, Math.max(cur.at, older.at), cur.render ?? older.render ? undefined : older.text, [...keptAt, ...partTimes(cur)]);
}

// ── fates ──

export function recordFate(mid: string, fate: NoteFate): void {
  fates.delete(mid);
  fates.set(mid, fate);
  while (fates.size > FATES_MAX) fates.delete(fates.keys().next().value as string);
}

export function fateOf(mid: string): NoteFate | undefined {
  return fates.get(mid);
}

/** What a tell's `told` ledger step says beyond the tell: what it tells of, and the session the message was for. */
export interface ToldStep { via: ToldVia; sessionId?: string }

/**
 * A sender to tell what became of its message (kept in the file until it is told), and the ledger's
 * `told` step that says so, written here, as it is queued: one place, so no tell goes unrecorded
 * (2026-11-27, the Reflection VP's audit: the hold's tells wrote none), and a restart reads it back
 * so the teller does not tell again (undelivered-tell.ts load). One that reaches no session is
 * written on its note's fate, or logged (tellUndeliverable).
 */
export function queueTell(t: DropTell & { mid: string }, told: ToldStep): void {
  tells.push(t);
  void import('./delivery-ledger.js').then((l) => l.recordSenderTold({
    id: t.mid, told: t.callerSid, via: told.via, why: t.reason, ...(told.sessionId ? { sessionId: told.sessionId } : {}), ...(t.taskId ? { taskId: t.taskId } : {}),
  })).catch(() => {});
}

/**
 * Take back queued tells that a message is not delivered yet (undelivered-tell.ts): it was delivered
 * since, or its void says what became of it. A tell already being told (takeTells) is left alone.
 * Returns whether one was taken back (the caller writes the file).
 */
export function forgetQueuedTells(mids: readonly string[]): boolean {
  const gone = new Set(mids);
  const taken = (t: DropTell) => t.subject === 'message' && t.kind === 'waiting' && !!t.mid && gone.has(t.mid);
  const back = tells.filter(taken).map((t) => t.mid!);
  if (!back.length) return false;
  tells.splice(0, tells.length, ...tells.filter((t) => !taken(t)));
  void import('./delivery-ledger.js').then((l) => l.recordSenderUntold(back)).catch(() => {});
  return true;
}

/** The senders to tell now; they stay in the file until settleTells says how it went. */
export function takeTells(): DropTell[] {
  const out = tells.splice(0, tells.length);
  for (const t of out) tellsOut.add(t);
  return out;
}

/** A batch takeTells gave is done: `untold` (delivery failed) waits for the next try. */
export function settleTells(batch: readonly DropTell[], untold: readonly DropTell[]): void {
  for (const t of batch) tellsOut.delete(t);
  tells.push(...untold);
}

export function pruneFates(now = Date.now()): boolean {
  let changed = false;
  for (const [mid, f] of fates) if (now - f.at > FATE_KEEP_MS) { fates.delete(mid); changed = true; }
  return changed;
}

/** The oldest `at` of the parts held for `sid` that `pick` takes; a sender's tell counts only when nothing else picked is held. */
function oldestOf(sid: string, pick: (key: string, part: unknown) => boolean): number | null {
  let oldest: number | null = null;
  let oldestTell: number | null = null;
  for (const [key, v] of held.get(sid) ?? []) {
    for (const p of v.parts ?? []) {
      if (!pick(key, p)) continue;
      const at = metaOf(p).at ?? v.at;
      if (typeof at !== 'number' || !Number.isFinite(at)) continue;
      if (key === DROP_TELL_KEY) { if (oldestTell === null || at < oldestTell) oldestTell = at; } else if (oldest === null || at < oldest) oldest = at;
    }
  }
  return oldest ?? oldestTell;
}

/**
 * The max hold's clock: when the oldest part held for `sid` that the quiet lap watches and that is
 * no batched notice (a quiet note, a tell; never a batch's, which has its own clock: batchDue) was
 * sent (its part's own `at`, kept on disk), or null. A sender's tell counts only when nothing else
 * is held: an old tell never makes a new note's wait read older.
 */
export function oldestQuietAt(sid: string): number | null {
  return oldestOf(sid, (key, p) => quietWatched(key, p) && batchOf(p) === null);
}

/** When the oldest part held for `sid` that the quiet lap watches (a batch's included) was sent, or null: it watches nothing there. */
export function oldestWatchedAt(sid: string): number | null {
  return oldestOf(sid, quietWatched);
}

/**
 * Why what is held for a session still waits (op_result's held_note says it), as the last lap found
 * it: `notes` for the parts that never go alone (a tell), `batch` for what goes by a rule (the quiet
 * notes, a batch) (null: the
 * batch's own clock says it). Said only while the same oldest watched part waits.
 */
const quietWaitWhy = new Map<string, { notes: string; batch: string | null; oldest: number }>();
export function setQuietWaitWhy(sid: string, why: { notes: string; batch: string | null } | null): void {
  const oldest = oldestWatchedAt(sid);
  if (why && oldest !== null) quietWaitWhy.set(sid, { ...why, oldest }); else quietWaitWhy.delete(sid);
}
/** The lap's last word on what is held for `sid`: for its batch (`batch`), else for its notes. */
export function quietWaitWhyOf(sid: string, batch = false): string | undefined {
  const w = quietWaitWhy.get(sid);
  if (!w || w.oldest !== oldestWatchedAt(sid)) return undefined;
  return batch ? w.batch ?? undefined : w.notes;
}

/**
 * The session a tell about this note waits for (held under DROP_TELL_KEY), and its kind, or null.
 * A tell that it was dropped wins over one that it still waits (the newer news).
 */
export function heldTellOf(mid: string): { sid: string; kind: TellKind } | null {
  let waiting: { sid: string; kind: TellKind } | null = null;
  const look = (sid: string, entries: Iterable<[string, Held]>) => {
    for (const [key, v] of entries) {
      if (key !== DROP_TELL_KEY) continue;
      for (const p of v.parts ?? []) {
        for (const t of metaOf(p).told ?? []) {
          if (!t || t.mid !== mid) continue;
          if ((t.kind ?? 'dropped') === 'dropped') return { sid, kind: 'dropped' as const };
          waiting ??= { sid, kind: 'waiting' };
        }
      }
    }
    return null;
  };
  for (const [sid, slot] of held) { const hit = look(sid, slot); if (hit) return hit; }
  for (const t of taken.values()) { const hit = look(t.sid, t.entries); if (hit) return hit; }
  return waiting;
}

/** Where a note with this message id waits now, or null. */
export function waitingNote(mid: string): { sid: string; key: string; at: number; part: unknown } | null {
  const find = (sid: string, entries: Iterable<[string, Held]>) => {
    for (const [key, v] of entries) {
      const part = v.parts?.find((p) => metaOf(p).mid === mid);
      if (part) return { sid, key, at: metaOf(part).at ?? v.at, part };
    }
    return null;
  };
  for (const [sid, slot] of held) { const hit = find(sid, slot); if (hit) return hit; }
  for (const t of taken.values()) { const hit = find(t.sid, t.entries); if (hit) return hit; }
  return null;
}

// ── the file ──

function validHeld(v: unknown): Held | null {
  if (!v || typeof v !== 'object') return null;
  const e = v as Record<string, unknown>;
  if (typeof e.text !== 'string' || typeof e.at !== 'number' || !Number.isFinite(e.at)) return null;
  const whileOpen = Array.isArray(e.whileOpen) ? e.whileOpen.filter((x): x is string => typeof x === 'string') : [];
  const partsAt = Array.isArray(e.parts) && Array.isArray(e.partsAt) && e.partsAt.length === e.parts.length
    && e.partsAt.every((x) => typeof x === 'number' && Number.isFinite(x)) ? e.partsAt as number[] : undefined;
  return {
    text: e.text, at: e.at,
    ...(whileOpen.length ? { whileOpen } : {}),
    ...(Array.isArray(e.parts) ? { parts: e.parts } : {}),
    ...(typeof e.dropped === 'number' && e.dropped > 0 ? { dropped: e.dropped } : {}),
    ...(partsAt ? { partsAt } : {}),
  };
}

function validFate(v: unknown): NoteFate | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if ((f.state !== 'delivered' && f.state !== 'dropped') || typeof f.at !== 'number' || typeof f.sid !== 'string') return null;
  return {
    state: f.state, at: f.at, sid: f.sid,
    ...(typeof f.why === 'string' ? { why: f.why } : {}), ...(typeof f.row === 'string' ? { row: f.row } : {}),
  };
}

function validTell(v: unknown): DropTell | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as Record<string, unknown>;
  if (typeof t.callerSid !== 'string' || typeof t.op !== 'string' || typeof t.reason !== 'string') return null;
  return {
    callerSid: t.callerSid, op: t.op, taskId: typeof t.taskId === 'string' ? t.taskId : '', reason: t.reason,
    at: typeof t.at === 'number' && Number.isFinite(t.at) ? t.at : Date.now(),
    tries: typeof t.tries === 'number' && Number.isFinite(t.tries) ? t.tries : 0,
    ...(typeof t.mid === 'string' ? { mid: t.mid } : {}),
    ...(typeof t.fromTask === 'string' ? { fromTask: t.fromTask } : {}),
    ...(t.kind === 'waiting' || t.kind === 'dropped' ? { kind: t.kind } : {}),
    ...(t.subject === 'message' ? { subject: 'message' as const } : {}),
  };
}

/** The file's notices, fates and tells, or null when it is not a file this version reads. */
function parseFile(raw: string): { sessions: Array<[string, string, Held]>; fates: Array<[string, NoteFate]>; tells: DropTell[] } | null {
  let doc: unknown;
  try { doc = JSON.parse(raw); } catch { return null; }
  if (!doc || typeof doc !== 'object' || (doc as { version?: unknown }).version !== VERSION) return null;
  const d = doc as { sessions?: unknown; fates?: unknown; tells?: unknown };
  const sessions: Array<[string, string, Held]> = [];
  for (const [sid, keys] of Object.entries(d.sessions && typeof d.sessions === 'object' ? d.sessions : {})) {
    for (const [key, v] of Object.entries(keys && typeof keys === 'object' ? keys as object : {})) {
      const h = validHeld(v);
      if (h) sessions.push([sid, key, h]);
    }
  }
  const out: Array<[string, NoteFate]> = [];
  for (const [mid, v] of Object.entries(d.fates && typeof d.fates === 'object' ? d.fates : {})) {
    const f = validFate(v);
    if (f) out.push([mid, f]);
  }
  const told = (Array.isArray(d.tells) ? d.tells : []).map(validTell).filter((t): t is DropTell => !!t);
  return { sessions, fates: out, tells: told };
}

/**
 * Open the file (server boot): what waited before the restart joins what was held since, older
 * first. Idempotent. Never throws, and always settles (a send waits on it):
 *  - no file: empty;
 *  - a file this version does not read (another release's shape, or not JSON): set aside as
 *    `held-notices.json.backup-<time>` so the first write does not erase it, then empty;
 *  - a read error (permissions, no file handles): this boot keeps its notices in memory only and
 *    never writes the file, so what it holds is not written over.
 * Notices held before the file was read are written once it is.
 */
export function openStore(): Promise<void> {
  if (loading) return loading;
  opened = true;
  const gen = generation;
  loading = (async () => {
    try {
      let raw: string | null = null;
      try {
        raw = await fsp.readFile(storeFile(), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          writable = false;
          readFailed = true;
          log.session.warn('held notices: the file could not be read; this boot keeps them in memory only', { error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (gen !== generation) return;
      const file = raw === null ? null : parseFile(raw);
      if (raw !== null && !file) {
        const aside = `${storeFile()}.backup-${Date.now()}`;
        await fsp.rename(storeFile(), aside).catch(() => { writable = false; });
        log.session.warn('held notices: the file is not one this version reads; set aside, starting empty', { aside, writable });
      }
      if (gen !== generation) return;
      const heldBefore = held.size > 0;
      for (const [sid, key, h] of file?.sessions ?? []) {
        // Pushed out by what was held since boot: told like any part the fold cap drops.
        const out = mergeOlder(slotOf(sid), key, h);
        if (out.length) onPushedOut(sid, out);
      }
      for (const [mid, f] of file?.fates ?? []) if (!fates.has(mid)) fates.set(mid, f);
      // Senders a dropped note was not yet told about: told with the next sweep's flush.
      tells.unshift(...(file?.tells ?? []));
      if (file?.sessions.length) log.session.info('held notices kept across the restart', { notices: file.sessions.length, sessions: held.size });
      if (heldBefore) void persist();
    } catch (err) {
      log.session.warn('held notices: the file could not be taken in; what it held waits there', { error: err instanceof Error ? err.message : String(err) });
      writable = false;
      readFailed = true;
    } finally {
      if (gen === generation) loaded = true;
    }
  })();
  return loading;
}

/** Whether this process opened the file (the server): only it delivers what waited too long. */
export function storeOpened(): boolean {
  return opened;
}

/**
 * The file was there and this boot could not read it (or take it in): what it held waits in the
 * file, not in memory, so a list of what is held here is not the whole truth (held-notes-list.ts).
 */
export function storeUnread(): boolean {
  return readFailed;
}

/** Null when reads may go on now (loaded, or never opened); else the load to wait for. */
export function storeLoading(): Promise<void> | null {
  return loading && !loaded ? loading : null;
}

/** Hook for parts a merge pushed out (held-notices.ts sets it: they are recorded dropped and told). */
let onPushedOut: (sid: string, parts: unknown[]) => void = () => {};
export function setPushedOutHandler(fn: (sid: string, parts: unknown[]) => void): void {
  onPushedOut = fn;
}

function snapshot(): string {
  const view = new Map<string, Map<string, Held>>();
  for (const [sid, slot] of held) view.set(sid, new Map(slot));
  for (const t of taken.values()) {
    const slot = view.get(t.sid) ?? new Map<string, Held>();
    view.set(t.sid, slot);
    for (const [key, v] of t.entries) mergeOlder(slot, key, v);
  }
  const sessions: Record<string, Record<string, Omit<Held, 'render'>>> = {};
  for (const [sid, slot] of view) {
    if (!slot.size) continue;
    sessions[sid] = {};
    for (const [key, { render: _render, ...v }] of slot) sessions[sid][key] = v;
  }
  const tellsNow = [...tellsOut, ...tells];
  return JSON.stringify({ version: VERSION, sessions, fates: Object.fromEntries(fates), ...(tellsNow.length ? { tells: tellsNow } : {}) });
}

/** A write this large or slow is logged: the whole state is serialized on the event loop. */
const BIG_WRITE_BYTES = 1024 * 1024;
const SLOW_WRITE_MS = 50;

/**
 * Write what waits now. Resolves once a write that started after this call is on disk (writes are
 * coalesced: a change made while one is queued rides it): true when it is, false when it is not (a
 * failed write is logged and the notices still wait in memory; a boot that cannot write keeps them
 * in memory only). Never rejects. A no-op (true) until the file was opened.
 */
export function persist(): Promise<boolean> {
  // Every change of what is held ends in a persist (or a take, pendingHeldNotices): browsers hear of it.
  heldChanged();
  if (!opened) return Promise.resolve(true);
  if (queuedWrite) return queuedWrite;
  const gen = generation;
  const next: Promise<boolean> = writeChain.then(async () => {
    if (queuedWrite === next) queuedWrite = null;
    try {
      // Never before the file's own notices are in memory: they would be written over.
      await loading;
      if (gen !== generation) return true;
      if (!writable) return false;
      const file = storeFile();
      await fsp.mkdir(path.dirname(file), { recursive: true });
      const { writeFileAtomic } = await import('../config-store.js');
      const t0 = performance.now();
      const text = snapshot();
      const ms = performance.now() - t0;
      if (text.length > BIG_WRITE_BYTES || ms > SLOW_WRITE_MS) {
        log.session.warn('held notices: a large write', { bytes: text.length, serializeMs: Math.round(ms), sessions: held.size, fates: fates.size });
      }
      await writeFileAtomic(file, text, 0o600);
      return true;
    } catch (err) {
      log.session.warn('held notices: not saved', { error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  });
  queuedWrite = next;
  writeChain = next.catch(() => {});
  return next;
}

// ── telling browsers ──

/** What each session held at the last `session:held-notes-changed` round: one event per session that changed. */
let lastSeen = new Map<string, string>();
let changeTimer: ReturnType<typeof setTimeout> | null = null;

/** FNV-1a over the text: a rewrite of the same length is a change too. */
function textHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

function signatureOf(slot: Map<string, Held>): string {
  return [...slot].map(([key, v]) => `${key}\u0000${v.at}\u0000${v.parts?.length ?? 0}\u0000${v.text.length}\u0000${textHash(v.text)}`).join('\u0001');
}

/**
 * Something held may have changed: once this tick is over, every session whose held items differ
 * from the last round gets one `session:held-notes-changed` (the chat's held-notes line reads its
 * list again, experiment held_notes_visible). Called by persist (every hold, put back, move, drop
 * and cut ends in one) and by the take (pendingHeldNotices), so no writer has to remember it.
 * With the experiment off no chat reads the list: nothing is scanned and nothing is sent.
 */
export function heldChanged(): void {
  if (changeTimer || !heldNotesVisibleNow()) return;
  changeTimer = setTimeout(() => {
    changeTimer = null;
    const now = new Map<string, string>();
    for (const [sid, slot] of held) if (slot.size) now.set(sid, signatureOf(slot));
    const changed = [...new Set([...now.keys(), ...lastSeen.keys()])].filter((sid) => now.get(sid) !== lastSeen.get(sid));
    lastSeen = now;
    if (!changed.length) return;
    void import('../event-bus.js').then(({ bus, EventNames }) => {
      for (const sessionId of changed) bus.emit(EventNames.SESSION_HELD_NOTES_CHANGED, { sessionId }, ['web-ui'], { source: 'held-notices' });
    }).catch(() => {});
  }, 0);
  (changeTimer as { unref?: () => void }).unref?.();
}

/** Test seam: a change round is queued (heldChanged asked for one and it has not run yet). */
export function _heldChangeQueuedForTesting(): boolean {
  return changeTimer !== null;
}

/** Server stop: resolves once every write asked for is on disk. */
export async function closeStore(): Promise<void> {
  await writeChain;
}

/** Test seam: forget everything; `keepFile` keeps it on disk (what a restart leaves), else it goes too. */
export async function _resetHeldStoreForTesting(opts: { keepFile?: boolean } = {}): Promise<void> {
  await writeChain;
  clearNow(!opts.keepFile);
}

/** Sync reset (held-notices.ts _clearHeldNotices): the file goes only when this process opened it. */
export function clearNow(removeFile = true): void {
  const wasOpen = opened;
  generation++;
  held.clear();
  taken.clear();
  fates.clear();
  tells.length = 0;
  tellsOut.clear();
  quietWaitWhy.clear();
  lastSeen = new Map();
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = null;
  opened = false;
  writable = true;
  readFailed = false;
  loaded = false;
  loading = null;
  queuedWrite = null;
  writeChain = Promise.resolve();
  if (removeFile && wasOpen) fs.rmSync(storeFile(), { force: true });
}
