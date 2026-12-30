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
 *   chatCurrent, chatCurrentMount, chatLeft  session-open-latency.ts: the same start to the frame
 *             that drew the open's full read (a click, or the page's own mount or restore), and
 *             the wait of an open left before that
 *   send      hooks/useSessionSend.ts: Enter or the send click to the server's answer shown
 *   click, clickSettled  click-latency.ts: every click to its first frame drawn, and to the end of
 *             the work it started (no long frame for a short quiet window)
 *   scroll    scroll-latency.ts: the longest time between two frames of one scroll by the
 *             reader's wheel, from the wheel's own time to its last scroll event
 *
 * "Drawn" is a requestAnimationFrame and then a task: the frame's callbacks run before its style,
 * layout and paint, and a task posted from one runs after them. The same in WebKit (the Mac app)
 * and Chromium. The browser's own reports of a frame (Event Timing, Long Animation Frames:
 * frame-timing.ts) time no measure: each engine has a different part of them, so they only add
 * detail to an over-budget line. A measure
 * the page was hidden during is dropped, one that began while it was hidden too (`start`): a hidden
 * page draws no frames, so its time is the hiding.
 * No network per sample: a sample is a few array writes.
 */
import { BudgetWindow, CLIENT_BUDGETS, MAX_REPORT_N, type BudgetName, type BudgetReport, type ClickPart, type ScrollSample } from '../../../src/core/usage-watch/client-budgets';
import { log } from './log';
import { frameCause, markFrameCause } from './frame-cause';
import { inputPressedAt } from './input-time';
import { afterFrameTiming, flushFrameTimingWaits, type FrameSpan } from './frame-timing';
import { fitLine } from './line-fit';
import { beforeLogBeacon } from './log-beacon-hooks';
import { MODEL_NAME_PREFIX } from './model-names';

const FLUSH_MS = 60_000;
/**
 * The most budget lines of one kind (its message: `key over budget`, `send over budget`,
 * `pageSwitch never ready`, ...) one page writes a minute; the rest of that kind are counted, and
 * the count is written once the minute ends, when the page hides and before its last beacon. Clicks
 * have their own cap (click-latency.ts). Once budget lines were no longer folded into one
 * (browser-logger.ts), a held key on a slow page wrote 30 a second and pushed everything else out
 * of the logger's ring. Each kind has its own count, so a held key never holds back a slow send or a
 * page that never showed (review r2 of the fix, 2026-12-22: with one shared count, a second of a
 * held Backspace left a 2.5 s send 20 s later as a `+1`). The kinds are a fixed few (BudgetName by
 * four endings), so a minute's lines stay bounded.
 */
export const MAX_LINES_PER_MIN = 30;
/** Cmd+N waits this long for its composer, then counts as never opened (dropped). */
const READY_GIVE_UP_MS = 10_000;

export type BudgetSender = (report: BudgetReport, how: 'live' | 'beacon') => void;

export interface ClientBudgetDeps {
  now: () => number;
  raf: (cb: () => void) => void;
  /** A task after the current one (MessageChannel). */
  task: (cb: () => void) => void;
  /**
   * A task after the current one that runs before the ones already waiting (`drew`): React's next
   * piece of work often waits there, and the frame is on screen before it. `task` where left out.
   */
  nextTask?: (cb: () => void) => void;
  hidden: () => boolean;
  send: BudgetSender;
  /**
   * A measure over its budget, with where its time went, or one that never ended: one log line each
   * (2026-12-04: sends were over budget with the server's part under 100 ms and nothing said where
   * the rest went; Cmd+N had no sample in four days and nothing said why).
   */
  note: (message: string, data: Record<string, unknown>) => void;
  /**
   * Marks a measure that began at `since`; the reader it returns says what ran on the main thread
   * since then (frame-cause.ts), for its over-budget line. 2026-12-15: 28 keys over budget in the
   * two minutes after a wake carried only their ms, and nothing said what held them.
   */
  cause: (since: number) => () => Record<string, unknown>;
  /**
   * What the browser reported of a measure's frames (frame-timing.ts), for its over-budget line:
   * `then` gets the fields once they are in (at once on an engine with no such API).
   */
  timing: (span: FrameSpan, then: (fields: Record<string, unknown>) => void) => void;
}

