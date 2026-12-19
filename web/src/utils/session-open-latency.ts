import { log } from './log';
import { detectInputClient } from './input-latency-monitor';
import { clientBudgets } from './client-budgets';
import { insideAwayHome } from './home-away';
import { isHistoryUserTurn } from '@open-walnut/history-turn-window';
import { readTurnMarker } from './turn-end-marker';
import type { SessionHistoryMessage } from '@/types/session';
import { isSameSend } from '../../../src/core/history-same-send';
import { CLIENT_BUDGETS } from '../../../src/core/usage-watch/client-budgets';
import { inputPressedAt } from './input-time';

export type OpenHistorySource = 'memory' | 'idb' | 'snapshot' | 'ready' | 'preview' | 'network' | 'stream' | 'unknown';
export type OpenHistoryStage = 'historyEffect' | 'idbStart' | 'idbReady' | 'historyReady' | 'historyUnreadable' | 'historyFailed' | 'historyAdopted' | 'contentDetected' | 'historyCurrent';
interface OpenAttempt { at: number; source?: OpenHistorySource; entry: string; id: number; stages: Partial<Record<OpenHistoryStage, number>>; timeout?: ReturnType<typeof setTimeout>; engine?: () => string; settle?: () => void; hiddenDuringOpen?: boolean; viewportSeen?: boolean; outsideViewportAtAttach?: boolean; viewportEnteredMs?: number; longestFrameGap?: { ms: number; endedMs: number }; notVisible?: NotVisibleProbe; chatHiddenNow?: () => boolean; hiddenByPage?: boolean; emptyShown?: () => boolean; wait?: OpenWait }
const attempts = new Map<string, OpenAttempt>();
/**
 * One open's wait for its history to be current (the chatCurrent and chatCurrentMount budgets):
 * from the open's start to the frame that drew its full read, later than its first content. It
 * ends exactly once (endWait): drawn (a `current` row), left by the person (a `left` row), or
 * neither (a `not current` row that says why). Kept per session from the open's start (the
 * attempt) past its first content, so an open left after its first rows is still counted.
 */
interface OpenWait {
  sessionId: string; attempt: OpenAttempt; done: boolean;
  /** The panel already stood when the open began: its history may be current with no new read. */
  mountedAtOpen: boolean;
  firstMs?: number; firstOutcome?: string;
  /** A full read was sent for this open (sessionOpenCurrentRecorder), or it takes the next one to land. */
  bound: boolean; takesNextLanding: boolean;
  /** No read was needed: a panel already standing, with none on its way, at its first content. */
  noRead?: boolean;
  /** When its first full read was handed to the page's request queue (performance.now()). */
  sentAt?: number;
  landedMs?: number; drawnMs?: number; change?: OpenCurrentChange;
  /** The frame its chat's rows stopped changing (noteSessionRowsSettled), when they were still changing at its draw. */
  settledMs?: number;
  timer?: ReturnType<typeof setTimeout>;
}
const waits = new Map<string, OpenWait>();
/**
 * Whether a chat's rows have stopped changing, as its history view last said (SessionChatHistory:
 * its full read in, its render window owing no rows, no written-reply read outstanding). Absent: no
 * view says (nothing draws the chat's rows but its first content), so nothing more is waited for.
 */
const rowsSettled = new Map<string, boolean>();
/** Full reads sent and not answered or dropped yet, per session. */
const readsInFlight = new Map<string, number>();
/** Live observeSessionOpen calls per session: none left means nothing shows the chat any more. */
const observers = new Map<string, number>();
const CURRENT_WAIT_MS = 120_000;
const sources = new Map<string, OpenHistorySource>();
const OPEN_EVENT = 'walnut:session-open-measure';
const MAX_OPEN_WAIT_MS = 30_000;
/** 3 (2026-12-19): an open starts at the click or key's own time (it may have waited for the
 *  page), not when its handler ran; the `current` row is bound to the open its read was sent for,
 *  and is written when the chat's rows stop changing, with drawnMs, settledMs and where the read's
 *  time went (sentMs, fetchStartMs, responseEndMs); `left` and `not current` rows are new; every
 *  open ends in exactly one of them. */
