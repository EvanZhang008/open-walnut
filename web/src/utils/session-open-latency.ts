import { log } from './log';
import { fetchLaneRaised } from '@/api/client';
import { noteLoadShown } from './press-served';
import { detectInputClient } from './input-latency-monitor';
import { beforeLastReport, clientBudgets, eventStart } from './client-budgets';
import { insideAwayHome } from './home-away';
import { isShown, type RouteShownSignal } from '@/contexts/RouteShownContext';
import { isHistoryUserTurn } from '@open-walnut/history-turn-window';
import { readTurnMarker } from './turn-end-marker';
import type { SessionHistoryMessage } from '@/types/session';
import { isSameSend } from '../../../src/core/history-same-send';
import { CLIENT_BUDGETS } from '../../../src/core/usage-watch/client-budgets';

export type OpenHistorySource = 'memory' | 'idb' | 'snapshot' | 'ready' | 'preview' | 'network' | 'stream' | 'unknown';
export type OpenHistoryStage = 'historyEffect' | 'idbStart' | 'idbReady' | 'historyReady' | 'historyUnreadable' | 'firstScreenFailed' | 'historyFailed' | 'historyAdopted' | 'contentDetected' | 'historyCurrent';
interface OpenAttempt { at: number; source?: OpenHistorySource; entry: string; id: number; stages: Partial<Record<OpenHistoryStage, number>>; timeout?: ReturnType<typeof setTimeout>; engine?: () => string; settle?: () => void; hiddenDuringOpen?: boolean; viewportSeen?: boolean; outsideViewportAtAttach?: boolean; viewportEnteredMs?: number; longestFrameGap?: { ms: number; endedMs: number }; notVisible?: NotVisibleProbe; chatHiddenNow?: () => boolean; panelHiddenNow?: () => boolean; hiddenByPage?: boolean; emptyShown?: () => boolean; panel?: HTMLElement; panelShown?: () => boolean; wait?: OpenWait }
const attempts = new Map<string, OpenAttempt>();
/**
 * One open's wait for its history to be current (the chatCurrent and chatCurrentMount budgets):
 * from the open's start to the frame that drew its full read, later than its first content. It
 * ends exactly once (endWait): drawn (a `current` row), left by the person (a `left` row), or
 * neither (a `not current` row that says why). Kept per session from the open's start (the
 * attempt) past its first content, so an open left after its first rows is still counted.
 */
interface OpenWait {
  /** Its own start, kind and number: a reopen or a remount while it waits goes on with them (the
   *  attempt, which times the first content, may be a newer one). */
  sessionId: string; id: number; at: number; entry: string;
  attempt: OpenAttempt; done: boolean;
  /** The page was hidden when it began (no frames: no one's wait); seen: its chat was in the window. */
  hidden: boolean; seen: boolean;
  /** Full reads that answered a failure or the last good copy: it waits on for a read that works. */
  failed?: { outcome: OpenCurrentChange['outcome']; reads: number };
  /** The panel already stood when the open began: its history may be current with no new read. */
  mountedAtOpen: boolean;
  firstMs?: number; firstOutcome?: string;
  /** Current with no first content: its panel in the window, its messages kept out of it (messagesKeptOff). */
  messagesOff?: boolean;
  /** A full read was sent for this open (sessionOpenCurrentRecorder), or it takes the next one to land. */
  bound: boolean; takesNextLanding: boolean;
  /** No read was needed: a panel already standing, with none on its way, at its first content. */
  noRead?: boolean;
  /** When its first full read was handed to the page's request queue (performance.now()). */
  sentAt?: number;
  landedMs?: number; drawnMs?: number; change?: OpenCurrentChange;
  /** The frame its chat's rows stopped changing (noteSessionRowsSettled), when they were still changing at its draw. */
  settledMs?: number;
  growth?: OpenGrowth;
  held?: HeldPage;
  /** How many times rows were handed over for it: once, twice when a held page was short. */
  rowsGiven?: number;
  timer?: ReturnType<typeof setTimeout>;
}
/**
 * Its full read was answered from a page the server held before the click, and the host is asked after
 * it what is new: the row waits for that. `asking`, `failed` (the host did not say): not known yet.
 * `same`: nothing was new, current when it was drawn. `unasked`: ended before the host said, by him or
 * by a newer turn. `short`: it lacked something; `filled`: that is in, current once drawn.
 */
interface HeldPage { state: 'asking' | 'failed' | 'same' | 'unasked' | 'short' | 'filled'; landedMs: number; /** When it was drawn and still, while its host had not said. */ readyMs?: number; short?: boolean }
/** The steps an open's chat drew its older rows in (noteGrowthStep, noteGrowthDrawn), on performance.now(). */
interface OpenGrowth { owed: number; steps: number; first: number; drawn?: number; waited: number }
const waits = new Map<string, OpenWait>();
/**
 * Whether a chat's rows have stopped changing, as each of its history views last said
 * (SessionChatHistory: its full read in, its render window owing no rows, no written-reply read
 * outstanding), by view: a panel's main chat, its reader pane, the same chat on another page. An
 * open waits on the views inside its own panel. None: nothing more is waited for.
 */
