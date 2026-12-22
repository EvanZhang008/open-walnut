/**
 * Input-latency monitor: measures what "typing feels laggy" actually is.
 *
 * For every keystroke into an editable element it records two numbers, both
 * anchored at the OS event time (`event.timeStamp` is the hardware timestamp
 * in WebKit and Chromium, so the UI-process → page-process hop the Mac app
 * adds is INSIDE the measurement, not hidden from it):
 *
 *   queueMs: OS event → our keydown handler ran (how long the key waited)
 *   paintMs: OS event → the next animation frame (when the glyph could show)
 *
 * Windows of 30s are summarised as p50/p95/max and the count of keystrokes over
 * FELT_MS, and logged through the standard forwarder as `[perf] input latency`
 * with `client: 'mac-app' | 'browser'`, so one grep compares the two clients
 * typing into the same server (`walnut-logs.sh desktop` prints both). A window
 * is logged when it is slow, and once every REPORT_QUIET_MS regardless, so a
 * healthy baseline is always on file to compare a bad one against.
 *
 * The same keydown hook feeds the key speed budget (client-budgets.ts): a key whose `input`
 * changed its box's value, from the keydown's time to the frame that shows it, drawn. A key over
 * that budget says where its time went (keyDetail): its class (a character, Enter, Backspace, an
 * input method's key; never the key itself) and its parts, which add up to its time with the
 * line's `frame`:
 *   delay     its time stamp to the document's capture listener for its keydown (the wait before
 *             the app's handlers, and the window's own capturing keydown listeners, which run
 *             before it: the mention and file popups')
 *   handlers  from there to the end of its `input` dispatch (a bubbling listener on the window, after
 *             React's own, and after React's commit of what they set: a synchronous update commits
 *             in the microtask after React's listener); missing when a handler stopped the input's
 *             propagation, and then toFrame starts at the keydown's listener
 *   toFrame   from there to the frame callback that drew it (other tasks, earlier frame callbacks)
 *   frame     (on the line beside them, client-budgets.ts) from that frame callback to the task it
 *             posted: the frame's style, layout and paint, and also the frame callbacks asked for
 *             after it and any task the engine runs before that task (Chromium runs an expired
 *             timer there, after the frame is drawn: then `eventTiming.presented` is well under `ms`)
 * Per key that is a class from a few comparisons and one more clock read: no DOM read, no work.
 *
 * Why: on 2026-09-02 the Mac app felt laggy while Chrome on the same server
 * was smooth, and there was no number anywhere for either. Profiling the app
 * process caught it idle: passive sampling misses latency the user feels.
 */
import { inMacApp } from './mac-app';
import { clientBudgets, type MeasureDetail } from './client-budgets';
import { isImeKey } from './ime-key';

const WINDOW_MS = 30_000;
/** Above this a keystroke is visibly late. */
const FELT_MS = 100;
/** Log a window as slow when its p95 passes this or any key passed FELT_MS×2. */
const SLOW_P95_MS = 50;
/** Always log at least one window per this interval when typing happened. */
const REPORT_QUIET_MS = 5 * 60_000;
const MIN_KEYS_FOR_REPORT = 5;

export type InputClient = 'mac-app' | 'browser';

/** The Mac app's WKWebView exposes its native bridges; a browser never does. */
export function detectInputClient(w: Window = window): InputClient {
  return inMacApp(w) ? 'mac-app' : 'browser';
}

export interface LatencyWindow {
  n: number;
  p50: number;
  p95: number;
  max: number;
  /** Keystrokes over FELT_MS. */
  slow: number;
  queueP95: number;
}

/** Pure aggregation, so the rule is testable without a DOM or a clock. */
export function summarize(paint: number[], queue: number[]): LatencyWindow {
  const sorted = [...paint].sort((a, b) => a - b);
  const q = [...queue].sort((a, b) => a - b);
  const pick = (arr: number[], p: number) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0;
  return {
    n: sorted.length,
    p50: Math.round(pick(sorted, 0.5)),
    p95: Math.round(pick(sorted, 0.95)),
    max: Math.round(sorted[sorted.length - 1] ?? 0),
    slow: sorted.filter((v) => v > FELT_MS).length,
    queueP95: Math.round(pick(q, 0.95)),
  };
}

export function isSlowWindow(w: LatencyWindow): boolean {
  return w.p95 > SLOW_P95_MS || w.max > FELT_MS * 2;
}

/** A key by its class: never which character. */
export const KEY_CLASSES = ['char', 'enter', 'backspace', 'delete', 'ime', 'shortcut', 'other'] as const;
export type KeyClass = (typeof KEY_CLASSES)[number];

export function keyClass(e: { key?: string; isComposing?: boolean; keyCode?: number; ctrlKey?: boolean; metaKey?: boolean }): KeyClass {
  if (isImeKey({ isComposing: e.isComposing === true, keyCode: e.keyCode })) return 'ime';
  if (e.ctrlKey || e.metaKey) return 'shortcut';
  const key = typeof e.key === 'string' ? e.key : '';
  if (key === 'Enter') return 'enter';
  if (key === 'Backspace') return 'backspace';
  if (key === 'Delete') return 'delete';
  // One character (an astral one is two code units).
  return key.length === 1 || (key.length === 2 && key.codePointAt(0)! > 0xffff) ? 'char' : 'other';
}

/** One key into a box, for the key budget: its own time, when its keydown was first handled, its class, and the end of its input's dispatch once seen. */
export interface KeyStart { at: number; handledAt: number; kind: KeyClass; dispatchedAt?: number }

