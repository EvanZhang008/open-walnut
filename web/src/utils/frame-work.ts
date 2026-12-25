/**
 * What a slow frame's longest script was really doing, for an over-budget line: the socket events
 * and answers (`wsEvents`) and the API answers (`apiAnswers`) the page handled during the measure,
 * each with its count and time, the few longest.
 *
 * 2026-12-25: most slow sends of a day named the socket's `onmessage` as their longest script, and
 * many slow keys the code after an API answer's `JSON.parse`: the browser names a script by where it
 * was entered, so nothing said which event, or which route's answer.
 *
 * Each is noted as it is handled: one slot of a fixed ring, read only as a line is written. Its time
 * is its own handler's, and where the browser reports long frames, up to the end of the script it
 * began in: what waits on an answer runs in the promise steps after the handler, which only the
 * browser's script covers. With no such report (WebKit) those steps are not in it.
 *
 * Names from the code only: an event the page listens for by its kind, a method the page calls
 * (api/rpc-methods.ts), else `other`; a route as the server's template for it (src/lib/route-header.ts),
 * else `unnamed`. Never an id, a title, a path or a parameter's value (rules: line-fields.ts).
 */
type WorkKind = 'event' | 'rpc' | 'api';
interface Work { kind: WorkKind; name: string; at: number; end: number }

/** Fixed, so a page left open holds no more: a long measure under a busy socket may lose its first ones. */
const RING = 512;
const TOP = 3;
/** Less than this in all explains no slow frame. */
const MIN_MS = 5;

const EVENT = '[a-z]+(?:-[a-z]+)*(?::[a-z]+(?:-[a-z]+)*)?';
const ROUTE = '(?:GET|POST|PUT|PATCH|DELETE) (?:unnamed|/[A-Za-z0-9_\\-/:.*]{1,160})';
const TOLD = ' x\\d+ \\(\\d+ms\\)$';
/** Every item of the two fields (line-fields.ts). */
export const WS_EVENT = new RegExp(`^(?:rpc )?${EVENT}${TOLD}`);
export const API_ANSWER = new RegExp(`^${ROUTE}${TOLD}`);
const EVENT_NAME = new RegExp(`^${EVENT}$`);
const ROUTE_NAME = new RegExp(`^${ROUTE}$`);

const works: Work[] = [];
let next = 0;

/** One socket frame or API answer handled from `at` to `end` (performance.now()). `name`: see the header. */
export function noteWork(kind: WorkKind, name: string, at: number, end: number): void {
  works[next] = { kind, name, at, end };
  next = (next + 1) % RING;
}

/** A script the browser reported: its start and its end, the promise steps after it included. */
export type ScriptSpan = readonly [start: number, end: number];

/**
 * An event's kind: its first two words. A name with a third is made with a value (a terminal's
 * `terminal:data:<key>`, its key holding a session's id), and what is said of it stops before that.
 * Every name the page listens for has its value there or none (guard: tests/web/frame-work.test.ts).
 */
const kindOf = (name: string): string => name.split(':', 2).join(':');

function told(work: Work): string {
  if (work.kind === 'api') return ROUTE_NAME.test(work.name) ? work.name : `${/^(?:GET|POST|PUT|PATCH|DELETE)(?= )/.exec(work.name)?.[0] ?? 'GET'} unnamed`;
  const name = kindOf(work.name);
  return `${work.kind === 'rpc' ? 'rpc ' : ''}${EVENT_NAME.test(name) ? name : 'other'}`;
}

/** The longest few as `name x<count> (<ms>ms)`, the longest first. */
function longest(list: Array<{ name: string; ms: number }>): string[] {
  const by = new Map<string, { n: number; ms: number }>();
  for (const { name, ms } of list) {
    const sum = by.get(name) ?? { n: 0, ms: 0 };
    sum.n++;
    sum.ms += ms;
    by.set(name, sum);
  }
  return [...by].filter(([, s]) => s.ms >= MIN_MS).sort((a, b) => b[1].ms - a[1].ms).slice(0, TOP)
    .map(([name, s]) => `${name} x${s.n} (${Math.round(s.ms)}ms)`);
}

/** What was handled between `from` and `to`, with `scripts` the browser reported then: only the fields that hold something. */
export function workFields(from: number, to: number, scripts: readonly ScriptSpan[]): Record<string, unknown> {
  const seen = works.filter((w) => w.at <= to).sort((a, b) => a.at - b.at);
  const ws: Array<{ name: string; ms: number }> = [];
  const api: Array<{ name: string; ms: number }> = [];
  seen.forEach((w, i) => {
    const script = scripts.find(([start, end]) => w.at >= start && w.at <= end);
    // Two in one script: the first one's time ends where the second begins.
    const end = script ? Math.max(w.end, Math.min(script[1], seen[i + 1]?.at ?? Infinity)) : w.end;
    if (end < from) return;
    (w.kind === 'api' ? api : ws).push({ name: told(w), ms: end - w.at });
  });
  const wsEvents = longest(ws);
  const apiAnswers = longest(api);
  return { ...(wsEvents.length ? { wsEvents } : {}), ...(apiAnswers.length ? { apiAnswers } : {}) };
}

/** Tests only. */
export function resetFrameWorkForTests(): void { works.length = 0; next = 0; }