/** The input event a measure starts at, whose Event Timing entry its line waits for. */
const INPUT_OF: Partial<Record<BudgetName, string>> = { key: 'keydown' };

/** A measure's own fields for its over-budget line, from when its frame ran and when it was drawn. */
export type MeasureDetail = (painted: number, frameAt: number) => Record<string, unknown>;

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

/** A task ahead of the waiting ones where the engine has them ranked (Chromium), else a plain one. */
function firstTask(): ((cb: () => void) => void) | undefined {
  const ranked = (globalThis as { scheduler?: { postTask?: (cb: () => void, opts: { priority: string }) => Promise<unknown> } }).scheduler;
  return ranked?.postTask ? (cb) => { void ranked.postTask!(cb, { priority: 'user-blocking' }); } : undefined;
}

/** Where the shared budgets send: nowhere until main.tsx says (initClientBudgets). */
let sender: BudgetSender = () => {};

function browserDeps(): ClientBudgetDeps {
  return {
    now: () => performance.now(),
    raf: (cb) => { requestAnimationFrame(() => cb()); },
    task: channelTask(),
    nextTask: firstTask(),
    hidden: () => document.visibilityState === 'hidden',
    send: (report, how) => sender(report, how),
    note: (message, data) => log.info('budget', message, fitLine(data)),
    cause: (since) => { const mark = markFrameCause(since); return () => frameCause(mark); },
    timing: afterFrameTiming,
  };
}

export interface ClientBudgets {
  /** One finished sample. */
  record(name: BudgetName, ms: number): void;
  /**
   * One click's paint time (`click`) and its parts (CLICK_PARTS: where its first frame's time
   * went) as one sample: into the same window, the parts only with a total the window took.
   */
  recordClick(ms: number, parts: Partial<Record<ClickPart, number>>): void;
  /** One scroll (scroll-latency.ts): its longest frame as the `scroll` sample, its counts with it. */
  recordScroll(sample: ScrollSample): void;
  /** Runs `then` with the time once the frame after now has been drawn, and the time that frame's callbacks ran. */
  afterPaint(then: (at: number, frameAt: number) => void): void;
  /**
   * A measure from `startedAt` (performance.now() base) that ends at the frame after `done()`, drawn.
   * `mark(step)` notes when a step of it ended: a measure over its budget logs them. `drew(field)`
   * times the frame after now, drawn, from the measure's start: a field of its own on that line, no
   * step of it (the answer may come before that frame, and the steps add up to the total), read
   * before the work that waits behind the frame where the engine lets it. `detail`:
   * the measure's own fields for that line (the key's parts), read only when it is over.
   */
  start(name: BudgetName, startedAt?: number, detail?: MeasureDetail): BudgetMeasure;
  /**
   * A measure from `startedAt` that ends at the first frame `ready()` holds on, drawn; never ready in
   * time is dropped. `stages` says where the time went when it runs over (see UntilStages).
   */
  until(name: BudgetName, startedAt: number, ready: () => boolean, stages?: UntilStages): UntilMeasure;
  /** Sends the window and starts the next one, if it holds anything; `beacon` when the page is going away. */
  flush(how: 'live' | 'beacon'): void;
  /** The page went hidden (visibilitychange): measures running through it are dropped; the lines the cap held back are counted in the log. */
  noteHidden(): void;
  /** The count of lines the cap held back this minute, written now (before the page's last beacon). */
  writeHeldLines(): void;
}

/**
 * What a measure that waits for its moment (`until`) reports when it runs over its budget, beside
 * the total: `data` as it is (a page switch's from and to), `committed`, when the change it waits on
 * was put on the page (performance.now()), and `filled`, what shows it complete: the measure is the
 * moment `ready()` drew (kept then), and the note waits for the frame `filled()` drew too (the same
 * frame when it was complete as it showed), with the longest frame from its first one (a switch
 * whose page came at once and then held the main thread says so). A measure whose ready or filled time is
 * over the budget writes one note. Its `steps` are each stage's own time and add up to `ms`: to the
 * commit, from the commit to the root in the document, and that frame's draw (`paint`).
 */
export interface UntilStages {
  data?: Record<string, unknown>;
  committed?: number;
  filled?: () => boolean;
}