const MEASUREMENT_VERSION = 3;
/** The event being handled started the open only if it is this recent (an engine's stamp on another clock is no start). */
const MAX_EVENT_AGE_MS = 10_000;
/** What a person does to open a chat: the handler runs inside one of these. */
const OPENING_EVENTS: ReadonlySet<string> = new Set(['click', 'auxclick', 'keydown', 'keyup', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchend']);

/**
 * When the open began: the time of the person's click or key being handled (the same start as the
 * click budgets, input-time.ts), which may be well before its handler runs on a busy page
 * (2026-12-19, a fixture in Chromium: 36 to 198 ms); else now (a restore, a deep link, a timer).
 */
function openStartedAt(now: number): number {
  const e = (globalThis as { event?: Event }).event;
  if (!e || e.isTrusted !== true || !OPENING_EVENTS.has(e.type)) return now;
  const at = inputPressedAt(e, now);
  return now - at <= MAX_EVENT_AGE_MS ? at : now;
}
let sequence = 0;

/** An open a person asked for: not the page mounting its columns or restoring one, nor a chat already shown. */
function isPersonsOpen(entry: string): boolean {
  return entry !== 'mount' && entry !== 'restore' && !entry.endsWith(':visible');
}

/**
 * An open that timed out with nothing to show is no slow open: its history is empty (the empty
 * state is on screen), holds only tool runs or notices (a read answered, no readable rows), or its
 * read failed. A read that never answered is a slow open and counts.
 */
function nothingToShow(attempt: OpenAttempt): boolean {
  if (attempt.stages.historyAdopted !== undefined) return false;
  return attempt.emptyShown?.() === true || attempt.stages.historyUnreadable !== undefined || attempt.stages.historyFailed !== undefined;
}

function finishAttempt(sessionId: string, attempt: OpenAttempt, outcome: 'content' | 'timeout'): void {
  if (attempts.get(sessionId) !== attempt) return;
  const source = attempt.source ?? 'unknown';
  const hiddenAtEnd = outcome === 'timeout' && attempt.chatHiddenNow?.() === true;
  if (hiddenAtEnd) attempt.hiddenByPage = true;
  const measuredOutcome = outcome === 'timeout' && (hiddenAtEnd || attempt.outsideViewportAtAttach && !attempt.viewportSeen)
    ? 'not-visible' : outcome;
  log.info('session-open', `first content ${sessionId} open ${attempt.id}`, {
    sessionId, ms: Math.round(performance.now() - attempt.at),
    cache: source === 'unknown' ? 'unknown' : ['memory', 'idb', 'snapshot'].includes(source) ? 'cached' : 'cold',
    source, entry: attempt.entry, outcome: measuredOutcome, engine: attempt.engine?.() ?? 'unknown',
    stages: { ...attempt.stages }, measurementVersion: MEASUREMENT_VERSION,
    outsideViewportAtAttach: attempt.outsideViewportAtAttach === true,
    viewportSeen: attempt.viewportSeen === true, viewportEnteredMs: attempt.viewportEnteredMs,
    client: detectInputClient(), userAgent: navigator.userAgent,
    hiddenDuringOpen: attempt.hiddenDuringOpen === true || document.visibilityState === 'hidden',
    ...(attempt.hiddenByPage ? { hiddenByPage: true } : {}),
    ...(attempt.longestFrameGap ? { longestFrameGap: attempt.longestFrameGap } : {}),
    ...(attempt.notVisible ? { notVisible: attempt.notVisible } : {}),
  });
  // The chat-open speed budget: a person's open (a click, not a boot mount or a column restored,
  // nor a chat already on screen) to its first painted rows; a visible open that timed out counts
  // too, unless it had nothing to show (nothingToShow).
  const hidden = attempt.hiddenDuringOpen === true || document.visibilityState === 'hidden' || attempt.hiddenByPage === true;
  if (!hidden && measuredOutcome !== 'not-visible' && isPersonsOpen(attempt.entry) && !(outcome === 'timeout' && nothingToShow(attempt))) {
    clientBudgets().record('chatOpen', performance.now() - attempt.at);
  }
  clearTimeout(attempt.timeout);
  attempts.delete(sessionId);
  const wait = attempt.wait;
  if (wait && !wait.done) {
    wait.firstMs = Math.round(performance.now() - attempt.at);
    wait.firstOutcome = measuredOutcome;
    // Its full read drawn already: current now. An open of a panel already standing sends no read
    // of its own: with none on its way it is current now, else the one on its way (sent for an
    // earlier open of this chat) is what it waits for.
    if (wait.drawnMs !== undefined) tryCurrent(wait);
    else if (!wait.bound && wait.mountedAtOpen) {
      if ((readsInFlight.get(sessionId) ?? 0) === 0) { wait.noRead = true; tryCurrent(wait); }
      else wait.takesNextLanding = true;
    }
  }
  attempt.settle?.();
}

/** The open is hidden or was: no budget's sample (a hidden page draws no frames). */
function hiddenOpen(attempt: OpenAttempt): boolean {
  return attempt.hiddenDuringOpen === true || document.visibilityState === 'hidden';
}

type WaitBudget = 'chatCurrent' | 'chatCurrentMount' | 'chatLeft';

/** Ends a wait once, with its one row and its samples (an open left after waiting over the
 *  budget is also that budget's sample, its wait so far: as pageSwitch's left-before-shown). */
function endWait(wait: OpenWait, kind: 'current' | 'left' | 'not current', ms: number, fields: Record<string, unknown>, counted: Array<[WaitBudget, number]>, excluded?: string): void {
  if (wait.done) return;
  wait.done = true;
  clearTimeout(wait.timer);
  if (waits.get(wait.sessionId) === wait) waits.delete(wait.sessionId);
  const { attempt } = wait;
  const budgets = excluded ? [] : counted;
  for (const [name, value] of budgets) clientBudgets().record(name, value);
  log.info('session-open', `${kind} ${wait.sessionId} open ${attempt.id}`, {
    sessionId: wait.sessionId, ms: Math.round(ms), entry: attempt.entry, source: attempt.source ?? 'unknown',
    ...(wait.firstMs !== undefined ? { firstMs: wait.firstMs, firstOutcome: wait.firstOutcome } : {}),
    ...(wait.landedMs !== undefined ? { landedMs: wait.landedMs } : {}),
    ...(wait.drawnMs !== undefined ? { drawnMs: wait.drawnMs } : {}),
    ...fields, counted: budgets.map(([name]) => name), ...(excluded ? { excluded } : {}),
    client: detectInputClient(), measurementVersion: MEASUREMENT_VERSION,
  });
}

/**
 * Current once its full read is drawn (or none was needed), its first content is in (or it has
 * nothing to show), and its chat's rows have stopped changing: then it ends. A chat whose rows still
 * change ends at the frame after the commit that says they stopped (noteSessionRowsSettled).
 */
function tryCurrent(wait: OpenWait): void {
  if (wait.done) return;
  const read = wait.drawnMs !== undefined || wait.noRead === true;
  const first = wait.firstMs !== undefined || nothingToShow(wait.attempt) || (wait.change !== undefined && wait.change.outcome !== 'current');
  if (!read || !first || rowsSettled.get(wait.sessionId) === false) return;
  endCurrent(wait);
}

/** Its history is current: the full read drawn after the first content and the rows still, or none needed. */
function endCurrent(wait: OpenWait): void {
  const { attempt } = wait;
  // Home went behind another page before it was current: he left it there.
  if (attempt.hiddenByPage === true || attempt.chatHiddenNow?.() === true) { endLeft(wait, 'away'); return; }
  const ms = Math.max(wait.firstMs ?? 0, wait.drawnMs ?? 0, wait.settledMs ?? 0);
  const excluded = hiddenOpen(attempt) ? 'hidden'
    : attempt.entry.endsWith(':visible') ? 'already-shown'
      : attempt.viewportSeen !== true ? 'not-visible' : undefined;
  endWait(wait, 'current', wait.landedMs ?? ms, { currentMs: Math.round(ms), ...(wait.settledMs !== undefined ? { settledMs: wait.settledMs } : {}), ...readTimes(wait), ...(wait.change ?? {}), ...(wait.noRead ? { noRead: true } : {}) },
    [[isPersonsOpen(attempt.entry) ? 'chatCurrent' : 'chatCurrentMount', ms]], excluded);
}

/**
 * A chat's history view says whether its rows have stopped changing (true), still change (false),
 * or it is gone (null). An open waiting only on that is current at the frame after it, drawn.
 */
export function noteSessionRowsSettled(sessionId: string, settled: boolean | null): void {
  if (settled === null) { rowsSettled.delete(sessionId); return; }
  rowsSettled.set(sessionId, settled);
  const wait = waits.get(sessionId);
  if (!settled || !wait || wait.done) return;
  clientBudgets().afterPaint((at) => {
    if (wait.done || rowsSettled.get(sessionId) === false) return;
    wait.settledMs = Math.round(at - wait.attempt.at);
    tryCurrent(wait);
  });
}

/** The page's full reads of a chat, as the browser timed them (Resource Timing): kept a few per chat. */
const fetches = new Map<string, Array<{ start: number; request: number; end: number }>>();
let watchingFetches = false;
/** A history read that is an open's full read: no first screen, delta, raw read or older page. */
const FULL_READ = /\/api\/sessions\/([^/?#]+)\/history\?([^#]*)$/;
function watchFullReads(): void {
  if (watchingFetches || typeof PerformanceObserver === 'undefined') return;
  watchingFetches = true;
  try {
    // An observer, not the timeline: the timeline's buffer fills on a long-open page and keeps no more.
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const m = FULL_READ.exec(e.name);
        if (!m || !/(^|&)loadingOk=1(&|$)/.test(m[2]!) || /(^|&)(source|since|raw|before)=/.test(m[2]!)) continue;
        const r = e as PerformanceResourceTiming;
        let sid = m[1]!;
        try { sid = decodeURIComponent(sid); } catch { /* as it is */ }
        const kept = fetches.get(sid) ?? [];
        kept.push({ start: r.startTime, request: r.requestStart, end: r.responseEnd });
        fetches.set(sid, kept.slice(-6));
        while (fetches.size > 50) fetches.delete(fetches.keys().next().value!);
      }
    }).observe({ type: 'resource', buffered: false });
  } catch { /* no resource timing: the row says nothing of it */ }
}

/**
 * Where the open's read spent its time, on the page's clock: when it went to the page's request
 * queue (sentMs), when the browser started the first fetch that answered for it (fetchStartMs:
 * the queue's wait ends there), when that fetch's request went out (requestStartMs: the browser's
 * own wait for a connection ends there; images and other loads share them), when the last one's
 * answer was in (responseEndMs), and how many fetches that took (a still-loading answer is asked
 * again). Absent where the browser keeps no timing.
 */
function readTimes(wait: OpenWait): Record<string, number> {
  const at = wait.attempt.at;
  if (wait.sentAt === undefined) return {};
  const out: Record<string, number> = { sentMs: Math.round(wait.sentAt - at) };
  const landed = wait.landedMs === undefined ? undefined : at + wait.landedMs;
  const mine = (fetches.get(wait.sessionId) ?? []).filter((f) => f.end >= wait.sentAt! && (landed === undefined || f.end <= landed + 1));
  if (mine.length === 0) return out;
  const first = mine.reduce((a, b) => (b.start < a.start ? b : a));
  out.fetchStartMs = Math.round(first.start - at);
  if (first.request > 0) out.requestStartMs = Math.round(first.request - at);
  out.responseEndMs = Math.round(Math.max(...mine.map((f) => f.end)) - at);
  out.fetches = mine.length;
  return out;
}

/** He left before its history was current: nothing shows the chat any more, or Home went away. */
function endLeft(wait: OpenWait, phase: 'before-content' | 'before-current' | 'away'): void {
  const { attempt } = wait;
  const waited = performance.now() - attempt.at;
  const person = isPersonsOpen(attempt.entry);
  const counted: Array<[WaitBudget, number]> = person ? [['chatLeft', waited]] : [];
  if (waited > CLIENT_BUDGETS.chatCurrent) counted.push([person ? 'chatCurrent' : 'chatCurrentMount', waited]);
  // A chat never in the window (a column mounted behind another page, or off the strip) was no wait of his.
  // A page's own mount left within the budget is no one's wait: the row alone, saying so.
  const excluded = hiddenOpen(attempt) ? 'hidden' : attempt.entry.endsWith(':visible') ? 'already-shown'
    : attempt.viewportSeen !== true ? 'not-visible' : counted.length === 0 ? 'mount-left-in-budget' : undefined;
  endWait(wait, 'left', waited, { waitedMs: Math.round(waited), phase, stages: { ...attempt.stages } }, counted, excluded);
}

/** A full read for the wait landed (`change`); it is current once that is drawn and the first content is in. */
function landWait(wait: OpenWait, change: OpenCurrentChange, afterCommit?: (then: () => void) => void): void {
  if (wait.done || wait.landedMs !== undefined) return;
  wait.landedMs = Math.round(performance.now() - wait.attempt.at);
  wait.change = change;
  const drawn = () => clientBudgets().afterPaint((at) => {
    if (wait.done) return;
    wait.drawnMs = Math.round(at - wait.attempt.at);
    // No first content yet: the open's first-content end decides (with nothing to show, now).
    tryCurrent(wait);
  });
  if (afterCommit) afterCommit(drawn); else drawn();
}

/** What the open's full read changed on screen: rows shown before and after, and how many of
 *  the shown rows it kept by id (fewer kept = rows redrawn under the reader). */
export interface OpenCurrentChange {
  rowsBefore: number; rowsAfter: number; keptRows: number; outcome: 'current' | 'stale' | 'error';
  /** Up to 3 shown rows the read did not keep: where they sat and what they were, so a loss in
   *  the log names its rows (2026-11-17: 325 to 324 on a lead's session said only "one"). */
  lost?: Array<{ at: number; role?: string; msgId?: string; timestamp?: string }>;
}

/** A full read's answer for the open it was sent for; `drop()` when it will never be called. */
export interface OpenCurrentRecorder {
  /** `afterCommit` runs its callback in the commit that put the answer's rows on screen (now when
   *  nothing changed): the open is current at the frame after it, drawn. */
  (change: OpenCurrentChange, afterCommit?: (then: () => void) => void): void;
  drop(): void;
}

/**
 * The open's history is current (its full read answered and drawn): one more row, `current <sid>
 * open <n>`, with click-to-current time beside the first-content time (2026-11-17, the user: after
 * a click "it spends many seconds to refresh"), and the chatCurrent (or chatCurrentMount) sample.
 * Made when the read is SENT (a read held until Home shows is sent later than its effect began,
 * for the open of that moment), it speaks for the open waiting then, before or after its first
 * content, never a reopen or another surface's open; except that an open begun on a panel already
 * standing, with no read of its own, takes the next read of its chat to land (sent for an earlier
 * open, it is the one that open waits for). A full read that lands before first content is also
 * that open's historyCurrent stage.
 */
export function sessionOpenCurrentRecorder(sessionId: string): OpenCurrentRecorder {
  const attempt = attempts.get(sessionId);
  const pending = waits.get(sessionId);
  const wait = pending && !pending.done ? pending : undefined;
  if (wait) { wait.bound = true; wait.sentAt ??= performance.now(); }
  readsInFlight.set(sessionId, (readsInFlight.get(sessionId) ?? 0) + 1);
  let done = false;
  const settle = () => {
    if (done) return false;
    done = true;
    const left = (readsInFlight.get(sessionId) ?? 1) - 1;
    if (left > 0) readsInFlight.set(sessionId, left); else readsInFlight.delete(sessionId);
    return true;
  };
  const record = (change: OpenCurrentChange, afterCommit?: (then: () => void) => void) => {
    if (!settle()) return;
    if (attempt && attempts.get(sessionId) === attempt) {
      if (change.outcome === 'current' && attempt.stages.historyCurrent === undefined) attempt.stages.historyCurrent = Math.round(performance.now() - attempt.at);
      // The open's full read failed before anything showed: a timeout then had nothing to show.
      if (change.outcome === 'error' && attempt.stages.historyFailed === undefined) attempt.stages.historyFailed = Math.round(performance.now() - attempt.at);
    }
    const now = waits.get(sessionId);
    const target = wait && now === wait ? wait : now && !now.done && now.takesNextLanding ? now : undefined;
    if (target) landWait(target, change, afterCommit);
  };
  return Object.assign(record, { drop: () => { settle(); } });
}

type ShownRow = { msgId?: string; role?: string; timestamp?: string; text?: string };

/** What a full read did to the shown rows: counts, rows `after` still holds by id (a row without
 *  an id never counts as kept), and the first rows it lost. */
export function rowsChange(before: readonly ShownRow[], after: readonly ShownRow[], outcome: OpenCurrentChange['outcome']): OpenCurrentChange {
  const ids = new Set(after.map((m) => m.msgId).filter(Boolean));
  let keptRows = 0;
  const lost: NonNullable<OpenCurrentChange['lost']> = [];
  before.forEach((m, at) => {
    if (m.msgId && ids.has(m.msgId)) { keptRows++; return; }
    // One send named by its take's time on one side of a seam and its enqueue's on the other
    // (history-same-send.ts) is still on screen.
    if (m.msgId?.startsWith('queue-') && after.some((a) => isSameSend(m, a))) { keptRows++; return; }
    // A row with no id (optimistic, streamed) only takes its real id: not named as lost.
    if (m.msgId && lost.length < 3) lost.push({ at, role: m.role, msgId: m.msgId, timestamp: m.timestamp });
  });
  return { rowsBefore: before.length, rowsAfter: after.length, keptRows, outcome, ...(lost.length ? { lost } : {}) };
}

/**
 * The longest gap between two animation frames while this open is in progress:
 * whether a slow open waited on the page's main thread (one long gap) or on
 * something else (short gaps throughout). WebKit has no long-task observer, so
 * frames are the measure. Ends by itself once the attempt is finished or replaced.
 */
const FRAME_WATCH_MS = 10_000;
let visibilityFlippedAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { visibilityFlippedAt = performance.now(); });
}

