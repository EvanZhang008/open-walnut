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
