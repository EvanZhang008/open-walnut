import { noteAskedAt } from './task-heard';
import { getDeviceToken, renewSignIn } from './device-token';
import { noteAuthRefusal } from './unpaired';
import { isLongPollPath, sameRead, type SameReadDeps } from './same-read-turn';
import { asDeadlineError } from '../utils/request-failure';
import { answerNames, isListWrite, noteOwnWrite, threadsNamed } from './own-thread-writes';
import { mintOpId, isWriteMethod, OP_ID_HEADER, WAIT_HEADER, DEFAULT_WRITE_WAIT_MS } from './op-id';
import { leaderErrorMessage, noteResponseHeaders } from './leader-presence';
import { readsSuspended, onReadLifecycle, pageHiddenSince } from './read-lifecycle';
import { ApiError } from './api-error';
import { isBrowserNetworkMessage } from '../utils/operation-error-words';
import { quietRetryDelays, quietlyRetryable } from './background-retry';
import { deadlineSignal } from '../utils/deadline-signal';
import { errorBodyCode, isComingBackAnswer } from './coming-back-codes';
import { noteComingBack, noteRouteAnswered } from './coming-back-repeats';
import { fitsUtf8Bytes } from '../utils/utf8-bytes';
import { noteWork } from '../utils/frame-work';
import { ROUTE_HEADER } from '../../../src/lib/route-header';


// ── Fetch admission control ────────────────────────────────────────────────
// Browsers allow only 6 HTTP/1.1 connections per origin. Excess fetches queue
// INSIDE the browser with their abort timers already running, so one burst
// (e.g. a WS-reconnect refresh of every open session while a slow request pins
// the pool) cascades into "FAILED after 15s" for requests the server never
// received (2026-08-11: a PATCH "failed" 3× client-side while the server
// answered the one attempt that arrived in 304ms). Gate concurrency here
// instead: the timeout timer starts when the request is actually dispatched,
// never while it waits for a connection. Writes (non-GET) jump the queue —
// a user action must not wait behind a pile of background GETs.
//
// A third class, `priority: 'low'`, is for GETs nobody is looking at yet: the
// "/" palette's skill and slash-command lists, a reload's workflow
// reconstruction. They get a slot only while no normal request is waiting, and
// never more than MAX_LOW_PRIORITY_IN_FLIGHT at once, so at least three shared
// slots (and the kept one, INTERACTIVE_RESERVED) always stay free for what paints the screen. Without the cap a reload handed
// the first slot to a 1.2MB skill list (11s under load) and two more to the
// session palette (13.5s): the task list and the draft's quick folders queued
// behind them and showed up 10.8s / 5s after the refresh (2026-09-23).
const MAX_CONCURRENT_FETCHES = 6;
const MAX_LOW_PRIORITY_IN_FLIGHT = 2;
// One slot is kept for a read the person is waiting on (`priority: 'interactive'`: the first screen
// of a chat on screen); every other request shares the rest. On 2026-11-16 the six slots were held
// by draft saves of 3 to 12 s and remote reads of 4 to 9 s, and a chat's first-screen read waited
// 1.25 s for one of them to end (its open took 3.8 s, the server's part 0.7 s). The kept slot is
// such a read's only privilege: in the shared slots it waits its turn among the normal reads, so a
// page that opens eight chats at once does not hold back its task list behind them.
const INTERACTIVE_RESERVED = 1;
const MAX_SHARED_FETCHES = MAX_CONCURRENT_FETCHES - INTERACTIVE_RESERVED;
const MAX_QUEUE_WAIT_MS = 20_000;
/** Full reads of opens out beside the slots at once: a page of four chats mounts four. */
const MAX_BESIDE = 4;
/** One out this long waits on its host, not on the page. */
const BESIDE_SLOW_MS = 1_000;
/** How often one read may be cut for another request. */
const MAX_CUTS = 2;
// Low requests yield to every normal one, so on a busy page they can
// legitimately wait longer than a normal request ever should.
const MAX_LOW_QUEUE_WAIT_MS = 60_000;
const QUEUE_DEPTH_WARN_STEP = 10;

type FetchPriority = 'interactive' | 'urgent' | 'normal' | 'low';

/** A read's claim to the kept slot, which its owner may raise while it waits (a read the person
 *  now waits on joined it: api/sessions.ts coalescing); `fetchLaneRaised()` then looks again. */
export interface FetchLane {
  interactive: boolean;
  /** Waits for the kept slot behind the first screens waiting for it: a chat's record (its header
   *  and note band) draws over rows that come first. Four Home columns opened at once put four
   *  record reads ahead of four first-screen reads and drew the rows about 1 s later (2026-11-17).
   *  It orders only reads queued together: it never holds the kept slot free. A read that finds the
   *  slot idle takes it, so on an open with no first screen queued yet (a cold or restored page, no
   *  click prefetch, its history read still in the IndexedDB grace) the record read can go first
   *  and the history read waits for it like any other. */
  yields?: boolean;
  /** Goes at once, beside the slots, when none is free (MAX_BESIDE): an open's full read. A slot is
   *  held until the PAGE has read its answer, and a page drawing the chats it opens reads none for
   *  hundreds of ms: the small reads of the same open held all six while their connections had long
   *  been free, and the full read waited 0.4 to 1 s to be sent at all (real use, 2026-12-31). The
   *  browser queues it only while all its connections are really busy. One out longer than
   *  BESIDE_SLOW_MS is a slow host's: a first screen, a chat's record or a write that then finds
   *  every connection taken cuts it, and it asks again behind them (cutSlowBeside), MAX_CUTS times
   *  at most. */
  beside?: boolean;
}

interface FetchAdmission {
  deadline: number;
  waitMs: number;
  suspended: boolean;
  /** How often it was cut to let a read the person waits on, or a write, go first (FetchLane.beside). */
  cuts: number;
}