function watchFrames(sessionId: string, attempt: OpenAttempt): void {
  if (typeof requestAnimationFrame !== 'function') return;
  let last = performance.now();
  const tick = (now: number) => {
    if (attempts.get(sessionId) !== attempt || now - attempt.at > FRAME_WATCH_MS) return;
    const gap = now - last;
    const crossedHidden = visibilityFlippedAt > last || document.visibilityState === 'hidden';
    last = now;
    // A hidden page stops frames on purpose (the gap spans the hidden time): no main-thread hold.
    if (!crossedHidden && gap > (attempt.longestFrameGap?.ms ?? 0)) {
      attempt.longestFrameGap = { ms: Math.round(gap), endedMs: Math.round(now - attempt.at) };
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** A wait that never became current in CURRENT_WAIT_MS: its sample is that much, unless no one could see it. */
function endUnreached(wait: OpenWait): void {
  const { attempt } = wait;
  const excluded = hiddenOpen(attempt) ? 'hidden' : attempt.hiddenByPage === true ? 'away'
    : attempt.entry.endsWith(':visible') ? 'already-shown' : attempt.viewportSeen !== true ? 'not-visible'
      : !wait.bound && !wait.takesNextLanding ? 'no-read' : undefined;
  endWait(wait, 'not current', CURRENT_WAIT_MS, { outcome: 'timeout' },
    [[isPersonsOpen(attempt.entry) ? 'chatCurrent' : 'chatCurrentMount', CURRENT_WAIT_MS]], excluded);
}

function startAttempt(sessionId: string, entry: string, source?: OpenHistorySource, mountedAtOpen = false, at = performance.now()): OpenAttempt {
  clearTimeout(attempts.get(sessionId)?.timeout);
  // The chat opened again before the last open's history was current: that wait is this one's now.
  const before = waits.get(sessionId);
  if (before && !before.done) endWait(before, 'not current', performance.now() - before.attempt.at, {}, [], 'reopened');
  sources.delete(sessionId);
  watchFullReads();
  const attempt: OpenAttempt = { at, entry, id: ++sequence, source, stages: {},
    hiddenDuringOpen: document.visibilityState === 'hidden' };
  attempts.set(sessionId, attempt);
  const wait: OpenWait = { sessionId, attempt, done: false, mountedAtOpen, bound: false, takesNextLanding: false };
  attempt.wait = wait;
  waits.set(sessionId, wait);
  wait.timer = setTimeout(() => endUnreached(wait), CURRENT_WAIT_MS);
  watchFrames(sessionId, attempt);
  // The clock starts at the click even if no panel or metadata ever arrives.
  attempt.timeout = setTimeout(() => finishAttempt(sessionId, attempt, 'timeout'), MAX_OPEN_WAIT_MS);
  return attempt;
}

/** Called before the UI changes, so the measurement includes mounting and request admission. */
export function beginSessionOpen(sessionId: string, entry: string): void {
  const at = openStartedAt(performance.now());
  const mounted = document.querySelector?.<HTMLElement>(`.session-panel[data-session-id="${CSS.escape(sessionId)}"]`);
  const alreadyVisible = !!mounted && hasVisibleSessionContent(mounted);
  startAttempt(sessionId, alreadyVisible ? `${entry}:visible` : entry,
    alreadyVisible ? 'memory' : undefined, !!mounted, at);
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { sessionId } }));
}

