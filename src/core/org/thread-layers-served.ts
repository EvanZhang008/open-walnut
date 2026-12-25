/**
 * What a thread the server sends says of the tree it is in (experiment threads_layers), read over the
 * node's whole list, once per answer:
 *   parent    { id, title, named }   the top of its chain, as clients that draw one level always got it
 *   rootOf    { id, name }           the same, in the shape of `branchOf` beside it: such a client reads
 *                                    this one in its place and a deep chain draws as one level
 *   status5   its own five-status, nothing below it counted, while threads_conversation_status is on: the
 *             one every list, group, count and older client reads (thread-status5-served.ts keeps it)
 *   treeStatus  the most urgent of itself and everything below it (thread-status5.ts statusTree), only when
 *             it differs: what its head says where the threads below are in sight (the web's Tree)
 * Who works now (Work5) is read as that serializer reads it: the node's own (thread-group-fields.ts entryInputsFor).
 * All additive; `branchOf` itself is the stored link, one level up. With threads_layers_auto off,
 * Walnut's own placements are left out (branchesDrawn): nothing is rewritten. Off: no field.
 */
import { conversationStatusNow } from './conversation-status-switch.js';
import { branchesDrawn, layerTree, linesOf, rootParents, type LayerParent } from './thread-layers-view.js';
import { threadsLayersOn } from './thread-layers-switch.js';
import { statusTree, type Status5, type ThreadStatus5 } from './thread-status5.js';
import { status5Field } from './thread-status5-served.js';
import { entryInputsFor } from './thread-group-fields.js';
import type { OrgThread } from './threads-model.js';

export interface LayerFields { parent?: LayerParent; rootOf?: { id: string; name: string }; status5?: Status5; treeStatus?: ThreadStatus5 }

/** How long threads are judged before the loop gets its turn (a cold read of one costs about 0.08 ms, so thousands at once would hold every other route). */
const SLICE_MS = 10;

/** Each thread's own status, by id, judged in slices with the loop free between them. */
async function ownStatuses(threads: readonly OrgThread[], judge: (t: OrgThread) => Status5 | undefined): Promise<Map<string, Status5 | undefined>> {
  const own = new Map<string, Status5 | undefined>();
  let from = performance.now();
  for (const t of threads) {
    own.set(t.id, judge(t));
    if (performance.now() - from < SLICE_MS) continue;
    await new Promise<void>((resolve) => setImmediate(resolve));
    from = performance.now();
  }
  return own;
}

/**
 * The fields of each thread of `mine`, the whole list of node `taskId`; null while threads_layers is off.
 * `only`: the threads the answer holds, so just what is above and below them is judged (linesOf): what
 * stands beside them says nothing of them, and is given no field.
 */
export async function layerFields(taskId: string, mine: readonly OrgThread[], now: number = Date.now(), only?: readonly string[]): Promise<ReadonlyMap<string, LayerFields> | null> {
  if (!await threadsLayersOn()) return null;
  const { layersAutoFlag } = await import('./thread-layers-auto.js');
  const all = branchesDrawn(mine, await layersAutoFlag.on());
  const drawn = only ? linesOf(all, only) : all;
  const tree = layerTree(drawn);
  const roots = rootParents(drawn, tree);
  const work = conversationStatusNow() ? await entryInputsFor(taskId) : null;
  const judge = (t: OrgThread, children: readonly ThreadStatus5[] = []) => status5Field(t, now, work!, children).status5;
  const own = work && await ownStatuses(drawn, judge);
  const statuses = own && statusTree(drawn, now, work, tree, (t, children) => (children.length ? judge(t, children) : own.get(t.id)));
  const out = new Map<string, LayerFields>();
  for (const id of only ?? drawn.map((t) => t.id)) {
    const root = roots.get(id);
    const s = statuses?.get(id);
    if (root || s) out.set(id, { ...(root ? { parent: root, rootOf: { id: root.id, name: root.title } } : {}), ...(s ? { status5: s.own, ...(s.tree !== s.own.thread ? { treeStatus: s.tree } : {}) } : {}) });
  }
  return out;
}

/** Threads of `taskId` as its list reads them, each with its fields (layerFields): for an answer that does not hold the whole list. */
export async function inTheirTree<T extends { id: string }>(taskId: string, threads: readonly T[]): Promise<Array<T & LayerFields>> {
  if (!await threadsLayersOn()) return [...threads];
  const { nodeThreadsView } = await import('./node-view.js');
  const fields = await layerFields(taskId, (await nodeThreadsView(taskId, { reader: 'tree-fields' })).threads, undefined, threads.map((t) => t.id));
  return threads.map((t) => ({ ...t, ...fields?.get(t.id) }));
}
/** inTheirTree of one thread. */
export const inItsTree = async <T extends { id: string }>(taskId: string, thread: T): Promise<T & LayerFields> => (await inTheirTree(taskId, [thread]))[0]!;
