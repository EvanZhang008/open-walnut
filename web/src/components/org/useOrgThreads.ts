/**
 * An Org node's Threads (GET /api/v1/tasks/:id/threads), kept current by `org-threads:changed`
 * and re-read on reconnect. Writes made here show at once and are undone when the server refuses.
 */
import './reads-nothing-switch';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { fetchOrgThread, fetchOrgThreads, forgetHeldThreads, patchOrgThread, undoOrgThreadChange, undoOrgThreadPick, type OrgThread, type OrgThreadPatch } from '@/api/org-threads';
import { onlyRowOwner, ownerField } from '@/api/thread-owner';
import { useEvent } from '@/hooks/useWebSocket';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { statusWithThreads } from '@/hooks/status-prediction';
import { useExperimental } from '@/hooks/useExperimental';
import { threadCounts } from '@open-walnut/thread-groups';
import { sharedAnswers, type ThreadCounts } from '@open-walnut/thread-view';
import { log } from '@/utils/log';
import { runWhenVisible } from '@/utils/page-visibility';
import { pageRests, runNowOrWhenShown } from '@/utils/page-rests';
import { afterPaint } from '@/utils/after-paint';
import { paintedBeforeWrite } from '@/utils/write-after-paint';
import { pageNow, isAfter } from './page-clock';
import { answeredHere } from './answered-asks-here';
import { letGoOf } from './ack-stay-release';
import { foldsWithFirstRead } from './fold-as-he-leaves';
import { hearCardsRead, resetCardsReadForTest } from './cards-read';
import { hearQueued, hearQueuedRead, resetQueuedForTest, takeQueued, type NodeQueued } from './queued-now';
import { LEFT_HOLD_MS, drawLeft, leftAnswered, leftHolds, leftMark, overtaken, patchLeaves, type LeaveHow, type LeftMark } from './thread-left';
import { readEnded, readGoesOut, readsShown, type ReadsInFlight } from './reads-in-flight';
import { heardOn, keptOpen, nextSnoozeEnd, optimistic, repliedOn, waitsEnded, type HeardBox } from './thread-drawn-now';
import { leftByHimAt } from './leave-motion-parts';
import { whenMotionReports, type MotionReport } from './leave-motion-report';
import { FADE_MS, SETTLE_MAX_MS } from './close-motion';
import { threadsWorkBegin } from './threads-work';
import type { UndoableChange } from '../../../../src/core/org/thread-undoable';
import { fieldOfAsk, PICK_NOT_UNDONE, PICK_STANDS, wordsBackWith } from './pick-undo';
import { CHANGED_WORDS, ELSEWHERE_WORDS, failureOfPatch, failureWords, KEPT_WORDS, takeBackWords, UNDO_LINE, wroteElsewhere } from './thread-write-failure';
import { actedOn, onRefusedLate, refusedLate } from './kept-press';
import { UNDONE } from './ack-grace';
import { wasTakenBack } from '@/api/kept-writes';
import { minuteNow, subscribeMinute } from '@/utils/minute-clock';
import { inServedOrder, sameRows, takeRows, withRecord } from './thread-row-merge';
import { cardNow, changedSince, keepPast, listedOf, lookState, namedIds, noNamed, noteChanged, wantNamed, wentInto, type NamedThreads } from './named-threads';
import { readNothing, type LeaveSettle, type LeftFailure, type OrgThreadsState, type WriteOpts } from './org-threads-state';
import { markThreadsReadOnly } from '../../../../src/core/org/thread-kept';
import { marksOnly } from '../../../../src/lib/threads-change';

export type { LeaveSettle, LeftFailure, OrgThreadsState, WriteOpts } from './org-threads-state';
export { heardOn, type HeardBox } from './thread-drawn-now';

/**
 * One list per node for the whole page, not one per surface that shows it: the Org page's node
 * and the session column of the same task both read it, so a thread acted on in one is already
 * changed in the other (each used to keep its own copy and hear of the other's write from the
 * server). `drawn` is what every surface shows: the last read with the writes still on their
 * way laid over it. A node opened again draws it in its first frame while the read behind it
 * brings it current (2026-11-04: every node switch showed "Loading…").
 */
interface NodeThreads {
  read: OrgThread[] | null; pending: Map<string, OrgThreadPatch>; drawn: OrgThread[] | null; seq: number;
  /** The cards named by their id that are in no list (named-threads.ts), and `drawn` with their rows. */
  named: NamedThreads; all: OrgThread[] | null;
  /** The reads of its cards still out, several per card at once (reads-in-flight.ts): `pending` draws them as one. */
  reads: ReadsInFlight;
  /** His answers to questions its cards keep open, still out: what each reads is drawn read (thread-drawn-now.ts repliedOn). */
  answering: Set<{ id: string; words: string; at: string; box: HeardBox }>;
  /** performance.now() of the last write answered: the server's statuses for it may still be on the way. */
  settledAt: number;
  /** The server counts this node's threads into its status (seen once on a row). */
  counted: boolean;
  /** Reads that caught a surface up (a mount, a reconnect): a change across one was never on screen (thread-moves.ts). */
  catchUp: number;
  /** A read the surfaces hearing the same event (or mounting together) share, until this task ends. */
  joinable?: { why: string; p: Promise<boolean | 'stale'> };
  /** The one read of this node on its way: a node is never read twice at once. */
  inFlight?: Promise<boolean | 'stale'>;
  /** The read asked for while one was on its way: one more after it, for every ask since. */
  trailing?: { whys: Set<string>; p: Promise<boolean | 'stale'>; resolve: (v: boolean | 'stale') => void };
  /** The node-wide timer of a read for a listed task that changed, and when the last one started. */
  ownerTimer?: ReturnType<typeof setTimeout>;
  ownerReadAt: number;
  /** When the last read of the node ended (Date.now(), 0 none) and how long it took: the next read for a listed task waits on both. */
  readEndedAt: number; readTookMs: number;
  /** In the page's one order of events (eventOrder): the last read's start, and the first listed task's change no read has started since (0 none). */
  readStartOrder: number; ownerAskOrder: number;
  /** The last read that counted failed: every surface says so until one succeeds, whatever started it. */
  failed: boolean;
  /** Surfaces showing the node now: a node nobody shows is not read for a listed task's change. */
  surfaces: number;
  /** How many org-threads:queued lists were heard (core/org/turn-queued.ts): a read that started before the last one says nothing of it (queued-now.ts). */
  queuedSeq: number;
  /** The threads he just took out of his sight himself (thread-left.ts), until a read shows it. */
  left: Map<string, LeftMark>;
  /** His last action on a thread that failed (its card is back). */
  failures: Map<string, LeftFailure>;
  /** The timers that end each mark at LEFT_HOLD_MS. */
  leftTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** When the read drawn now left the page, and the one on its way, on the page clock (page-clock.ts; null none): live words wait for one sent after they came (card-live-hold.ts). */
  readSeen: number | null; flightSeen: number | null;
}
/** How long after a write's answer the server's derived status for an EARLIER write may still land. */
const SETTLE_MS = 3_000;
const nodes = new Map<string, NodeThreads>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** The cards' own listeners for the marks (isLeft, failureOf): told first, alone, so the card goes in the frame of his action. */
const leftListeners = new Set<() => void>();
const subscribeLeft = (fn: () => void) => { leftListeners.add(fn); return () => { leftListeners.delete(fn); }; };
const notifyLeft = () => { for (const fn of [...leftListeners]) fn(); };
// A press an earlier page kept was answered (kept-press.ts): the node is read, and a refusal is said on its card.
onRefusedLate((taskId) => { notifyLeft(); if (taskId && nodes.has(taskId)) void readNode(taskId, 'write'); });
function nodeOf(taskId: string): NodeThreads {
  let n = nodes.get(taskId);
  if (!n) { n = { read: null, pending: new Map(), reads: new Map(), answering: new Set(), drawn: null, named: noNamed(), all: null, seq: 0, settledAt: 0, counted: false, catchUp: 0, ownerReadAt: 0, readEndedAt: 0, readTookMs: 0, readStartOrder: 0, ownerAskOrder: 0, failed: false, surfaces: 0, left: new Map(), failures: new Map(), leftTimers: new Map(), queuedSeq: 0, readSeen: null, flightSeen: null }; nodes.set(taskId, n); }
  return n;
}
/**
 * org-threads:queued: the node's list of his messages its sessions' running turns do not answer
 * changed (core/org/turn-queued.ts). No read, and no row of it is new: the cards with words being written
 * hear it (queued-now.ts), and those words move to the box of the message the turn took. Kept over a read
 * that started before it.
 */
