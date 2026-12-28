/**
 * An answer a later turn gives to his chat message (2026-12-28, the common way an agent works: "let me look", on no thread, and the
 * answer turns later, its line with continues="#N"). The end of the turn that read the message left it chat and removed its
 * thread (thread-chat-first.ts leaveAsChat), so the number was refused and the answer hung under another question of his. Such a
 * message is put on the thread of the first line that names it, under its number and at its time, before the lines are read: from
 * there the line names a message of its own thread, as any other does.
 *
 * Its words are read in the session's transcript, never kept beside its number (thread-chat-kept.ts). One that is on a thread, or
 * was sent to another session, stays where it is. Never throws: with no transcript to read, the line is told as before.
 */
import type { CardRead, CardTag } from '../../lib/card-tag.js';
import { withinMs } from '../../lib/within-ms.js';
import { log } from '../../logging/index.js';
import { chatKeyOf, readChatKept, type ChatKept } from './thread-chat-kept.js';
import { threadIdNow, type ThreadMessage, type ThreadsFile } from './threads-model.js';

/** The longest a turn's end waits for the transcript. */
const READ_MS = 5_000;

/** Whether a thread holds the message kept as `x`: by its id or number, or as the agent filed the same words since (thread_file), under a number of its own. `kept`: all of them, for the same words he sent twice are two messages. */
const holds = (file: ThreadsFile, x: ChatKept, kept: readonly ChatKept[]): boolean => file.threads.some((t) => t.messages.some((m) => m.id === x.id || (x.req !== undefined && m.req === x.req && !m.reqNode)
  || (m.at >= x.at && chatKeyOf(m.text) === x.key && !kept.some((k) => k.id === m.id))));
const names = (c: Pick<CardTag, 'continues' | 'byId'>, x: ChatKept): boolean => (x.req !== undefined && !!c.continues?.includes(x.req)) || !!c.byId?.continues?.includes(x.id);

/** `file` with each message of his that a line of `reads` answers by number and no thread holds, on that line's thread; `file` itself where there is none. */
export async function chatLinesBack(taskId: string, sid: string, file: ThreadsFile, reads: readonly Pick<CardRead, 'cards'>[]): Promise<ThreadsFile> {
  const lines = reads.flatMap((r) => r.cards).flatMap((c) => [c, ...(c.also ?? [])]).filter((c) => c.continues?.length || c.byId?.continues?.length);
  if (!lines.length) return file;
  try {
    const all = await readChatKept(taskId);
    const open = new Set(file.threads.filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id));
    const kept = all.flatMap((k) => {
      const line = k.sid === sid && !holds(file, k, all) ? lines.find((c) => names(c, k) && open.has(threadIdNow(file, c.merge ?? c.thread))) : undefined;
      return line ? [{ ...k, into: threadIdNow(file, line.merge ?? line.thread) }] : [];
    });
    if (!kept.length) return file;
    const { hisChatSince } = await import('./thread-elsewhere.js');
    const said = (await withinMs(hisChatSince(sid, kept[0]!.at), READ_MS, [])).map((x) => ({ ...x, key: chatKeyOf(x.text) }));
    const back = kept.flatMap((k) => {
      const text = said.find((x) => x.key === k.key && x.at > k.at)?.text;
      return text ? [{ kept: k, into: k.into, message: { id: k.id, at: k.at, text, via: 'chat', sid, ...(k.req !== undefined ? { req: k.req, round: 'A' } : {}) } as ThreadMessage }] : [];
    });
    if (!back.length) return file;
    const store = await import('./threads-store.js');
    await store.writeThreadsFor(taskId, (cur) => {
      const his = (id: string) => back.filter((b) => b.into === id && !holds(cur, b.kept, all)).map((b) => b.message);
      return { file: { ...cur, threads: cur.threads.map((t) => { const more = his(t.id); return more.length ? { ...t, messages: [...t.messages, ...more].sort((a, b) => a.at.localeCompare(b.at)) } : t; }) }, out: undefined, changed: { kind: 'swept' as const } };
    });
    log.task.info('one matter: his chat of an earlier turn is answered by number', { taskId, sessionId: sid, messages: back.map((b) => [b.message.id, b.into]) });
    return await store.readThreads(taskId);
  } catch (err) {
    log.task.warn('one matter: his chat of an earlier turn did not come back for the line that answers it', { taskId, sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return file;
  }
}
