/**
 * A session opens a thread for his chat with one call (experiment threads_explicit_open, in force only
 * with threads_chat_first: thread-agent-files-switch.ts explicitOpenNow). 2026-12-18, the user: a
 * thread is like a task, with a title, a one-line TL;DR and a description written when it is made;
 * "if it wants to create a thread, create thread", so the session knows at once whether it worked;
 * no thread id offered on every message of his ("I worry that after a long chat the AI's chat is all
 * ids"); filing what is said next into an open thread stays the reply's hidden lines, the one use
 * where a line does two jobs at once; everything else is a call.
 *
 * thread_create {from: "chat", title, tldr, description}:
 *  - takes his chat message of this turn still on no thread: the provisional thread Walnut filed it
 *    on (`forNow` + `chatOnly`), of the calling session, already read by it (its queue row gone or
 *    taken: reply-queued.ts waitingRowIds), and still as a turn end would remove it (thread-chat-first.ts
 *    stillChat: nothing kept apart, hung under or joined to it); the oldest when several. It becomes
 *    the new thread and its marks go, so no turn end removes it. Any other of this turn joins it at
 *    the turn end when the reply's lines write it alone (thread-chat-first.ts placeTurn), as for any
 *    thread: no merge here, so none of the merge doors' rules is bypassed;
 *  - with none (or a replayed held call, whose turn is over), opens a thread holding no message of
 *    his, its first post the description (the tldr when it has none);
 *  - writes `latest` (the TL;DR, through applyLatest: the card's second line) and `description`,
 *    state working (out of his sight until the reply's line gives its state, as a provisional thread is).
 * The reply then writes its words between the thread's open and end lines, as for any thread.
 */
import { tldrRefusal } from './thread-tldr-check.js';
import { DESCRIPTION_WHAT } from './thread-label-check.js';
import type { OrgThread, ThreadMessage, ThreadsFile, ThreadWriter } from './threads-model.js';
import { clipTo } from './thread-answer-max.js';
import { THREAD_DESCRIPTION_MAX, THREAD_TITLE_MAX } from './threads-model-facts.js';
import { applyDescription, applyLatest, noteTitleTaken } from './thread-latest-write.js';
import { stillChat } from './thread-chat-first.js';
import { cardOpenLine } from '../../lib/card-tag.js';
import { cutEnd } from '../text-cut.js';

/** `description`: absent when none was given, so a thread it takes keeps its own. */
export interface ChatOpenInput { title: string; tldr: string; description?: string }

/** What the open did: the thread, and his messages it took (oldest first). */
export interface ChatOpened { thread: OrgThread; took: ThreadMessage[] }

/**
 * The fields a chat open needs (title, tldr), with the one sentence that says which is missing. Its
 * description is never required: one missing is said in the answer (thread-label-check.ts). Pure.
 */
export function chatOpenRefusal(input: Partial<Record<keyof ChatOpenInput, unknown>>): string | null {
  const missing = (['title', 'tldr'] as const).filter((k) => typeof input[k] !== 'string' || !(input[k] as string).trim());
  if (missing.length) return `A thread for his chat needs ${missing.join(', ')}: title (a few words), tldr (one short line: where it stands), and a description (${DESCRIPTION_WHAT}).`;
  // Its TL;DR is checked as every node's is (thread-tldr-check.ts).
  return tldrRefusal({ id: 'the new thread', title: input.title as string, ...(typeof input.description === 'string' ? { description: input.description } : {}) }, input.tldr as string);
}

/**
 * His provisional threads a create of session `sid` may take: still chat only as a turn end reads it
 * (stillChat), every message typed to `sid`, none still waiting in its queue (`waiting`: the rows not
 * read yet, by id; 'all' when that cannot be told: then none, and the turn end places them by the
 * reply's lines). Oldest first. Pure.
 */
