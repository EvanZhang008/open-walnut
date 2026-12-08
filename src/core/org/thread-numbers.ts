/**
 * The numbers a node has given (experiment threads_requests, thread-requests-write.ts): for each node
 * the next request number (#n) and the next thread number (T n), in one small file beside the threads
 * (`WALNUT_HOME/org/thread-numbers.json`), written under its file lock. A number is never given twice:
 * the write layer also reads the highest number the node's threads hold, so a lost or older file only
 * ever starts higher, and a closed thread swept after its week never lets its numbers come back.
 * Its own file, so an older build that rewrites a node's threads never drops it.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { readJsonFile, updateJsonFile } from '../../utils/fs.js';
import { FIRST_MARKS, type NumberMarks } from './thread-requests-write.js';

interface NumbersFile { version: 1; nodes: Record<string, NumberMarks> }

export const threadNumbersPath = (): string => path.join(WALNUT_HOME, 'org', 'thread-numbers.json');

const EMPTY: NumbersFile = { version: 1, nodes: {} };

function marksOf(raw: unknown): NumberMarks {
  const x = raw && typeof raw === 'object' ? raw as Partial<NumberMarks> : {};
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : d);
  return { req: n(x.req, FIRST_MARKS.req), thread: n(x.thread, FIRST_MARKS.thread) };
}

function shaped(raw: unknown): NumbersFile {
  const nodes = raw && typeof raw === 'object' && (raw as NumbersFile).nodes && typeof (raw as NumbersFile).nodes === 'object' ? (raw as NumbersFile).nodes : {};
  return { version: 1, nodes: { ...nodes } };
}

/** The node's next numbers as last kept (the first ones when none were kept). */
export async function readNumberMarks(node: string): Promise<NumberMarks> {
  const file = shaped(await readJsonFile<unknown>(threadNumbersPath(), EMPTY));
  return marksOf(file.nodes[node]);
}

/** Keep the node's next numbers: each only ever grows. */
export async function keepNumberMarks(node: string, marks: NumberMarks): Promise<void> {
  await updateJsonFile<unknown>(threadNumbersPath(), EMPTY, (raw) => {
    const file = shaped(raw);
    const was = marksOf(file.nodes[node]);
    if (was.req >= marks.req && was.thread >= marks.thread) return undefined;
    file.nodes[node] = { req: Math.max(was.req, marks.req), thread: Math.max(was.thread, marks.thread) };
    return file;
  });
}

/**
 * The marks this process holds per node, read from the file once and advanced inside each write's
 * step, which runs under the node's lock: two writes of one node never give the same number, even
 * when both read the file before either wrote (review 2026-12-08, finding 6). The file is the floor
 * across restarts.
 */
const held = new Map<string, NumberMarks>();

/** Load the node's marks into the process once (before its write takes the lock). */
export async function loadNumberMarks(node: string): Promise<void> {
  if (held.has(node)) return;
  const read = await readNumberMarks(node);
  const now = held.get(node);
  held.set(node, now ? { req: Math.max(now.req, read.req), thread: Math.max(now.thread, read.thread) } : read);
}

/** The node's marks as this process holds them (synchronous: inside a write's step). */
export function numberMarksNow(node: string): NumberMarks {
  return held.get(node) ?? { ...FIRST_MARKS };
}

/** The marks a write's step gave, kept at once (each only grows). */
export function advanceNumberMarks(node: string, marks: NumberMarks): void {
  const was = numberMarksNow(node);
  held.set(node, { req: Math.max(was.req, marks.req), thread: Math.max(was.thread, marks.thread) });
}

/** Test seam: forget what the process holds. */
export function _forgetNumberMarks(): void { held.clear(); }
