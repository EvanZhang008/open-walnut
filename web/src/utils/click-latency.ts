/**
 * Every click, measured (the `click` and `clickSettled` speed budgets,
 * src/core/usage-watch/client-budgets.ts):
 *
 *   click         the click's own time to the first frame after it, drawn: something answers
 *   clickSettled  the click's own time to the end of the work it started: the frame after the
 *                 last long frame, once QUIET_MS pass with none
 *
 * Why (2026-12-10): clicks were slow, up to about 1 s, where a switch should take under 0.3 s, and
 * only a handful of clicks had a measure (the `[perf] interaction` names, interaction-timer.ts),
 * so the log could not say which clicks were slow. This measures all of them, in one capture
 * listener, and names each by what was clicked (describeClickTarget: the control's tag, role and
 * class, and its parent's class; never its text), plus the interaction name when the click's own
 * handler started a traced one (nameClick, called by traceInteraction).
 *
 * The click's time is its event's: the button's release. A key that activates a button fires a
 * click too, so Enter and Space on buttons are in. A control that acts on the press (pointerdown)
 * has done that work before the click, which this does not count.
 *
 * "Long frame": the time between two frame callbacks over LONG_FRAME_MS. It holds whatever kept
 * the frame from coming (script, style, layout, paint), the same in WebKit (the Mac app, which has
 * no long-task API) and Chromium. A click with no long frame after its first paint settles at it.
 * The page's own long frames count too (a streaming chat): a click whose page never goes quiet
 * for CAP_MS has no settled sample (it says so on its over-budget line, `capped`), so such a page
 * does not fill the budget with its own work. Nor does a click cut short by the next one.
 *
 * "Drawn" is the shared definition (client-budgets.ts afterPaint: a frame, then a task).
 * Where the first frame's time went, the click's parts (CLICK_PARTS in
 * src/core/usage-watch/client-budgets.ts), so real use says whether a slow click was script, React
 * or the frame's own style and layout (2026-12-20):
 *   clickInput    the time stamp to the end of the click's dispatch (watchDispatchEnd): click
 *                 listeners where React runs its handlers (the innermost kept element around it,
 *                 React's root) and on the window, added for this click, run after every handler
 *                 of it and after React's commit of what they set (a synchronous update commits in
 *                 the microtask after React's own listener, before the next listener runs), its
 *                 passive effects with it. A handler that stops the click's propagation stops it
 *                 past that element, not before the element's next listener: the last listener
 *                 reached is its end. A click whose propagation a listener outside those stopped
 *                 (a portal's, the document's) has no end: no input or to-frame part, only the
 *                 frame part.
 *   clickToFrame  from there to this measure's frame callback, the first frame after the click
 *                 (other tasks, and frame callbacks asked for before it: a label's forwarded click
 *                 on its control is one of the tasks)
 *   clickFrame    from that callback to the task posted from it: the frame's style, layout and
 *                 paint, and any task queued before that one
 *   The three add up to `click`. Beside them, the chat histories that drew and committed in that
 *   time (chat-draw-clock.ts): clickChatRender and clickChatCommit.
 * An over-budget line also carries what the browser itself reported of the click (frame-timing.ts):
 * its click event's Event Timing entry, and the long frames from the click to its end.
 * Cheap: a few numbers per click and a frame callback per frame until settled. The samples go
 * into the minute's budget report; a click over either budget logs one `click over budget` line
 * with where its time went, at most MAX_NOTES_PER_MIN a minute. A click the page was hidden
 * during is dropped: a hidden page draws no frames.
 */
import { CLIENT_BUDGETS, type BudgetName, type ClickPart } from '../../../src/core/usage-watch/client-budgets';
import { clientBudgets } from './client-budgets';
import { inputPressedAt } from './input-time';
import { log } from './log';
import { frameCause, markFrameCause } from './frame-cause';
import { chatDrawsBetween } from './chat-draw-clock';
import { readFrameTiming, type FrameSpan } from './frame-timing';
import { fitLine } from './line-fit';
import { MODEL_NAME_PREFIX } from './model-names';

