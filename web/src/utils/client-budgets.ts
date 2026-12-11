/**
 * The app's four speed budgets in real use (src/core/usage-watch/client-budgets.ts has the table):
 * each measured at its real start and end, aggregated here in the page, and reported to the server
 * at most once a minute and on pagehide, where it is one `client budgets` line in the server log
 * and the real-use hours (kind `budget`, read by the usage_watch report).
 *
 * Where each is measured (tests/web/client-budgets-wiring.test.ts fails if one is unwired):
 *   key       input-latency-monitor.ts: the keydown's own time to the frame after the box's value
 *             changed (the `input` event), drawn
 *   newTask   keyboard/KeyboardCommandsHost.tsx: the Cmd+N keydown's time until the new-task
 *             composer is visible and focused, then that frame drawn
 *   chatOpen  session-open-latency.ts: the click (beginSessionOpen) to the history's first
 *             painted rows, its own measure
 *   send      hooks/useSessionSend.ts: Enter or the send click to the server's answer shown
 *   click, clickSettled  click-latency.ts: every click to its first frame drawn, and to the end of
 *             the work it started (no long frame for a short quiet window)
 *
 * "Drawn" is a requestAnimationFrame and then a task: the frame's callbacks run before its style,
 * layout and paint, and a task posted from one runs after them. The same in WebKit (the Mac app)
 * and Chromium; the Event Timing API would only cover the key, and WebKit lacks it. A measure
 * the page was hidden during is dropped: a hidden page draws no frames, so its time is the hiding.
 * No network per sample: a sample is a few array writes.
 */
import { BudgetWindow, CLIENT_BUDGETS, MAX_REPORT_N, type BudgetName, type BudgetReport } from '../../../src/core/usage-watch/client-budgets';
import { log } from './log';

const FLUSH_MS = 60_000;
/** Cmd+N waits this long for its composer, then counts as never opened (dropped). */
const READY_GIVE_UP_MS = 10_000;

export type BudgetSender = (report: BudgetReport, how: 'live' | 'beacon') => void;

export interface ClientBudgetDeps {
  now: () => number;
  raf: (cb: () => void) => void;
  /** A task after the current one (MessageChannel). */
  task: (cb: () => void) => void;
  hidden: () => boolean;
  send: BudgetSender;
  /**
   * A measure over its budget, with where its time went, or one that never ended: one log line each
   * (2026-12-04: sends were over budget with the server's part under 100 ms and nothing said where
   * the rest went; Cmd+N had no sample in four days and nothing said why).
   */
  note: (message: string, data: Record<string, unknown>) => void;
}

function channelTask(): (cb: () => void) => void {
  if (typeof MessageChannel === 'undefined') return (cb) => { setTimeout(cb, 0); };
  const queue: Array<() => void> = [];
  let ch: MessageChannel | null = null;
  return (cb) => {
    if (!ch) {
      ch = new MessageChannel();
      ch.port1.onmessage = () => { queue.shift()?.(); };
    }
    queue.push(cb);
    ch.port2.postMessage(0);
  };
}

/** Where the shared budgets send: nowhere until main.tsx says (initClientBudgets). */
let sender: BudgetSender = () => {};

function browserDeps(): ClientBudgetDeps {
  return {
    now: () => performance.now(),
    raf: (cb) => { requestAnimationFrame(() => cb()); },
    task: channelTask(),
    hidden: () => document.visibilityState === 'hidden',
    send: (report, how) => sender(report, how),
    note: (message, data) => log.info('budget', message, data),
  };
}

export interface ClientBudgets {
  /** One finished sample. */
  record(name: BudgetName, ms: number): void;
  /** Runs `then` with the time once the frame after now has been drawn. */
  afterPaint(then: (at: number) => void): void;
  /**
   * A measure from `startedAt` (performance.now() base) that ends at the frame after `done()`, drawn.
   * `mark(step)` notes when a step of it ended: a measure over its budget logs them.
   */
  start(name: BudgetName, startedAt?: number): BudgetMeasure;
  /** A measure from `startedAt` that ends at the first frame `ready()` holds on, drawn; never ready in time is dropped. */
  until(name: BudgetName, startedAt: number, ready: () => boolean): void;
  /** Sends the window and starts the next one, if it holds anything; `beacon` when the page is going away. */
  flush(how: 'live' | 'beacon'): void;
  /** The page went hidden (visibilitychange): measures running through it are dropped. */
  noteHidden(): void;
}