interface QueuedFetch {
  dispatch: (slot: FetchSlot) => void;
  callerSignal?: AbortSignal;
  onCallerAbort?: () => void;
  waitTimer: ReturnType<typeof setTimeout>;
  /** A write: sent at once when the page goes (sendQueuedWritesNow). */
  write: boolean;
  /** Asked for by the person's own act: at the head of the line, whenever it came. */
  urgent: boolean;
  /** Reads wait for cancellation or pageshow; durable writes can leave the queue. */
  read: boolean;
  admission: FetchAdmission;
  expire: () => void;
  /** `METHOD /path`, for the queue's test hook. */
  label: string;
  /** May take the kept slot (INTERACTIVE_RESERVED). */
  lane: FetchLane;
}

let inFlightFetches = 0;
let inFlightLowFetches = 0;
/** In flight with an interactive lane; the first INTERACTIVE_RESERVED of them sit in the kept slot. */
let inFlightInteractiveFetches = 0;

/** Out beside the slots (FetchLane.beside); counted in no other number. */
let inFlightBeside = 0;

/** A granted connection, handed back as it was counted (a lane raised after dispatch counts nothing).
 *  `beside`: sent past the slots (FetchLane.beside), aborted when a read the person waits on, or a write, needs its connection. */
interface FetchSlot { low: boolean; interactive: boolean; label: string; since: number; admission: FetchAdmission; beside?: AbortController }
/** The connections in use now: a request rejected for want of one names what held them. */
const inFlightSlots = new Set<FetchSlot>();

/** Shared slots in use: every fetch in flight but those in the kept slot. */
function sharedInUse(): number {
  return inFlightFetches - Math.min(inFlightInteractiveFetches, INTERACTIVE_RESERVED);
}

function keptSlotFree(): boolean {
  return inFlightInteractiveFetches < INTERACTIVE_RESERVED && inFlightFetches < MAX_CONCURRENT_FETCHES;
}

/** Whether a read may go beside the slots now. */
function besideFree(lane: FetchLane): boolean {
  return !!lane.beside && lane.interactive && inFlightBeside < MAX_BESIDE;
}

/** Whether a read may take the kept slot. A read that goes beside the slots never does. */
function mayTakeKept(lane: FetchLane): boolean {
  return lane.interactive && !lane.beside;
}

function takeSlot(low: boolean, lane: FetchLane, label: string, admission: FetchAdmission, write: boolean): FetchSlot {
  if (lane.beside && lane.interactive && sharedInUse() >= MAX_SHARED_FETCHES) {
    inFlightBeside++;
    const slot: FetchSlot = { low: false, interactive: false, label, since: Date.now(), admission, beside: new AbortController() };
    inFlightSlots.add(slot);
    return slot;
  }
  const interactive = !low && mayTakeKept(lane);
  if (interactive || (write && !low)) cutSlowBeside();
  inFlightFetches++;
  if (low) inFlightLowFetches++;
  if (interactive) inFlightInteractiveFetches++;
  const slot: FetchSlot = { low, interactive, label, since: Date.now(), admission };
  inFlightSlots.add(slot);
  return slot;
}

/** A read the person waits on, or a write, goes now, its timeout running from here: slow reads out
 *  beside the slots, the oldest first, give up their connections until one of the browser's is free. */
function cutSlowBeside(): void {
  while (inFlightFetches + inFlightBeside >= MAX_CONCURRENT_FETCHES) {
    const slow = [...inFlightSlots].find((s) => s.beside && s.admission.cuts < MAX_CUTS && Date.now() - s.since > BESIDE_SLOW_MS);
    if (!slow) return;
    countSlotOut(slow);
    slow.admission.cuts++;
    // The time it was out is no wait in the line.
    slow.admission.deadline += Date.now() - slow.since;
    slow.beside!.abort();
  }
}

/** What holds the connections, longest first: `GET /api/x 12000ms`, at most 8. */
function holdingSlots(): string[] {
  const now = Date.now();
  return [...inFlightSlots].sort((a, b) => a.since - b.since).slice(0, 8).map((s) => `${s.label} ${now - s.since}ms`);
}
const fetchQueue: QueuedFetch[] = [];
const lowFetchQueue: QueuedFetch[] = [];

function startQueued(next: QueuedFetch, low: boolean): void {
  if (Date.now() >= next.admission.deadline) {
    next.expire();
    return;
  }
  clearTimeout(next.waitTimer);
  if (next.callerSignal && next.onCallerAbort) {
    next.callerSignal.removeEventListener('abort', next.onCallerAbort);
  }
  next.dispatch(takeSlot(low, next.lane, next.label, next.admission, next.write));
}

function eligibleIndex(queue: QueuedFetch[]): number {
  return queue.findIndex((entry) => !entry.read || !readsSuspended());
}

function pumpFetchQueue(): void {
  // A restored page's timers may not have run yet. Expire before dispatching.
  for (const queue of [fetchQueue, lowFetchQueue]) {
    for (const entry of [...queue]) if (Date.now() >= entry.admission.deadline) entry.expire();
  }
  while (sharedInUse() < MAX_SHARED_FETCHES) {
    const normal = eligibleIndex(fetchQueue);
    const low = eligibleIndex(lowFetchQueue);
    if (normal >= 0) {
      startQueued(fetchQueue.splice(normal, 1)[0], false);
    } else if (low >= 0 && inFlightLowFetches < MAX_LOW_PRIORITY_IN_FLIGHT) {
      startQueued(lowFetchQueue.splice(low, 1)[0], true);
    } else {
      break;
    }
  }
  // The kept slot: the first waiting read the person waits on, first screens before what yields
  // (only among reads waiting now: FetchLane.yields).
  const waiting = (wanted: (lane: FetchLane) => boolean) => fetchQueue.findIndex((entry) => (!entry.read || !readsSuspended()) && wanted(entry.lane));
  while (keptSlotFree()) {
    const screen = waiting((lane) => mayTakeKept(lane) && !lane.yields);
    const next = screen >= 0 ? screen : waiting(mayTakeKept);
    if (next < 0) break;
    startQueued(fetchQueue.splice(next, 1)[0], false);
  }
  while (inFlightBeside < MAX_BESIDE) {
    const next = waiting((lane) => !!lane.beside && lane.interactive);
    if (next < 0) break;
    startQueued(fetchQueue.splice(next, 1)[0], false);
  }
}

