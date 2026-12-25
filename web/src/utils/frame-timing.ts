/**
 * What the browser itself says about a slow measure's frames, for its over-budget line (`key over
 * budget`, `click over budget`, `send over budget`): the part of a frame's time script, style and
 * layout, and forced layout took, which the app's own clocks (frame-cause.ts, the key's and the
 * click's parts) cannot see.
 *
 * 2026-12-22: 202 of 225 `key over budget` lines of a day of real use named no callback, no phase
 * and no draw, so nothing said where their frames went.
 *
 * Two browser APIs, each only where the engine has it (feature-detected through
 * PerformanceObserver.supportedEntryTypes; a field the engine lacks is left out, never made up):
 *  - Event Timing (`event`: Chromium 76+, Safari 26.2+): an input event's own time stamp, when its
 *    handlers began and ended, and its duration to the next frame presented (8 ms steps). Only
 *    events of DURATION_THRESHOLD_MS and over are reported: under the 50 ms budget, so every
 *    over-budget key's entry is there, and over most events of a heavy page (at the API's floor
 *    of 16 ms nearly every key, hover and pointer event built an entry).
 *  - Long Animation Frames (`long-animation-frame`: Chromium 123+, no WebKit): every frame, or
 *    task with no frame, of 50 ms and over: its work before rendering, its rendering, style and
 *    layout, the scripts it ran (the longest one named, its forced style and layout). A frame under
 *    50 ms is never reported, so a key over its 50 ms budget whose frame was short but came late
 *    has no entry: its line says `loafs: []`, which is that answer.
 *
 * Cost: the observers' callbacks run after the frames they describe, as tasks of their own, and
 * copy a few numbers of each entry into a small ring; nothing runs on a key's own path. A reader
 * only filters those rings.
 *
 * Privacy: an entry may carry an element id, a src attribute, a script URL (the document's own URL
 * for a script block with none of its own) and its query. Kept from it are numbers, the script
 * entry's kind from a fixed set, and names from the code only (TOP_SCRIPT is the whole grammar):
 *  - an event listener's invoker as its target's leading name and its event, whatever was between
 *    (`DIV#any.thing[src="..."].onclick` is `DIV.onclick`, `#document.onkeydown` `document.onkeydown`);
 *  - any other invoker only when it is an interface's dotted name (`TimerHandler:setTimeout`);
 *  - a script's file only when it is one of the app's own bundle files (same origin, under
 *    /assets/, a .js name), `inline` for the document itself, else nothing; and a function name
 *    only from such a file.
 */
import { workFields, type ScriptSpan } from './frame-work';
import { afterTimerFields } from './timer-origin';

/** Event Timing reports events at least this long (the API's own floor). */
const DURATION_THRESHOLD_MS = 40;
const EVENT_RING = 48;
const LOAF_RING = 24;
/** A reader that waits for its key's entry gives up after this long. */
export const SETTLE_MAX_MS = 1_000;
/** The most long frames one line carries (the longest, in time order). */
const MAX_LOAFS = 3;
/** The most scripts of one long frame whose spans are kept. */
const MAX_SPANS = 64;

/** The events dispatched for one input before its frame, by the input's own event: their handlers are its handlers. */
const DISPATCHED_FOR: Record<string, ReadonlySet<string>> = {
  keydown: new Set(['keydown', 'keypress', 'beforeinput', 'input']),
  click: new Set(['pointerup', 'mouseup', 'click']),
};
const INPUT_EVENTS = new Set([...DISPATCHED_FOR.keydown!, ...DISPATCHED_FOR.click!]);
const INVOKER_TYPES = new Set(['user-callback', 'event-listener', 'resolve-promise', 'reject-promise', 'classic-script', 'module-script']);

export interface EventRec { name: string; start: number; procStart: number; procEnd: number; duration: number }