export interface BudgetMeasure {
  mark(step: string): void;
  done(): void;
}

/** What has the caret, in a few words: a measure that never ended says where the page was. */
function describeActive(): string {
  if (typeof document === 'undefined') return '';
  const el = document.activeElement;
  if (!el || el === document.body) return 'body';
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
}

export function createClientBudgets(overrides: Partial<ClientBudgetDeps> = {}): ClientBudgets {
  const deps: ClientBudgetDeps = { ...browserDeps(), ...overrides };
  const win = new BudgetWindow(deps.now());
  let hiddenAt = -Infinity;
  const hiddenSince = (t0: number) => deps.hidden() || hiddenAt >= t0;
  const startOf = (startedAt: number | undefined) => {
    const now = deps.now();
    return startedAt !== undefined && Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now ? startedAt : now;
  };
  const end = (name: BudgetName, ms: number, steps?: Array<[string, number]>) => {
    api.record(name, ms);
    if (ms <= CLIENT_BUDGETS[name]) return;
    const data: Record<string, unknown> = { ms: Math.round(ms), budget: CLIENT_BUDGETS[name] };
    if (steps?.length) {
      // Each step's own time, then what the paint after the last one took.
      let at = 0;
      data.steps = Object.fromEntries(steps.map(([step, t]) => { const d = Math.round(t - at); at = t; return [step, d]; }));
      data.paint = Math.round(ms - at);
    }
    deps.note(`${name} over budget`, data);
  };
  const finish = (name: BudgetName, t0: number, steps?: Array<[string, number]>) => {
    api.afterPaint((at) => { if (!hiddenSince(t0)) end(name, at - t0, steps); });
  };
  const api: ClientBudgets = {
    // A window at the most one report may carry (MAX_REPORT_N) leaves at once, so none is refused.
    record: (name, ms) => { if (win.add(name, ms) >= MAX_REPORT_N) api.flush('live'); },
    afterPaint: (then) => deps.raf(() => deps.task(() => then(deps.now()))),
    start(name, startedAt) {
      const t0 = startOf(startedAt);
      let ended = false;
      const steps: Array<[string, number]> = [];
      return {
        mark(step) { if (!ended) steps.push([step, deps.now() - t0]); },
        done() { if (!ended) { ended = true; finish(name, t0, steps); } },
      };
    },
    until(name, startedAt, ready) {
      const t0 = startOf(startedAt);
      const look = (inFrame: boolean) => {
        if (hiddenSince(t0)) return;
        if (deps.now() - t0 > READY_GIVE_UP_MS) { deps.note(`${name} never ready`, { waitedMs: Math.round(deps.now() - t0), active: describeActive() }); return; }
        if (!ready()) { deps.raf(() => look(true)); return; }
        // Ready inside a frame's callbacks: this frame draws it, so the task after it ends the
        // measure (another frame would add one to the number). Ready at once: the next frame's.
        if (inFrame) deps.task(() => { if (!hiddenSince(t0)) end(name, deps.now() - t0); });
        else finish(name, t0);
      };
      look(false);
    },
    flush(how) {
      const report = win.take(deps.now());
      if (report) deps.send(report, how);
    },
    noteHidden: () => { hiddenAt = deps.now(); },
  };
  return api;
}

let shared: ClientBudgets | null = null;

/** The page's one set of budgets (created on first use). */
export function clientBudgets(): ClientBudgets {
  if (!shared) shared = createClientBudgets();
  return shared;
}

/**
 * When the event being handled began, on the performance.now() clock: its own timeStamp (the key
 * or click may have waited for the page, and that wait counts), else now.
 */
export function eventStart(): number {
  const now = performance.now();
  const t = (globalThis as { event?: Event }).event?.timeStamp;
  return typeof t === 'number' && t > 0 && t <= now && now - t < 10_000 ? t : now;
}

let installed = false;

/** Once, at boot (main.tsx): where reports go, the minute's report, and the last one when the page goes away. */
export function initClientBudgets(send: BudgetSender): void {
  sender = send;
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const b = clientBudgets();
  setInterval(() => b.flush('live'), FLUSH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') b.noteHidden(); });
  // pagehide, not beforeunload: WKWebView (the Mac app) never fires beforeunload. The write is
  // browser-logger.ts's sendBeacon (the sender main.tsx passes).
  window.addEventListener('pagehide', () => b.flush('beacon'));
}