function heardQueued(taskId: string, queued: NodeQueued): void {
  const node = nodes.get(taskId);
  if (!node) return;
  node.queuedSeq++;
  hearQueued(taskId, queued);
}

/** Recompute what a node's surfaces draw, and tell them. */
function redraw(taskId: string): OrgThread[] | null {
  const n = nodeOf(taskId);
  const now = Date.now();
  for (const [id, m] of n.left) if (!leftHolds(m, now)) endHold(n, taskId, id, m, now);
  let patched = n.read && n.pending.size
    ? n.read.map((t) => { const p = n.pending.get(t.id); return p ? optimistic(t, p, n.read!) : t; })
    : n.read;
  for (const a of n.answering) patched = patched && patched.map((t) => (t.id === a.id ? repliedOn(t, a.words, a.at, a.box) : t));
  n.all = patched && drawLeft(waitsEnded(patched, now), n.left, now);
  n.drawn = listedOf(n.named, n.all, n.drawn);
  // Never written in place from here on (an update is a new row): what the list, its groups and its counts work out of
  // a row is kept with it, so a draw works out the rows that changed and no other (thread-kept.ts).
  if (n.all) markThreadsReadOnly(n.all);
  if (n.drawn && n.drawn !== n.all) markThreadsReadOnly(n.drawn);
  // The lists draw the marks now: the card he acted on is theirs again (a list of the ones in progress may show it).
  let handed = false;
  for (const m of n.left.values()) if (m.card) { delete m.card; handed = true; }
  for (const fn of [...listeners]) fn();
  if (handed) notifyLeft();
  return n.drawn;
}

/** A mark the server never overtook ends: the server's row wins. */
function endHold(n: NodeThreads, taskId: string, threadId: string, m: LeftMark, now: number = Date.now()): void {
  if (n.left.get(threadId) !== m) return;
  log.info('org-threads', 'card he took away: the server never showed his action, the server wins', { taskId, threadId, how: m.how, heldMs: now - m.at });
  dropLeft(n, threadId, m);
}

/** Take a mark away (its timer too). `only`: just that mark, the one an action set (a newer action's mark stays). */
function dropLeft(n: NodeThreads, threadId: string, only?: LeftMark): void {
  if (only && n.left.get(threadId) !== only) return;
  if (!n.left.delete(threadId)) return;
  const timer = n.leftTimers.get(threadId);
  if (timer) clearTimeout(timer);
  n.leftTimers.delete(threadId);
  notifyLeft();
}

/** How long his leave's row waits for the close motion's report: its whole plan, a fade held for the page's work, and a long glide. */
const MOTION_REPORT_WAIT_MS = FADE_MS + SETTLE_MAX_MS + 5_000;

/** He took the card out of his sight: drawn through `view` until a read shows his action, at most LEFT_HOLD_MS. Returns the mark, so his action's failure takes away only its own. */
function markLeft(taskId: string, threadId: string, how: LeaveHow, view: LeftMark['view'], card?: string): LeftMark {
  const n = nodeOf(taskId);
  dropLeft(n, threadId);
  n.failures.delete(threadId);
  actedOn(threadId);
  const mark: LeftMark = { ...leftMark(n.read?.find((t) => t.id === threadId), how, view), ...(card ? { card } : {}) };
  n.left.set(threadId, mark);
  // The timer ends the mark itself: nothing rests on the clock reading past LEFT_HOLD_MS when it fires.
  const end = (): void => {
    if (nodes.get(taskId) !== n) return;
    // Not answered yet (the server is away, his words are kept: api/kept-writes.ts): the card stays as he left it.
    const more = mark.out ? LEFT_HOLD_MS : (mark.answered ?? 0) + LEFT_HOLD_MS - Date.now();
    if (more > 0 && n.left.get(threadId) === mark) { n.leftTimers.set(threadId, setTimeout(end, more)); return; }
    endHold(n, taskId, threadId, mark); redraw(taskId);
  };
  n.leftTimers.set(threadId, setTimeout(end, LEFT_HOLD_MS));
  notifyLeft();
  // Real use says how fast a card leaves: his action to the next frame, logged after that frame is
  // painted; with the close motion on, the one row waits for what the motion did (leave-motion-report.ts).
  const t0 = performance.now();
  const motion = leftByHimAt([threadId]) !== null;
  let frameMs: number | null = null;
  let report: MotionReport | null = null;
  let said = false;
  const say = () => {
    if (said || frameMs === null || (motion && !report)) return;
    said = true;
    log.info('org-threads', 'card he took away: left', { taskId, threadId, how, frameMs, ...(report ? { motion: report } : {}) });
  };
  if (motion) {
    const stop = whenMotionReports(threadId, (r) => { report = r; say(); });
    setTimeout(() => { if (report) return; stop(); report = { played: false, why: 'not seen by the motion' }; say(); }, MOTION_REPORT_WAIT_MS);
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
    frameMs = Math.round(performance.now() - t0);
    setTimeout(say, 0);
  });
  return mark;
}