/** A gap between two frames longer than this is work the person could see stall the page. */
export const LONG_FRAME_MS = 50;
/** Settled once this long passes with no long frame. */
export const QUIET_MS = 150;
/** Work still going this long after the click: no settled sample. */
export const CAP_MS = 3_000;
const MAX_NOTES_PER_MIN = 30;

export interface ClickLatencyDeps {
  now: () => number;
  raf: (cb: () => void) => void;
  /**
   * Runs `then` once the frame after now has been drawn (client-budgets.ts): `at` the time then,
   * `frameAt` the time that frame's callbacks ran.
   */
  afterPaint: (then: (at: number, frameAt: number) => void) => void;
  /**
   * Runs `then` with the time at each end of this click's dispatch it sees (watchDispatchEnd: the
   * last is the end); the returned stop ends the watch.
   */
  afterDispatch: (e: ClickEventLike, then: (at: number) => void) => () => void;
  /** A click's paint time and its parts, as one sample (the minute's report). */
  recordClick: (ms: number, parts: Partial<Record<ClickPart, number>>) => void;
  /** The chat histories that drew from `since` and were committed by `until`: how many, and their summed render and commit. */
  chatDraws: (since: number, until: number) => { n: number; renderMs: number; commitMs: number };
  hidden: () => boolean;
  record: (name: BudgetName, ms: number) => void;
  note: (message: string, data: Record<string, unknown>) => void;
  /** Marks a click at `since`; the reader says what ran since (frame-cause.ts), for an over-budget line. */
  cause: (since: number) => () => Record<string, unknown>;
  /**
   * What the browser reported of the click's frames (frame-timing.ts readFrameTiming), for an
   * over-budget line: its click event's own entry, and the long frames from it to its end. Read
   * once the click settled, by when the browser has reported them.
   */
  timing?: (span: FrameSpan) => Record<string, unknown>;
}

export interface ClickEventLike {
  timeStamp: number;
  target: EventTarget | null;
  isTrusted: boolean;
}

export interface ClickLatency {
  onClick(e: ClickEventLike): void;
  /**
   * The interaction the click's own handler started (traceInteraction's name), given the event
   * being handled: only a click event of the measured click names it; the first name wins.
   */
  nameClick(name: string, during: Pick<Event, 'type' | 'timeStamp'> | undefined): void;
  /** The page went hidden: clicks being measured are dropped. */
  noteHidden(): void;
  /**
   * The page went hidden (it may be going away): the count of over-budget lines not logged this
   * minute, if any. Hidden comes before pagehide, so the logger's own page-exit beacon carries it.
   */
  flushNotes(): void;
}

interface Measure {
  t0: number;
  /** What ran since the click, read for its over-budget line. */
  cause: () => Record<string, unknown>;
  /** What was clicked, held until the measure ends (a label's forwarded click is told by it). */
  el: EventTarget | null;
  target: string;
  action?: string;
  paintMs?: number;
  /** When its first frame's callbacks ran. */
  frameAt?: number;
  /** When the click's dispatch ended (afterDispatch), if seen. */
  dispatchedAt?: number;
  /** Its first frame's parts, for its over-budget line. */
  parts?: Partial<Record<ClickPart, number>>;
  /** The last frame seen, and the first frame after the last long one. */
  prevFrame: number;
  busyUntil: number;
  longFrames: number;
  longestFrameMs: number;
  /** A later click started: this one ends at its next frame. */
  cut: boolean;
  ended: boolean;
}

/**
 * The class that names the control best: the longest of its first few (`btn btn-icon
 * session-panel-expand` is the expand key, not a `btn`; `task-row selected` is a task row). Never a
 * class a model wrote in a reply (model-names.ts keeps it as MODEL_NAME_PREFIX plus its text): the reply's words.
 */
function mostSpecificClass(list: string): string {
  let best = '';
  for (const c of list.trim().split(/\s+/).slice(0, 8)) if (/^[\w-]{1,40}$/.test(c) && !c.startsWith(MODEL_NAME_PREFIX) && c.length > best.length) best = c;
  return best;
}

/** The controls a click is on (a dialog or a list is where it is, not what was pressed). */
const CONTROL = 'button,a,input,select,textarea,summary,label,[role="button"],[role="link"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="tab"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="treeitem"]';