/** A measure that waits for its moment, from the outside. */
export interface UntilMeasure {
  /** Still waiting for its moment (not drawn, not given up, the page not hidden since its start). */
  waiting(): boolean;
  /**
   * Ends it now. Drawn: its time stays, and its note over budget is written now. Still waiting and
   * `left` (the person went on before it drew): a wait already over budget is kept as its time and
   * noted (`left before shown`); a shorter one, or one not left (carried on elsewhere), is dropped.
   */
  stop(left?: boolean): void;
}

export interface BudgetMeasure {
  mark(step: string): void;
  drew(field: string): void;
  done(): void;
}

/** What has the caret, in a few words: a measure that never ended says where the page was. */
function describeActive(): string {
  if (typeof document === 'undefined') return '';
  const el = document.activeElement;
  if (!el || el === document.body) return 'body';
  // Never a class a model wrote in a reply (model-names.ts): it is the reply's words.
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((c) => c && !c.startsWith(MODEL_NAME_PREFIX)).slice(0, 3).join('.') : '';
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
}

export function createClientBudgets(overrides: Partial<ClientBudgetDeps> = {}): ClientBudgets {
  const deps: ClientBudgetDeps = { ...browserDeps(), ...overrides };
  const win = new BudgetWindow(deps.now());
  let hiddenAt = -Infinity;
  const hiddenSince = (t0: number) => deps.hidden() || hiddenAt >= t0;
  let lineWindow = -Infinity;
  /** This minute's lines, by kind (message). */
  let lines: Record<string, number> = {};
  let held: Record<string, number> = {};
  /** The lines the cap held back, as one line, and a new count. */
  const writeHeld = () => {
    const count = Object.values(held).reduce((a, b) => a + b, 0);
    if (count) deps.note('budget lines not logged', { count, by: held });
    held = {};
  };
  const noteLine = (message: string, data: Record<string, unknown>) => {
    const now = deps.now();
    if (now - lineWindow >= 60_000) { writeHeld(); lineWindow = now; lines = {}; }
    const n = lines[message] ?? 0;
    if (n >= MAX_LINES_PER_MIN) { held[message] = (held[message] ?? 0) + 1; return; }
    lines[message] = n + 1;
    deps.note(message, data);
  };
  const startOf = (startedAt: number | undefined) => {
    const now = deps.now();
    return startedAt !== undefined && Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now ? startedAt : now;
  };
  /**
   * `drawn`: the frame that ended it (start's measures). Its line then also carries `frame`, from
   * this measure's frame callback to the task it posted: that frame's style, layout and paint, and
   * also the frame callbacks asked for after this one and any task the engine ran before that task
   * (Chromium runs an expired timer there, after the frame is drawn), as clickFrame does; the
   * measure's `detail`; and what the browser reported of its frames (deps.timing), so it is written
   * once those are in.
   */
  const end = (name: BudgetName, ms: number, steps?: Array<[string, number]>, cause?: () => Record<string, unknown>, drawn?: { t0: number; painted: number; frameAt: number; detail?: MeasureDetail }) => {
    api.record(name, ms);
    if (ms <= CLIENT_BUDGETS[name]) return;
    const data: Record<string, unknown> = { ms: Math.round(ms), budget: CLIENT_BUDGETS[name] };
    if (steps?.length) {
      // Each step's own time, then what the paint after the last one took.
      let at = 0;
      data.steps = Object.fromEntries(steps.map(([step, t]) => { const d = Math.round(t - at); at = t; return [step, d]; }));
      data.paint = Math.round(ms - at);
    }
    if (!drawn) { noteLine(`${name} over budget`, { ...data, ...cause?.() }); return; }
    const { t0, painted, frameAt, detail } = drawn;
    // In whole ms from the rounded total, so the parts before it and it add up to `ms`.
    const frame = (data.ms as number) - Math.round(Math.min(Math.max(frameAt, t0), painted) - t0);
    const line = { ...data, frame, ...detail?.(painted, frameAt), ...cause?.() };
    deps.timing({ t0, frameAt, painted, inputType: INPUT_OF[name] }, (fields) => noteLine(`${name} over budget`, { ...line, ...fields }));
  };
  const finish = (name: BudgetName, t0: number, steps: Array<[string, number]>, cause: () => Record<string, unknown>, detail?: MeasureDetail) => {
    api.afterPaint((at, frameAt) => { if (!hiddenSince(t0)) end(name, at - t0, steps, cause, { t0, painted: at, frameAt, detail }); });
  };
  const api: ClientBudgets = {
    // A window at the most one report may carry (MAX_REPORT_N) leaves at once, so none is refused.
    record: (name, ms) => { if (win.add(name, ms) >= MAX_REPORT_N) api.flush('live'); },
    recordClick: (ms, parts) => {
      const n = win.add('click', ms);
      if (n) for (const [name, v] of Object.entries(parts) as Array<[ClickPart, number]>) win.addPart(name, v);
      if (n >= MAX_REPORT_N) api.flush('live');
    },
    recordScroll: (sample) => { if (win.addScroll(sample) >= MAX_REPORT_N) api.flush('live'); },
    afterPaint: (then) => deps.raf(() => { const frameAt = deps.now(); deps.task(() => then(deps.now(), frameAt)); }),
    start(name, startedAt, detail) {
      const t0 = startOf(startedAt);
      // Began in a hidden page (a voice mode sentence, a send that waited for its dictation): the frame it
      // waits for comes only when the person is back, so its time is how long he was away (found 2026-12-29,
      // looking for sends of minutes answered in 31 ms). `hiddenSince` alone misses it: the page hid before t0.
      const unseen = deps.hidden();
      const cause = deps.cause(t0);
      let ended = false;
      const steps: Array<[string, number]> = [];
      const drew: Record<string, number> = {};
      return {
        mark(step) { if (!ended) steps.push([step, deps.now() - t0]); },
        drew(field) {
          if (ended) return;
          deps.raf(() => { (deps.nextTask ?? deps.task)(() => { drew[field] = Math.round(deps.now() - t0); }); });
        },
        done() { if (!ended) { ended = true; if (!unseen) finish(name, t0, steps, cause, (painted, frameAt) => ({ ...drew, ...detail?.(painted, frameAt) })); } },
      };
    },
    until(name, startedAt, ready, stages) {
      const t0 = startOf(startedAt);
      const cause = deps.cause(t0);
      let cancelled = false;
      /** Given up (never ready in time). */
      let over = false;
      let shownMs: number | null = null;
      let noted = false;
      const live = () => !cancelled && !hiddenSince(t0);
      // Each look that waits runs in a frame's callbacks; the longest gap between two is the longest
      // frame the page drew in the meantime (or the longest it held the main thread).
      let lastFrame = -1;
      let longestFrame = 0;
      const frameAt = (at: number) => { if (lastFrame >= 0) longestFrame = Math.max(longestFrame, at - lastFrame); lastFrame = at; };
      // A frame drawn: inside a frame's callbacks, the task after it; else the next frame's.
      const drawn = (inFrame: boolean, then: (at: number) => void) => {
        if (inFrame) deps.task(() => then(deps.now()));
        else deps.raf(() => { frameAt(deps.now()); deps.task(() => then(deps.now())); });
      };
      let presentAt = t0;
      // `filledMs`: when it filled, null when it never did in time (or was cut short), undefined when
      // nobody asked. `cut`: it was left, or the page hidden, before it filled.
      const note = (filledMs: number | null | undefined, cut?: 'left' | 'hidden') => {
        if (noted || shownMs === null || !stages) return;
        noted = true;
        const ms = Math.round(shownMs);
        const budget = CLIENT_BUDGETS[name];
        const late = ms > budget;
        // Cut short before it filled: a line only if it showed late.
        if (!late && (cut || filledMs === undefined || (filledMs !== null && filledMs <= budget))) return;
        const committed = stages.committed;
        const commit = committed !== undefined && committed >= t0 && committed <= presentAt ? Math.round(committed - t0) : null;
        const present = Math.round(presentAt - t0) - (commit ?? 0);
        noteLine(late ? `${name} over budget` : `${name} filled late`, {
          ms, budget, ...stages.data,
          steps: { ...(commit !== null ? { commit } : {}), present, paint: ms - (commit ?? 0) - present },
          ...(filledMs !== undefined ? { filled: filledMs === null ? null : Math.round(filledMs), longestFrame: Math.round(longestFrame) } : {}),
          ...(cut ? { [cut]: true } : {}),
          ...cause(),
        });
      };
      // Hidden after it drew: its time is kept, and its note says so.
      const goneHidden = () => { if (!cancelled && hiddenSince(t0)) note(null, 'hidden'); };
      const lookFill = (filled: () => boolean, inFrame: boolean) => {
        if (!live()) { goneHidden(); return; }
        if (inFrame) frameAt(deps.now());
        // Never filled in time: the shown time alone, and the note says so.
        if (deps.now() - t0 > READY_GIVE_UP_MS) { note(null); return; }
        if (!filled()) { deps.raf(() => lookFill(filled, true)); return; }
        drawn(inFrame, (at) => { if (live()) note(at - t0); else goneHidden(); });
      };
      const look = (inFrame: boolean) => {
        if (!live()) return;
        if (inFrame) frameAt(deps.now());
        if (deps.now() - t0 > READY_GIVE_UP_MS) { over = true; noteLine(`${name} never ready`, { waitedMs: Math.round(deps.now() - t0), active: describeActive(), ...stages?.data }); return; }
        if (!ready()) { deps.raf(() => look(true)); return; }
        presentAt = deps.now();
        // Complete as it showed: filled in the same frame.
        const filledThen = stages?.filled?.() ?? false;
        // Ready inside a frame's callbacks: this frame draws it, so the task after it ends the
        // measure (another frame would add one to the number). Ready at once: the next frame's.
        drawn(inFrame, (at) => {
          if (!live()) return;
          shownMs = at - t0;
          if (!stages) { end(name, shownMs, undefined, cause); return; }
          api.record(name, shownMs);
          if (!stages.filled) note(undefined);
          else if (filledThen) note(shownMs);
          else deps.raf(() => lookFill(stages.filled!, true));
        });
      };
      look(false);
      const waiting = () => !cancelled && shownMs === null && !over && !hiddenSince(t0);
      return {
        waiting,
        stop(left = false) {
          if (cancelled) return;
          if (shownMs !== null) { if (!hiddenSince(t0)) note(null, 'left'); }
          else if (left && waiting()) {
            const waited = deps.now() - t0;
            if (waited > CLIENT_BUDGETS[name]) {
              api.record(name, waited);
              noteLine(`${name} left before shown`, { waitedMs: Math.round(waited), budget: CLIENT_BUDGETS[name], ...stages?.data });
            }
          }
          cancelled = true;
        },
      };
    },
    flush(how) {
      const report = win.take(deps.now());
      if (report) deps.send(report, how);
    },
    noteHidden: () => { hiddenAt = deps.now(); writeHeld(); },
    writeHeldLines: writeHeld,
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
 * or click may have waited for the page, and that wait counts; input-time.ts), else now; a stamp
 * 10 s old or more is on another clock, no start. `of`: only a person's event of these types
 * starts it (a chat's open), anything else is now.
 */
export function eventStart(of?: ReadonlySet<string>): number {
  const now = performance.now();
  const e = (globalThis as { event?: Event }).event;
  if (!e || (of && (e.isTrusted !== true || !of.has(e.type)))) return now;
  const at = inputPressedAt(e, now);
  return now - at < 10_000 ? at : now;
}

/** What must be counted before the page's last report goes (a measure still waiting is ended as left). */
const lastWords: Array<() => void> = [];
export function beforeLastReport(then: () => void): void { lastWords.push(then); }

let installed = false;

/** Once, at boot (main.tsx): where reports go, the minute's report, and the last one when the page goes away. */
export function initClientBudgets(send: BudgetSender): void {
  sender = send;
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const b = clientBudgets();
  setInterval(() => b.flush('live'), FLUSH_MS);
  // Before the logger's last beacon: over-budget lines still waiting for the browser's report of
  // their frames go as they are, then the count of lines the cap held back.
  beforeLogBeacon(flushFrameTimingWaits);
  beforeLogBeacon(() => b.writeHeldLines());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') b.noteHidden(); });
  // pagehide, not beforeunload: WKWebView (the Mac app) never fires beforeunload. The write is
  // browser-logger.ts's sendBeacon (the sender main.tsx passes).
  window.addEventListener('pagehide', () => {
    for (const then of lastWords) { try { then(); } catch { /* the report goes all the same */ } }
    b.flush('beacon');
  });
}