const rowsSettled = new Map<string, Map<object, { settled: boolean; el: Element | null }>>();
/** A chat whose wait ended because the person went away (another page, another tab) before it was current: back, it waits again. */
const leftUnfinished = new Map<string, { hadContent: boolean }>();
/** Full reads sent and not answered or dropped yet, per session. */
const readsInFlight = new Map<string, number>();
/** Full reads a chat's load holds until its page shows (useSessionHistory), not sent yet, per session. */
const readsHeld = new Map<string, number>();
/** A full read is on its way for the chat: sent, or held for its page to show (sent a task after the show). */
function readsOnTheirWay(sessionId: string): boolean {
  return (readsInFlight.get(sessionId) ?? 0) + (readsHeld.get(sessionId) ?? 0) > 0;
}
/** Live observeSessionOpen calls per session: none left means nothing shows the chat any more. */
const observers = new Map<string, number>();
/** The page each of a chat's panels is on (null: one that always shows). */
const pagesOf = new Map<string, Set<{ shown: RouteShownSignal | null }>>();
const CURRENT_WAIT_MS = 120_000;
const sources = new Map<string, OpenHistorySource>();
const OPEN_EVENT = 'walnut:session-open-measure';
const MAX_OPEN_WAIT_MS = 30_000;
/** 3 (2026-12-19): an open starts at the click or key's own time (it may have waited for the
 *  page), not when its handler ran; the `current` row is bound to the open its read was sent for,
 *  and is written when the chat's rows stop changing, with drawnMs, settledMs and where the read's
 *  time went (sentMs, fetchStartMs, responseEndMs); `left` and `not current` rows are new; every
 *  open ends in exactly one of them. The growth fields (2026-12-24, growthTimes) came with no field
 *  before them changed, so it is still 3; so did the held fields (2026-12-25, HeldPage). */
