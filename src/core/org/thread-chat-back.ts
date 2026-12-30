/**
 * An answer a later turn gives to his chat message (2026-12-28, the common way an agent works: "let me look", on no thread, and the
 * answer turns later, its line with continues="#N"). The end of the turn that read the message left it chat and removed its
 * thread (thread-chat-first.ts leaveAsChat), so the number was refused and the answer hung under another question of his. Such a
 * message is put on the thread of the first line that names it, under its number and at its time, before the lines are read: from
 * there the line names a message of its own thread, as any other does.
 *
 * A closed card its line opens takes it too, opened in the same write: one a decision is asked on, or one of `opens`
 * (card-opened-for-line.ts). A card he closed himself takes nothing.
 *
 * Its words are read in the session's transcript, never kept beside its number (thread-chat-kept.ts). One that is on a thread, or
 * was sent to another session, stays where it is. Never throws: with no transcript to read, the line is told as before.
 */
import type { CardRead, CardTag } from '../../lib/card-tag.js';
import { withinMs } from '../../lib/within-ms.js';
import { log } from '../../logging/index.js';
import { withChatPlaced } from './thread-chat-first.js';
import { chatKeyOf, readChatKept, type ChatKept } from './thread-chat-kept.js';
import { openedFor } from './news-opens-card.js';
import type { ReplyTurn } from './thread-mark-types.js';
import { opensForNews } from './thread-closed-by.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';

/** The longest a turn's end waits for the transcript. */
const READ_MS = 5_000;

/** Whether a thread holds the message kept as `x`: by its id or number, or as the agent filed the same words since (thread_file), under a number of its own. `kept`: all of them, for the same words he sent twice are two messages. */
const holds = (file: ThreadsFile, x: ChatKept, kept: readonly ChatKept[]): boolean => file.threads.some((t) => t.messages.some((m) => m.id === x.id || (x.req !== undefined && m.req === x.req && !m.reqNode)
  || (m.at >= x.at && chatKeyOf(m.text) === x.key && !kept.some((k) => k.id === m.id))));
const names = (c: Pick<CardTag, 'continues' | 'byId'>, x: ChatKept): boolean => (x.req !== undefined && !!c.continues?.includes(x.req)) || !!c.byId?.continues?.includes(x.id);

/** A message of his to put back, and the thread it goes to. */
interface Back { id: string; into: string; kept: ChatKept; message: ThreadMessage }

/** Each message of his that a line of `reads` answers by number and no thread holds, for the thread of the first such line whose card `takes` it. */
async function backOn(taskId: string, sid: string, file: ThreadsFile, reads: readonly Pick<CardRead, 'cards'>[], takes: (t: OrgThread, c: CardTag) => boolean): Promise<Back[]> {
  const lines = reads.flatMap((r) => r.cards).flatMap((c) => [c, ...(c.also ?? [])]).filter((c) => c.continues?.length || c.byId?.continues?.length);
  if (!lines.length) return [];
  const all = await readChatKept(taskId), byId = new Map(file.threads.filter((t) => !t.mergedInto && !t.movedTo).map((t) => [t.id, t] as const));
  const card = (c: CardTag): OrgThread | undefined => { const t = byId.get(threadIdNow(file, c.merge ?? c.thread)); return t && takes(t, c) ? t : undefined; };
  const kept = all.flatMap((k) => {
    const line = k.sid === sid && !holds(file, k, all) ? lines.find((c) => names(c, k) && card(c)) : undefined;
    return line ? [{ ...k, into: card(line)!.id }] : [];
  });
  if (!kept.length) return [];
  const { hisChatSince } = await import('./thread-elsewhere.js');
  const said = (await withinMs(hisChatSince(sid, kept[0]!.at), READ_MS, [])).map((x) => ({ ...x, key: chatKeyOf(x.text) }));
  return kept.flatMap(({ into, ...k }) => {
    const text = said.find((x) => x.key === k.key && x.at > k.at)?.text;
    return text ? [{ id: k.id, into, kept: k, message: { id: k.id, at: k.at, text, via: 'chat', sid, ...(k.req !== undefined ? { req: k.req, round: 'A' } : {}) } as ThreadMessage }] : [];
  });
}

