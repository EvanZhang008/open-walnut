/**
 * What a task's write needs when the thread it names is another node's (any task writes any thread,
 * 2026-12-19, the user: "every task can change the thread status"):
 *  - where the thread lives, followed through a merge on its holder to the thread that lives on
 *    (holdersOf: the card lines of one turn in one pass, thread-holder-find.ts findThreadHolders);
 *  - his words a close or merge quotes, read on the writer's own node, where he wrote them (hisWordsOn):
 *    the store files them under the thread it writes (threads-model.ts withHisWordsFrom);
 *  - a merge on another node, which goes where both threads live, or moves the thread to the target's
 *    node first (mergeElsewhere).
 */
import { movedAway, quotesHim, threadIdNow, type OrgThread, type ThreadMessage, type ThreadWriter } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';

export interface ThreadThere { node: string; thread: OrgThread }

/**
 * Where each id of `ids` lives when `taskId` does not hold it (a moved copy there is not held), as
 * the thread that lives on: an id a merge put under another thread of its holder answers that thread.
 * Null for an id no node holds. One pass for all of them.
 */
export async function holdersOf(taskId: string, ids: readonly string[]): Promise<Map<string, ThreadThere | null>> {
  const [{ findThreadHolders }, store] = await Promise.all([import('./thread-holder-find.js'), import('./threads-store.js')]);
  const found = await findThreadHolders(ids, taskId).catch(() => new Map<string, ThreadThere | null>());
  const out = new Map<string, ThreadThere | null>();
  for (const id of ids) {
    const hit = found.get(id) ?? null;
    if (!hit || !hit.thread.mergedInto) { out.set(id, hit); continue; }
    // Merged on its holder: the line writes the thread it went into, as the holder's own line would (threads-model.ts threadIdNow).
    const file = await store.readThreads(hit.node);
    const live = file.threads.find((t) => t.id === threadIdNow(file, id) && !movedAway(t));
    out.set(id, live ? { node: hit.node, thread: live } : hit);
  }
  return out;
}

/** His message on `taskId`'s own Threads that holds `words` (the newest), as the store files it under another node's thread; undefined when none does. */
export async function hisWordsOn(taskId: string, words: string | undefined): Promise<Pick<ThreadMessage, 'at' | 'text' | 'via'> | undefined> {
  if (!words?.trim()) return undefined;
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  let hit: ThreadMessage | undefined;
  for (const t of file.threads) for (const m of t.messages) if (m.via !== 'letter' && quotesHim(m.text, words) && (!hit || m.at > hit.at)) hit = m;
  return hit ? { at: hit.at, text: hit.text, via: hit.via } : undefined;
}

/**
 * thread_update merge_into on a thread `writer` does not hold: merged on the node that holds both, by
 * the writer, with his words read on the writer's node; a target on a third node takes the thread
 * there first (thread-tree-merge.ts mergeAcrossNodes, 2026-12-21: no merge is refused for where its
 * threads live). Null when the writer holds the thread itself (its own merge goes as before) or no
 * node holds it. `title`: the holder's name, for the answer's merged_on.
 */
export async function mergeElsewhere(x: { writer: string; id: string; into: string; by: ThreadWriter; userWords?: string; sameDecision?: boolean }): Promise<{ node: string; title: string; thread: OrgThread } | null> {
  const store = await import('./threads-store.js');
  // The record a merge left here by that id is no thread of the writer's: the card below by it is (thread-id-place.ts).
  if ((await store.readThreads(x.writer)).threads.some((t) => t.id === x.id && !t.movedTo && !mergedAway(t))) return null;
  const there = (await holdersOf(x.writer, [x.id])).get(x.id);
  if (!there) return null;
  const file = await store.readThreads(there.node);
  const intoId = threadIdNow(file, x.into);
  const hisWords = x.userWords ? await hisWordsOn(x.writer, x.userWords) : undefined;
  if (!file.threads.some((t) => t.id === intoId && !movedAway(t))) {
    const { mergeAcrossNodes } = await import('./thread-tree-merge.js');
    const across = await mergeAcrossNodes({ from: there.node, threadId: there.thread.id, intoId: x.into, by: x.by, opts: { ...(x.userWords ? { userWords: x.userWords } : {}), ...(hisWords ? { hisWords } : {}), ...(x.sameDecision ? { sameDecision: true } : {}) } });
    if (across) return { node: across.on.task, title: across.on.title, thread: across.thread };
  }
  const thread = await store.mergeThread(there.node, there.thread.id, intoId, x.by, { ...(x.userWords ? { userWords: x.userWords } : {}), ...(hisWords ? { hisWords } : {}), ...(x.sameDecision ? { sameDecision: true } : {}) });
  await (await import('./thread-holder-told.js')).tellHolder(there.node, x.writer, there.thread, undefined, intoId);
  const title = (await (await import('../task-manager.js')).listTasksByIds([there.node]).catch(() => []))[0]?.title ?? there.node;
  return { node: there.node, title, thread };
}
