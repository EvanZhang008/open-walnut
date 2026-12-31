/**
 * Named parents of a node's threads (experiment threads_layers, thread-layers.ts): a session or the
 * user names a parent over sibling threads, and renames it. Each runs under the threads lock and
 * emits the change (threads-store.ts writeThreadsFor). Moving one thread under a parent or out of one
 * is thread_update's `branch_of` (threads-store.ts patchThread).
 */
import { log } from '../../logging/index.js';
import { writeThreadsFor } from './threads-store.js';
import { nameParent, renameParent, THREADS_LAYERS_OFF, threadsLayersOn, WALNUT_UNDONE_LOG, walnutPlacementsUndone, withLayerErrors, type BranchVia } from './thread-layers.js';
import { ThreadError, threadIdNow, type OrgThread, type ThreadWriter } from './threads-model.js';

const viaOf = (by: ThreadWriter): BranchVia => (by === 'human' ? 'moved' : 'said');

/** Off, no parent is written: the stored ones stay as they are. */
async function refuseOff(): Promise<void> {
  if (!await threadsLayersOn()) throw new ThreadError('bad_input', 409, THREADS_LAYERS_OFF);
}

/** A new named parent over `ids` (merged ids read as the thread they are under now). */
/** `asker`: the task that asked for it (threads-store.ts WriteOpts.asker). */
export async function nameThreadParent(taskId: string, name: string, ids: readonly string[], by: ThreadWriter, asker?: string): Promise<{ parent: { id: string; name: string }; threads: OrgThread[] }> {
  await refuseOff();
  const at = new Date().toISOString();
  const undone: ReturnType<typeof walnutPlacementsUndone> = [];
  const out = await writeThreadsFor(taskId, (cur) => {
    const now = [...new Set(ids.map((id) => threadIdNow(cur, id)))];
    const r = withLayerErrors(() => nameParent(cur, name, now, by, at, viaOf(by)));
    undone.push(...walnutPlacementsUndone(cur.threads, r.file.threads));
    return { file: r.file, out: { parent: r.parent, threads: r.file.threads.filter((t) => now.includes(t.id)) }, changed: { kind: 'updated', threadId: now[0]! } };
  }, asker !== undefined ? { asker } : {});
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, by });
  return out;
}

/** A named parent's new name on every branch it has. */
export async function renameThreadParent(taskId: string, parentId: string, name: string, by: ThreadWriter, asker?: string): Promise<{ parent: { id: string; name: string }; threads: OrgThread[] }> {
  await refuseOff();
  const at = new Date().toISOString();
  return writeThreadsFor(taskId, (cur) => {
    const { file, parent } = withLayerErrors(() => renameParent(cur, parentId, name, by, at));
    const threads = file.threads.filter((t) => t.branchOf?.id === parent.id);
    return { file, out: { parent, threads }, changed: { kind: 'updated', threadId: threads[0]?.id ?? parent.id } };
  }, asker !== undefined ? { asker } : {});
}
