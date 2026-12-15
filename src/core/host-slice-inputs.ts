/**
 * What a host copy reads, stamped cheaply (host-slice.ts buildChangedHostSlice): a push round
 * whose stamp matches the last copy's, before that copy's clock deadline, builds nothing.
 */

import { keptStampOf } from '../utils/json-kept.js';
import { hostSliceEventGeneration } from './host-slice-sync.js';
import { noticeFlightGeneration } from './sessions/instruction-notice-flight.js';

/** A file's stamp (inode, size, mtime, ctime; json-kept.ts keptStampOf), one stat: never the same twice when it cannot tell. */
let unknownStamps = 0;
export async function fileStamp(file: string): Promise<string> {
  // Imported once and one async call a stamp (keptStampOf answers null, never throws): a round stamps
  // each keeper's MEMORY.md, and with an import a call and a second async layer 96 keepers' stamps
  // allocated 203 KB a round (2026-12-14), 92 KB now.
  return (await keptStampOf(file)) ?? `unknown-${++unknownStamps}`;
}

/** A number per object, so a stamp can name which cached object a reader saw. */
const objectIds = new WeakMap<object, number>();
let objectSeq = 0;
export function objectId(o: object | null): number {
  if (!o) return 0;
  let id = objectIds.get(o);
  if (id === undefined) objectIds.set(o, id = ++objectSeq);
  return id;
}

/** The MEMORY.md files of these keepers, one stat each. */
export async function memoryStampOf(keepers: readonly string[]): Promise<string> {
  if (keepers.length === 0) return '';
  const { memoryCopyOf, TASK_ID_RE } = await import('./artifacts/paths.js');
  return (await Promise.all(keepers.map((id) => (TASK_ID_RE.test(id) ? fileStamp(memoryCopyOf(id)) : Promise.resolve('-'))))).join(',');
}

/** The round's stamp check read these MEMORY.md stamps for these keepers: the gather takes them instead of a second stat each. */
export interface MemoryHint { keepers: readonly string[]; stamps: string }

/**
 * What a copy reads, stamped cheaply as one string, each part one read or one stat:
 *  - the task and session stores' generations, read through the stores (they notice another
 *    process's commit and move theirs);
 *  - every file a build reads that is written with no event: the requests file, USER.md, the
 *    config file, the boards' folder (a board file is replaced by a rename in it), and the MEMORY.md
 *    of each keeper the last copy held (`keepers`);
 *  - the session queue's cached store (a write replaces it, a failed disk write edits it and counts
 *    the edit; the build reads the cache, never the file) and the notice flight marks;
 *  - the events host-slice-sync.ts counts (a Board, the config, a rename).
 * The clock is not in it: each copy says when the clock alone changes it (Gathered.until).
 */
export async function inputsStamp(keepers: readonly string[]): Promise<{ stamp: string; memory: MemoryHint }> {
  const [tm, st, rq, qs, bs, c] = await Promise.all([
    import('./task-manager.js'), import('./session-tracker.js'), import('./session-requests.js'),
    import('./session-queue-store.js'), import('./boards/board-store.js'), import('../constants.js'),
  ]);
  const [, , requests, user, config, boards, memory] = await Promise.all([
    tm.taskStoreSnapshot(), st.sessionStoreView(), rq.sessionRequestsStamp(),
    fileStamp(c.USER_FILE), fileStamp(c.CONFIG_FILE), bs.boardsOnDiskStamp(), memoryStampOf(keepers),
  ]);
  // The cache object, and its in-place edits (a write whose disk write failed: session-queue-store.ts commit).
  const queue = `${objectId(qs.peekStore())}.${qs.queueCacheEdits()}`;
  const stamp = [
    tm.taskStoreGeneration(), st.sessionStoreGeneration(), requests ?? `unknown-${++unknownStamps}`, user, config, boards,
    queue, noticeFlightGeneration(), hostSliceEventGeneration(), memory,
  ].join('|');
  return { stamp, memory: { keepers, stamps: memory } };
}