/** The reasons every surface of one node hears at the same moment: one read answers them all. */
const SHARED_READS: ReadonlySet<string> = new Set(['open', 'changed', 'reconnect', 'snooze-ended']);
/** The reads that bring a surface up to date after it was away: what they change was never drawn as a move. */
const CATCH_UP_READS: ReadonlySet<string> = new Set(['open', 'reconnect']);

/**
 * Reads whose answer must start after them: a write of this page (an answer already on its way
 * predates it) and a catch-up (a surface's first frame must be a catch-up read, so a change across
 * it is never drawn as a move). The answer on its way is dropped and one read follows it.
 */
const DROPS_IN_FLIGHT: ReadonlySet<string> = new Set(['write', 'failed', 'split', 'open', 'reconnect']);
/**
 * A task a thread lists changed (its status, its ask): the node is read again at most this often.
 * Those events come several a second from a busy team, and each used to start a read per surface
 * of the node, in parallel (2026-11-21: one Mac app window read a VP's Threads 2 to 4 at a time
 * about every 1.5 s, 1604 reads in an hour, and the page's connection pool filled up so every
 * other request waited 20 to 60 s and was rejected).
 */
export const OWNER_READ_GAP_MS = 5_000;
/** The first read after a listed task changed waits this long, so a burst of changes is one read. */
const OWNER_READ_DELAY_MS = 150;
/**
 * A slow server is read less often for a listed task's change: besides at most one such read per
 * OWNER_READ_GAP_MS from its start, the next waits OWNER_READ_SLOW_FACTOR times as long as the last
 * read of the node took, from its END (2026-12-14, a loaded Mac: each read took 1 to 2 s and every
 * tab still started one every 5 s, however long the last took). A fast server keeps today's times. A read of the node's own change
 * (org-threads:changed), a write, a reconnect or a snooze's end still reads at once.
 */
const OWNER_READ_SLOW_FACTOR = 2;
/** The gap before the next read for a listed task's change, from now (ownerReadSoon). Pure. */
export function ownerReadWait(n: Pick<NodeThreads, 'ownerReadAt' | 'readEndedAt' | 'readTookMs'>, now: number): number {
  const fromStart = n.ownerReadAt + OWNER_READ_GAP_MS;
  const fromEnd = n.readEndedAt + OWNER_READ_SLOW_FACTOR * n.readTookMs;
  return Math.max(OWNER_READ_DELAY_MS, fromStart - now, fromEnd - now);
}
/** Which came first of a read's start and a change heard (the clock's millisecond cannot tell). */
let eventOrder = 0;

/**
 * Read a node's threads. True when the list is drawn, false when the read failed, 'stale' when a
 * later read of the node won. Several surfaces show one node (the Org page, its chat's top thread,
 * a Threads pane): an event they all hear, or a mount they share, starts one read, not one each.
 * At most one read of a node is on its way at a time: asks made meanwhile, for any reason and
 * from any surface, become ONE read after it (it starts after their change, so it sees it).
 */
function readNode(taskId: string, why: string): Promise<boolean | 'stale'> {
  const node = nodeOf(taskId);
  if (SHARED_READS.has(why) && node.joinable?.why === why) return node.joinable.p;
  if (DROPS_IN_FLIGHT.has(why)) node.seq++;
  if (node.inFlight) {
    if (!node.trailing) {
      let resolve: (v: boolean | 'stale') => void = () => undefined;
      const p = new Promise<boolean | 'stale'>((r) => { resolve = r; });
      node.trailing = { whys: new Set(), p, resolve };
    }
    node.trailing.whys.add(why);
    return node.trailing.p;
  }
  return startRead(taskId, node, new Set([why]));
}

function startRead(taskId: string, node: NodeThreads, whys: ReadonlySet<string>): Promise<boolean | 'stale'> {
  const mine = ++node.seq;
  const queuedAt = node.queuedSeq;
  // Out until its answer is drawn (threads-work.ts: a close's fade waits for it).
  const landed = threadsWorkBegin();
  const catchUp = [...whys].some((w) => CATCH_UP_READS.has(w));
  const startedAt = pageNow();
  const began = Date.now();
  node.readStartOrder = ++eventOrder;
  const p: Promise<boolean | 'stale'> = fetchOrgThreads(taskId).then((next) => {
    // A later read of this node wins: an answer that comes back late is dropped.
    if (mine !== node.seq) return 'stale';
    // The first read since he is back folds what was handled while he was away.
    foldsWithFirstRead(taskId, began);
    hearCardsRead(taskId, next);
    // The marks this read overtook (his action filed, news after it, out of his sight anyway): the server's row now.
    let dropped = false;
    for (const id of overtaken(node.left, next)) { dropLeft(node, id); dropped = true; }
    // Off the rows (queued-now.ts); a list heard while this read was on its way is newer than its own.
    const { rows: listed, queued } = takeQueued(next);
    hearQueuedRead(taskId, listed, node.queuedSeq === queuedAt ? queued : null);
    const fresh = keepPast(node.named, listed, node.read);
    // A thread that did not change keeps its object (takeRows), so its card and what is cached by it stay;
    // a snooze's end still gets a new list (below), its threads kept. No list read yet (null): the answer as it came.
    const kept = node.read ? takeRows(node.read, fresh) : fresh;
    const read = kept === node.read && whys.has('snooze-ended') ? kept.slice() : kept;
    // A re-read that brought nothing new (every reconnect reads each node again) keeps the drawn
    // list: no surface of the node draws again, since one reconnect can read many nodes at once.
    // Not a snooze's end: the lists regroup by the clock and the next snooze's timer is set only
    // when the list object is new (the snooze effect below), whatever the server's answer.
    if (!dropped && !node.failed && !whys.has('snooze-ended') && sameRows(node.read, read)) {
      // Its start is still stamped: live words held for a read begun after them (card-live-hold.ts) are
      // released by this one too. Only the readers of that stamp draw; the lists keep `drawn`.
      if (node.readSeen !== startedAt) { node.readSeen = startedAt; for (const fn of [...listeners]) fn(); }
      lookForNamed(taskId, node);
      return true;
    }
    // The held answer again (an unchanged poll hands back the very array, api/org-threads.ts) taken
    // anyway (a snooze's end, a failure cleared, a mark dropped): a new list object all the same, so
    // the surfaces draw and the snooze effect below sets its next timer.
    node.read = read === node.read ? [...read] : read;
    node.failed = false; node.readSeen = startedAt;
    if (catchUp) node.catchUp++;
    redraw(taskId);
    lookForNamed(taskId, node);
    return true;
  }, (err: unknown) => {
    if (mine !== node.seq) return 'stale';
    log.warn('org-threads', 'threads read failed', { taskId, why: [...whys].join(','), error: err instanceof Error ? err.message : String(err) });
    node.failed = true;
    redraw(taskId);
    return false;
  }).finally(() => {
    landed();
    node.readEndedAt = Date.now();
    node.readTookMs = node.readEndedAt - began;
    if (node.inFlight !== p) return;
    node.inFlight = undefined;
    const next = node.trailing;
    node.trailing = undefined;
    // Dropped on its way, a snooze's end is still to be drawn: the read after it brings a new list for it, whatever its answer.
    if (next && mine !== node.seq && whys.has('snooze-ended')) next.whys.add('snooze-ended');
    if (next && nodes.get(taskId) === node) void startRead(taskId, node, next.whys).then(next.resolve);
    else next?.resolve('stale');
  });
  node.inFlight = p; node.flightSeen = startedAt;
  for (const why of whys) {
    if (!SHARED_READS.has(why)) continue;
    const joinable = { why, p };
    node.joinable = joinable;
    queueMicrotask(() => { if (node.joinable === joinable) node.joinable = undefined; });
  }
  return p;
}