export interface LoafRec {
  start: number;
  end: number;
  blocking: number;
  /** 0 when the long task drew no frame. */
  renderStart: number;
  styleLayoutStart: number;
  style?: number;
  layout?: number;
  /** When the frame was on screen (Chromium 145+), else undefined. */
  presented?: number;
  scripts: number;
  scriptMs: number;
  forced: number;
  top?: string;
  topMs: number;
  /** Each script's start and end (frame-work.ts). */
  spans?: ScriptSpan[];
}

const events: EventRec[] = [];
const loafs: LoafRec[] = [];
let eventObserver: PerformanceObserver | null = null;
let loafObserver: PerformanceObserver | null = null;
const waiters = new Set<() => void>();
/** The lines still waiting, each its own finish. */
const pending = new Set<() => void>();

function ring<T>(list: T[], item: T, size: number): void {
  list.push(item);
  if (list.length > size) list.shift();
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const NAME = '[A-Za-z][A-Za-z0-9]{0,39}';
/** An interface's dotted name, as a non-listener invoker is (`Window.requestAnimationFrame`). */
const INTERFACE_NAME = new RegExp(`^[A-Z][A-Za-z0-9]{0,39}(?:[.:]${NAME}){0,3}$`);
/** A function's own name in the bundle. */
const FUNCTION_NAME = /^[A-Za-z_$][\w$]{0,59}$/;
/** The app's own bundle files (the build's assets). */
const BUNDLE_FILE = /^\/assets\/([\w.-]{1,80}\.m?js)$/;

/**
 * A script entry's invoker as code names, or undefined. An event listener's is its target's leading
 * name and its event only: Chromium writes the target as its node name, then `#` and the raw id, or
 * `[src="..."]` with the raw attribute, so nothing between is kept, whatever it holds.
 */
export function invokerName(type: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw || raw.length > 400) return undefined;
  if (type === 'event-listener') {
    const name = /^#?([A-Za-z][A-Za-z0-9]{0,39})/.exec(raw)?.[1];
    const event = /\.on([a-z]{1,40})$/.exec(raw)?.[1];
    return name && event ? `${name}.on${event}` : undefined;
  }
  return INTERFACE_NAME.test(raw) ? raw : undefined;
}

/** Where the page is, for telling the app's own files and the document itself (tests pass their own). */
export interface PageAt { origin: string; href: string }
const pageAt = (): PageAt | undefined => {
  const l = (globalThis as { location?: { origin?: string; href?: string } }).location;
  return l?.origin && l.href ? { origin: l.origin, href: l.href } : undefined;
};

/**
 * A script's file, as kept: the name of one of the app's own bundle files (the page's origin, under
 * /assets/, a .js name), `inline` when it is the document itself (a script block with no URL of its
 * own), undefined for anything else (another origin, a path or a name that may be data).
 */
export function fileName(raw: unknown, at: PageAt | undefined = pageAt()): string | undefined {
  if (typeof raw !== 'string' || !raw || !at) return undefined;
  let url: URL;
  try { url = new URL(raw, at.href); } catch { return undefined; }
  if (url.origin !== at.origin) return undefined;
  const doc = new URL(at.href);
  if (url.pathname === doc.pathname && url.search === doc.search) return 'inline';
  return BUNDLE_FILE.exec(url.pathname)?.[1];
}

interface ScriptLike {
  duration?: number; invoker?: string; invokerType?: string; sourceFunctionName?: string; sourceURL?: string;
  startTime?: number; sourceCharPosition?: number; forcedStyleAndLayoutDuration?: number;
}

/**
 * The longest script of a long frame, in code names: `event-listener BUTTON.onclick fn@index-x.js:1234`.
 * The function and its place only from one of the app's own files.
 */