export function hasReadableOpenRows(rows: readonly SessionHistoryMessage[]): boolean {
  return rows.some(row => isHistoryUserTurn(row)
    || (row.role === 'assistant' && !row.cliError && !!readTurnMarker(row.text).text.trim()));
}

export function noteSessionOpenSource(sessionId: string, source: OpenHistorySource): void {
  // First content owns the classification; a background full refresh must not turn a cache hit cold.
  if (!sources.has(sessionId)) sources.set(sessionId, source);
  while (sources.size > 200) sources.delete(sources.keys().next().value!);
  const attempt = attempts.get(sessionId);
  if (attempt && !attempt.source) attempt.source = source;
}

/** Bind callbacks to this open, so a late read cannot annotate a subsequent reopen. */
export function sessionOpenStageRecorder(sessionId: string): (stage: OpenHistoryStage) => void {
  const attempt = attempts.get(sessionId);
  return (stage) => {
    if (!attempt || attempts.get(sessionId) !== attempt || attempt.stages[stage] !== undefined) return;
    attempt.stages[stage] = Math.round(performance.now() - attempt.at);
  };
}

/** Mounted but not drawn: Home behind another page (`.main-page-wrapper-hidden` moves the
 *  whole panel out of the window, so only its class tells: utils/home-away.ts), a chat under a peek tab
 *  (task-board.css hides the chat column's children, so the panel itself still shows). Its boxes may keep a geometry, so only
 *  the style tells (2026-11-14: a Home column mounted on /org read as a visible 30 s timeout;
 *  its 9 rows had been adopted at 102 ms). Opacity is left out on purpose: a fade-in starts
 *  at 0 and must not exclude a real open from the budget. */
