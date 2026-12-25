/**
 * The timer a slow script began in when the work came after its callback returned (`afterTimers` on
 * an over-budget line). `await new Promise((r) => setTimeout(r, 0))` runs the browser's own `resolve`
 * for no time at all, and the code that awaited it then runs in the same script: the callback's own
 * clock (trace-dispatchers.ts) sees nothing, and the browser names the script by that clock's wrapper.
 *
 * 2026-12-25: a day's slow keys held long timer scripts, and not one of those lines named a callback.
 *
 * Said by its delay and where it is: a callback with code of its own by the start of that code, its
 * string literals emptied; a bare `resolve` by where it was set, as places in the app's own bundle
 * files (the nearest callers, looked up in that build's files). No callback is given a name for it.
 *
 * Only where the browser reports long frames: only its script covers what runs after the callback.
 * Each timer that runs takes one slot of a small ring, which holds its callback until later timers
 * took its place. A bare `resolve` also keeps the stack it was set on, which the engine writes out
 * only when it is read: as a line is written.
 */
import type { ScriptSpan } from './frame-work';

interface TimerRun { kind: string; cb: unknown; from?: Error; at: number; own: number }

const RING = 64;
const TOP = 2;
/** Work after the callback this long can hold a frame (frame-cause.ts CAUSE_CALLBACK_MS). */
const MIN_AFTER_MS = 30;
const PLACES = 3;
/** wrapCallback and the dispatcher that called it (trace-dispatchers.ts): the first frames of every such stack. */
const OWN_FRAMES = 2;

const PLACE = '[\\w.-]{1,80}\\.m?js:\\d+:\\d+';
const CODE = "(?:[^\"'`]|''){1,60}";
/** Every item of the field (line-fields.ts). */
export const AFTER_TIMER = new RegExp(`^(?:timeout|interval)\\(\\d+\\) (?:@${PLACE}(?:<${PLACE}){0,${PLACES - 1}}|resolve|${CODE}) \\(\\d+ms\\)$`);

const runs: TimerRun[] = [];
let next = 0;

/** A timer's callback is about to run: the slot says how long it took itself once that is known. */
export function noteTimerRun(kind: string, cb: unknown, from: Error | undefined, at: number): TimerRun {
  const run: TimerRun = { kind, cb, from, at, own: 0 };
  runs[next] = run;
  next = (next + 1) % RING;
  return run;
}

/** A promise's own `resolve` (or another function of the engine's): it has no code to be told by. */
export function isBareResolve(cb: unknown): boolean {
  // Its name and its one argument first: nearly every callback is told apart with no source read.
  const f = cb as { name?: string; length?: number };
  return f.name === '' && f.length === 1 && Function.prototype.toString.call(cb).includes('[native code]');
}

function placesOf(stack: string, origin: string): string | undefined {
  const lines = stack.split('\n').filter((l) => /:\d+:\d+\)?$/.test(l)).slice(OWN_FRAMES);
  const places: string[] = [];
  for (const line of lines) {
    const at = line.indexOf(`${origin}/assets/`);
    const place = at < 0 ? null : /^([\w.-]{1,80}\.m?js:\d+:\d+)\)?$/.exec(line.slice(at + origin.length + '/assets/'.length))?.[1];
    if (place) places.push(place);
    if (places.length === PLACES) break;
  }
  return places.length ? `@${places.join('<')}` : undefined;
}

function codeOf(cb: unknown): string {
  const src = String(cb).replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|$)/g, "''").replace(/\s+/g, ' ').slice(0, 60);
  return new RegExp(`^${CODE}$`).test(src) ? src : src.replace(/["'`]/g, '') || 'resolve';
}

function told(run: TimerRun): string {
  const [, kind = 'timeout', delay = ''] = /^(\w+)\((.*)\)$/.exec(run.kind) ?? [];
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin ?? '';
  const who = isBareResolve(run.cb) ? (run.from?.stack && placesOf(run.from.stack, origin)) || 'resolve' : codeOf(run.cb);
  return `${kind}(${Math.max(0, Math.round(Number(delay)) || 0)}) ${who}`;
}

/** The timers whose scripts went on after their callbacks between `from` and `to`, the longest first. */
export function afterTimerFields(from: number, to: number, scripts: readonly ScriptSpan[]): Record<string, unknown> {
  const over = runs.flatMap((run) => {
    const script = run.at <= to ? scripts.find(([start, end]) => run.at >= start && run.at <= end) : undefined;
    const ms = script ? script[1] - run.at : 0;
    return script && script[1] >= from && ms - run.own >= MIN_AFTER_MS ? [{ run, ms }] : [];
  }).sort((a, b) => b.ms - a.ms).slice(0, TOP);
  return over.length ? { afterTimers: over.map(({ run, ms }) => `${told(run)} (${Math.round(ms)}ms)`) } : {};
}

/** Tests only. */
export function resetTimerRunsForTests(): void { runs.length = 0; next = 0; }