/** A waiting read's lane was raised to interactive: it may take the kept slot now. */
export function fetchLaneRaised(): void {
  pumpFetchQueue();
}

function fetchAdmission(priority: FetchPriority): FetchAdmission {
  const waitMs = priority === 'low' ? MAX_LOW_QUEUE_WAIT_MS : MAX_QUEUE_WAIT_MS;
  return { deadline: Date.now() + waitMs, waitMs, suspended: false, cuts: 0 };
}

/** The slot itself when one is free now (a caller that must send in this task uses it at once), else a promise of it. */
function acquireFetchSlot(priority: FetchPriority, label: string, callerSignal?: AbortSignal, write = false, read = false, admission = fetchAdmission(priority), lane: FetchLane = { interactive: priority === 'interactive' }): FetchSlot | Promise<FetchSlot> {
  if (read && readsSuspended()) admission.suspended = true;
  if (callerSignal?.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  const low = priority === 'low';
  // A shared slot when nothing waits ahead; else the kept one, for a read the person waits on.
  const interactive = !low && mayTakeKept(lane);
  const free = (sharedInUse() < MAX_SHARED_FETCHES && eligibleIndex(fetchQueue) < 0)
    || besideFree(lane)
    || (interactive && keptSlotFree() && !fetchQueue.some((e) => (!e.read || !readsSuspended()) && mayTakeKept(e.lane)));
  if (!(read && readsSuspended()) && Date.now() < admission.deadline && free
    && (!low || (eligibleIndex(lowFetchQueue) < 0 && inFlightLowFetches < MAX_LOW_PRIORITY_IN_FLIGHT))) {
    return takeSlot(low, lane, label, admission, write);
  }
  const queue = low ? lowFetchQueue : fetchQueue;
  const { waitMs } = admission;
  return new Promise<FetchSlot>((resolve, reject) => {
    const expire = () => {
      clearTimeout(entry.waitTimer);
      const idx = queue.indexOf(entry);
      if (idx >= 0) queue.splice(idx, 1);
      if (callerSignal && entry.onCallerAbort) callerSignal.removeEventListener('abort', entry.onCallerAbort);
      // Waited while the page was in the background: its timers ran late, so the wait says nothing
      // about the page's connections (the real-use monitor skips both causes, usage-watch/normalize.ts).
      const cause = admission.suspended ? 'page suspended'
        : pageHiddenSince(admission.deadline - waitMs) ? 'page hidden' : 'pool saturated';
      console.error(`[api] ${label} rejected after ${waitMs}ms in the connection queue (${cause})`, {
        queued: fetchQueue.length, queuedLow: lowFetchQueue.length, inFlight: inFlightFetches, priority, holding: holdingSlots(),
      });
      reject(new DOMException(admission.suspended
        ? `Request queued ${waitMs}ms while the page was suspended`
        : `Request queued ${waitMs}ms without a free connection — pool saturated`, 'TimeoutError'));
    };
    const entry: QueuedFetch = {
      dispatch: resolve,
      callerSignal,
      write,
      urgent: priority === 'urgent',
      read,
      admission,
      expire,
      label,
      lane,
      waitTimer: setTimeout(expire, Math.max(0, admission.deadline - Date.now())),
    };
    if (callerSignal) {
      entry.onCallerAbort = () => {
        clearTimeout(entry.waitTimer);
        const idx = queue.indexOf(entry);
        if (idx >= 0) queue.splice(idx, 1);
        callerSignal.removeEventListener('abort', entry.onCallerAbort!);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };
      callerSignal.addEventListener('abort', entry.onCallerAbort, { once: true });
    }
    if (priority === 'urgent') queue.unshift(entry);
    else queue.push(entry);
    if (queue === fetchQueue && fetchQueue.length % QUEUE_DEPTH_WARN_STEP === 0) {
      console.warn('[api] fetch queue backing up', {
        queued: fetchQueue.length, queuedLow: lowFetchQueue.length, inFlight: inFlightFetches,
      });
    }
    pumpFetchQueue();
  });
}

/**
 * The page is going: every write still waiting for a slot is sent now, past the cap. JS stops
 * before the queue would drain, so a write left in it is never sent at all (2026-11-06, CI: the
 * visit batch its timer had queued behind a full pool was gone when the page reloaded). A write
 * resumes in a microtask, still inside the exit edge, and so goes with keepalive. GETs stay put.
 */
function sendQueuedWritesNow(): void {
  for (const [queue, low] of [[fetchQueue, false], [lowFetchQueue, true]] as const) {
    for (const entry of queue.filter((e) => e.write)) {
      queue.splice(queue.indexOf(entry), 1);
      startQueued(entry, low);
    }
  }
}

function releaseFetchSlot(slot: FetchSlot): void {
  countSlotOut(slot);
  pumpFetchQueue();
}

/** Once per slot: one that was cut (cutSlowBeside) was counted out before its read ended. */
function countSlotOut(slot: FetchSlot): void {
  if (!inFlightSlots.delete(slot)) return;
  if (slot.beside) { inFlightBeside--; return; }
  inFlightFetches--;
  if (slot.low) inFlightLowFetches--;
  if (slot.interactive) inFlightInteractiveFetches--;
}

/** Test hook — not for product code. */
export function getFetchQueueStats(): { inFlight: number; queued: number } {
  // `queued` counts BOTH lanes: callers use it as "is anything still waiting".
  return { inFlight: inFlightFetches + inFlightBeside, queued: fetchQueue.length + lowFetchQueue.length };
}

/** Test hook — how many fetches the requests that are not `priority: 'interactive'` share. */
export const SHARED_FETCH_SLOTS = MAX_SHARED_FETCHES;

/** Test hook — `METHOD /path` of every request still waiting for a slot, both lanes. */
export function queuedFetchLabels(): string[] {
  return [...fetchQueue, ...lowFetchQueue].map((e) => e.label);
}

/** Test hook — the low-priority lane alone (its share of in-flight + its queue). */
export function getLowFetchQueueStats(): { inFlight: number; queued: number } {
  return { inFlight: inFlightLowFetches, queued: lowFetchQueue.length };
}

/** Sentinel: attemptRequest asks the wrapper to retry with cache bypass AFTER
 *  releasing its connection slot (retrying inside would hold two slots and
 *  can deadlock the pool if several requests hit the cache race at once). */
const RETRY_WITH_CACHE_BYPASS = Symbol('retry-with-cache-bypass');

/**
 * attemptRequest's ask to send once more with the token held now, after its
 * slot is released: the browser's sign-in ran out (`renew`: renew it first,
 * api/device-token.ts) or was renewed while the request was out. A 401 is the
 * auth middleware's, so the first attempt never reached a handler.
 */
class RetryWithToken {
  constructor(readonly renew: boolean, readonly refusal: ApiError) {}
}

/**
 * The page is going away (a reload, a navigation, the window closing): the
 * browser cancels every request still in flight, which reaches us as a
 * "Failed to fetch" from fetch() or from the body read. That is the page's own
 * exit, not a server or network failure, so it is not logged as an error
 * (2026-10-30: every reload in a browser test logged "JSON parse failed" for the
 * requests it cut). A back-forward cache restore brings the page back.
 */
onReadLifecycle(() => {
  if (readsSuspended()) {
    for (const queue of [fetchQueue, lowFetchQueue]) {
      for (const entry of queue) if (entry.read) entry.admission.suspended = true;
    }
  } else {
    exitEdge = false;
    pumpFetchQueue();
  }
});
/**
 * True from a hide or pagehide edge until its handlers have run. A write made there (a pending
 * settings save, a visit batch) is a page-exit write: the browser cancels an ordinary request
 * when the page goes, so it is sent with keepalive, and at once, since a request still waiting
 * for a connection slot when the page stops is never sent at all (2026-11-01: a reload lost the
 * visit batch its hide edge sent, which WebKit logs as "cannot load ... due to access control
 * checks"). Listeners here are registered before any module that imports the client.
 */
let exitEdge = false;
function markExitEdge(): void {
  exitEdge = true;
  setTimeout(() => { exitEdge = false; }, 0);
  sendQueuedWritesNow();
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', markExitEdge);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') markExitEdge();
      else exitEdge = false;
    });
  }
}
function cutByPageExit(err: unknown): boolean {
  return readsSuspended() && err instanceof TypeError;
}
/** A write now may outlive the page: the page is leaving, at a hide edge, or hidden. */
function writeMayOutlivePage(): boolean {
  return readsSuspended() || exitEdge || (typeof document !== 'undefined' && document.visibilityState === 'hidden');
}
/** fetch keepalive refuses a request once the keepalive bodies in flight pass 64 KB (UTF-8 bytes). */
const KEEPALIVE_MAX_BODY = 60_000;
function fitsKeepalive(body: BodyInit | null | undefined): boolean {
  if (typeof body !== 'string') return !body;
  return fitsUtf8Bytes(body, KEEPALIVE_MAX_BODY);
}