/**
 * What was clicked, in a few stable words: the control's tag, role and most specific class, and
 * its parent's class (`button.session-panel-expand < div.session-panel-header-actions`). Never
 * text, a title or an accessible name: those carry the person's own words (a task's title in a
 * row's label); nor a test id, which may carry a row's own name or alias (`host-profile-<alias>`).
 */
export function describeClickTarget(target: EventTarget | null): string {
  let el = target as Element | null;
  if (el && typeof (el as { closest?: unknown }).closest !== 'function') el = (el as unknown as Node).parentElement ?? null;
  if (!el || typeof el.closest !== 'function') return '(none)';
  const control = el.closest(CONTROL) ?? el;
  const cls = mostSpecificClass(control.getAttribute('class') ?? '');
  const role = control.getAttribute('role');
  const own = `${control.tagName.toLowerCase()}${role ? `[${role}]` : ''}${cls ? `.${cls}` : ''}`;
  const parent = control.parentElement;
  const pcls = parent ? mostSpecificClass(parent.getAttribute('class') ?? '') : '';
  return (pcls ? `${own} < ${parent!.tagName.toLowerCase()}.${pcls}` : own).slice(0, 120);
}

/**
 * The parts as the over-budget line shows them, in whole ms: input, to-frame and frame from the
 * rounded running total, so they add up to the line's paintMs as the exact ones add up to it.
 */
export function roundedParts(parts: Partial<Record<ClickPart, number>>): Partial<Record<ClickPart, number>> {
  const out: Partial<Record<ClickPart, number>> = {};
  let at = 0;
  let shown = 0;
  for (const name of ['clickInput', 'clickToFrame', 'clickFrame'] as const) {
    const v = parts[name];
    if (v === undefined) continue;
    at += v;
    out[name] = Math.round(at) - shown;
    shown = Math.round(at);
  }
  if (parts.clickChatRender !== undefined) out.clickChatRender = Math.round(parts.clickChatRender);
  if (parts.clickChatCommit !== undefined) out.clickChatCommit = Math.round(parts.clickChatCommit);
  return out;
}

/**
 * Watches the end of one click's dispatch: a bubbling click listener on each of `at`, inner first.
 * The page's are where React runs the click's handlers (dispatchEndTargets): the kept elements
 * around the click (utils/kept-element.ts: React's handlers inside a kept chain run on the
 * innermost one's own listener), React's root, then the window (after the window's other click
 * listeners). A listener added after React's on the same element runs after its handlers even when
 * one stopped the click's propagation (that stops it only past the element), and after the commit
 * of what they set (a microtask, run before the next listener). Added while the click is in its
 * capture phase, so this dispatch calls them (DOM: a target's listeners are read when the event
 * reaches it). Each calls `then` for this click alone (another event, a click a handler dispatches
 * inside it, is passed over): the last call is the end. One watch at a time: a new one stops the
 * one before, so a click whose propagation stopped leaves no listener behind past the next.
 */
let watching: (() => void) | null = null;
export function watchDispatchEnd(e: Event, then: (at: number) => void, at: ReadonlyArray<EventTarget | null>): () => void {
  watching?.();
  const onEnd = (ev: Event) => { if (ev === e) then(performance.now()); };
  const on = at.filter((t): t is EventTarget => t !== null);
  for (const t of on) t.addEventListener('click', onEnd);
  const stop = () => {
    for (const t of on) t.removeEventListener('click', onEnd);
    if (watching === stop) watching = null;
  };
  watching = stop;
  return stop;
}

/**
 * The attribute every kept element carries (kept-element.ts KEPT_ATTR, held equal in
 * tests/web/click-parts.test.ts): named here so the click record does not import that module and
 * what it imports.
 */
const KEPT_ATTR = 'data-kept';

/** The most kept elements one click is watched on: a chain is a few deep (kept-element.ts createKeptChain). */
const MAX_KEPT = 8;

/**
 * Where the page's click handlers end, inner first: every element around the target that carries
 * KEPT_ATTR (the kept elements, and a few elements that carry the attribute for their own reason,
 * the attachment list and the minimize key: watched too, so the real kept element above one is
 * never missed, and harmless, since the last one heard is the end), React's root, the window.
 */
