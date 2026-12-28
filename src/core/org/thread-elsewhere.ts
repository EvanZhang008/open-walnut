/**
 * What a task's write needs when the thread it names is another node's (any task writes any thread,
 * 2026-12-19, the user: "every task can change the thread status"):
 *  - where the thread lives, followed through a merge on its holder to the thread that lives on
 *    (holdersOf: the card lines of one turn in one pass, thread-holder-find.ts findThreadHolders);
 *  - his words a close, a merge or an answer to a decision quotes, read on the writer's own node, where he wrote
 *    them (hisWordsOn): the store files them under the thread it writes (threads-model.ts withHisWordsFrom,
 *    answer-said.ts);
 *  - a merge on another node, which goes where both threads live, or moves the thread to the target's
 *    node first (mergeElsewhere).
 */
import { movedAway, quotesHim, threadIdNow, type OrgThread, type ThreadMessage, type ThreadWriter } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { hisWordsInRow } from './thread-row-words.js';
import { withinMs } from '../../lib/within-ms.js';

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

export type HisWords = Pick<ThreadMessage, 'at' | 'text' | 'via'>;
/**
 * His message on `taskId` that holds `words` (the newest), as the store files it under another thread; undefined when none
 * does. Read on its Threads alone, but with `since` (his answer to a decision asked then: answer-said.ts) also in the task's
 * chat, for his words a turn left on no thread are there and nowhere else (thread-chat-first.ts leaveAsChat); and then only
 * what he wrote himself counts, never what a session filed as his. 'unread': the chat could not be read by `until` (epoch ms).
 */
export async function hisWordsOn(taskId: string, words: string | undefined): Promise<HisWords | undefined>;
export async function hisWordsOn(taskId: string, words: string, since: string, until: number): Promise<HisWords | 'unread' | undefined>;
export async function hisWordsOn(taskId: string, words: string | undefined, since?: string, until = 0): Promise<HisWords | 'unread' | undefined> {
  if (!words?.trim()) return undefined;
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  let hit: ThreadMessage | undefined;
  for (const t of file.threads) for (const m of t.messages) if (m.via !== 'letter' && (since === undefined || hisOwnMessage(m)) && quotesHim(m.text, words) && (!hit || m.at > hit.at)) hit = m;
  const filed = hit ? { at: hit.at, text: hit.text, via: hit.via } : undefined;
  if (since === undefined || (filed && filed.at > since)) return filed;
  return await withinMs<HisWords | 'unread' | undefined>(inHisChat(taskId, words, since).catch(() => 'unread' as const), Math.max(0, until - Date.now()), 'unread') ?? filed;
}

/** His own chat words in session `sid` since `since`, each with the time of its row (when the CLI took it): the one read of what a turn left on no thread (thread-chat-first.ts leaveAsChat). */
export async function hisChatSince(sid: string, since: string): Promise<Array<{ at: string; text: string }>> {
  const { rowsSince } = await import('./thread-answers.js');
  return (await rowsSince(sid, since)).flatMap((row) => { const text = row.role === 'user' && row.timestamp > since ? hisWordsInRow(row, true)?.text : undefined; return text ? [{ at: row.timestamp, text }] : []; });
}

/** His newest chat message on `taskId` since `since` that holds `words`, at the time he sent it: a row's own time is when the CLI took it, later than a question he had not seen (thread-chat-kept.ts). */
async function inHisChat(taskId: string, words: string, since: string): Promise<HisWords | undefined> {
  const { nodeSessionId } = await import('./thread-answers.js');
  const sid = await nodeSessionId(taskId);
  if (!sid) return undefined;
  const said = (await hisChatSince(sid, since)).filter((x) => quotesHim(x.text, words)).pop();
  if (!said) return undefined;
  const { chatKeyOf, readChatKept } = await import('./thread-chat-kept.js'), key = chatKeyOf(said.text);
  const sent = (await readChatKept(taskId)).filter((k) => k.key === key && k.at <= said.at).pop();
  return { at: sent?.at ?? said.at, text: said.text, via: 'chat' };
}

/**
 * thread_update merge_into on a thread `writer` does not hold: merged on the node that holds both, by
 * the writer, with his words read on the writer's node; a target on a third node takes the thread
 * there first (thread-tree-merge.ts mergeAcrossNodes, 2026-12-21: no merge is refused for where its
 * threads live). Null when the writer holds the thread itself (its own merge goes as before) or no
 * node holds it. `title`: the holder's name, for the answer's merged_on.
 */
export async function mergeElsewhere(x: { writer: string; id: string; into: string; by: ThreadWriter; userWords?: string; sameDecision?: boolean; leftToCome?: true }): Promise<{ node: string; title: string; thread: OrgThread } | null> {
  const store = await import('./threads-store.js'), left = x.leftToCome ? { leftToCome: true as const } : {};
  // The record a merge left here by that id is no thread of the writer's: the card below by it is (thread-id-place.ts).
  if ((await store.readThreads(x.writer)).threads.some((t) => t.id === x.id && !t.movedTo && !mergedAway(t))) return null;
  const there = (await holdersOf(x.writer, [x.id])).get(x.id);
  if (!there) return null;
  const file = await store.readThreads(there.node);
  const intoId = threadIdNow(file, x.into);
  const hisWords = x.userWords ? await hisWordsOn(x.writer, x.userWords) : undefined;
  if (!file.threads.some((t) => t.id === intoId && !movedAway(t))) {
    const { mergeAcrossNodes } = await import('./thread-tree-merge.js');
    const across = await mergeAcrossNodes({ from: there.node, threadId: there.thread.id, intoId: x.into, by: x.by, opts: { ...(x.userWords ? { userWords: x.userWords } : {}), ...(hisWords ? { hisWords } : {}), ...(x.sameDecision ? { sameDecision: true } : {}), ...left } });
    if (across) return { node: across.on.task, title: across.on.title, thread: across.thread };
  }
  const thread = await store.mergeThread(there.node, there.thread.id, intoId, x.by, { ...(x.userWords ? { userWords: x.userWords } : {}), ...(hisWords ? { hisWords } : {}), ...(x.sameDecision ? { sameDecision: true } : {}), ...left });
  await (await import('./thread-holder-told.js')).tellHolder(there.node, x.writer, there.thread, undefined, intoId);
  const title = (await (await import('../task-manager.js')).listTasksByIds([there.node]).catch(() => []))[0]?.title ?? there.node;
  return { node: there.node, title, thread };
}