interface RequestExtra {
  signal?: AbortSignal;
  timeoutMs?: number;
  cacheBypass?: boolean;
  quietStatuses?: number[];
  background?: boolean;
  readOnly?: boolean;
  /** 'low': yield to every normal request (a POST also needs background: true). 'interactive': a
   *  GET the person is waiting on right now, which takes the slot kept for it. */
  priority?: 'low' | 'interactive';
  /** A write safe to send twice that the browser makes on its own (a draft, a settings sync):
   *  tried again quietly on a failure a moment can cure (background-retry.ts). Reads always are. */
  quietRetry?: boolean;
  /** The read's claim to the kept slot, held by its caller so it can raise it while the read waits
   *  (`priority: 'interactive'` is the same claim, fixed). */
  lane?: FetchLane;
  /** Sent in the caller's own task when a connection is free. Without it even a free connection is
   *  handed over in a microtask, and one queued in a click runs only once everything that click draws
   *  is drawn: an open's full read, asked for in the click's commit, left after the whole render. Not
   *  the default: reads that join one not sent yet (same-read-turn.ts) are asked for in one commit,
   *  and the first of them would be gone before the second asks. */
  atOnce?: boolean;
  /** Called as the read is cut for another request (FetchLane.beside): it asks again. */
  onCut?: () => void;
  /** Called the moment the request leaves the admission queue for the network —
   *  the earliest the server can see it. A caller reasoning about "is this
   *  response newer than X" needs this, not the time it CALLED the API: a call
   *  can sit in the queue for seconds. Fires again on the cache-bypass retry. */
  onDispatch?: () => void;
  /** The write's op id (one per user action): a retried action passes its own (write-retry.ts), else request() mints one. */
  opId?: string;
  /** Send with fetch keepalive, so a page reload or exit does not cancel it (small bodies only).
   *  Every write made while the page hides or leaves gets it without asking. */
  keepalive?: boolean;
  /** Already sent again with a new token (RetryWithToken): a second 401 stands. */
  tokenRetried?: boolean;
  /** Extra request headers (PUT /api/config's merge mark, api/config.ts). */
  headers?: Record<string, string>;
}