export function dispatchEndTargets(target: EventTarget | null): Array<EventTarget | null> {
  const out: Array<EventTarget | null> = [];
  const from = target as { closest?: (s: string) => Element | null } | null;
  let kept = from && typeof from.closest === 'function' ? from.closest(`[${KEPT_ATTR}]`) : null;
  while (kept && out.length < MAX_KEPT) {
    out.push(kept);
    kept = kept.parentElement?.closest(`[${KEPT_ATTR}]`) ?? null;
  }
  out.push(document.getElementById('root'), window);
  return out;
}

/**
 * A click's first frame in parts: input, to-frame and frame add up to the paint time; input and
 * to-frame only when the dispatch's end was seen; the chat parts only when a chat drew.
 */
export function clickParts(t0: number, dispatchedAt: number | undefined, frameAt: number, painted: number, chats: { n: number; renderMs: number; commitMs: number }): Partial<Record<ClickPart, number>> {
  const parts: Partial<Record<ClickPart, number>> = {};
  const frame = Math.min(Math.max(frameAt, t0), painted);
  if (dispatchedAt !== undefined && dispatchedAt >= t0 && dispatchedAt <= frame) {
    parts.clickInput = dispatchedAt - t0;
    parts.clickToFrame = frame - dispatchedAt;
  }
  parts.clickFrame = painted - frame;
  if (chats.n > 0) {
    parts.clickChatRender = chats.renderMs;
    parts.clickChatCommit = chats.commitMs;
  }
  return parts;
}

