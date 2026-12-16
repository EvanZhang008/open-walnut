/**
 * What the kept Threads views hold (node-view.ts `kept`), for the memory ledger.
 *
 * A kept view pins what it was computed from: the task store's list it read rows on (each task
 * write replaces that list, so views of different moments pin different lists), the rows around
 * the node, and the view itself. Rows a newer list shares cost nothing more; a row only an older
 * list still holds (a task written since) is held by these views alone. The estimate, on the event
 * loop at each sample, so sampled: up to SAMPLE_VIEWS views walked, up to ROWS_PER_LIST rows of each
 * distinct pinned list checked against the newest one.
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
const ROWS_PER_LIST = 128;

export interface KeptViewsReading { entries: number; objects: number; bytes: number; lists: number; staleRows: number }

export function keptViewsReading(kept: ReadonlyMap<string, KeptViewLike>): KeptViewsReading {
  const n = kept.size;
  if (n === 0) return { entries: 0, objects: 0, bytes: 0, lists: 0, staleRows: 0 };
  const lists = new Set<readonly Task[]>();
  let newest: KeptViewLike | undefined;
  for (const k of kept.values()) {
    if (k.inputs.all) lists.add(k.inputs.all);
    if (k.inputs.around) lists.add(k.inputs.around);
    if (k.inputs.personAt) lists.add(k.inputs.personAt.tasks);
    if (!newest || k.usedAt >= newest.usedAt) newest = k;
  }
  // The views themselves, sampled evenly and scaled to all of them.
  const views: HeapShape = { chars: 0, objects: 0, bytes: 0 };
  const step = Math.max(1, Math.floor(n / SAMPLE_VIEWS));
  let walked = 0;
  let i = 0;
  for (const k of kept.values()) {
    if (i++ % step !== 0) continue;
    addShape(views, shapeOf(k.view, 4, 1500));
    walked++;
  }
  const shape: HeapShape = { chars: 0, objects: n * 3, bytes: 0 };
  addShape(shape, views, n / walked);
  // Each distinct list is an array of pointers (8 bytes a slot); its rows the newest list lacks are held here only.
  const current = new Set<Task>(newest?.inputs.all ?? []);
  let staleRows = 0;
  let slots = 0;
  const staleSample: Task[] = [];
  for (const list of lists) {
    slots += list.length;
    if (list === newest?.inputs.all || list.length === 0) continue;
    const every = Math.max(1, Math.floor(list.length / ROWS_PER_LIST));
    let seen = 0;
    let stale = 0;
    for (let r = 0; r < list.length; r += every) {
      seen++;
      if (!current.has(list[r]!)) { stale++; if (staleSample.length < 16) staleSample.push(list[r]!); }
    }
    staleRows += Math.round((stale / seen) * list.length);
  }
  shape.objects += lists.size;
  shape.bytes += slots * 8;
  if (staleSample.length > 0) {
    const rows: HeapShape = { chars: 0, objects: 0, bytes: 0 };
    for (const row of staleSample) addShape(rows, shapeOf(row, 3, 200));
    addShape(shape, rows, staleRows / staleSample.length);
  }
  return { entries: n, objects: Math.round(shape.objects), bytes: shapeBytes(shape), lists: lists.size, staleRows };
}