function priorityOf(method: string, extra?: RequestExtra): FetchPriority {
  // A non-GET jumps the queue because it is normally a USER action. `background: true`
  // opts out: a write nobody is waiting on must not outrank the GETs that are
  // painting the screen. Without this, the draft composer's per-keystroke AI parse
  // (a POST) took all six slots ahead of the path picker's listings and held each
  // for its full 10s model timeout (2026-09-17).
  if (method !== 'GET') {
    if (!extra?.background) return 'urgent';
    return extra.priority === 'low' ? 'low' : 'normal';
  }
  return extra?.priority === 'low' ? 'low' : extra?.priority === 'interactive' ? 'interactive' : 'normal';
}

async function request<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  // A write of his to a thread frees its card from the feed's dot, from now until a moment after the
  // answer (own-thread-writes.ts): the one place every write passes, so no key has to say so itself.
  // Only the threads it names: in its address and its words as it is sent, and, for a write to a
  // Threads list or a letter, in its answer (the server says which cards it moved). Never every card.
  const his = isWriteMethod(method) && extra?.readOnly !== true && !extra?.background;
  const own = his ? threadsNamed(path, body) : [];
  const list = his && isListWrite(path);
  if (!own.length && !list) return send<T>(method, path, body, extra);
  noteOwnWrite(own);
  let answer: T | undefined;
  try { return (answer = await send<T>(method, path, body, extra)); } finally { noteOwnWrite(list ? [...own, ...answerNames(answer)] : own); }
}

async function send<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  // One op id per user action that writes, minted before the queue so every
  // attempt of this call carries the same one (a host replica dedupes by it).
  if (isWriteMethod(method) && !extra?.opId) extra = { ...extra, opId: mintOpId() };
  // A read, or a write that asks for it, is tried again quietly before it fails (background-retry.ts).
  if (method !== 'GET' && !extra?.quietRetry) return requestOnce<T>(method, path, body, extra);
  const write = isWriteMethod(method) && extra?.readOnly !== true;
  const delays = quietRetryDelays();
  for (let i = 0; ; i++) {
    try {
      return await requestOnce<T>(method, path, body, extra);
    } catch (err) {
      const going = readsSuspended() || exitEdge || extra?.signal?.aborted === true;
      if (i >= delays.length || going || !quietlyRetryable(err, { write, quietStatuses: extra?.quietStatuses })) throw err;
      console.warn(`[api] ${method} ${path} failed (${err instanceof Error ? err.message : String(err)}); trying again in ${delays[i]}ms`);
      await waitOrAbort(delays[i], extra?.signal);
    }
  }
}

function waitOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new DOMException('The operation was aborted.', 'AbortError')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const SAME_READ_DEPS: SameReadDeps = { admission: (priority) => fetchAdmission(priority as FetchPriority), holding: () => holdingSlots() };

/** One attempt of a call: identical reads share or take turns (same-read-turn.ts), then it is sent. */
function requestOnce<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  if (method !== 'GET' || isLongPollPath(path)) return sendOnce<T>(method, path, body, extra);
  return sameRead<T, RequestExtra>(path, priorityOf(method, extra), extra, (e) => sendOnce<T>(method, path, body, e), SAME_READ_DEPS);
}

/** Sending one attempt: the admission queue, the sign-in renewal and the cache-race resend (they stay in its read's turn). */
async function sendOnce<T>(method: string, path: string, body?: unknown, extra?: RequestExtra): Promise<T> {
  const read = method === 'GET' || extra?.readOnly === true;
  const write = isWriteMethod(method) && !read;
  const outlives = write && (!extra?.background || extra?.keepalive === true);
  if (write && writeMayOutlivePage()) {
    extra = { ...extra, keepalive: true };
    // The page is going: JS stops before a queued request would get its slot (and before a renewal would land).
    if (readsSuspended() || exitEdge) {
      return attemptRequest<T>(method, path, body, extra).catch((err: unknown) => {
        throw err instanceof RetryWithToken ? err.refusal : err;
      });
    }
  }
  const priority = priorityOf(method, extra);
  const admission = fetchAdmission(priority);
  const lane = extra?.lane ?? { interactive: priority === 'interactive' };
  let retryWithToken: RetryWithToken | null = null;
  for (;;) {
    const free = acquireFetchSlot(priority, `${method} ${path}`, extra?.signal, outlives, read, admission, lane);
    const slot = extra?.atOnce && !(free instanceof Promise) ? free : await free;
    const cut = slot.beside?.signal;
    if (extra?.onCut) cut?.addEventListener('abort', extra.onCut, { once: true });
    try {
      // Release a granted slot before rejoining the queue with the same deadline.
      if (read && readsSuspended()) { admission.suspended = true; continue; }
      if (outlives && !extra?.keepalive && writeMayOutlivePage()) extra = { ...extra, keepalive: true };
      extra?.onDispatch?.();
      if (read && readsSuspended()) { admission.suspended = true; continue; }
      return await attemptRequest<T>(method, path, body, cut ? { ...extra, signal: extra?.signal ? AbortSignal.any([extra.signal, cut]) : cut } : extra);
    } catch (err) {
      // Cut for a read the person waits on, not by its caller: it asks again.
      if (cut?.aborted && !extra?.signal?.aborted) continue;
      if (err instanceof RetryWithToken) retryWithToken = err;
      else if (err !== RETRY_WITH_CACHE_BYPASS) throw err;
    } finally {
      releaseFetchSlot(slot);
    }
    break;
  }
  if (retryWithToken) {
    if (retryWithToken.renew) {
      const renewed = await renewSignIn();
      if (renewed.kind !== 'renewed' && renewed.kind !== 'held') {
        // Only the renewal route's own refusal says this browser is signed out; anything else
        // (no answer, a server that does not renew) leaves the refusal as it is, asked again later.
        if (renewed.kind === 'refused') noteAuthRefusal(renewed.body);
        throw retryWithToken.refusal;
      }
    }
    return sendOnce<T>(method, path, body, { ...extra, tokenRetried: true });
  }
  // Cache-race retry re-enters through the gate (fresh slot, fresh timer) —
  // retrying while still holding the slot would double-book the pool.
  return sendOnce<T>(method, path, body, { ...extra, cacheBypass: true });
}