export function createClickLatency(deps: ClickLatencyDeps): ClickLatency {
  let current: Measure | null = null;
  let hiddenAt = -Infinity;
  let noteWindow = -Infinity;
  let notes = 0;
  let suppressed = 0;

  const gone = (m: Measure) => deps.hidden() || hiddenAt >= m.t0;

  /** `settledMs` null: no settle time, because the page never went quiet (capped) or the next click cut it. */
  const note = (m: Measure, settledMs: number | null) => {
    const now = deps.now();
    if (now - noteWindow > 60_000) {
      if (suppressed) deps.note('click over budget (more not logged)', { count: suppressed });
      noteWindow = now;
      notes = 0;
      suppressed = 0;
    }
    if (notes >= MAX_NOTES_PER_MIN) { suppressed++; return; }
    notes++;
    deps.note('click over budget', {
      target: m.target,
      ...(m.action ? { action: m.action } : {}),
      paintMs: Math.round(m.paintMs ?? 0),
      ...(m.parts ? { parts: roundedParts(m.parts) } : {}),
      ...(settledMs !== null ? { settledMs: Math.round(settledMs) } : m.cut ? { cut: true } : { capped: true }),
      budget: { paint: CLIENT_BUDGETS.click, settled: CLIENT_BUDGETS.clickSettled },
      longFrames: m.longFrames,
      longestFrameMs: Math.round(m.longestFrameMs),
      ...m.cause(),
      ...(deps.timing && m.paintMs !== undefined
        ? deps.timing({ t0: m.t0, frameAt: m.frameAt ?? m.t0 + m.paintMs, painted: m.t0 + Math.max(m.paintMs, settledMs ?? 0), inputType: 'click' })
        : {}),
    });
  };

  /** `settledAt` null: the page never went quiet within CAP_MS. */
  const end = (m: Measure, settledAt: number | null) => {
    if (m.ended) return;
    m.ended = true;
    if (current === m) current = null;
    if (gone(m) || m.paintMs === undefined) return;
    // Cut short by the next click: its settle time would read short, so it gives none.
    if (m.cut) { if (m.paintMs > CLIENT_BUDGETS.click) note(m, null); return; }
    const settledMs = settledAt === null ? null : Math.max(m.paintMs, settledAt - m.t0);
    if (settledMs !== null) deps.record('clickSettled', settledMs);
    if (m.paintMs > CLIENT_BUDGETS.click || settledMs === null || settledMs > CLIENT_BUDGETS.clickSettled) note(m, settledMs);
  };

  const frame = (m: Measure) => {
    if (m.ended) return;
    if (gone(m)) { end(m, null); return; }
    const at = deps.now();
    const gap = at - m.prevFrame;
    m.prevFrame = at;
    // One gap longer than the cap is no work of the click's (a modal alert, a sleeping machine).
    if (gap > CAP_MS) { m.ended = true; if (current === m) current = null; return; }
    if (gap > LONG_FRAME_MS) {
      m.longFrames++;
      m.longestFrameMs = Math.max(m.longestFrameMs, gap);
      m.busyUntil = at;
    }
    if (m.cut || at - m.busyUntil >= QUIET_MS) end(m, m.busyUntil);
    else if (at - m.t0 >= CAP_MS) end(m, null);
    else deps.raf(() => frame(m));
  };

  return {
    onClick(e) {
      if (e.isTrusted !== true) return;
      const now = deps.now();
      const t0 = inputPressedAt(e, now);
      // A label's click forwarded to its control comes in the same task: one click.
      const held = current?.el as { control?: unknown } | null | undefined;
      if (current && current.paintMs === undefined && (current.t0 === t0 || (held?.control != null && held.control === e.target))) return;
      if (current) current.cut = true;
      const m: Measure = {
        t0, cause: deps.cause(t0), el: e.target, target: describeClickTarget(e.target),
        prevFrame: now, busyUntil: now, longFrames: 0, longestFrameMs: 0, cut: false, ended: false,
      };
      current = m;
      const stopWatch = deps.afterDispatch(e, (at) => { if (m.paintMs === undefined) m.dispatchedAt = at; });
      deps.afterPaint((painted, frameAt) => {
        stopWatch();
        if (m.ended) return;
        if (gone(m)) { end(m, null); return; }
        m.paintMs = painted - m.t0;
        m.parts = clickParts(m.t0, m.dispatchedAt, frameAt, painted, deps.chatDraws(m.t0, painted));
        deps.recordClick(m.paintMs, m.parts);
        m.frameAt = frameAt;
        if (m.cut) { end(m, painted); return; }
        // The first frame's own work is in the paint number; the settle watch starts after it.
        m.prevFrame = painted;
        m.busyUntil = painted;
        deps.raf(() => frame(m));
      });
    },
    nameClick(name, during) {
      const m = current;
      if (!m || m.paintMs !== undefined || m.action || !during || during.type !== 'click') return;
      if (inputPressedAt(during, deps.now()) === m.t0) m.action = name;
    },
    noteHidden() { hiddenAt = deps.now(); },
    flushNotes() {
      if (suppressed) deps.note('click over budget (more not logged)', { count: suppressed });
      suppressed = 0;
    },
  };
}

let shared: ClickLatency | null = null;

function browserClickLatency(): ClickLatency {
  return createClickLatency({
    now: () => performance.now(),
    raf: (cb) => { requestAnimationFrame(() => cb()); },
    afterPaint: (then) => clientBudgets().afterPaint(then),
    afterDispatch: (e, then) => watchDispatchEnd(e as unknown as Event, then, dispatchEndTargets(e.target)),
    recordClick: (ms, parts) => clientBudgets().recordClick(ms, parts),
    chatDraws: chatDrawsBetween,
    hidden: () => document.visibilityState === 'hidden',
    record: (name, ms) => clientBudgets().record(name, ms),
    note: (message, data) => log.info('budget', message, fitLine(data)),
    // Taken in the document's capture listener, before the app's click handlers (frame-cause.ts queuedMs).
    cause: (since) => { const mark = markFrameCause(since, true); return () => frameCause(mark); },
    timing: readFrameTiming,
  });
}

/** traceInteraction's name for the click whose handler is running, if that click is being measured. */
export function nameClick(name: string): void {
  shared?.nameClick(name, (globalThis as { event?: Event }).event);
}

/** Once, at boot (main.tsx): every click on the page from now on. */
export function initClickLatency(): void {
  if (shared || typeof document === 'undefined') return;
  shared = browserClickLatency();
  const c = shared;
  // Capture on the document: before any handler can stop the click, and before React's own.
  document.addEventListener('click', (e) => c.onClick(e), true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    c.noteHidden();
    c.flushNotes();
  });
}