export function describeScript(s: ScriptLike, at: PageAt | undefined = pageAt()): string {
  const type = typeof s.invokerType === 'string' && INVOKER_TYPES.has(s.invokerType) ? s.invokerType : 'script';
  const file = fileName(s.sourceURL, at);
  const own = file !== undefined && file !== 'inline';
  const invoker = type === 'classic-script' || type === 'module-script' ? file : invokerName(type, s.invoker);
  const fn = own && typeof s.sourceFunctionName === 'string' && FUNCTION_NAME.test(s.sourceFunctionName) ? s.sourceFunctionName : '';
  const pos = num(s.sourceCharPosition);
  const where = own ? `${fn}@${file}${pos !== undefined && pos >= 0 ? `:${Math.round(pos)}` : ''}` : undefined;
  return [type, invoker, where].filter(Boolean).join(' ');
}

/** Every `topScript` a line can hold (tests/web/budget-line-frame.test.ts checks each line's against it). */
export const TOP_SCRIPT = new RegExp(
  '^(?:event-listener(?: ' + NAME + '\\.on[a-z]{1,40})?'
  + '|(?:user-callback|resolve-promise|reject-promise|script)(?: [A-Z][A-Za-z0-9]{0,39}(?:[.:]' + NAME + '){0,3})?'
  + '|(?:classic-script|module-script)(?: (?:inline|[\\w.-]{1,80}\\.m?js))?)'
  + '(?: (?:[A-Za-z_$][\\w$]{0,59})?@[\\w.-]{1,80}\\.m?js(?::\\d+)?)? \\(\\d+ms\\)$',
);

/** One long frame entry, as kept (exported for tests). */
export function loafRec(e: PerformanceEntry): LoafRec {
  const f = e as PerformanceEntry & {
    blockingDuration?: number; renderStart?: number; styleAndLayoutStart?: number; styleDuration?: number;
    layoutDuration?: number; presentationTime?: number; scripts?: ScriptLike[];
  };
  const scripts = Array.isArray(f.scripts) ? f.scripts : [];
  let scriptMs = 0;
  let forced = 0;
  let top: ScriptLike | undefined;
  for (const s of scripts) {
    const d = num(s.duration) ?? 0;
    scriptMs += d;
    forced += num(s.forcedStyleAndLayoutDuration) ?? 0;
    if (!top || d > (num(top.duration) ?? 0)) top = s;
  }
  const presented = num(f.presentationTime);
  return {
    start: e.startTime,
    end: e.startTime + e.duration,
    blocking: num(f.blockingDuration) ?? 0,
    renderStart: num(f.renderStart) ?? 0,
    styleLayoutStart: num(f.styleAndLayoutStart) ?? 0,
    ...(num(f.styleDuration) !== undefined ? { style: num(f.styleDuration) } : {}),
    ...(num(f.layoutDuration) !== undefined ? { layout: num(f.layoutDuration) } : {}),
    ...(presented !== undefined && presented > 0 ? { presented } : {}),
    scripts: scripts.length,
    scriptMs,
    forced,
    ...(top ? { top: describeScript(top) } : {}),
    topMs: top ? num(top.duration) ?? 0 : 0,
    spans: scripts.slice(0, MAX_SPANS).map((s): ScriptSpan => { const at = num(s.startTime) ?? 0; return [at, at + (num(s.duration) ?? 0)]; }),
  };
}

function eventRec(e: PerformanceEntry): EventRec {
  const t = e as PerformanceEntry & { processingStart?: number; processingEnd?: number };
  return { name: e.name, start: e.startTime, procStart: num(t.processingStart) ?? e.startTime, procEnd: num(t.processingEnd) ?? e.startTime, duration: e.duration };
}

function takeEvents(list: PerformanceEntryList): void {
  for (const e of list) if (INPUT_EVENTS.has(e.name)) ring(events, eventRec(e), EVENT_RING);
}
function takeLoafs(list: PerformanceEntryList): void {
  for (const e of list) ring(loafs, loafRec(e), LOAF_RING);
}
function wake(): void { for (const w of [...waiters]) w(); }

/** Which of the two the engine has (read once, at init). */
export interface FrameTimingSupport { event: boolean; loaf: boolean }
let support: FrameTimingSupport = { event: false, loaf: false };