/** A key's fields on its over-budget line: its class and parts (the header), in whole ms adding up as the exact ones do. */
export function keyDetail(k: KeyStart): MeasureDetail {
  return (painted, frameAt) => {
    const frame = Math.min(Math.max(frameAt, k.at), painted);
    const handled = Math.min(Math.max(k.handledAt, k.at), frame);
    const ends: Array<[string, number]> = [['delay', handled]];
    if (k.dispatchedAt !== undefined && k.dispatchedAt >= handled && k.dispatchedAt <= frame) ends.push(['handlers', k.dispatchedAt]);
    ends.push(['toFrame', frame]);
    const parts: Record<string, number> = {};
    let shown = 0;
    for (const [name, t] of ends) { const v = Math.round(t - k.at); parts[name] = v - shown; shown = v; }
    return { key: k.kind, parts };
  };
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable === true;
}

export interface InputLatencyDeps {
  now: () => number;
  raf: (cb: () => void) => void;
  report: (summary: LatencyWindow & { client: InputClient; url: string; reason: 'slow' | 'periodic' }) => void;
  client: InputClient;
  target: Pick<Document, 'addEventListener' | 'removeEventListener'>;
  /** Where an input's dispatch ends: a bubbling listener here runs after the page's own (the window). */
  endTarget: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  /**
   * A key changed its box's value (the `input` event after its keydown): the key speed budget
   * (client-budgets.ts) from the keydown's own time to the frame that shows it, drawn. Its
   * `dispatchedAt` is filled in when its input's dispatch ends, after this call.
   */
  keyShown: (key: KeyStart) => void;
}

export function initInputLatencyMonitor(overrides: Partial<InputLatencyDeps> = {}): () => void {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return () => {};
  // Defaults resolved lazily: a test that injects every dep must not need a DOM.
  const deps: InputLatencyDeps = {
    now: overrides.now ?? (() => performance.now()),
    raf: overrides.raf ?? ((cb) => window.requestAnimationFrame(cb)),
    report: overrides.report ?? ((s) => {
      const { reason, ...rest } = s;
      // console.info → browser-logger → server log (subsystem=browser, [perf] prefix).
      (reason === 'slow' ? console.warn : console.info)('[perf] input latency', rest);
    }),
    client: overrides.client ?? detectInputClient(),
    target: overrides.target ?? document,
    endTarget: overrides.endTarget ?? (typeof window.addEventListener === 'function' ? window : { addEventListener: () => {}, removeEventListener: () => {} }),
    keyShown: overrides.keyShown ?? ((k) => clientBudgets().start('key', k.at, keyDetail(k)).done()),
  };
  // The last keydown in an editable, until its `input` (or the next key) takes it.
  let pendingKey: { target: EventTarget | null; at: number; handledAt: number; kind: KeyClass } | null = null;
  // The input event a key's measure waits to see the end of, and that key.
  let dispatching: { e: Event; key: KeyStart } | null = null;

  let paint: number[] = [];
  let queue: number[] = [];
  let windowStart = deps.now();
  let lastReport = deps.now();

  const flush = (t: number) => {
    if (paint.length >= MIN_KEYS_FOR_REPORT) {
      const summary = summarize(paint, queue);
      const slow = isSlowWindow(summary);
      if (slow || t - lastReport >= REPORT_QUIET_MS) {
        deps.report({ ...summary, client: deps.client, url: safePath(), reason: slow ? 'slow' : 'periodic' });
        lastReport = t;
      }
    }
    paint = [];
    queue = [];
    windowStart = t;
  };

  const onKeyDown = (e: Event) => {
    pendingKey = null;
    if (!isEditable(e.target)) return;
    const t0 = e.timeStamp;
    const handled = deps.now();
    // A timeStamp from a different clock (older engines) would produce garbage;
    // anything negative or over a minute is not a keystroke we can time.
    const q = handled - t0;
    if (!(q >= 0 && q < 60_000)) return;
    const key = { target: e.target, at: t0, handledAt: handled, kind: keyClass(e as KeyboardEvent) };
    pendingKey = key;
    deps.raf(() => {
      // A key's own input comes before its frame: a key with none by now (Enter that sends, an
      // arrow, Esc) has nothing to show, and a later input is not its.
      if (pendingKey === key) pendingKey = null;
      const painted = deps.now();
      queue.push(q);
      paint.push(painted - t0);
      if (painted - windowStart >= WINDOW_MS) flush(painted);
    });
  };

  // Only a key that changed the value counts for the key budget (an arrow or a shortcut changes
  // nothing to show), once: an IME's several inputs for one key are that one key. An input the
  // page made itself (a shortcut's inserted text, execCommand from code) is no key's.
  const onInput = (e: Event) => {
    const key = pendingKey;
    if (!key || key.target !== e.target || e.isTrusted !== true) return;
    pendingKey = null;
    const shown: KeyStart = { at: key.at, handledAt: key.handledAt, kind: key.kind };
    dispatching = { e, key: shown };
    deps.keyShown(shown);
  };
  const onInputEnd = (e: Event) => {
    if (dispatching?.e !== e) return;
    dispatching.key.dispatchedAt = deps.now();
    dispatching = null;
  };

  deps.target.addEventListener('keydown', onKeyDown, true);
  deps.target.addEventListener('input', onInput, true);
  deps.endTarget.addEventListener('input', onInputEnd);
  return () => {
    deps.target.removeEventListener('keydown', onKeyDown, true);
    deps.target.removeEventListener('input', onInput, true);
    deps.endTarget.removeEventListener('input', onInputEnd);
  };
}

function safePath(): string {
  try { return window.location.pathname; } catch { return ''; }
}