function hiddenByStyle(el: HTMLElement): boolean {
  // Hidden Home is visible by style (moved out of the window): its class says it.
  if (insideAwayHome(el)) return true;
  const check = (el as HTMLElement & { checkVisibility?: (o?: { visibilityProperty?: boolean }) => boolean }).checkVisibility;
  if (typeof check === 'function') return !check.call(el, { visibilityProperty: true });
  return getComputedStyle(el).visibility === 'hidden';
}

/** The panel, or the conversation inside it, is hidden by the page. */
function chatHiddenByPage(panel: HTMLElement): boolean {
  if (hiddenByStyle(panel)) return true;
  const scroller = panel.querySelector?.<HTMLElement>('.session-history');
  return !!scroller && hiddenByStyle(scroller);
}

function panelInViewport(panel: HTMLElement): boolean {
  if (document.visibilityState === 'hidden' || chatHiddenByPage(panel)) return false;
  const box = panel.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight
    && box.right > 0 && box.left < innerWidth;
}

const CONTENT_BODIES = '.session-msg-user .session-msg-content > .markdown-body, .session-msg-assistant .session-msg-content > .markdown-body, .session-msg-assistant .session-msg-content > .rich-blocks-box .markdown-body, [data-stream-reply] .markdown-body';

/** Why rows handed to the view are not visible content yet: what the panel holds
 *  a moment after adoption (2026-11-12: cached rows adopted at 114 ms showed no
 *  content until the network answered 7.7 s later; nothing said why). */