/** Once, at boot (main.tsx): the observers, where the engine has them. */
export function initFrameTiming(): void {
  if (eventObserver || loafObserver || typeof PerformanceObserver === 'undefined') return;
  const types = PerformanceObserver.supportedEntryTypes ?? [];
  try {
    if (types.includes('event')) {
      eventObserver = new PerformanceObserver((l) => { takeEvents(l.getEntries()); wake(); });
      eventObserver.observe({ type: 'event', durationThreshold: DURATION_THRESHOLD_MS, buffered: true } as PerformanceObserverInit);
    }
    if (types.includes('long-animation-frame')) {
      loafObserver = new PerformanceObserver((l) => { takeLoafs(l.getEntries()); wake(); });
      loafObserver.observe({ type: 'long-animation-frame', buffered: true });
    }
  } catch { /* best-effort: a line without these fields is the old line */ }
  support = { event: eventObserver !== null, loaf: loafObserver !== null };
}

/** Entries the browser queued and has not delivered to the callbacks yet. */
function takePending(): void {
  try {
    if (eventObserver) takeEvents(eventObserver.takeRecords());
    if (loafObserver) takeLoafs(loafObserver.takeRecords());
  } catch { /* the rings as they are */ }
}

/** A measure's span on the performance.now() clock: its start (the input's own stamp), the frame that drew it and the task after it. */
export interface FrameSpan { t0: number; frameAt: number; painted: number; inputType?: string }

const r = (n: number) => Math.round(n);

/**
 * Event Timing of the measure's own input (the entry at its time stamp), when the engine reports one:
 * null when it reported none, `evicted` when the ring no longer reaches back to it (a held key's
 * repeats can push it out before its line is written).
 */
function eventFields(span: FrameSpan): Record<string, unknown> {
  if (!support.event || !span.inputType) return {};
  const own = events.find((e) => e.name === span.inputType && Math.abs(e.start - span.t0) < 1);
  if (!own) return { eventTiming: events.length >= EVENT_RING && events[0]!.start > span.t0 ? 'evicted' : null };
  // The handlers of every event dispatched for it before its frame (a key's keydown, keypress,
  // beforeinput and input; a click's pointerup, mouseup and click), each at its own stamp, and
  // before the next input of its kind: a key typed before the slow key's frame is that key's.
  // Their union: Chromium dispatches a key's input inside its keydown's processing, so summing the
  // two would count that time twice.
  const kinds = DISPATCHED_FOR[span.inputType] ?? new Set([span.inputType]);
  let next = Infinity;
  for (const e of events) if (e.name === span.inputType && e.start > own.start + 1 && e.start < next) next = e.start;
  const spans = events
    .filter((e) => kinds.has(e.name) && e.start >= span.t0 - 1 && e.start < next && e.procStart <= span.frameAt)
    .map((e) => [e.procStart, e.procEnd] as const)
    .sort((a, b) => a[0] - b[0]);
  let handlers = 0;
  let upTo = -Infinity;
  for (const [from, to] of spans) {
    const start = Math.max(from, upTo);
    if (to > start) handlers += to - start;
    upTo = Math.max(upTo, to);
  }
  return { eventTiming: { delay: r(own.procStart - own.start), handlers: r(handlers), presented: r(own.duration) } };
}

function loafSummary(f: LoafRec, t0: number): Record<string, unknown> {
  const rendered = f.renderStart > 0;
  return {
    at: r(f.start - t0),
    ms: r(f.end - f.start),
    blocking: r(f.blocking),
    // Tasks before the frame's rendering began (all of it, for a long task that drew none).
    work: r((rendered ? f.renderStart : f.end) - f.start),
    // Frame callbacks, observers, style, layout and the paint's main-thread part.
    render: rendered ? r(f.end - f.renderStart) : 0,
    styleLayout: rendered && f.styleLayoutStart > 0 ? r(f.end - f.styleLayoutStart) : 0,
    ...(f.style !== undefined ? { style: r(f.style) } : {}),
    ...(f.layout !== undefined ? { layout: r(f.layout) } : {}),
    ...(f.presented !== undefined ? { presentedAfter: r(f.presented - f.end) } : {}),
    scriptMs: r(f.scriptMs),
    forcedLayout: r(f.forced),
    scripts: f.scripts,
    ...(f.top ? { topScript: `${f.top} (${r(f.topMs)}ms)` } : {}),
  };
}