/** Whether a call reset by a restart is asked once more: the experiment restart_handover (hooks/useExperimental.ts sets it). */
let resendAfterReset: () => boolean = () => false;
export function resendAfterResetWhen(on: () => boolean): void { resendAfterReset = on; }

/**
 * fetch, once more at once when the connection was reset or refused and the server takes the same
 * call twice as once: a read, or a write with its op id (src/web/middleware/op-id.ts answers a
 * repeated id with its first answer). A restart by handover resets a connection that was still
 * queued at the old server's listener when it closed (src/web/handover/front.ts); the new server
 * answers the second try. Only with the experiment restart_handover on.
 */
async function fetchOnce(path: string, opts: RequestInit): Promise<Response> {
  try {
    return await fetchTry(path, opts);
  } catch (err) {
    if (!(err instanceof TypeError) || opts.signal?.aborted || readsSuspended() || !sameTwiceAsOnce(opts) || !resendAfterReset()) throw err;
    console.warn(`[api] ${opts.method ?? 'GET'} ${path}: the connection failed (${err.message}); asking once more`);
    return fetchTry(path, opts);
  }
}

/** A read, or a write carrying its op id. */
function sameTwiceAsOnce(opts: RequestInit): boolean {
  const method = (opts.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return true;
  const h = opts.headers;
  if (!h) return false;
  if (h instanceof Headers) return h.has(OP_ID_HEADER);
  if (Array.isArray(h)) return h.some(([k]) => k.toLowerCase() === OP_ID_HEADER);
  return Object.keys(h).some((k) => k.toLowerCase() === OP_ID_HEADER);
}

/** fetch, and once more without keepalive when keepalive refused it (its in-flight budget was full). */
async function fetchTry(path: string, opts: RequestInit): Promise<Response> {
  let res: Response;
  let used = opts;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    if (!opts.keepalive || readsSuspended() || !(err instanceof TypeError) || opts.signal?.aborted) throw err;
    used = { ...opts, keepalive: false };
    res = await fetch(path, used);
  }
  // Turned away by a server handing over to its next version before it ran anything
  // (src/web/handover/quiesce.ts): asked once more, at once, of the new server, the way the first try went.
  if (res.status === 503 && res.headers.get(HANDOVER_HEADER) === '1' && !opts.signal?.aborted && !readsSuspended()) return fetch(path, used);
  return res;
}
/** src/web/handover/protocol.ts HANDOVER_HEADER. */
const HANDOVER_HEADER = 'x-walnut-handover';

/**
 * An answer read at `at` and parsed by now, for a slow measure's line (frame-work.ts): what waits on
 * it runs next. Named by the server's template, never by the path asked for. A good answer never
 * depends on this.
 */
function noteAnswer(method: string, res: Response, at: number): void {
  try { noteWork('api', `${method} ${res.headers.get(ROUTE_HEADER) ?? 'unnamed'}`, at, performance.now()); } catch { /* the line goes without it */ }
}

