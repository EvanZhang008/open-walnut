/**
 * What the kept Threads views hold (node-view.ts `kept`), for the memory ledger.
 *
 * A kept view keeps its list's id, never the task list itself (2026-12-16: views that kept their
 * lists chained every later list), the rows around its node and the view. The rows are the task
 * store's own frozen rows, shared with it, so only the arrays that point at them count here (8 bytes
 * a slot) besides the views. The estimate runs on the event loop at each sample, so it walks up to
 * SAMPLE_VIEWS views and scales them to all.
 */
import type { Task } from '../types.js';
import { addShape, shapeOf, shapeBytes, type HeapShape } from '../observability/memory-shape.js';

export interface KeptViewLike {
  view: unknown;
  usedAt: number;
  inputs: {
    /** A view no longer keeps its whole list (node-view.ts keeps its id); absent then. */
    all?: readonly Task[] | null;
    around?: readonly Task[];
    personAt?: { tasks: readonly Task[] };
  };
}

const SAMPLE_VIEWS = 32;

export interface KeptViewsReading { entries: number; objects: number; bytes: number; lists: number }

export function keptViewsReading(kept: ReadonlyMap<string, KeptViewLike>): KeptViewsReading {
  const n = kept.size;
  if (n === 0) return { entries: 0, objects: 0, bytes: 0, lists: 0 };
  const lists = new Set<readonly Task[]>();
  for (const k of kept.values()) {
    if (k.inputs.all) lists.add(k.inputs.all);
    if (k.inputs.around) lists.add(k.inputs.around);
    if (k.inputs.personAt) lists.add(k.inputs.personAt.tasks);
  }
  // The views themselves, the first SAMPLE_VIEWS scaled to all of them.
  const views: HeapShape = { chars: 0, objects: 0, bytes: 0 };
  let walked = 0;
  for (const k of kept.values()) {
    if (walked >= SAMPLE_VIEWS) break;
    addShape(views, shapeOf(k.view, 4, 1500));
    walked++;
  }
  const shape: HeapShape = { chars: 0, objects: n * 3, bytes: 0 };
  addShape(shape, views, n / walked);
  let slots = 0;
  for (const list of lists) slots += list.length;
  shape.objects += lists.size;
  shape.bytes += slots * 8;
  return { entries: n, objects: Math.round(shape.objects), bytes: shapeBytes(shape), lists: lists.size };
}