/** The cards named here that the list just read does not hold, and those read by id that changed since. */
function lookForNamed(taskId: string, node: NodeThreads): void {
  const { named } = node;
  for (const id of namedIds(named)) if (changedSince(named, id) || (!named.went.has(id) && !node.read?.some((t) => t.id === id))) lookFor(taskId, node, id);
}

/**
 * Read one card by its id, where the node's list does not hold it (named-threads.ts). Only a closed one is kept so: an open
 * one is the list's, whose next read brings it. An id no card has is asked for once, and so is one whose card was merged into
 * another: that card is the one it names from then on, the list's own row of it when the list holds it.
 */
function lookFor(taskId: string, node: NodeThreads, id: string): void {
  const { named } = node, asked = performance.now();
  if (!node.read || named.out.has(id) || (!named.past.has(id) && !changedSince(named, id) && (named.looked.has(id) || node.read.some((t) => t.id === id)))) return;
  named.out.add(id); named.failed.delete(id);
  void fetchOrgThread(taskId, id).then((t) => {
    named.out.delete(id);
    if (nodes.get(taskId) !== node || !node.read || !namedIds(named).has(id)) return;
    const first = !named.looked.has(id), was = node.read, wentTo = named.went.get(id);
    // His write on a card kept here is newer than this answer.
    const older = (x: string) => named.past.has(x) && (node.pending.has(x) || node.settledAt >= asked);
    // No answer says nothing of the card: the list's next read asks again.
    if (t === undefined) named.failed.add(id);
    else if (!older(id)) {
      named.looked.set(id, asked);
      const to = t ? wentInto(taskId, id, t) : undefined;
      if (to) named.went.set(id, to); else named.went.delete(id);
      // No card of its own any more: gone, or in another card.
      if ((to || !t) && named.past.delete(id)) node.read = node.read.filter((x) => x.id !== id);
      if (t && t.id === (to ?? id)) keepNamed(node, t, asked, older(t.id));
      else if (to) lookFor(taskId, node, to);
      // Told of a change while this read was out.
      if (changedSince(named, id)) lookFor(taskId, node, id);
    }
    if (first || node.read !== was || named.went.get(id) !== wentTo) redraw(taskId);
  });
}

/** A card read by an id at `asked`, kept with the node's rows, unless the list holds it or his write on it is newer (`older`). */
function keepNamed(node: NodeThreads, t: OrgThread, asked: number, older: boolean): void {
  const { named } = node, had = node.read!.find((x) => x.id === t.id);
  if ((had && !named.past.has(t.id)) || older) return;
  named.looked.set(t.id, asked);
  if (!t.closed) return;
  named.past.add(t.id);
  node.read = takeRows(node.read!, [...node.read!.filter((x) => x !== had), t]);
}

/**
 * Each listed task as a node's surfaces last heard of it, by node then task: an update that is the
 * same task again starts no read (its first one does). One node's surfaces hear one event: the
 * first marks it, so the rest are the same, and the node's one read is already asked for.
 */
const heardTasks = new Map<string, Map<string, string>>();
function heardSame(nodeId: string, id: string, task: unknown): boolean {
  let byTask = heardTasks.get(nodeId);
  if (!byTask) heardTasks.set(nodeId, byTask = new Map());
  const text = JSON.stringify(task);
  if (byTask.get(id) === text) return true;
  byTask.delete(id);
  byTask.set(id, text);
  if (byTask.size > 200) byTask.delete(byTask.keys().next().value as string);
  return false;
}

/** A task the node's threads list changed: one read for the whole node (every surface), at most every OWNER_READ_GAP_MS, and with a slow server less often (ownerReadWait). */
function ownerReadSoon(taskId: string): void {
  // A resting page reads a node's threads once, when shown (2026-12-12: the Mac app's hidden Org
  // page read two nodes' threads about every second for an hour).
  if (pageRests()) { runWhenVisible(`org-threads:owner:${taskId}`, () => ownerReadSoon(taskId)); return; }
  const node = nodeOf(taskId);
  // The last change heard, not the first: a read between two of them shows the first alone, and the second would stay unread till a reload.
  node.ownerAskOrder = ++eventOrder;
  ownerReadTimer(taskId, node);
}

function ownerReadTimer(taskId: string, node: NodeThreads): void {
  if (node.ownerTimer) return;
  node.ownerTimer = setTimeout(() => {
    node.ownerTimer = undefined;
    if (nodes.get(taskId) !== node || node.surfaces === 0) return;
    // A read that started after the change (its own, a write's, a reconnect's) already shows it.
    if (node.readStartOrder > node.ownerAskOrder) { node.ownerAskOrder = 0; return; }
    // A read of the node still on its way began before it: asked again once that one ended, the gap from its end.
    const out = node.inFlight;
    if (out) { void out.finally(() => { if (nodes.get(taskId) === node) armOwnerRead(taskId, node); }); return; }
    node.ownerReadAt = Date.now();
    node.ownerAskOrder = 0;
    void readNode(taskId, 'owner-changed');
  }, ownerReadWait(node, Date.now()));
}

/** ownerReadSoon's timer again for the change still unread, unless a read since covered it. */
function armOwnerRead(taskId: string, node: NodeThreads): void {
  if (!node.ownerAskOrder) return;
  if (node.readStartOrder > node.ownerAskOrder) { node.ownerAskOrder = 0; return; }
  if (pageRests()) { ownerReadSoon(taskId); return; }
  ownerReadTimer(taskId, node);
}