/** `t` with the messages `back` puts on it, in the order he sent them. Pure. */
const withBack = (t: OrgThread, back: readonly Back[]): OrgThread => {
  const more = back.filter((b) => b.into === t.id && !t.messages.some((m) => m.id === b.id)).map((b) => b.message);
  return more.length ? { ...t, messages: [...t.messages, ...more].sort((a, b) => a.at.localeCompare(b.at)) } : t;
};
/** A closed card that takes his message now: one a decision is asked on, or one the turn's lines open (`opens`). */
const takesNow = (opens?: ReadonlySet<string>) => (t: OrgThread, c: CardTag): boolean => !t.closed || !!opens?.has(t.id) || (c.state === 'needs' && opensForNews(t));

/** `back` written on its threads. One he closed himself meanwhile takes nothing. */
async function putBack(taskId: string, sid: string, file: ThreadsFile, back: readonly Back[]): Promise<ThreadsFile> {
  if (!back.length) return file;
  const store = await import('./threads-store.js'), all = await readChatKept(taskId);
  await store.writeThreadsFor(taskId, (cur) => {
    const free = back.filter((b) => !holds(cur, b.kept, all));
    const threads = cur.threads.map((t) => { const now = t.closed && !opensForNews(t) ? t : withBack(t, free); return now !== t && t.closed ? openedFor(now, new Date().toISOString()) : now; });
    return { file: { ...cur, threads }, out: undefined, changed: { kind: 'swept' as const } };
  });
  log.task.info('one matter: his chat of an earlier turn is answered by number', { taskId, sessionId: sid, messages: back.map((b) => [b.id, b.into]) });
  return store.readThreads(taskId);
}

const failed = (taskId: string, sid: string, err: unknown): void => log.task.warn('one matter: his chat of an earlier turn did not come back for the line that answers it', { taskId, sessionId: sid, error: err instanceof Error ? err.message : String(err) });

/** `file` with each message of his that a line of `reads` answers by number and no thread holds, on that line's thread; `file` itself where there is none. */
export async function chatLinesBack(taskId: string, sid: string, file: ThreadsFile, reads: readonly Pick<CardRead, 'cards'>[], opens?: ReadonlySet<string>): Promise<ThreadsFile> {
  try { return await putBack(taskId, sid, file, await backOn(taskId, sid, file, reads, takesNow(opens))); }
  catch (err) { failed(taskId, sid, err); return file; }
}

/**
 * chatLinesBack, and the file as it reads once the turn's lines are written (`asFiled`, thread-chat-first.ts withChatPlaced), for the reader
 * that gives each line's words to one of his questions. A closed card its lines may open is read with his lines on it too, and nothing is
 * written there: whether it opens is known only from the words (card-opened-for-line.ts).
 */
export async function chatAsFiled(taskId: string, sid: string, file: ThreadsFile, reads: readonly Pick<CardRead, 'cards'>[], turn?: Pick<ReplyTurn, 'read'>): Promise<{ file: ThreadsFile; asFiled: ThreadsFile }> {
  try {
    const back = await backOn(taskId, sid, file, reads, (t) => !t.closed || opensForNews(t)), now = takesNow();
    const cards = reads.flatMap((r) => r.cards).flatMap((c) => [c, ...(c.also ?? [])]);
    const here = (b: Back): boolean => { const t = file.threads.find((x) => x.id === b.into)!; return cards.some((c) => threadIdNow(file, c.merge ?? c.thread) === t.id && names(c, b.kept) && now(t, c)); };
    const next = await putBack(taskId, sid, file, back.filter(here));
    return { file: next, asFiled: withChatPlaced({ ...next, threads: next.threads.map((t) => withBack(t, back)) }, sid, reads, turn) };
  } catch (err) { failed(taskId, sid, err); return { file, asFiled: withChatPlaced(file, sid, reads, turn) }; }
}