async function attemptRequest<T>(method: string, path: string, body?: unknown, extra?: { signal?: AbortSignal; timeoutMs?: number; cacheBypass?: boolean; quietStatuses?: number[]; opId?: string; keepalive?: boolean; tokenRetried?: boolean; headers?: Record<string, string> }): Promise<T> {
  const timeoutMs = extra?.timeoutMs ?? 15_000;
  // Created AFTER slot acquisition — the timer measures the network round
  // trip only, never time spent waiting for a connection. A plain timer, as the
  // queue's own deadline is (deadline-signal.ts): the request holding a slot
  // gives up on the same clock as the requests waiting behind it.
  const timeoutSignal = deadlineSignal(timeoutMs);
  const signal = extra?.signal
    ? AbortSignal.any([extra.signal, timeoutSignal])
    : timeoutSignal;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // Attach the stored device token when one exists (a cloud replica, or a
  // browser on another device). On the server's own machine none is needed.
  const deviceToken = getDeviceToken();
  if (deviceToken) headers['Authorization'] = `Bearer ${deviceToken}`;
  if (extra?.opId) headers[OP_ID_HEADER] = extra.opId;
  if (extra?.opId && timeoutMs > DEFAULT_WRITE_WAIT_MS) headers[WAIT_HEADER] = String(timeoutMs);
  if (extra?.headers) Object.assign(headers, extra.headers);
  const opts: RequestInit = {
    method,
    headers,
    signal,
  };
  // Retry path for the empty-body cache race: skip the HTTP cache entirely so
  // a poisoned/entity-less cached entry cannot be replayed (see catch below).
  if (extra?.cacheBypass) opts.cache = 'no-store';
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  if (extra?.keepalive && fitsKeepalive(opts.body)) opts.keepalive = true;
  const t0 = performance.now();
  const sentAt = Date.now();
  let res: Response;
  try {
    res = await fetchOnce(path, opts);
  } catch (caught) {
    // A deadline is a TimeoutError in every engine (WebKit says AbortError), so
    // the checks below and every caller's `name === 'TimeoutError'` see it.
    const err = asDeadlineError(caught, signal);
    const elapsed = Math.round(performance.now() - t0);
    // A superseded request (e.g. debounced search) aborts via the caller's
    // signal — that's expected cancellation, not a failure. Don't log it at
    // ERROR level (it pollutes the console and masks real errors). A genuine
    // request timeout fires deadlineSignal → 'TimeoutError', which we DO
    // surface. AbortError without a timeout = intentional caller abort.
    const isTimeout = err instanceof DOMException && err.name === 'TimeoutError';
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    if ((isAbort && !isTimeout) || cutByPageExit(err)) {
      throw err;
    }
    // Out while the page was in the background: the engine delivers a hidden window's answers
    // late and in bursts, so the deadline says nothing about the route or the server (2026-11-24,
    // the Mac app's /org page while hidden: GET /api/notes-v2/list answered in 24 ms on the server
    // and timed out in the page 15 s later, beside other answers 15 to 17 s late). Named for it, and
    // the real-use monitor leaves it out, as it does a wait in the queue (usage-watch/normalize.ts).
    if (isTimeout && pageHiddenSince(sentAt)) {
      console.warn(`[api] ${method} ${path} FAILED after ${elapsed}ms (timeout ${timeoutMs}ms, page hidden)`, err);
      throw err;
    }
    // Never reached the server (the browser's own network words): Walnut restarting for a deploy,
    // asleep, or the network gone. Not a fault of the page or the route; the server's own alarms
    // cover an outage (2026-11-24: every deploy restart logged tag-display, config and supervision
    // reads as page errors). A warning, named so; a request the browser refused stays an error.
    if (!isTimeout && err instanceof Error && isBrowserNetworkMessage(err.message)) {
      console.warn(`[api] ${method} ${path} FAILED after ${elapsed}ms (unreachable)`, err);
      throw err;
    }
    console.error(`[api] ${method} ${path} FAILED after ${elapsed}ms${isTimeout ? ` (timeout ${timeoutMs}ms)` : ''}`, err);
    throw err;
  }
  const elapsed = Math.round(performance.now() - t0);
  // A host replica says who answered (api/leader-presence.ts): the away line reads it.
  noteResponseHeaders(res.headers);
  if (res.ok) noteRouteAnswered(method, path);
  if (!res.ok) {
    let message = res.statusText;
    let errBody: unknown;
    try {
      const data = await res.json();
      errBody = data;
      // A replica's answer is { error: { code, message } }: its message, never "[object Object]".
      if (typeof data.error === 'string') message = data.error;
      else if (typeof data.error?.message === 'string') message = data.error.message;
      // A host replica's answer while the Mac is away: plain words, "Needs your Mac" with the reason.
      message = leaderErrorMessage(data, res.status) ?? message;
    } catch {
      // use statusText
    }
    // quietStatuses: statuses the caller EXPECTS in some environments (e.g. a
    // 503 "feature disabled") — warn keeps them out of the error-log audit.
    // A sign-in that ran out is renewed and sent again below: expected, not an error.
    // A 503 that says it is coming back (a host reconnecting, a plugin starting): the page
    // keeps what it shows and asks again (api/coming-back-codes.ts).
    const quiet = (extra?.quietStatuses?.includes(res.status) ?? false)
      || (res.status === 401 && (errBody as { code?: unknown } | undefined)?.code === 'token_expired')
      || isComingBackAnswer(res.status, errBody);
    // The same coming-back answer again for this route (a poll through one outage) is info:
    // one warning per outage, not one per poll (coming-back-repeats.ts).
    const again = isComingBackAnswer(res.status, errBody) && noteComingBack(method, path, errorBodyCode(errBody) ?? '');
    (again ? console.info : quiet ? console.warn : console.error)(`[api] ${method} ${path} → ${res.status} in ${elapsed}ms: ${message}`);
    if (res.status === 401 && deviceToken && !extra?.tokenRetried) {
      const code = (errBody as { code?: unknown } | undefined)?.code;
      // Renewed while this was out, or ran out: sent again with the token held then.
      if (deviceToken !== getDeviceToken()) throw new RetryWithToken(false, new ApiError(res.status, message, errBody));
      if (code === 'token_expired') throw new RetryWithToken(true, new ApiError(res.status, message, errBody));
    }
    // Only a refusal of the credential this browser holds NOW says it is signed
    // out: a request sent before a `#pair=` code was traded carried none.
    if (res.status === 401 && (deviceToken ?? null) === getDeviceToken()) noteAuthRefusal(errBody);
    throw new ApiError(res.status, message, errBody);
  }
  if (res.status === 204) return undefined as T;
  const jsonT0 = performance.now();
  let readAt = jsonT0;
  let data: T;
  try {
    // Read text first so a parse failure can log WHAT arrived (empty vs
    // truncated) — res.json() destroys that evidence.
    const raw = await res.text();
    readAt = performance.now();
    data = JSON.parse(raw) as T;
  } catch (jsonErr) {
    // An aborted body read is caller cleanup, not the 304 empty-body cache race
    // this retry exists for. Propagate it quietly without logging or retrying.
    if (
      typeof jsonErr === 'object'
      && jsonErr !== null
      && 'name' in jsonErr
      && jsonErr.name === 'AbortError'
    ) {
      throw jsonErr;
    }
    if (cutByPageExit(jsonErr)) throw jsonErr;
    // Empty/truncated body on a GET is (in practice) the browser-cache 304
    // race: two concurrent GETs to the same URL, the second revalidates and
    // fetch() surfaces "200" with no usable entity (inc-1784686852150,
    // inc-1784752220440). One retry with cache:'no-store' goes straight to
    // the network and resolves it. Non-GET or second failure → ApiError so
    // callers' existing .catch() paths handle it (never crash React).
    const reqId = res.headers.get('x-request-id') ?? '?';
    const detail = {
      status: res.status,
      reqId,
      etag: res.headers.get('etag') ?? undefined,
      contentLength: res.headers.get('content-length') ?? undefined,
      retrying: method === 'GET' && !extra?.cacheBypass,
    };
    console.error(`[api] ${method} ${path} → ${res.status} JSON parse failed in ${Math.round(performance.now() - jsonT0)}ms`, jsonErr, JSON.stringify(detail));
    if (method === 'GET' && !extra?.cacheBypass) {
      throw RETRY_WITH_CACHE_BYPASS;
    }
    throw new ApiError(res.status, `Response body is not valid JSON (${(jsonErr as Error).message ?? 'parse error'})`);
  }
  noteAnswer(method, res, readAt);
  noteAskedAt(data, t0);
  const jsonMs = Math.round(performance.now() - jsonT0);
  // Log slow requests (>500ms wall or >100ms JSON parse). `elapsed` is WALL
  // time (request issued → our callback ran) — on a blocked main thread it
  // includes queueing, so it lies about the network. Pull the browser's
  // Resource Timing entry for the REAL network duration and log both: a big
  // wall-vs-net gap means "main thread was blocked", not "server was slow"
  // (the 2026-07-23 investigation burned hours on exactly that misread).
  if (elapsed > 500 || jsonMs > 100) {
    const size = res.headers.get('content-length') ?? '?';
    let netMs: number | undefined;
    try {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (e.responseEnd >= t0 && e.name.includes(path.split('?')[0])) {
          netMs = Math.round(e.responseEnd - e.startTime);
          break;
        }
      }
    } catch { /* resource timing unavailable — wall time only */ }
    const blockedHint = netMs !== undefined && elapsed - netMs > 1_000
      ? ` main-thread queued ${elapsed - netMs}ms`
      : '';
    console.warn(`[api] ${method} ${path} → 200 in ${elapsed}ms (net: ${netMs ?? '?'}ms, json parse: ${jsonMs}ms, size: ${size})${blockedHint}`);
  }
  return data;
}