/** The long frames that overlap the span, the longest MAX_LOAFS in time order; [] when none was. */
function loafFields(span: FrameSpan): Record<string, unknown> {
  if (!support.loaf) return {};
  const over = loafs.filter((f) => f.end >= span.t0 && f.start <= span.painted);
  const kept = [...over].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, MAX_LOAFS).sort((a, b) => a.start - b.start);
  return { loafs: kept.map((f) => loafSummary(f, span.t0)) };
}

/** What the page handled in the span (frame-work.ts) and the timers it went on from (timer-origin.ts), to the end of the scripts the browser reported. */
function handled(span: FrameSpan): Record<string, unknown> {
  const scripts = loafs.filter((f) => f.end >= span.t0 && f.start <= span.painted).flatMap((f) => f.spans ?? []);
  return { ...workFields(span.t0, span.painted, scripts), ...afterTimerFields(span.t0, span.painted, scripts) };
}

/** What the browser reported of the span, now (with what it queued and not yet delivered), and what the page handled in it. */
export function readFrameTiming(span: FrameSpan): Record<string, unknown> {
  if (!support.event && !support.loaf) return handled(span);
  takePending();
  return { ...eventFields(span), ...loafFields(span), ...handled(span) };
}

/**
 * `then` with readFrameTiming(span) once the browser has reported the span: at once on an engine
 * with neither API; else a frame and a task after now, once its input's entry came (Event Timing
 * reports it after the frame is presented) and, where long frames are reported, one that reaches
 * the measure's frame came (Chromium reports a long frame after it is presented, later than the
 * input's entry: 2026-12-22, a 173 ms key read at its entry had no long frame yet), and never
 * later than SETTLE_MAX_MS: a key whose frame was short waits that long for nothing.
 */
export function afterFrameTiming(span: FrameSpan, then: (fields: Record<string, unknown>) => void): void {
  if (!support.event && !support.loaf) { then(handled(span)); return; }
  let done = false;
  let framed = false;
  // The input's own fields, taken as soon as its entry is seen: later entries may push it out of the ring.
  let seen: Record<string, unknown> | null = null;
  const finish = () => {
    if (done) return;
    done = true;
    waiters.delete(check);
    pending.delete(finish);
    clearTimeout(timer);
    const fields = readFrameTiming(span);
    then(seen ? { ...fields, ...seen } : fields);
  };
  const own = () => {
    if (!support.event || !span.inputType) return true;
    if (!seen && events.some((e) => e.name === span.inputType && Math.abs(e.start - span.t0) < 1)) seen = eventFields(span);
    return seen !== null;
  };
  const longFrame = () => !support.loaf || loafs.some((f) => f.end >= span.frameAt);
  const check = () => { if (own() && framed && longFrame()) finish(); };
  waiters.add(check);
  pending.add(finish);
  const timer = setTimeout(finish, SETTLE_MAX_MS);
  requestAnimationFrame(() => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); framed = true; takePending(); check(); };
    ch.port2.postMessage(0);
  });
}

/** The page is going away (pagehide): every line still waiting is written now, with what is there. */
export function flushFrameTimingWaits(): void {
  for (const finish of [...pending]) finish();
}

/** Tests only. */
export function setFrameTimingForTests(s: FrameTimingSupport, ev: EventRec[] = [], lf: LoafRec[] = []): void {
  support = s;
  events.splice(0, events.length, ...ev);
  loafs.splice(0, loafs.length, ...lf);
}
