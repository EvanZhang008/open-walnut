/**
 * How much text crossed each wire of this server, over the last WIRE_TEXT_WINDOW_MS.
 *
 * Why (2026-12-06): the Mac server's peaks (3 to 4 GB) sit in the JS engine's own
 * allocator, mostly strings not yet collected, while the files it reads as JSON
 * (json-io.ts) and the frames it sends the browser (ws traffic) move only tens of MB
 * an hour. The other sources of big strings had no meter: frames its daemon links bring
 * (each one JSON.parse'd here), frames it sends them (each one a JSON.stringify), the
 * session channel's frames, and the bodies of its HTTP answers. Each is noted here at
 * the one place it is parsed or serialized, and the memory ledger's burst and sample
 * lines name the wires and labels that moved the most text.
 *
 * Units: the link wires count characters (a string's length), http-out counts bytes (its
 * content-length). Either is the size of a string this server built or parsed.
 *
 * Cheap and bounded: one map update per frame into a one-minute bucket, at most
 * MAX_LABELS labels a bucket (the rest count under `other`).
 */

import { registerBurstContext, registerMemoryHolder, registerSampleNote } from './memory-ledger.js';

export const WIRE_TEXT_WINDOW_MS = 10 * 60_000;
const BUCKET_MS = 60_000;
export const MAX_LABELS = 400;

export type Wire = 'daemon-in' | 'daemon-out' | 'channel-in' | 'http-out';

interface Tally { n: number; chars: number }
interface Bucket { start: number; by: Map<string, Tally> }
const buckets: Bucket[] = [];

/** One frame or body of `chars` characters on `wire`, under `label` (a host and a command, a route). */
export function noteWireText(wire: Wire, label: string, chars: number, now = Date.now()): void {
  if (!(chars > 0)) return;
  const start = now - (now % BUCKET_MS);
  let bucket = buckets[buckets.length - 1];
  if (!bucket || bucket.start !== start) {
    bucket = { start, by: new Map() };
    buckets.push(bucket);
    while (buckets.length > 0 && now - buckets[0]!.start > WIRE_TEXT_WINDOW_MS + BUCKET_MS) buckets.shift();
  }
  let key = `${wire} ${label}`;
  if (!bucket.by.has(key) && bucket.by.size >= MAX_LABELS) key = `${wire} other`;
  const t = bucket.by.get(key);
  if (t) { t.n += 1; t.chars += chars; } else bucket.by.set(key, { n: 1, chars });
}

export interface WireTextRow { wire: string; label: string; n: number; mb: number }

/** The wires and labels that moved the most text in the window, biggest first. */
export function wireTextTop(limit = 12, now = Date.now()): WireTextRow[] {
  const by = new Map<string, Tally>();
  for (const b of buckets) {
    if (b.start + BUCKET_MS <= now - WIRE_TEXT_WINDOW_MS) continue;
    for (const [k, t] of b.by) {
      const s = by.get(k);
      if (s) { s.n += t.n; s.chars += t.chars; } else by.set(k, { n: t.n, chars: t.chars });
    }
  }
  return [...by]
    .sort((a, b) => b[1].chars - a[1].chars)
    .slice(0, limit)
    .map(([k, t]) => {
      const at = k.indexOf(' ');
      return { wire: k.slice(0, at), label: k.slice(at + 1), n: t.n, mb: Math.round((t.chars / 1048576) * 10) / 10 };
    });
}

/** Each wire's total in the window, in MB. */
export function wireTextTotals(now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of buckets) {
    if (b.start + BUCKET_MS <= now - WIRE_TEXT_WINDOW_MS) continue;
    for (const [k, t] of b.by) {
      const wire = k.slice(0, k.indexOf(' '));
      out[wire] = (out[wire] ?? 0) + t.chars;
    }
  }
  for (const k of Object.keys(out)) out[k] = Math.round((out[k]! / 1048576) * 10) / 10;
  return out;
}

registerBurstContext('wireText', () => ({ totals: wireTextTotals(), top: wireTextTop(12) }));
registerSampleNote('wireTop', () => wireTextTop(5).map((r) => `${r.wire}:${r.label}=${r.n}/${r.mb}MB`).join(' '));

registerMemoryHolder({
  name: 'wire-text.buckets',
  budgetBytes: 4 * 1048576,
  read: () => {
    let entries = 0;
    for (const b of buckets) entries += b.by.size;
    return { entries, bytes: entries * 96 };
  },
});

export function _resetWireTextForTesting(): void {
  buckets.length = 0;
}