interface NotVisibleProbe {
  atMs: number; panelInView: boolean; rows: number; bodies: number; withText: number;
  styledHidden: number; outOfView: number; scrollTop: number; scrollHeight: number; clientHeight: number;
  panelText: string;
}
const NOT_VISIBLE_PROBE_AFTER_MS = 400;

function probeNotVisible(panel: HTMLElement, atMs: number): NotVisibleProbe {
  const viewport = panel.getBoundingClientRect();
  let withText = 0; let styledHidden = 0; let outOfView = 0;
  const bodies = panel.querySelectorAll<HTMLElement>(CONTENT_BODIES);
  for (const body of bodies) {
    if (!body.textContent?.trim()) continue;
    withText++;
    const style = getComputedStyle(body);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') { styledHidden++; continue; }
    const box = body.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0 && box.bottom > Math.max(0, viewport.top) && box.top < Math.min(innerHeight, viewport.bottom))) outOfView++;
  }
  const scroller = panel.querySelector<HTMLElement>('.session-history');
  return {
    atMs, panelInView: panelInViewport(panel), rows: panel.querySelectorAll('.session-msg').length,
    bodies: bodies.length, withText, styledHidden, outOfView,
    scrollTop: Math.round(scroller?.scrollTop ?? -1), scrollHeight: scroller?.scrollHeight ?? -1, clientHeight: scroller?.clientHeight ?? -1,
    // The first words on screen (a status line, a placeholder), never message content:
    // only the text of the history's direct notices.
    panelText: Array.from(scroller?.querySelectorAll<HTMLElement>(':scope > [role="status"], :scope > .session-history-empty') ?? [])
      .map((n) => n.textContent?.trim() ?? '').join(' | ').slice(0, 120),
  };
}

