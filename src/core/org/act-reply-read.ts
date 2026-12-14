/**
 * threads_settle_seen_own: the node's whole reply (no card line) under his act on an answered card
 * ("ok, thanks": ThreadMessage.act) is read by the Done check (done-has-result.ts), once, as a card
 * line's words are (review r31 r2, M2: sessions skip the line most often on a courtesy reply, and each
 * thanks then made one more answer to react to). Read as holding no result (ack, merged), the
 * answer is marked nothing new for him (ThreadAnswer.forAct) and the card settles now as at its
 * turn's end (thread-settle-run.ts settleActsReplied). A result, a question, a read that could not
 * tell or gave no answer (a timeout, a test run, background AI or the Done check off) leave it as any
 * answer: open, his to read. Never throws.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { actsOnly, settleSeenOwnNow } from './thread-settle.js';
import { exchangesOf } from './thread-view.js';
import { doneCardsToRead, doneHasResultOn, doneReadKind, judgeDoneCards, noteDoneRead, type DoneKind, type LineLike } from './done-has-result.js';

/** The Done check's kinds that hold no result for him. */
// A promise of more (handed) is news for him: the card stays open until the result comes (review r31 r3).
const NO_RESULT: ReadonlySet<DoneKind | 'none'> = new Set<DoneKind | 'none'>(['ack', 'merged']);

/** The newest exchange of `t`, when it is his act alone answered by a whole reply of the act's own session, not marked yet. Pure but for the switch. */
function actWholeReply(t: OrgThread): { text: string; at: string } | null {
  if (t.closed || t.movedTo || t.mergedInto || t.state !== 'answered') return null;
  const ex = exchangesOf(t);
  const x = ex[ex.length - 1];
  if (ex.length < 2 || !x || !actsOnly(x) || !x.answer) return null;
  const a = x.answer;
  const m = x.messages[x.messages.length - 1]!;
  if (a.part || a.forAct || a.from === 'letter' || a.judged || !a.sid || a.sid !== m.sid || a.at < m.at || !a.text?.trim()) return null;
  return { text: a.text, at: a.at };
}

/** The threads of `file` whose act's whole reply waits for this read (actWholeReply). Pure but for the switch. */
export function actRepliesToRead(file: ThreadsFile): Array<{ thread: string; text: string; at: string }> {
  if (!settleSeenOwnNow()) return [];
  return file.threads.flatMap((t) => { const r = actWholeReply(t); return r ? [{ thread: t.id, ...r }] : []; });
}

/**
 * After the answers of node `taskId` were filed (thread-answers.ts resolveOnce): each act's whole
 * reply is read, the ones read as no result marked `forAct` under the lock (only while the card still
 * holds that very answer), and those cards settled, his words read up to `upTo`. Never throws.
 */
export async function readActReplies(taskId: string, upTo: string): Promise<string[]> {
  try {
    if (!settleSeenOwnNow() || !(await doneHasResultOn())) return [];
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    const want = actRepliesToRead(file);
    if (!want.length) return [];
    const lines: LineLike[] = want.map((w) => ({ thread: w.thread, state: 'answered', summary: w.text }));
    const { cards, keys } = doneCardsToRead(taskId, file.threads, lines);
    if (cards.length) noteDoneRead(taskId, cards, keys, await judgeDoneCards(taskId, cards), true);
    const none = want.filter((w) => { const k = doneReadKind(taskId, w.thread, w.text); return k !== undefined && NO_RESULT.has(k); });
    if (!none.length) return [];
    const marked = await store.writeThreadsFor(taskId, (cur) => {
      const ids: string[] = [];
      const threads = cur.threads.map((t) => {
        const w = none.find((n) => n.thread === t.id);
        const now = w ? actWholeReply(t) : null;
        if (!w || !now || now.text !== w.text || now.at !== w.at) return t;
        ids.push(t.id);
        const last = exchangesOf(t).at(-1)!.messages.at(-1)!;
        return { ...t, messages: t.messages.map((m) => (m.id === last.id && m.answer ? { ...m, answer: { ...m.answer, forAct: true as const } } : m)) };
      });
      return { file: ids.length ? { ...cur, threads } : cur, out: ids, ...(ids.length === 1 ? { changed: { kind: 'updated' as const, threadId: ids[0]! } } : {}) };
    });
    if (!marked.length) return [];
    const { log } = await import('../../logging/index.js');
    log.task.info('org threads: a reply under his act read as no result, nothing new for him', { taskId, threads: marked });
    return await (await import('./thread-settle-run.js')).settleActsReplied(taskId, marked, upTo);
  } catch {
    return [];
  }
}
