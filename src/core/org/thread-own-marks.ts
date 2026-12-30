/**
 * Marks an earlier release left on a card, never part of a read: those of the reads that graded a card (removed
 * 2026-12-27) and that placed or described one (removed 2026-12-28). A card in the database keeps them until
 * it is next written.
 */
const OWN_MARKS: ReadonlySet<string> = new Set(['describeWas', 'layersRead', 'fullTold', 'askRead',
  // Kept for good and never drawn: what a question said before its words were put otherwise (ask-wordings.ts).
  'wordings',
  // Read by the store alone (report-said.ts worded).
  'askedOver']);

/**
 * `body` without any card's OWN_MARKS (the /api/v1 thread reads and the agents' thread_get and
 * thread_list, which read through them). Copies only what holds one; never changes `body` (readers
 * share one parse of a node). Pure.
 */
export function withoutOwnMarks<T>(body: T): T {
  return strip(body) as T;
}

function strip(v: unknown): unknown {
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => { const y = strip(x); if (y !== x) changed = true; return y; });
    return changed ? out : v;
  }
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return v;
  let out: Record<string, unknown> | null = null;
  for (const [k, x] of Object.entries(v)) {
    if (OWN_MARKS.has(k)) { out ??= { ...(v as Record<string, unknown>) }; delete out[k]; continue; }
    const y = strip(x);
    if (y !== x) { out ??= { ...(v as Record<string, unknown>) }; out[k] = y; }
  }
  return out ?? v;
}