/** Only visible conversational content qualifies, not a spinner, tool run or notice fold. */
export function hasVisibleSessionContent(panel: HTMLElement): boolean {
  if (!panelInViewport(panel)) return false;
  const viewport = panel.getBoundingClientRect();
  const bodies = panel.querySelectorAll<HTMLElement>(CONTENT_BODIES);
  for (const body of bodies) {
    if (!body.textContent?.trim() || body.closest?.('.task-earlier-sessions')) continue;
    const style = getComputedStyle(body);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    const box = body.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.bottom > Math.max(0, viewport.top)
      && box.top < Math.min(innerHeight, viewport.bottom)
      && box.right > Math.max(0, viewport.left) && box.left < Math.min(innerWidth, viewport.right)) return true;
  }
  return false;
}

/** One structured record after a rendered frame, shared by every SessionPanel host. */
export function observeSessionOpen(panel: HTMLElement, sessionId: string, engine: () => string, mountAttempt = true): () => void {
  let frame = 0;
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let reported = 0;
  if (mountAttempt && !attempts.has(sessionId)) startAttempt(sessionId, 'mount');
  observers.set(sessionId, (observers.get(sessionId) ?? 0) + 1);
  const noteViewport = (attempt: OpenAttempt) => {
    const visible = panelInViewport(panel);
    if (attempt.outsideViewportAtAttach === undefined) attempt.outsideViewportAtAttach = !visible;
    if (visible && !attempt.viewportSeen) {
      attempt.viewportSeen = true;
      attempt.viewportEnteredMs = Math.round(performance.now() - attempt.at);
    }
  };
  const attachEngine = () => {
    const attempt = attempts.get(sessionId);
    if (attempt) { attempt.engine = engine; attempt.settle = disconnect; attempt.chatHiddenNow = () => chatHiddenByPage(panel); attempt.emptyShown = () => !!panel.querySelector?.('.session-history-empty'); noteViewport(attempt); }
  };
  const report = (attempt: OpenAttempt) => {
    if (stopped || reported === attempt.id || attempts.get(sessionId) !== attempt) return;
    reported = attempt.id;
    finishAttempt(sessionId, attempt, 'content');
  };
  const check = () => {
    if (stopped || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const attempt = attempts.get(sessionId);
      if (!attempt) return;
      noteViewport(attempt);
      if (!hasVisibleSessionContent(panel)) {
        const adopted = attempt.stages.historyAdopted;
        const now = Math.round(performance.now() - attempt.at);
        if (adopted !== undefined && !attempt.notVisible) {
          const wait = adopted + NOT_VISIBLE_PROBE_AFTER_MS - now;
          if (wait <= 0) attempt.notVisible = probeNotVisible(panel, now);
          // Nothing may change on the page after adoption: look once anyway.
          else if (!probeTimer) probeTimer = setTimeout(() => { probeTimer = undefined; check(); }, wait);
        }
        return;
      }
      sessionOpenStageRecorder(sessionId)('contentDetected');
      // A second frame records the content after the preceding frame could paint it.
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (hasVisibleSessionContent(panel)) report(attempt);
      });
    });
  };
  const observer = new MutationObserver(check);
  const intersection = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(check);
  const onGeometry = () => check();
  const disconnect = () => {
    observer.disconnect();
    intersection?.disconnect();
    window.removeEventListener('scroll', onGeometry, true);
    window.removeEventListener('resize', onGeometry);
  };
  const watch = () => {
    observer.observe(panel, { childList: true, subtree: true, characterData: true });
    intersection?.observe(panel);
    window.addEventListener('scroll', onGeometry, true);
    window.addEventListener('resize', onGeometry);
  };
  watch();
  attachEngine();
  const onOpen = (event: Event) => {
    if ((event as CustomEvent<{ sessionId: string }>).detail.sessionId === sessionId) {
      watch();
      attachEngine();
      check();
    }
  };
  window.addEventListener(OPEN_EVENT, onOpen);
  const onVisibility = () => {
    const attempt = attempts.get(sessionId);
    if (attempt && document.visibilityState === 'hidden') attempt.hiddenDuringOpen = true;
    // An open still waiting for its history, past its first content too, was hidden.
    const wait = waits.get(sessionId);
    if (wait && document.visibilityState === 'hidden') wait.attempt.hiddenDuringOpen = true;
    check();
  };
  document.addEventListener('visibilitychange', onVisibility);
  check();
  return () => {
    stopped = true;
    clearTimeout(probeTimer);
    disconnect();
    cancelAnimationFrame(frame);
    const attempt = attempts.get(sessionId);
    if (attempt?.engine === engine) {
      attempt.engine = undefined;
      attempt.settle = undefined;
      // StrictMode and a same-session move reattach before this tick ends.
      queueMicrotask(() => {
        if (attempts.get(sessionId) !== attempt || attempt.engine) return;
        clearTimeout(attempt.timeout);
        attempts.delete(sessionId);
        sources.delete(sessionId);
      });
    }
    const left = (observers.get(sessionId) ?? 1) - 1;
    if (left > 0) observers.set(sessionId, left); else observers.delete(sessionId);
    // Nothing shows the chat once this tick ends (no panel took it back): an open still waiting
    // for its history was left, before or after its first content.
    queueMicrotask(() => {
      if (observers.has(sessionId)) return;
      const wait = waits.get(sessionId);
      if (wait && !wait.done) endLeft(wait, wait.firstMs === undefined ? 'before-content' : 'before-current');
    });
    window.removeEventListener(OPEN_EVENT, onOpen);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