/** When the read of a node drawn now left the page (page clock, '' none), and whether the last read failed, as one key (card-live-hold.ts); null: no such node. */
export const threadsReadKey = (taskId: string | undefined): string | null => { const n = taskId ? nodes.get(taskId) : undefined; return n ? `${n.failed ? 1 : 0}${n.readSeen ?? ''}` : null; };
/** One read of node `taskId` sent after `since` (page clock), unless one is drawn, on its way or asked already: an ask joins the read after the one on its way. */
export function readThreadsAfter(taskId: string, since: number): void {
  if (pageRests()) { runWhenVisible(`org-threads:after:${taskId}`, () => readThreadsAfter(taskId, since)); return; }
  const n = nodes.get(taskId);
  if (n && !n.trailing && !isAfter(n.readSeen, since) && !(n.inFlight && isAfter(n.flightSeen, since))) void readNode(taskId, 'live-words');
}
export { subscribe as subscribeOrgThreads };

/** A node's threads were read, or their read failed (nothing more to wait for): what a chat asks before it draws its replies as cards. */
export function orgThreadsSettled(taskId: string | undefined): boolean {
  const n = taskId ? nodes.get(taskId) : undefined;
  return !!n && (n.drawn !== null || n.failed);
}

/** A node's threads as the page last drew them (null: not read yet), for a handler that reads them when it runs and draws nothing for them. */
export function orgThreadsNow(taskId: string | undefined): readonly OrgThread[] | null {
  return taskId ? nodes.get(taskId)?.drawn ?? null : null;
}

const countsOf = new WeakMap<readonly OrgThread[], { minute: number; counts: ThreadCounts }>();
/** The threads' news and the page's minute, for a count that time alone can move (a snooze's end, a message held back a day). */
const subscribeTimed = (fn: () => void) => { const offs = [subscribe(fn), subscribeMinute(fn)]; return () => { for (const off of offs) off(); }; };
/** A node's counts from what the page last drew, counted once a minute for all who ask (null: not read yet). */
function countsNow(taskId: string | undefined): ThreadCounts | null {
  const drawn = taskId ? nodes.get(taskId)?.drawn : null;
  if (!drawn) return null;
  const minute = minuteNow();
  let said = countsOf.get(drawn);
  // By the clock itself, not the minute's start: a list drawn at a snooze's end counts that card at once.
  if (said?.minute !== minute) { said = { minute, counts: threadCounts(drawn) }; countsOf.set(drawn, said); }
  return said.counts;
}
/**
 * How many of a node's threads show for him now (threadCounts `shown`), from what the page last drew, counted again each minute.
 * Starts no read: whatever shows the node's threads reads them (useOrgThreads). A count that did not
 * move draws nothing, so a chip with this count stays still while a thread's title or state changes.
 */
export function useOrgThreadsShown(taskId: string | undefined): number {
  return useSyncExternalStore(subscribeTimed, () => countsNow(taskId)?.shown ?? 0);
}
/** The card those counts name (threadCounts `title`), for a hover title: time alone can put another card there while the number stays. */
export function useOrgThreadsTitle(taskId: string | undefined): string | undefined {
  return useSyncExternalStore(subscribeTimed, () => countsNow(taskId)?.title);
}

/** Test seam: forget every node (a module store outlives a test's page). */
export function resetOrgThreadsForTest(): void {
  for (const n of nodes.values()) { if (n.ownerTimer) clearTimeout(n.ownerTimer); for (const t of n.leftTimers.values()) clearTimeout(t); }
  nodes.clear(); listeners.clear(); leftListeners.clear(); heardTasks.clear();
  forgetHeldThreads(); resetCardsReadForTest(); resetQueuedForTest();
}

/**
 * How many reads caught this node's surfaces up (a mount, a reconnect). A Threads pane compares its
 * groups from one read to the next only within one of these, so a card that changed group while
 * the pane was away or the link was down leaves no "Moved to" line (thread-moves.ts).
 */
export function useThreadsCatchUp(taskId: string | undefined): number {
  return useSyncExternalStore(subscribe, () => (taskId ? nodes.get(taskId)?.catchUp ?? 0 : 0));
}

/** A node that keeps Threads before its task exists (a CEO not started): none, never "Loading…". */
const NO_THREADS: OrgThread[] = [];
/** What a surface draws of a node's threads: null while they are not read (or the surface reads none). */
const drawnOf = (taskId: string | undefined, enabled: boolean): OrgThread[] | null => (!enabled ? null : taskId ? nodes.get(taskId)?.drawn ?? null : NO_THREADS);

const threadsSource = (taskId: string | undefined, enabled: boolean) => ({ get: () => drawnOf(taskId, enabled), subscribe });
/**
 * A node's threads where they are kept, for the leaves of its chat that print something of them
 * (reply-thread-line.tsx useThreadsOf): each asks its own question there and draws when its answer
 * changed. The same object while the node is the same, so handing it down draws nothing when a
 * thread is written. Starts no read: whatever shows the node's threads reads them (useOrgThreads).
 */
export function useThreadsSource(taskId: string | undefined, enabled: boolean): { get: () => OrgThread[] | null; subscribe: (told: () => void) => () => void } {
  return useMemo(() => threadsSource(taskId, enabled), [taskId, enabled]);
}

const NO_NAMES: readonly string[] = [];
const NO_ONE = {};
/**
 * The cards of a node named by their ids that its lists do not hold, closed past their week (named-threads.ts), and
 * whether one is still looked for. `now`: the card each id names now, another one where it was merged into that. Reads the node's list for nobody: whatever shows its threads does (useOrgThreads).
 */
export function useThreadsNamed(taskId: string | undefined, ids: readonly string[]): { rows: readonly OrgThread[]; looking: boolean; now: readonly string[] } {
  const key = taskId ? ids.join(' ') : '';
  useEffect(() => {
    if (!taskId || !key) return undefined;
    const node = nodeOf(taskId), ends = key.split(' ').map((id) => wantNamed(node.named, id));
    for (const id of key.split(' ')) lookFor(taskId, node, id);
    return () => { for (const end of ends) end(); };
  }, [taskId, key]);
  const all = useSyncExternalStore(subscribe, () => (key ? nodes.get(taskId!)?.all ?? null : null));
  // Told apart from the rows: an id no card has ends the looking and changes none of them.
  const states = useSyncExternalStore(subscribe, () => { const n = key ? nodes.get(taskId!) : undefined; return n ? key.split(' ').map((id) => `${lookState(n.named, id)}:${cardNow(n.named, id)}`).join() : ''; });
  const now = useMemo(() => (!key ? NO_NAMES : states ? states.split(',').map((s) => s.slice(s.indexOf(':') + 1)) : key.split(' ')), [key, states]);
  // One nobody asked for yet is looked for from the first draw on, unless the list has it.
  const looking = useMemo(() => {
    if (!key || !all) return false;
    const at = states.split(',').map((s) => s.slice(0, s.indexOf(':')));
    return key.split(' ').some((id, i) => at[i] === 'out' || (!at[i] && !all.some((t) => t.id === id)));
  }, [all, key, states]);
  const last = useRef<readonly OrgThread[]>(NO_THREADS);
  const rows = useMemo(() => {
    const named = new Set(now), past = taskId ? nodes.get(taskId)?.named.past : undefined;
    const next = past?.size && all ? all.filter((t) => t.closed && named.has(t.id) && past.has(t.id)) : NO_THREADS;
    return next.length === last.current.length && next.every((t, i) => t === last.current[i]) ? last.current : next;
  }, [all, now, taskId]);
  last.current = rows;
  return { rows, looking, now };
}