const MEASUREMENT_VERSION = 3;
/** What a person does to open a chat: the handler runs inside one of these. */
const OPENING_EVENTS: ReadonlySet<string> = new Set(['click', 'auxclick', 'keydown', 'keyup', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchend']);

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

/**
 * The page's load is over for its chats once none in the window still waits for a first screen: their
 * full reads take nothing from one and go now. A chat whose first screen came with nothing to read, or
 * failed, waits for its own full read, so it holds no other back.
 */
function raiseOnceLoadShown(): void {
  for (const { viewportSeen, stages } of attempts.values()) {
    if (viewportSeen && stages.historyUnreadable === undefined && stages.firstScreenFailed === undefined && stages.historyFailed === undefined) return;
  }
  if (noteLoadShown()) fetchLaneRaised();
}

/**
 * `messages-off`: the open's history is current with no message of it in the window
 * (messagesKeptOff), so no first content comes. Its row says so with what the panel held, unless the
 * page hides the chat itself (its thread cards stand in its place): that row says `not-visible`, as
 * for any hidden chat. Neither is a chatOpen sample: left to its timer, an open long done counted as
 * one as slow as the cap.
 */
function finishAttempt(sessionId: string, attempt: OpenAttempt, outcome: 'content' | 'timeout' | 'messages-off'): void {
  if (attempts.get(sessionId) !== attempt) return;
  const source = attempt.source ?? 'unknown';
  const hiddenAtEnd = outcome !== 'content' && attempt.chatHiddenNow?.() === true;
  if (hiddenAtEnd) attempt.hiddenByPage = true;
  const measuredOutcome = outcome !== 'content' && (hiddenAtEnd || attempt.outsideViewportAtAttach && !attempt.viewportSeen)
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
  if (!hidden && measuredOutcome !== 'not-visible' && measuredOutcome !== 'messages-off' && isPersonsOpen(attempt.entry) && !(outcome === 'timeout' && nothingToShow(attempt))) {
    clientBudgets().record('chatOpen', performance.now() - attempt.at);
  }
  clearTimeout(attempt.timeout);
  attempts.delete(sessionId);
  raiseOnceLoadShown();
  const wait = attempt.wait;
  if (wait && !wait.done && wait.firstMs === undefined) {
    wait.firstMs = Math.round(performance.now() - wait.at);
    wait.firstOutcome = measuredOutcome;
    if (attempt.viewportSeen) wait.seen = true;
    // Its full read drawn already: current now. An open of a panel already standing sends no read
    // of its own: with none on its way it is current now, else the one on its way (sent for an
    // earlier open of this chat) is what it waits for.
    if (wait.drawnMs !== undefined) tryCurrent(wait);
    else if (!wait.bound && wait.mountedAtOpen) {
      if (!readsOnTheirWay(sessionId)) { wait.noRead = true; tryCurrent(wait); }
      else wait.takesNextLanding = true;
    }
  }
  attempt.settle?.();
}

type WaitBudget = 'chatCurrent' | 'chatCurrentMount' | 'chatLeft';

/**
 * Why a wait is no one's sample, or undefined when it is: the one rule for every end. Begun on a
 * hidden page (no frames), an open of a chat already shown, a chat never in the window (a column
 * mounted behind another page, or off the strip), a chat the page hides now in a way no signal told
 * (a peek: when he stopped seeing it is not known).
 */
function notCounted(wait: OpenWait, left = false): string | undefined {
  if (wait.hidden) return 'hidden';
  if (wait.entry.endsWith(':visible')) return 'already-shown';
  if (!wait.seen && wait.attempt.viewportSeen !== true) return 'not-visible';
  // The rows a server held from before the click were drawn, and its host never said whether they are all:
  // no one waited for them, and when they were known to be all is not known.
  if (wait.held?.state === 'failed' && wait.held.readyMs !== undefined) return 'held-unanswered';
  // A chat he left is timed to the leaving: how the page hides it then is no matter.
  if (!left && (wait.attempt.panelHiddenNow ?? wait.attempt.chatHiddenNow)?.() === true) return 'hidden-by-page';
  return undefined;
}

/** Ends a wait once, with its one row and its samples (an open left after waiting over the
 *  budget is also that budget's sample, its wait so far: as pageSwitch's left-before-shown). */
function endWait(wait: OpenWait, kind: 'current' | 'left' | 'not current', ms: number, fields: Record<string, unknown>, counted: Array<[WaitBudget, number]>, excluded?: string): void {
  if (wait.done) return;
  wait.done = true;
  clearTimeout(wait.timer);
  if (waits.get(wait.sessionId) === wait) waits.delete(wait.sessionId);
  const { attempt } = wait;
  // A sample is never more than the cap: one past it would be dropped by the window, its row still counted.
  const budgets = excluded ? [] : counted.map(([name, value]): [WaitBudget, number] => [name, Math.min(value, CURRENT_WAIT_MS)]);
  for (const [name, value] of budgets) clientBudgets().record(name, value);
  log.info('session-open', `${kind} ${wait.sessionId} open ${wait.id}`, {
    sessionId: wait.sessionId, ms: Math.round(Math.min(ms, CURRENT_WAIT_MS)), entry: wait.entry, source: attempt.source ?? 'unknown',
    ...(wait.firstMs !== undefined ? { firstMs: wait.firstMs, firstOutcome: wait.firstOutcome } : {}),
    ...(wait.landedMs !== undefined ? { landedMs: wait.landedMs } : {}),
    ...(wait.drawnMs !== undefined ? { drawnMs: wait.drawnMs } : {}),
    ...heldFields(wait),
    ...(wait.failed ? { failedReads: wait.failed.reads, failedOutcome: wait.failed.outcome } : {}),
    ...fields, counted: budgets.map(([name]) => name), ...(excluded ? { excluded } : {}),
    client: detectInputClient(), measurementVersion: MEASUREMENT_VERSION,
  });
}

/**
 * Current once its full read is drawn (or none was needed), its first content is in (or it has
 * nothing to show, or the page keeps its messages out of the window), and its chat's rows have
 * stopped changing: then it ends. A chat whose rows still change ends at the frame after the commit
 * that says they stopped (noteSessionRowsSettled).
 */
function tryCurrent(wait: OpenWait): void {
  if (wait.done) return;
  const read = wait.drawnMs !== undefined || wait.noRead === true;
  if (!read || !viewsSettled(wait)) return;
  if (wait.firstMs === undefined && !nothingToShow(wait.attempt)) {
    if (!messagesKeptOff(wait)) return;
    wait.messagesOff = true;
  }
  // A held page: when it was drawn is kept, and the row is written once its host said nothing is new.
  if (wait.held?.state === 'asking' || wait.held?.state === 'failed') { wait.held.readyMs ??= currentAt(wait); return; }
  // Short, and what it lacked still on its way: the page's own draw is not the end.
  if (wait.held?.state === 'short') return;
  endDrawn(wait);
}

function endDrawn(wait: OpenWait): void {
  endCurrent(wait);
  if (!wait.messagesOff) return;
  const { attempt } = wait;
  if (!attempt.notVisible && attempt.panel) attempt.notVisible = probeNotVisible(attempt.panel, Math.round(performance.now() - attempt.at));
  finishAttempt(wait.sessionId, attempt, 'messages-off');
}

/**
 * Its panel is in the window and its rows are in and standing still, yet no message of it is in the
 * window: the page keeps them out (its thread cards in the chat's place, threads-only.css, or above
 * its rows). No first content comes for it, so its rows standing still end it. A view of the panel
 * must have said so: with none yet, its rows are still to come.
 */
function messagesKeptOff(wait: OpenWait): boolean {
  const { panel } = wait.attempt;
  if (!wait.seen || wait.attempt.stages.historyAdopted === undefined || !panel) return false;
  const mine = [...(rowsSettled.get(wait.sessionId)?.values() ?? [])].some(({ el }) => !el || typeof panel.contains !== 'function' || panel.contains(el));
  return mine && !hasVisibleSessionContent(panel);
}

/** The open's chat views (the ones inside its panel; every one of the chat when it has none) all say their rows stopped changing. */
function viewsSettled(wait: OpenWait): boolean {
  const panel = wait.attempt.panel;
  for (const { settled, el } of rowsSettled.get(wait.sessionId)?.values() ?? []) {
    const mine = !panel || typeof panel.contains !== 'function' || !el || panel.contains(el);
    if (mine && !settled) return false;
  }
  return true;
}

const currentAt = (wait: OpenWait): number => Math.max(wait.firstMs ?? 0, wait.drawnMs ?? 0, wait.settledMs ?? 0);

/** Its history is current: the full read drawn after the first content and the rows still, or none needed. */
function endCurrent(wait: OpenWait): void {
  const ms = wait.held?.readyMs ?? currentAt(wait);
  endWait(wait, 'current', wait.landedMs ?? ms, { currentMs: Math.round(ms), ...(wait.settledMs !== undefined ? { settledMs: wait.settledMs } : {}), ...readTimes(wait), ...growthTimes(wait), ...(wait.change ?? {}), ...(wait.noRead ? { noRead: true } : {}), ...(wait.messagesOff ? { messagesOff: true } : {}) },
    [[isPersonsOpen(wait.entry) ? 'chatCurrent' : 'chatCurrentMount', ms]], notCounted(wait));
}

/**
 * A chat's history view (`view`: one key per view, `el`: where it draws) says whether its rows
 * have stopped changing (true), still change (false), or it is gone (null: its own say only). An
 * open waiting only on that is current at the frame after its views all say so, drawn.
 */
export function noteSessionRowsSettled(sessionId: string, view: object, settled: boolean | null, el: Element | null = null): void {
  const views = rowsSettled.get(sessionId) ?? new Map<object, { settled: boolean; el: Element | null }>();
  if (settled === null) views.delete(view); else views.set(view, { settled, el });
  if (views.size) rowsSettled.set(sessionId, views); else rowsSettled.delete(sessionId);
  const wait = waits.get(sessionId);
  if (settled === false || !wait || wait.done) return;
  clientBudgets().afterPaint((at) => {
    if (wait.done || !viewsSettled(wait)) return;
    wait.settledMs = Math.round(at - wait.at);
    tryCurrent(wait);
  });
}

/**
 * A chat's window begins to draw one more step of the rows it owes above (SessionChatHistory, a turn
 * of growth-turns.ts): `owed` rows still to open, asked for at `askedAt`. `el`: where it draws; a
 * chat in another panel than the open's is no part of it. Kept only while an open waits.
 */
export function noteGrowthStep(sessionId: string, el: Element | null, owed: number, askedAt: number): void {
  const wait = growingFor(sessionId, el);
  if (!wait) return;
  const now = performance.now();
  // Before the first step nothing grows yet: its own wait is not in the time from it on.
  if (!wait.growth) { wait.growth = { owed, steps: 1, first: now, waited: 0 }; return; }
  wait.growth.steps++;
  wait.growth.waited += Math.max(0, now - Math.max(askedAt, wait.growth.first));
}

/** The step's rows are in the page (its commit). */
export function noteGrowthDrawn(sessionId: string, el: Element | null): void {
  const growth = growingFor(sessionId, el)?.growth;
  if (growth) growth.drawn = performance.now();
}

function growingFor(sessionId: string, el: Element | null): OpenWait | undefined {
  const wait = waits.get(sessionId);
  if (!wait || wait.done) return undefined;
  const { panel } = wait.attempt;
  return !panel || typeof panel.contains !== 'function' || !el || panel.contains(el) ? wait : undefined;
}

/**
 * How the open's chat drew the rows above its first ones, absent when it owed none: the rows owed at
 * the first step (growthOwedRows; more may come in later), the steps (growthSteps), from the first
 * one's start to the last one's rows in the page (growthMs), and how much of that no step of this
 * chat was being drawn (growthWaitMs: the wait for the next frame, for the page's other chats, whose
 * steps take turns with it, and for a press or a scroll).
 */
function growthTimes(wait: OpenWait): Record<string, number> {
  const g = wait.growth;
  if (!g) return {};
  return { growthOwedRows: g.owed, growthSteps: g.steps, growthMs: Math.round((g.drawn ?? g.first) - g.first), growthWaitMs: Math.round(g.waited) };
}

/** The page's full reads of a chat, as the browser timed them (Resource Timing): kept a few per chat. */
const fetches = new Map<string, Array<{ start: number; request: number; end: number }>>();
/** When a full read of a chat was cut to ask again (api/client.ts FetchLane.beside), the last few. */
const cuts = new Map<string, number[]>();
export function noteFullReadCut(sessionId: string): void {
  cuts.set(sessionId, [...(cuts.get(sessionId) ?? []), performance.now()].slice(-4));
  while (cuts.size > 50) cuts.delete(cuts.keys().next().value!);
}
/** Whether that fetch was still out at a cut: the browser times an aborted fetch like any other. */
const wasCut = (sessionId: string, start: number, end: number): boolean =>
  (cuts.get(sessionId) ?? []).some((at) => start <= at && end >= at - CUT_SLACK_MS);
/** The browser's own clock for the fetch's end may read a moment before the cut that ended it. */
const CUT_SLACK_MS = 5;
let watchingFetches = false;
/** A history read that is an open's full read: no first screen, delta, raw read or older page (`written`: the open's own, with the replies as written). */
const FULL_READ = /\/api\/sessions\/([^/?#]+)\/history\?([^#]*)$/;
function watchFullReads(): void {
  if (watchingFetches || typeof PerformanceObserver === 'undefined') return;
  watchingFetches = true;
  try {
    // An observer, not the timeline: the timeline's buffer fills on a long-open page and keeps no more.
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const m = FULL_READ.exec(e.name);
        if (!m || !/(^|&)loadingOk=1(&|$)/.test(m[2]!) || /(^|&)(source|since|before)=/.test(m[2]!) || (/(^|&)raw=/.test(m[2]!) && !/(^|&)written=1(&|$)/.test(m[2]!))) continue;
        const r = e as PerformanceResourceTiming;
        let sid = m[1]!;
        try { sid = decodeURIComponent(sid); } catch { /* as it is */ }
        // A cut fetch brought nothing: the read he waited for is the one that asked again.
        if (wasCut(sid, r.startTime, r.responseEnd)) continue;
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
  const at = wait.at;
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

/**
 * He left before its history was current, timed to that moment: nothing shows the chat any more
 * (before or after its first content), its page went behind another (`away`), the tab went to the
 * background (`hidden`), or the page is going (`pagehide`: a reload, a closed tab).
 */
function endLeft(wait: OpenWait, phase: 'before-content' | 'before-current' | 'away' | 'hidden' | 'pagehide'): void {
  if (endUnasked(wait)) return;
  const waited = performance.now() - wait.at;
  const person = isPersonsOpen(wait.entry);
  const counted: Array<[WaitBudget, number]> = person ? [['chatLeft', waited]] : [];
  if (waited > CLIENT_BUDGETS.chatCurrent) counted.push([person ? 'chatCurrent' : 'chatCurrentMount', waited]);
  // A page's own mount left within the budget is no one's wait: the row alone, saying so.
  const excluded = notCounted(wait, true) ?? (counted.length === 0 ? 'mount-left-in-budget' : undefined);
  if (phase === 'away' || phase === 'hidden') leftUnfinished.set(wait.sessionId, { hadContent: wait.firstMs !== undefined });
  endWait(wait, 'left', waited, { waitedMs: Math.round(waited), phase, stages: { ...wait.attempt.stages } }, counted, excluded);
}

/** The person went away (another page or tab) while the chat's open waited: it ends now, as left.
 *  A page going (`away`) leaves it only once no panel of the chat is on a page that shows. */
function wentAway(sessionId: string, phase: 'away' | 'hidden'): void {
  const wait = waits.get(sessionId);
  if (!wait || wait.done || wait.hidden) return;
  if (phase === 'away' && [...(pagesOf.get(sessionId) ?? [])].some((page) => isShown(page.shown))) return;
  endLeft(wait, phase);
}

/** Back on the chat it left unfinished: a wait of the page's own (a restore) from now, the history still to come. */
function cameBack(sessionId: string, panel: HTMLElement): void {
  const left = leftUnfinished.get(sessionId);
  if (!left || waits.get(sessionId)) return;
  leftUnfinished.delete(sessionId);
  const live = attempts.get(sessionId);
  const attempt: OpenAttempt = live ?? {
    at: performance.now(), entry: 'restore', id: ++sequence, stages: {}, panel,
    chatHiddenNow: () => chatHiddenByPage(panel), panelHiddenNow: () => panelHiddenByPage(panel), emptyShown: () => !!panel.querySelector?.('.session-history-empty'),
  };
  const wait = startWait(sessionId, attempt, 'restore', true, performance.now());
  wait.seen = panelInWindow(panel);
  // A read already on its way (or held for the page to show, which sends it a task after this
  // commit) is the one it waits for; with none, it is current once its rows are.
  if (readsOnTheirWay(sessionId)) wait.takesNextLanding = true; else wait.noRead = true;
  // Its first content was shown before he left (or no open times one now): it is on screen again.
  if (left.hadContent || !live) { wait.firstMs = 0; tryCurrent(wait); }
}

/** A full read for the wait landed (`change`); it is current once that is drawn and the first content is in. */
function landWait(wait: OpenWait, change: OpenCurrentChange, afterCommit?: (then: () => void) => void, held = false): HeldPageAsk | null {
  if (wait.done || wait.landedMs !== undefined) return null;
  // A failure, or the last good copy (the host not reachable): not current. It waits for a read
  // that works, for him to leave, or for the cap.
  if (change.outcome !== 'current') { wait.failed = { outcome: change.outcome, reads: (wait.failed?.reads ?? 0) + 1 }; return null; }
  wait.landedMs = Math.round(performance.now() - wait.at);
  wait.change = change;
  const ask = held ? heldPageOf(wait) : null;
  drawnNext(wait, afterCommit);
  return ask;
}

/** The rows just handed over are drawn at the frame after their commit. */
function drawnNext(wait: OpenWait, afterCommit?: (then: () => void) => void): void {
  // What a held page lacked may come before the page itself is drawn: the draw of the last rows counts.
  const rows = wait.rowsGiven = (wait.rowsGiven ?? 0) + 1;
  const drawn = () => clientBudgets().afterPaint((at) => {
    if (wait.done || wait.rowsGiven !== rows) return;
    wait.drawnMs = Math.round(at - wait.at);
    // No first content yet: the open's first-content end decides (with nothing to show, now).
    tryCurrent(wait);
  });
  if (afterCommit) afterCommit(drawn); else drawn();
}

/** What the host said after a held page was shown. Every call after the open's end does nothing. */
export interface HeldPageAsk {
  /** The host's answer to the ask: nothing new, something it lacked (`filled` follows), or none (`failed`: of a read after it too). */
  asked(answer: 'same' | 'short' | 'failed'): void;
  /** A read that reached the host after `short` or `failed`; `changed`: it changed the rows shown. */
  read(changed: boolean, afterCommit?: (then: () => void) => void): void;
  /** The ask will not be answered: a newer read of the chat took its place, or nothing shows the chat. */
  drop(): void;
}
function heldPageOf(wait: OpenWait): HeldPageAsk {
  const held: HeldPage = wait.held = { state: 'asking', landedMs: wait.landedMs! };
  const same = (state: 'same' | 'unasked') => {
    held.state = state;
    if (held.readyMs !== undefined) endDrawn(wait); else tryCurrent(wait);
  };
  const short = () => { held.state = 'short'; held.short = true; held.readyMs = wait.drawnMs = wait.settledMs = undefined; };
  return {
    asked(answer) {
      if (wait.done) return;
      if (answer === 'failed') wait.failed = { outcome: 'stale', reads: (wait.failed?.reads ?? 0) + 1 };
      if (held.state !== 'asking') return;
      if (answer === 'same') same('same'); else if (answer === 'short') short(); else held.state = 'failed';
    },
    read(changed, afterCommit) {
      if (wait.done || (held.state !== 'short' && held.state !== 'failed')) return;
      if (!changed && held.state === 'failed') { same('same'); return; }
      short();
      held.state = 'filled';
      wait.landedMs = Math.round(performance.now() - wait.at);
      drawnNext(wait, afterCommit);
    },
    drop() { if (!wait.done && held.state === 'asking') same('unasked'); },
  };
}
/** An open that ends while its held page's ask is out, drawn and still by then: current at that draw, said to be unasked. */
function endUnasked(wait: OpenWait): boolean {
  if (wait.done || wait.held?.state !== 'asking' || wait.held.readyMs === undefined) return false;
  wait.held.state = 'unasked';
  endDrawn(wait);
  return true;
}
function heldFields(wait: OpenWait): Record<string, unknown> {
  const { held } = wait;
  if (!held) return {};
  return { held: true, ...(held.short ? { heldShort: true, heldLandedMs: held.landedMs } : {}), ...(held.state === 'unasked' || held.state === 'asking' ? { heldUnasked: true } : {}),
    ...(held.state === 'failed' && held.readyMs !== undefined ? { heldDrawnMs: held.readyMs } : {}) };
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
  /** The same for an answer the server held from before the click: its host is asked next what is new. */
  held(change: OpenCurrentChange, afterCommit?: (then: () => void) => void): HeldPageAsk | null;
  drop(): void;
}

/**
 * The open's history is current (its full read answered and drawn): one more row, `current <sid>
 * open <n>`, with click-to-current time beside the first-content time (2026-11-17: history was seen
 * to become current only many seconds after a click), and the chatCurrent (or chatCurrentMount) sample.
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
  const record = (change: OpenCurrentChange, afterCommit?: (then: () => void) => void, held = false): HeldPageAsk | null => {
    if (!settle()) return null;
    if (attempt && attempts.get(sessionId) === attempt) {
      if (change.outcome === 'current' && attempt.stages.historyCurrent === undefined) attempt.stages.historyCurrent = Math.round(performance.now() - attempt.at);
      // The open's full read failed before anything showed: a timeout then had nothing to show.
      if (change.outcome === 'error' && attempt.stages.historyFailed === undefined) attempt.stages.historyFailed = Math.round(performance.now() - attempt.at);
    }
    const now = waits.get(sessionId);
    const target = wait && now === wait ? wait : now && !now.done && now.takesNextLanding ? now : undefined;
    return target ? landWait(target, change, afterCommit, held) : null;
  };
  return Object.assign((change: OpenCurrentChange, afterCommit?: (then: () => void) => void) => { record(change, afterCommit); },
    { held: (change: OpenCurrentChange, afterCommit?: (then: () => void) => void) => record(change, afterCommit, true), drop: () => { settle(); } });
}

/**
 * A chat's load holds its full read until the page shows (useSessionHistory holdUntilShown): it is
 * on its way for an open of the chat until it is sent (its recorder made first) or the load ends.
 * An open decided in the show's commit, a task before the read goes, waits for it (cameBack).
 * Returns the release, safe to call more than once.
 */
export function noteSessionReadHeld(sessionId: string): () => void {
  readsHeld.set(sessionId, (readsHeld.get(sessionId) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (readsHeld.get(sessionId) ?? 1) - 1;
    if (left > 0) readsHeld.set(sessionId, left); else readsHeld.delete(sessionId);
  };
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
  document.addEventListener('visibilitychange', () => {
    visibilityFlippedAt = performance.now();
    // An open whose panel is not up yet is left too, as its panel's own listener does.
    if (document.visibilityState === 'hidden') for (const sid of [...waits.keys()]) wentAway(sid, 'hidden');
  });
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

/**
 * A wait that never became current in CURRENT_WAIT_MS: its sample is that much, unless no one could
 * see it. Every read of it failed or brought the last good copy, and none is on its way (a host that
 * cannot be reached; only the banner's retry reads again): no history speed to measure, so no
 * sample, its row saying so (`read-failed`, with failedOutcome and failedReads).
 */
function endUnreached(wait: OpenWait): void {
  if (endUnasked(wait)) return;
  // A held page's rows landed, but what they lacked did not (`short`), or its host said nothing (`failed`).
  const open = wait.landedMs === undefined || wait.held?.state === 'short' || wait.held?.state === 'failed';
  const readFailed = wait.failed !== undefined && open && !readsOnTheirWay(wait.sessionId);
  const excluded = notCounted(wait) ?? (readFailed ? 'read-failed' : !wait.bound && !wait.takesNextLanding ? 'no-read' : undefined);
  endWait(wait, 'not current', CURRENT_WAIT_MS, { outcome: readFailed ? 'read-failed' : 'timeout' },
    [[isPersonsOpen(wait.entry) ? 'chatCurrent' : 'chatCurrentMount', CURRENT_WAIT_MS]], excluded);
}

/** A new wait for the chat's history to be current, from `at`, capped CURRENT_WAIT_MS after it. */
function startWait(sessionId: string, attempt: OpenAttempt, entry: string, mountedAtOpen: boolean, at: number): OpenWait {
  leftUnfinished.delete(sessionId);
  const wait: OpenWait = { sessionId, id: attempt.wait ? ++sequence : attempt.id, at, entry, attempt, done: false,
    hidden: document.visibilityState === 'hidden', seen: false, mountedAtOpen, bound: false, takesNextLanding: false };
  attempt.wait = wait;
  waits.set(sessionId, wait);
  wait.timer = setTimeout(() => endUnreached(wait), Math.max(0, CURRENT_WAIT_MS - (performance.now() - at)));
  // Its start, so a reader of the log can tell every open ends in one row.
  log.debug('session-open', `wait ${sessionId} open ${wait.id}`, { sessionId, entry, at: Math.round(at) });
  return wait;
}

function startAttempt(sessionId: string, entry: string, source?: OpenHistorySource, mountedAtOpen = false, at = performance.now()): OpenAttempt {
  clearTimeout(attempts.get(sessionId)?.timeout);
  sources.delete(sessionId);
  watchFullReads();
  const attempt: OpenAttempt = { at, entry, id: ++sequence, source, stages: {},
    hiddenDuringOpen: document.visibilityState === 'hidden' };
  attempts.set(sessionId, attempt);
  // The chat opened again, or mounted again, before the last open's history was current: the same
  // open goes on, its start and its kind kept (a reopen is no new shorter wait). Only a person's
  // open of a chat the page itself was mounting is his own wait, from his click.
  const before = waits.get(sessionId);
  if (before && !before.done && (isPersonsOpen(before.entry) || !isPersonsOpen(entry))) { before.attempt = attempt; attempt.wait = before; } else {
    // The page's own wait his click ends: past its budget by then, that time is still its sample (a
    // slow mount is the one a click most often cuts short); within it, no one's.
    if (before && !endUnasked(before) && !before.done) {
      const waited = performance.now() - before.at;
      const over = waited > CLIENT_BUDGETS.chatCurrentMount;
      endWait(before, 'not current', waited, { outcome: 'opened' }, over ? [['chatCurrentMount', waited]] : [], over ? notCounted(before) : 'opened');
    }
    startWait(sessionId, attempt, entry, mountedAtOpen, at);
  }
  watchFrames(sessionId, attempt);
  // The clock starts at the click even if no panel or metadata ever arrives.
  attempt.timeout = setTimeout(() => finishAttempt(sessionId, attempt, 'timeout'), MAX_OPEN_WAIT_MS);
  return attempt;
}

/** Called before the UI changes, so the measurement includes mounting and request admission. */
export function beginSessionOpen(sessionId: string, entry: string): void {
  // The person's click or key being handled (the click budgets' start), which may be well before its
  // handler runs on a busy page (2026-12-19, a fixture in Chromium: 36 to 198 ms); else now.
  const at = eventStart(OPENING_EVENTS);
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
    if (stage === 'historyUnreadable' || stage === 'firstScreenFailed') raiseOnceLoadShown();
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

/** The panel, or the conversation inside it, is hidden by the page: no message of it can show (the first content's rule). */
function chatHiddenByPage(panel: HTMLElement): boolean {
  if (hiddenByStyle(panel)) return true;
  const scroller = panel.querySelector?.<HTMLElement>('.session-history');
  return !!scroller && hiddenByStyle(scroller);
}

/**
 * The panel is hidden by the page: the panel itself, or its conversation with nothing in its place
 * (a peek tab over it). The chat's thread cards shown instead of its conversation (threads-only.css:
 * its body is hidden until the ⋮ menu's Show chat) are the panel shown: an open's wait rule.
 */
function panelHiddenByPage(panel: HTMLElement): boolean {
  if (!chatHiddenByPage(panel)) return false;
  if (hiddenByStyle(panel)) return true;
  const cards = panel.querySelector?.<HTMLElement>('.threads-only-view');
  return !cards || hiddenByStyle(cards);
}

function inWindow(panel: HTMLElement): boolean {
  const box = panel.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight
    && box.right > 0 && box.left < innerWidth;
}

/** Its conversation can show in the window: the first content's rule. */
function panelInViewport(panel: HTMLElement): boolean {
  return document.visibilityState !== 'hidden' && !chatHiddenByPage(panel) && inWindow(panel);
}

/** The panel is in the window, its messages there or not (its thread cards in their place): the open's wait is seen. */
function panelInWindow(panel: HTMLElement): boolean {
  return document.visibilityState !== 'hidden' && !panelHiddenByPage(panel) && inWindow(panel);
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

/**
 * One structured record after a rendered frame, shared by every SessionPanel host. `shown`: whether
 * the page the panel is on shows (RouteShownContext): another page in front of it is the person
 * going away.
 */
export function observeSessionOpen(panel: HTMLElement, sessionId: string, engine: () => string, mountAttempt = true, shown?: RouteShownSignal | null): () => void {
  let frame = 0;
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let reported = 0;
  if (mountAttempt && !attempts.has(sessionId)) startAttempt(sessionId, 'mount');
  observers.set(sessionId, (observers.get(sessionId) ?? 0) + 1);
  const page = { shown: shown ?? null };
  const pages = pagesOf.get(sessionId) ?? new Set<{ shown: RouteShownSignal | null }>();
  pages.add(page);
  pagesOf.set(sessionId, pages);
  // Mounted behind another page (Home while /org shows): no wait of his until he comes back to it.
  if (!isShown(shown ?? null)) wentAway(sessionId, 'away');
  const noteViewport = (attempt: OpenAttempt) => {
    const visible = panelInViewport(panel);
    if (attempt.outsideViewportAtAttach === undefined) attempt.outsideViewportAtAttach = !visible;
    if (visible && !attempt.viewportSeen) {
      attempt.viewportSeen = true;
      attempt.viewportEnteredMs = Math.round(performance.now() - attempt.at);
    }
    if (attempt.wait && !attempt.wait.done && (visible || panelInWindow(panel))) attempt.wait.seen = true;
  };
  const pageShown = () => isShown(shown ?? null);
  /** This panel times the chat's open. An open of a chat on two pages (a Home column behind, the Org
   *  rail in front) is the shown page's: a panel on a page behind never takes it from one in front. */
  const attachEngine = (opened = false) => {
    const attempt = attempts.get(sessionId);
    if (opened && attempt?.panel && attempt.panel !== panel && attempt.panelShown?.() && !pageShown()) return;
    if (attempt) { attempt.panelShown = pageShown; attempt.engine = engine; attempt.settle = disconnect; attempt.panel = panel; attempt.chatHiddenNow = () => chatHiddenByPage(panel); attempt.panelHiddenNow = () => panelHiddenByPage(panel); attempt.emptyShown = () => !!panel.querySelector?.('.session-history-empty'); noteViewport(attempt); }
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
      attachEngine(true);
      check();
    }
  };
  window.addEventListener(OPEN_EVENT, onOpen);
  // He went to another tab, or this page went behind another: an open still waiting for its
  // history (past its first content too) was left then. Back on it: it waits again, as a restore.
  // Only a chat left unfinished reads the panel's style: every page switch and tab return comes here.
  const back = () => {
    if (!leftUnfinished.has(sessionId) || waits.has(sessionId)) return;
    if (document.visibilityState !== 'hidden' && pageShown() && !panelHiddenByPage(panel)) cameBack(sessionId, panel);
  };
  const onVisibility = () => {
    const attempt = attempts.get(sessionId);
    if (attempt && document.visibilityState === 'hidden') attempt.hiddenDuringOpen = true;
    if (document.visibilityState === 'hidden') wentAway(sessionId, 'hidden'); else back();
    check();
  };
  document.addEventListener('visibilitychange', onVisibility);
  const unwatchShown = shown?.watch((on) => { if (!on) wentAway(sessionId, 'away'); else back(); });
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
        raiseOnceLoadShown();
        // No first content can come for it any more: the panel he opened it in is gone, even if
        // another view of the chat stays.
        const wait = attempt.wait;
        if (wait && !wait.done && wait.attempt === attempt && wait.firstMs === undefined) endLeft(wait, 'before-content');
      });
    }
    const left = (observers.get(sessionId) ?? 1) - 1;
    if (left > 0) observers.set(sessionId, left); else observers.delete(sessionId);
    // Nothing shows the chat once this tick ends (no panel took it back): an open still waiting
    // for its history was left, before or after its first content.
    queueMicrotask(() => {
      if (observers.has(sessionId)) return;
      // Closed after he left it: nothing is there to come back to.
      leftUnfinished.delete(sessionId);
      const wait = waits.get(sessionId);
      if (wait && !wait.done) endLeft(wait, wait.firstMs === undefined ? 'before-content' : 'before-current');
    });
    window.removeEventListener(OPEN_EVENT, onOpen);
    document.removeEventListener('visibilitychange', onVisibility);
    unwatchShown?.();
    pages.delete(page);
    if (!pages.size && pagesOf.get(sessionId) === pages) pagesOf.delete(sessionId);
  };
}

// A reload or a closed tab during a slow open: it is left, before the last report goes.
beforeLastReport(() => { for (const wait of [...waits.values()]) if (!wait.done && !wait.hidden) endLeft(wait, 'pagehide'); });
