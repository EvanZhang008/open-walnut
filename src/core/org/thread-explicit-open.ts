/**
 * A session opens a thread for his chat with one call (experiment threads_explicit_open, in force only
 * with threads_chat_first: thread-agent-files-switch.ts explicitOpenNow). 2026-12-18, the user: a
 * thread is like a task, with a title, a one-line TL;DR and a description written when it is made;
 * "if it wants to create a thread, create thread", so the session knows at once whether it worked;
 * no thread id offered on every message of his ("I worry that after a long chat the AI's chat is all
 * ids"); filing what is said next into an open thread stays the reply's hidden lines, the one use
 * where a line does two jobs at once; everything else is a call.
 *
 * thread_create {title, tldr, description} with no `from` (or from "chat"):
 *  - takes his chat messages of this turn still on no thread (the provisional threads Walnut filed
 *    them on, `forNow` + `chatOnly`, of the calling session, already read by its turn): the oldest
 *    becomes the new thread, the others join it, and their marks go, so no turn end removes it;
 *  - with none of them, opens a thread holding no message of his, its first post the description;
 *  - writes `latest` (the TL;DR, through applyLatest: the card's second line) and `description`
 *    (folded on his card), state working.
 * The reply then writes its words between the thread's open and end lines, as for any thread.
 * Pure but for openChatThread's store write.
 */
import type { OrgThread, ThreadMessage, ThreadsFile, ThreadWriter } from './threads-model.js';
import { clipTo } from './thread-answer-max.js';
import { THREAD_TITLE_MAX } from './threads-model-facts.js';
import { applyLatest, noteTitleTaken } from './thread-latest-write.js';

/** A description's cap (THREAD_MESSAGE_MAX: the store's message cap, thread-answer-max.ts STORE_CUT_CAPS). */
export const THREAD_DESCRIPTION_MAX = 8000;

/** A write's description, cut to its cap; '' clears it; undefined leaves it. Mutates `next`. Pure. */
export function applyDescription(next: OrgThread, description: string | undefined): void {
  if (description === undefined) return;
  if (description.trim()) next.description = clipTo(description, THREAD_DESCRIPTION_MAX); else delete next.description;
}

export interface ChatOpenInput { title: string; tldr: string; description: string }

/** What the open did: the thread, and his messages it took (oldest first). */
export interface ChatOpened { thread: OrgThread; took: ThreadMessage[] }

/** Every field a chat open needs, with the one sentence that says which is missing. Pure. */
export function chatOpenRefusal(input: Partial<Record<keyof ChatOpenInput, unknown>>): string | null {
  const missing = (['title', 'tldr', 'description'] as const).filter((k) => typeof input[k] !== 'string' || !(input[k] as string).trim());
  return missing.length ? `A thread for his chat needs ${missing.join(', ')}: title (a few words), tldr (one line: where it stands), description (what he asked and what it covers).` : null;
}

/**
 * His provisional threads a create of session `sid` takes: chat only, open, every message his chat
 * typed to `sid`, none still waiting in its queue (`queued`: the thread ids its queued lines name, or
 * 'all' when that cannot be told: then none, and the turn end places them by the reply's lines). Oldest first. Pure.
 */
export function takenByOpen(threads: readonly OrgThread[], sid: string, queued: ReadonlySet<string> | 'all'): OrgThread[] {
  if (queued === 'all') return [];
  return threads.filter((t) => !!t.forNow && !!t.chatOnly && !t.closed && !t.mergedInto && !t.movedTo
    && t.messages.length > 0 && t.messages.every((m) => m.via === 'chat' && m.sid === sid) && !queued.has(t.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

type Merge = (file: ThreadsFile, from: string, into: string) => { file: ThreadsFile };

/**
 * The open on `file`: `taken` (takenByOpen) made one thread, or a new one (`fresh`) when none.
 * `merge` is the store's merge (threads-model.ts mergeThreads, no record left). Pure.
 */
export function openForChat(file: ThreadsFile, input: ChatOpenInput, taken: readonly string[], by: ThreadWriter, at: string, fresh: () => OrgThread, merge: Merge): { file: ThreadsFile; out: ChatOpened } {
  let f = file;
  const into = taken[0];
  for (const id of taken.slice(1)) f = merge(f, id, into!).file;
  const base = into ? f.threads.find((t) => t.id === into) : undefined;
  const cur = base ?? fresh();
  const { forNow: _f, chatOnly: _c, ...rest } = cur;
  const next = { ...rest, title: clipTo(input.title, THREAD_TITLE_MAX), titled: true, state: 'working', updatedAt: at, by } as OrgThread;
  applyDescription(next, input.description);
  applyLatest(next, cur, input.tldr, at);
  noteTitleTaken(next, by, at);
  const threads = base ? f.threads.map((t) => (t.id === next.id ? next : t)) : [...f.threads, next];
  return { file: { ...f, threads }, out: { thread: next, took: base ? [...next.messages] : [] } };
}

/** The words the session reads after the open: its id, what it took, and how to file what follows. Pure. */
export function chatOpenedWords(o: ChatOpened): string {
  const took = o.took.map((m) => (m.req !== undefined ? `#${m.req}` : JSON.stringify(m.text.slice(0, 40))));
  return `Opened thread ${o.thread.id} "${o.thread.title}"${took.length ? `, with his ${took.join(', ')}` : ''}. Write its words between <walnut-card open="${o.thread.id}"/> and its line; keep tldr and description current with thread_update.`;
}

/**
 * Open it in the store, as the calling session (`source`: its verified session, none for an outside
 * caller, which takes none of his messages). Throws the store's errors. One locked write, one change event.
 */
export async function openChatThread(taskId: string, input: ChatOpenInput, by: ThreadWriter, source?: { sid: string; host?: string }): Promise<ChatOpened> {
  const [store, model, { queuedLines }, { ALL_THREADS }] = await Promise.all([
    import('./threads-store.js'), import('./threads-model.js'), import('./reply-queued.js'), import('./host-held-lines.js'),
  ]);
  const sid = source?.sid ?? null;
  const lines = sid ? await queuedLines(sid) : new Map<string, unknown>();
  const queued: ReadonlySet<string> | 'all' = lines.has(ALL_THREADS) ? 'all' : new Set(lines.keys());
  const at = new Date().toISOString();
  // A thread holding no message of his: its first post is the description, opened by the session.
  const fresh = (): OrgThread => ({
    id: model.newThreadId(), title: input.title, titled: true, state: 'working', messages: [],
    opener: { text: clipTo(input.description, THREAD_DESCRIPTION_MAX), at, from: 'node', by, ...(source ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : {}) },
    createdAt: at, updatedAt: at, by,
  } as OrgThread);
  return store.writeThreadsFor(taskId, (cur) => {
    const taken = sid ? takenByOpen(cur.threads, sid, queued).map((t) => t.id) : [];
    const r = openForChat(cur, input, taken, by, at, fresh, (file, from, into) => model.mergeThreads(file, from, into, by, at, { record: false }));
    return { ...r, changed: { kind: taken.length ? 'updated' as const : 'opened' as const, threadId: r.out.thread.id } };
  });
}