export function takenByOpen(threads: readonly OrgThread[], sid: string, waiting: ReadonlySet<string> | 'all'): OrgThread[] {
  if (waiting === 'all') return [];
  return threads.filter((t) => t.messages.length > 0 && stillChat(threads, t, t.messages.map((m) => m.id))
    && t.messages.every((m) => m.sid === sid && !(m.key && waiting.has(m.key))))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The open on `file`: the thread `taken` names (takenByOpen's first) made the new one, or a new one (`fresh`) when none. Pure. */
export function openForChat(file: ThreadsFile, input: ChatOpenInput, taken: string | undefined, by: ThreadWriter, at: string, fresh: () => OrgThread): { file: ThreadsFile; out: ChatOpened } {
  const base = taken ? file.threads.find((t) => t.id === taken) : undefined;
  const cur = base ?? fresh();
  const { forNow: _f, chatOnly: _c, ...rest } = cur;
  const next = { ...rest, title: clipTo(input.title, THREAD_TITLE_MAX), titled: true, state: 'working', updatedAt: at, by, ...(base ? { chatOpenedBy: by } : {}) } as OrgThread;
  applyDescription(next, input.description);
  applyLatest(next, cur, input.tldr, at);
  noteTitleTaken(next, by, at);
  const threads = base ? file.threads.map((t) => (t.id === next.id ? next : t)) : [...file.threads, next];
  return { file: { ...file, threads }, out: { thread: next, took: base ? [...next.messages] : [] } };
}

const QUOTE_MAX = 40;

/** The words the session reads after the open: its id, what it took, its one line as stored, and how to file what follows. Pure. */
export function chatOpenedWords(o: ChatOpened, tldrAsked: string): string {
  const took = o.took.map((m) => {
    if (m.req !== undefined) return `#${m.req}`;
    const flat = m.text.replace(/\s+/g, ' ').trim();
    return JSON.stringify(flat.length <= QUOTE_MAX ? flat : `${flat.slice(0, cutEnd(flat, QUOTE_MAX - 1))}…`);
  });
  const cut = o.thread.latest && o.thread.latest !== tldrAsked.trim() ? ` Its tldr was cut to fit his card: ${JSON.stringify(o.thread.latest)}.` : '';
  return `Opened thread ${o.thread.id} ${JSON.stringify(o.thread.title)}${took.length ? `, with his ${took.join(', ')}` : ''}.${cut} `
    + `Write its words after ${cardOpenLine(o.thread.id)}, ending with its line; keep tldr and description current with thread_update.`;
}

/**
 * Open it in the store, as the calling session (`source`: its verified session; none for an outside
 * caller, and `replay` for a held call the drain replays after its turn: neither takes his messages).
 * Throws the store's errors. One locked write, one change event.
 */
export async function openChatThread(taskId: string, input: ChatOpenInput, by: ThreadWriter, source?: { sid: string; host?: string }, replay = false): Promise<ChatOpened> {
  const [store, model, { waitingRowIds }] = await Promise.all([import('./threads-store.js'), import('./threads-model.js'), import('./reply-queued.js')]);
  const sid = source && !replay ? source.sid : null;
  const waiting: ReadonlySet<string> | 'all' = sid ? await waitingRowIds(sid) : 'all';
  const at = new Date().toISOString();
  // A thread holding no message of his: its first post is the description, opened by the session.
  const fresh = (): OrgThread => ({
    id: model.newThreadId(), title: input.title, titled: true, state: 'working', messages: [],
    opener: { text: clipTo(input.description?.trim() ? input.description : input.tldr, THREAD_DESCRIPTION_MAX), at, from: 'node', by, ...(source ? { sid: source.sid, ...(source.host ? { host: source.host } : {}) } : {}) },
    createdAt: at, updatedAt: at, by,
  } as OrgThread);
  return store.writeThreadsFor(taskId, (cur) => {
    const taken = sid ? takenByOpen(cur.threads, sid, waiting)[0]?.id : undefined;
    const r = openForChat(cur, input, taken, by, at, fresh);
    return { ...r, changed: { kind: taken ? 'updated' as const : 'opened' as const, threadId: r.out.thread.id } };
  });
}
