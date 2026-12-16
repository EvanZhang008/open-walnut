/**
 * Cheap estimates of what a cache holds on the JS heap: the characters of its strings and the
 * number of heap cells (objects, arrays, Map/Set entries, strings) it keeps alive.
 *
 * Why objects too (2026-12-16): a heap census of the Mac's server at 3.3 GB live counted 12.3M plain
 * objects, 4.5M strings and 1.9M arrays, while the ledger's holders, which counted characters only,
 * stayed flat at 500 to 600 MB. A parsed record is mostly cells, not text: a holder that counts only
 * its characters says a few MB for a structure that holds hundreds.
 *
 * Self-contained (no imports): the session daemon's memory reading uses it too (daemon-memory.ts),
 * and the daemon's build hashes this file (scripts/build-daemon.sh SOURCES).
 */

/** What one cell costs, roughly: a JSC object header and a few inline slots (an estimate, errs high). */
export const OBJECT_BYTES = 64;

export interface HeapShape {
  /** String characters (two bytes each, as the ledger counts them). */
  chars: number;
  /** Heap cells: objects, arrays, Map and Set entries, strings. */
  objects: number;
  /** Bytes of binary buffers (typed arrays, Buffers). */
  bytes: number;
}

export const EMPTY_SHAPE: Readonly<HeapShape> = Object.freeze({ chars: 0, objects: 0, bytes: 0 });

/** A shape in bytes: buffers, two bytes a character, OBJECT_BYTES a cell. */
export function shapeBytes(s: HeapShape): number {
  return Math.round(s.bytes + s.chars * 2 + s.objects * OBJECT_BYTES);
}

export function addShape(into: HeapShape, s: HeapShape, times = 1): HeapShape {
  into.chars += s.chars * times;
  into.objects += s.objects * times;
  into.bytes += s.bytes * times;
  return into;
}

/** Children walked per container; a bigger one is sampled evenly and scaled back up. */
const SAMPLE = 16;

function isPlain(v: object): boolean {
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/**
 * The shape of `value`, `depth` levels down, at most `visits` cells walked. Descends into arrays,
 * plain objects, Maps and Sets only: a class instance (a process, a timer, a socket) counts as one
 * cell, so a walk never wanders into what the record merely points at. Shared values are counted at
 * each reference, so the estimate errs high. Property names are not counted (they are shared).
 */
export function shapeOf(value: unknown, depth = 4, visits = 4000): HeapShape {
  const out: HeapShape = { chars: 0, objects: 0, bytes: 0 };
  walk(value, depth, { left: visits }, out);
  return out;
}

function walk(v: unknown, depth: number, budget: { left: number }, out: HeapShape): void {
  if (typeof v === 'string') { out.chars += v.length; out.objects++; return; }
  if (v === null || typeof v !== 'object') return;
  out.objects++;
  if (ArrayBuffer.isView(v)) { out.bytes += v.byteLength; return; }
  if (--budget.left < 0 || depth <= 0) return;
  if (Array.isArray(v)) { sampled(v.length, (i) => v[i], depth, budget, out); return; }
  if (v instanceof Map) {
    out.objects += v.size;
    sampledIter(v.size, v.entries(), (e) => [e[0], e[1]], depth, budget, out);
    return;
  }
  if (v instanceof Set) {
    out.objects += v.size;
    sampledIter(v.size, v.values(), (e) => [e], depth, budget, out);
    return;
  }
  if (!isPlain(v)) return;
  const keys = Object.keys(v);
  sampled(keys.length, (i) => (v as Record<string, unknown>)[keys[i]!], depth, budget, out);
}

function sampled(n: number, at: (i: number) => unknown, depth: number, budget: { left: number }, out: HeapShape): void {
  if (n === 0) return;
  const step = n <= SAMPLE ? 1 : n / SAMPLE;
  const part: HeapShape = { chars: 0, objects: 0, bytes: 0 };
  let walked = 0;
  for (let x = 0; x < n && budget.left > 0; x += step) {
    walk(at(Math.floor(x)), depth - 1, budget, part);
    walked++;
  }
  scale(part, walked, n, out);
}

function sampledIter<T>(n: number, it: Iterator<T>, parts: (e: T) => unknown[], depth: number, budget: { left: number }, out: HeapShape): void {
  if (n === 0) return;
  // The first SAMPLE entries, scaled to all: a Map or Set cannot skip ahead, and stepping through the
  // rest to space the sample out would make each read as long as the container.
  const part: HeapShape = { chars: 0, objects: 0, bytes: 0 };
  let walked = 0;
  for (let r = it.next(); !r.done && budget.left > 0 && walked < SAMPLE; r = it.next()) {
    for (const p of parts(r.value)) walk(p, depth - 1, budget, part);
    walked++;
  }
  scale(part, walked, n, out);
}

/** `part` was walked over `walked` of `n` children: scale it to all of them (none walked: one cell each). */
function scale(part: HeapShape, walked: number, n: number, out: HeapShape): void {
  if (walked === 0) { out.objects += n; return; }
  addShape(out, part, n / walked);
  out.chars = Math.round(out.chars);
  out.objects = Math.round(out.objects);
  out.bytes = Math.round(out.bytes);
}

/**
 * Heap cells a JSON text becomes once parsed, counted in one pass with no allocation: one per object
 * and array, one per string (keys included, so it errs high). For a cache that holds parsed answers
 * and measured them as text anyway.
 */
export function jsonCellCount(text: string): number {
  let cells = 0;
  let quotes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 123 || c === 91) cells++; // { [
    else if (c === 34 && text.charCodeAt(i - 1) !== 92) quotes++; // " not escaped
  }
  return cells + (quotes >> 1);
}

/**
 * Characters of every string reachable from `value` (arrays and plain objects, `depth`
 * levels down): an estimate of a record cache's text, one pass, no allocation.
 */
export function stringCharsOf(value: unknown, depth = 4): number {
  if (typeof value === 'string') return value.length;
  if (depth <= 0 || value === null || typeof value !== 'object') return 0;
  let n = 0;
  if (Array.isArray(value)) {
    for (const v of value) n += stringCharsOf(v, depth - 1);
    return n;
  }
  for (const k in value as Record<string, unknown>) {
    n += k.length + stringCharsOf((value as Record<string, unknown>)[k], depth - 1);
  }
  return n;
}

/**
 * stringCharsOf over every `step`-th row, scaled back up: a record cache of thousands of rows is
 * estimated in a fraction of a full walk (the sample runs on the event loop every 10 min).
 */
export function sampledStringChars(rows: readonly unknown[] | null | undefined, step = 8): number {
  if (!rows || rows.length === 0) return 0;
  if (rows.length <= step * 4) return stringCharsOf(rows as unknown[]);
  let n = 0;
  let seen = 0;
  for (let i = 0; i < rows.length; i += step) { n += stringCharsOf(rows[i], 3); seen++; }
  return Math.round((n / seen) * rows.length);
}