/** How long a read is waited for that holds an answer of his (answers). */
export const ANSWER_FILED_MS = 60_000;

/**
 * A node's threads. `card`: the one card the caller draws, by its id: with its row also when it is in no list, and not
 * read (`threads` null) while it is looked for. `asked`: a list with the one card he asked it for (thread-focus.ts
 * useThreadAsked), drawn meanwhile. Merged into another card, either names that one (`went`).
 */
export function useOrgThreads(taskId: string | undefined, enabled: boolean, one: { card?: string | undefined; asked?: string | null } = NO_ONE): OrgThreadsState {
  // The store's writes only, never its rows: an open chat keeps this hook mounted, and the full
  // context changes on every task write (TaskStoreActions).
  const tasks = useTaskStoreActions();
  // His own action takes its card away at once (thread-left.ts): an Acknowledge or a Snooze marks it too.
  const leaveAtOnce = useExperimental('threads_leave_at_once');
  const listed = useSyncExternalStore(subscribe, () => drawnOf(taskId, enabled));
  const name = enabled ? one.card ?? one.asked : undefined, { rows: past, looking, now } = useThreadsNamed(taskId, useMemo(() => (name ? [name] : NO_NAMES), [name]));
  const to = name ? now[0] : undefined, went = useMemo(() => (name && to && to !== name ? { from: name, to } : undefined), [name, to]);
  const waits = looking && !!one.card;
  const threads = useMemo(() => (!listed || waits ? null : past.length ? [...listed, ...past] : listed), [listed, past, waits]);
  const failed = useSyncExternalStore(subscribe, () => !!(enabled && taskId && nodes.get(taskId)?.failed));
  // A write that did not go is said on its own card (thread-write-failure.tsx), never above the list.
  const error = failed ? 'Threads could not be read. They come back when the server answers.' : null;
  /** Read the threads; false when the read failed (a later read that wins counts as done). */
  const load = useCallback(async (why: string): Promise<boolean> => {
    if (!taskId) return true;
    const got = await readNode(taskId, why);
    // A later read that wins counts as done.
    return got === 'stale' ? true : got;
  }, [taskId]);
  useEffect(() => {
    if (!enabled || !taskId) return;
    const node = nodeOf(taskId);
    node.surfaces++;
    void load('open');
    return () => { node.surfaces--; };
  }, [taskId, enabled, load]);
  useEvent('org-threads:changed', (data) => {
    // A turn's marks only (src/lib/threads-change.ts): no card changed.
    if (!enabled || (data as { taskId?: string } | null)?.taskId !== taskId || marksOnly(data)) return;
    const d = data as { kind?: string; threadId?: string }, named = nodes.get(taskId!)?.named;
    // With no id, one write changed several of its cards.
    if (named && (d.threadId || d.kind === 'updated')) noteChanged(named, d.threadId);
    runNowOrWhenShown(`org-threads:changed:${taskId}`, () => { void load('changed'); });
  });
  // threads_card_stream: which of his messages the running turn does not answer, with no read (core/org/turn-queued.ts).
  useEvent('org-threads:queued', (data) => {
    const d = data as { taskId?: string; queued?: NodeQueued } | null;
    if (!enabled || !taskId || d?.taskId !== taskId || !d.queued) return;
    heardQueued(taskId, d.queued);
  });
  const ownerChanged = (data: unknown, kind: 'updated' | 'other' = 'other') => {
    if (!enabled) return;
    const d = data as { task?: { id?: string }; taskId?: string } | null;
    const id = d?.task?.id ?? d?.taskId;
    // The same task as this node last heard of it (an event again, a write that changed nothing): no read.
    if (kind === 'updated' && taskId && id && d?.task && heardSame(taskId, id, d.task)) return;
    // The node's own status too, when a thread holds its ask (core/org/thread-report-ask.ts): it reads needs only while the task asks it.
    // A read refused while its task's Threads were off (threads_modes) is tried again once the task changes (turned back on).
    if (taskId && id === taskId && nodes.get(taskId)?.failed) { ownerReadSoon(taskId); return; }
    if (taskId && id && threads?.some((t) => t.askOwner?.task === id || t.tasks?.includes(id) || (id === taskId && !!(t.reportAsk || t.heldAsk)))) ownerReadSoon(taskId);
  };
  useEvent('task:updated', (data) => ownerChanged(data, 'updated'));
  useEvent('task:completed', ownerChanged);
  useEvent('task:deleted', ownerChanged);
  useEvent('_ws:reconnected', () => { if (enabled) void load('reconnect'); });
  // A snoozed thread comes back on its date: read again then, so the list, the count and the
  // Threads tab's dot follow at once (not at the page's next minute tick).
  useEffect(() => {
    if (!enabled) return;
    const end = nextSnoozeEnd(threads, Date.now());
    if (end === null) return;
    let id = 0;
    let gone = false;
    // A read that fails is tried again, so the count and the dot never stay on the old answer.
    const readAt = (delay: number) => {
      id = window.setTimeout(() => { void load('snooze-ended').then((ok) => { if (!ok && !gone) readAt(30_000); }); }, delay);
    };
    readAt(Math.min(end - Date.now() + 250, 2 ** 31 - 1));
    return () => { gone = true; window.clearTimeout(id); };
  }, [threads, enabled, load]);

  const update = useCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts): Promise<boolean> => {
    if (!taskId) return false;
    // Only this thread changes, so a refused write undoes only itself (never another card's).
    const node = nodeOf(taskId);
    // His new action on the card: the reason an earlier one failed is no longer what he reads there.
    if (!opts?.quiet) { const said = node.failures.delete(threadId); if (actedOn(threadId) || said) notifyLeft(); }
    const predicted = leaveAtOnce ? patchLeaves(patch, node.read?.find((t) => t.id === threadId), node.read ?? undefined) : null;
    // His Acknowledge or Snooze: its card goes in this frame, the list's redraw and the write a frame later.
    // A press a stay draws (`held`: its box greys) takes the card only once the server says it read it:
    // the page's row may be stale, the node having rewritten that box since he saw it (2026-12-08 review R1).
    const view = (t: OrgThread) => optimistic(t, patch, node.read ?? [t]);
    let mark = predicted && !opts?.held ? markLeft(taskId, threadId, predicted, view, card) : undefined;
    if (mark) { mark.out = true; await paintedBeforeWrite(); }
    // A read of this card while others are still out (two boxes read in one press, or two quick
    // presses of his): the list draws every reply they read, never only the last write's.
    const read = readGoesOut(node.reads, threadId, patch);
    node.pending.set(threadId, read ?? patch);
    // Still the card's pending write: this one's, or the reads out with it (a later write of another kind takes the place of both).
    const mine = () => { const now = node.pending.get(threadId); return now === patch || (read !== null && now !== undefined && now === readsShown(node.reads, threadId)); };
    const drawn = redraw(taskId);
    // The node's row reads its counts off the task's status: predicted from the same list, now.
    // Made from the list as drawn NOW each time the server speaks, while writes are out or just
    // answered: the status the server derived for the first of two acts is not the last word.
    const predict = () => (node.drawn ? tasks?.predictStatus(taskId, (row) => {
      // Once its status carried counts, the server counts this node: a prediction of none left
      // (no `threads` at all) must still be counted up again.
      node.counted ||= !!row.user_status?.threads;
      return statusWithThreads(row.user_status, node.drawn ?? [], node.counted);
    }, { live: () => node.pending.size > 0 || performance.now() - node.settledAt < SETTLE_MS }) : undefined);
    const unpredict = drawn ? predict() : undefined;
    const done = () => {
      node.settledAt = performance.now();
      const ours = mine();
      // A read ended: the ones still out stay drawn, in whatever order the server answers.
      const ended = read ? readEnded(node.reads, threadId, patch) : null;
      if (!ours) return;
      if (ended?.rest) node.pending.set(threadId, ended.rest); else node.pending.delete(threadId);
    };
    // Out until its answer is drawn (threads-work.ts); the read after it is out on its own before this ends.
    const landed = threadsWorkBegin();
    try {
      // His box's own press: an entry filed anew since he saw it is named back (`skipped`), never refused.
      const boxed = opts?.box !== undefined && patch.ack_answers?.length === 1 ? { ...patch, ack_skip_stale: true } : patch;
      // A card of a task below names its owner (the card's own row, WriteOpts.owner), so the write lands on that record;
      // a write whose caller named none (an Undo, a Reopen) names the one row drawn by that id (api/thread-owner.ts onlyRowOwner).
      const owned = ownerField(opts?.owner ?? onlyRowOwner(node.all ?? node.read, threadId, taskId), taskId);
      // Kept while the server is away: said quietly beside the key he pressed, till it went (api/kept-writes.ts).
      const press = failureOfPatch(patch, KEPT_WORDS, opts?.box), waits = { ...press, why: KEPT_WORDS, said: true as const };
      const onWaiting = () => { landed(); opts?.waiting?.(); if (opts?.quiet) return; node.failures.set(threadId, waits); notifyLeft(); };
      const { thread: saved, skipped } = await patchOrgThread(taskId, threadId, { ...boxed, ...owned }, press.how, { onWaiting })
        .finally(() => { leftAnswered(mark); if (node.failures.get(threadId) === waits) { node.failures.delete(threadId); notifyLeft(); } });
      // A card of a task below answered with another thread: nothing of this card was read, so it is said as not saved (the catch below), never drawn as read.
      if (wroteElsewhere(threadId, patch, saved, owned.owner)) {
        log.warn('org-threads', 'a read of a card was answered by another thread', { taskId, threadId, savedId: saved!.id });
        throw new Error(ELSEWHERE_WORDS);
      }
      // Saved: part of the list now, nothing draws back while the read is out. An Acknowledge the server kept
      // open (its work still runs: ack_means_known), or read nothing of (`skipped`), is drawn as it answered.
      const kept = (patch.close || patch.ack_answers) && saved && !saved.closed && saved.id === threadId ? saved : null;
      // His Undo of a press (an unack, or a write marked `undo`): the row is the server's as it answered, every
      // field the press had set taken back (ack-stay.ts undoStay), never the patch over the row the press left.
      const undone = (patch.unack || opts?.undo) && saved && saved.id === threadId ? saved : null;
      // His Acknowledge that closed it: the server's record over the page's guess (its times are the server's), so the read after it brings nothing new and draws nothing.
      const shut = (patch.close || patch.ack_answers) && saved?.closed && saved.id === threadId ? saved : null;
      if (skipped) opts?.skipped?.(skipped);
      opts?.saved?.(saved);
      // Nothing it named was read (filed anew since he saw it): the card is his again, the reason on its box.
      const readNone = readNothing(skipped, patch.ack_answers?.length ?? 1);
      if (opts?.held && predicted && !readNone && !kept && !shut) mark = markLeft(taskId, threadId, predicted, view, card);
      if (mark && readNone) dropLeft(node, threadId, mark);
      if (mark && readNone && !opts?.quiet) { node.failures.set(threadId, failureOfPatch(patch, CHANGED_WORDS, opts?.box)); notifyLeft(); }
      if (mine() && node.read) node.read = node.read.map((t) => (t.id === threadId ? (undone ?? (kept ? keptOpen(t, kept) : shut ? withRecord(optimistic(t, patch, node.read!), shut) : optimistic(t, patch, node.read!))) : t));
      // Where the read after this puts it: that read then brings nothing new, and draws nothing.
      if (saved && node.read) node.read = inServedOrder(node.read);
      // The record itself shows his action: the page's mark over it ends here, never by one more draw at the read after it.
      if (mark && shut && node.read && overtaken(new Map([[threadId, mark]]), node.read).length) dropLeft(node, threadId, mark);
      done();
      redraw(taskId);
      void load('write');
      return true;
    } catch (err) {
      log.warn('org-threads', 'thread write failed', { taskId, threadId, error: err instanceof Error ? err.message : String(err) });
      if (mark) dropLeft(node, threadId, mark);
      done();
      redraw(taskId);
      unpredict?.();
      // Another write of this node is still out (or its prediction replaced this one): counted
      // again from the list as it is drawn now, without the refused change.
      predict();
      // Said on the card, beside the control he pressed, in his words (thread-write-failure.tsx); the
      // read after it draws what the card holds now (a refusal because it changed: the new version).
      if (!opts?.quiet) { node.failures.set(threadId, failureOfPatch(patch, failureWords(err), opts?.box)); notifyLeft(); }
      opts?.failed?.(err);
      void load('failed');
      return false;
    } finally {
      landed();
    }
  }, [taskId, tasks, load, leaveAtOnce]);

  // One change an agent or Walnut made taken back (ThreadUndoLine.tsx): the list is read first, so the card says it as done with the change gone.
  const takeBack = useLeanCallback(async (threadId: string, change: UndoableChange, owner?: string): Promise<boolean> => {
    if (!taskId) return false;
    const node = nodeOf(taskId);
    const said = node.failures.delete(threadId);
    if (actedOn(threadId) || said) notifyLeft();
    try {
      await undoOrgThreadChange(taskId, threadId, change, owner);
      await load('write');
      return true;
    } catch (err) {
      log.warn('org-threads', 'undo of an agent change failed', { taskId, threadId, kind: change.kind, error: err instanceof Error ? err.message : String(err) });
      node.failures.set(threadId, { how: 'take-back', why: takeBackWords(err), box: UNDO_LINE });
      notifyLeft();
      return false;
    }
  }, [taskId, load]);

  // His pick taken back (pick-undo.tsx): the list is read first, so the question is there again before his words go into its field.
  const unpick = useLeanCallback(async (threadId: string, askId: string, owner?: string, draft?: string): Promise<string | null> => {
    if (!taskId) return PICK_NOT_UNDONE;
    try {
      const sent = await undoOrgThreadPick(taskId, threadId, askId, owner);
      await load('write');
      if (!sent) return PICK_STANDS;
      const row = drawnOf(taskId, true)?.find((t) => t.id === threadId), field = draft ?? (row && fieldOfAsk(row, askId));
      await paintedBeforeWrite();
      if (field) wordsBackWith(sent, field);
      return null;
    } catch (err) {
      log.warn('org-threads', 'undo of a pick failed', { taskId, threadId, askId, error: err instanceof Error ? err.message : String(err) });
      return PICK_NOT_UNDONE;
    }
  }, [taskId, load]);

  const answers = useLeanCallback((threadId: string, words?: string, box?: HeardBox): ((ok: boolean) => void) => {
    const row = () => (taskId ? nodes.get(taskId)?.all?.find((t) => t.id === threadId) : undefined), was = row(), at = new Date().toISOString();
    const here = was && answeredHere(tasks?.get(was.owner?.task_id ?? taskId!), was, box ? repliedOn(was, words ?? '', at, box) : heardOn(was, undefined, words, at), words);
    if (!here) return () => {};
    // Once a read holds his answer: a question it left open on the card is asked again everywhere.
    return (ok) => {
      if (!ok) { here.back(); return; }
      const end = (): void => { off(); clearTimeout(late); }, off = subscribe(() => { if (here.check(row())) end(); }), late = setTimeout(end, ANSWER_FILED_MS);
    };
  }, [taskId, tasks]);

  const heard = useLeanCallback((threadId: string, saved?: OrgThread, words?: string, box?: HeardBox, drewTo?: string): void => {
    if (!taskId) return;
    const node = nodeOf(taskId);
    // A read out now started before his reply was filed: its answer must not draw the card back.
    node.seq++;
    const shared = box && node.read ? sharedAnswers(node.read) : undefined;
    if (node.read) node.read = node.read.map((t) => (t.id === threadId ? heardOn(t, saved, words, undefined, box, shared, undefined, drewTo) : t));
    // His answer moves the card now: the hold of the field he typed it in (thread-reply-held.ts) kept it where it was for 2 s more
    // (2026-12-24). From a box's own Reply the hold stays: he may type on there, and the card is still his to read.
    if (!box) letGoOf([threadId]);
    redraw(taskId);
    void load('write');
  }, [taskId, load]);

  const answering = useLeanCallback((threadId: string, words: string, box: HeardBox): (() => void) => {
    if (!taskId) return () => {};
    const node = nodeOf(taskId), one = { id: threadId, words, at: new Date().toISOString(), box };
    node.answering.add(one);
    redraw(taskId);
    return () => { if (node.answering.delete(one) && nodes.get(taskId) === node) redraw(taskId); };
  }, [taskId]);

  const leave = useLeanCallback((threadId: string, how: LeaveHow, words?: string, card?: string, _pictures?: number, drewTo?: string): LeaveSettle => {
    if (!taskId) return () => {};
    const node = nodeOf(taskId);
    // Drawn as the server files his words: working, its held ask answered (heardOn). Its cards go now;
    // the node's lists, counts and dots a frame later, so nothing heavy runs before that frame.
    // Drawn at every redraw while the mark holds, over the server's record once it answered: timed at
    // his press, so the guess goes the moment that record holds his words (heardOn, filedFor).
    const at = new Date().toISOString();
    const mark = markLeft(taskId, threadId, how, (t) => heardOn(t, undefined, words, at, undefined, undefined, undefined, drewTo), card);
    mark.out = true;
    void afterPaint().then(() => { if (nodes.get(taskId) === node) redraw(taskId); });
    // His words out until the server's answer is drawn (threads-work.ts).
    const landed = threadsWorkBegin();
    let settled = false;
    return (ok, saved, why) => {
      if (settled || nodes.get(taskId) !== node) { landed(); return; }
      settled = true;
      leftAnswered(mark);
      queueMicrotask(landed);
      if (!ok) {
        // A newer action of his on the card keeps it away: only this action's mark goes, and its reason shows only with it.
        if (node.left.get(threadId) !== mark) { log.info('org-threads', 'an earlier action on the card failed; a newer one keeps it away', { taskId, threadId, how }); return; }
        // Taken back by himself before it went (ack-grace.ts): nothing failed.
        if (why !== UNDONE && !wasTakenBack(threadId)) node.failures.set(threadId, { how, why: why ?? 'Not sent. Your words are still here.' });
        dropLeft(node, threadId, mark);
        log.info('org-threads', 'card he took away is back: the write failed', { taskId, threadId, how });
        redraw(taskId);
        return;
      }
      // The server's own record: drawn as it filed it. A read out now started before his words were filed.
      if (saved && node.read) node.read = node.read.map((t) => (t.id === threadId ? heardOn(t, saved) : t));
      node.seq++;
      redraw(taskId);
      void load('write');
    };
  }, [taskId, load]);
  const failureOf = useLeanCallback((threadId: string): LeftFailure | null => (taskId ? nodes.get(taskId)?.failures.get(threadId) ?? refusedLate(threadId) : null), [taskId]);
  const isLeft = useLeanCallback((threadId: string, card?: string): boolean => {
    const m = taskId ? nodes.get(taskId)?.left.get(threadId) : undefined;
    return !!m && (card === undefined || m.card === card) && leftHolds(m);
  }, [taskId]);

  const catchUp = useThreadsCatchUp(enabled ? taskId : undefined);
  // Kept while nothing in it changed: the Threads list is drawn again only when it does (OrgThreads is memo).
  return useMemo(() => ({ threads, went, error, update, takeBack, unpick, answers, heard, answering, leave, failureOf, isLeft, subscribeLeft, catchUp }), [threads, went, error, update, takeBack, unpick, answers, heard, answering, leave, failureOf, isLeft, subscribeLeft, catchUp]);
}