export function apiGet<T>(path: string, params?: Record<string, string>, opts?: { signal?: AbortSignal; timeoutMs?: number; quietStatuses?: number[]; priority?: 'low' | 'interactive'; lane?: FetchLane; atOnce?: boolean; onCut?: () => void; onDispatch?: () => void; headers?: Record<string, string> }): Promise<T> {
  const url = params ? `${path}?${new URLSearchParams(params)}` : path;
  return request<T>('GET', url, undefined, opts);
}

/** GET a text/plain endpoint (e.g. /api/bug-report) with the same auth/timeout plumbing. */
export function apiGetText(path: string, params?: Record<string, string>, opts?: { timeoutMs?: number }): Promise<string> {
  return apiGetRaw(path, params, opts, (res) => res.text());
}

/** GET a binary endpoint (a recording) as a Blob, with the same auth/timeout plumbing. */
export function apiGetBlob(path: string, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<Blob> {
  return apiGetRaw(path, undefined, opts, (res) => res.blob());
}

async function apiGetRaw<T>(path: string, params: Record<string, string> | undefined, opts: { timeoutMs?: number; signal?: AbortSignal } | undefined, read: (res: Response) => Promise<T>): Promise<T> {
  const url = params ? `${path}?${new URLSearchParams(params)}` : path;
  const headers: Record<string, string> = {};
  const deviceToken = getDeviceToken();
  if (deviceToken) headers['Authorization'] = `Bearer ${deviceToken}`;
  const admission = fetchAdmission('normal');
  for (;;) {
    const slot = await acquireFetchSlot('normal', `GET ${path}`, undefined, false, true, admission);
    try {
      if (readsSuspended()) { admission.suspended = true; continue; }
      let res: Response;
      const deadline = deadlineSignal(opts?.timeoutMs ?? 30_000);
      try {
        res = await fetch(url, { method: 'GET', headers, signal: opts?.signal ? AbortSignal.any([opts.signal, deadline]) : deadline });
      } catch (err) {
        throw asDeadlineError(err, deadline);
      }
      if (!res.ok) {
        let message = res.statusText;
        try {
          const data = await res.json();
          if (data.error) message = data.error;
        } catch { /* use statusText */ }
        throw new ApiError(res.status, message);
      }
      return await read(res);
    } finally {
      releaseFetchSlot(slot);
    }
  }
}

// quietStatuses is offered here for the same reason apiGet offers it: a POST can have a DESIGNED
// non-2xx outcome (a refused credential, a capability the provider does not have), and those must
// not land in the error-log audit as if something broke.
export function apiPost<T>(path: string, body?: unknown, opts?: { timeoutMs?: number; quietStatuses?: number[]; signal?: AbortSignal; background?: boolean; readOnly?: boolean; priority?: 'low'; opId?: string; keepalive?: boolean; quietRetry?: boolean }): Promise<T> {
  return request<T>('POST', path, body, opts);
}

// Same options as apiPost, and for the same reason: a PATCH has designed non-2xx outcomes too. A
// draft edit that races a send answers 409 by contract, and without this that expected answer was
// logged at error level in the audit, which is how a real fault gets lost in the noise.
export function apiPatch<T>(path: string, body?: unknown, opts?: { timeoutMs?: number; quietStatuses?: number[]; opId?: string }): Promise<T> {
  return request<T>('PATCH', path, body, opts);
}

export function apiPut<T>(path: string, body?: unknown, opts?: { timeoutMs?: number; opId?: string; headers?: Record<string, string>; keepalive?: boolean; background?: boolean; priority?: 'low'; quietStatuses?: number[]; quietRetry?: boolean }): Promise<T> {
  return request<T>('PUT', path, body, opts);
}

// Default void for fire-and-forget deletes; pass T when the server responds
// 200 + JSON body (request() parses any JSON response regardless of method).
export function apiDelete<T = void>(path: string, opts?: { timeoutMs?: number; quietStatuses?: number[]; opId?: string }): Promise<T> {
  return request<T>('DELETE', path, undefined, opts);
}

export { ApiError };
