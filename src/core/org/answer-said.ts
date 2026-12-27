/**
 * The agent says that words he wrote in the chat answer a decision that waits on him (asked-answer.ts, the rule): words="..."
 * on a card line, thread_update `user_words`, thread_file `answers`. The one write behind the three. Walnut reads nothing
 * into the words: it checks that he wrote them, after he was asked, puts that message on the card and ends the question by it.
 */
import { log } from '../../logging/index.js';
import type { CardTag } from '../../lib/card-tag.js';
import { answeredWith, waitingOnCard, whichDecision, type Waiting } from './asked-answer.js';
import { settleSameDecision } from './one-decision-answered.js';
import { personsReply } from './thread-answer-facts.js';
import { hisWordsOn } from './thread-elsewhere.js';
import { validReplies } from './thread-requests.js';
import { quotesHim, withHisWordsFrom, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';

/** The line's words answer the decision that waits on its thread `t`: never a merge's, nor the end of an answer a merge filed. Pure. */
export const answersNow = (t: OrgThread, c: Pick<CardTag, 'words' | 'merge' | 'close'>): boolean => !!c.words && !c.merge && !c.close && waitingOnCard(t).length > 0;

/** Such a line as the reply it is: "done" with his words closes a card that asks him nothing, and on one that asks only ends the question. Pure. */
export const toAnswer = (c: CardTag): CardTag => (c.state === 'done' ? { ...c, state: 'answered' } : c);

/** His newest message on `threads` that holds `words` and may answer what was asked at `since`; `early`: only an older one does. */
function saidSince(threads: readonly OrgThread[], words: string, since: string): { t: OrgThread; m: ThreadMessage } | 'early' | undefined {
  const all = threads.flatMap((t) => t.messages.filter((m) => m.via !== 'letter' && personsReply(m) && quotesHim(m.text, words)).map((m) => ({ t, m }))).sort((a, b) => b.m.at.localeCompare(a.m.at));
  return all.find((x) => x.m.at > since) ?? (all.length ? 'early' : undefined);
}

/** A question of `t` was answered by a message of his that holds these words already: his press, or the same line again. */
const answeredBy = (t: OrgThread, words: string, decision?: string): boolean => {
  const at = new Set([t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).flatMap((r) => (r.kind === 'ask' && r.acted ? [r.acted.at] : [])));
  return t.messages.some((m) => (decision ? m.answers?.ask_id === decision : !!m.answers || at.has(m.at)) && quotesHim(m.text, words));
};

/**
 * End the decision that waits on thread `threadId` of `taskId` by his words `words`, on the word of task `writer` (its chat holds
 * them when the thread is another task's). `decision`: which one, where several wait. Null when it ended; else why not, one
 * line for the agent: the question stays.
 */
export async function answerSaid(taskId: string, threadId: string, words: string, o: { writer: string; decision?: string }): Promise<string | null> {
  const store = await import('./threads-store.js');
  const pick = (file: ThreadsFile): { t: OrgThread; w: Waiting } | { why: string } | null => {
    const t = file.threads.find((x) => x.id === threadId);
    if (!t) return { why: `${threadId} is no thread there` };
    const hit = whichDecision(t, o.decision);
    return 'why' in hit ? (answeredBy(t, words, o.decision) ? null : hit) : { t, w: hit.w };
  };
  const file = await store.readThreads(taskId), first = pick(file);
  if (!first || 'why' in first) return first?.why ?? null;
  const elsewhere = o.writer === taskId ? undefined : await hisWordsOn(o.writer, words);
  const none = (hit: 'early' | undefined): string => (hit
    ? `he wrote those words before it was asked, so they answer another question; ${threadId} still asks him`
    : `no message of his says ${JSON.stringify(words.slice(0, 60))}: quote one message, exactly; ${threadId} still asks him`);
  const found = saidSince(file.threads, words, first.w.at), theirs = elsewhere && elsewhere.at > first.w.at ? elsewhere : undefined;
  if (!found || found === 'early') { if (!theirs) return none(elsewhere ? 'early' : found); }
  // His chat of this turn, on no card yet: it goes onto the card whole, so his words are there once.
  else if (found.t.id !== threadId && found.t.chatOnly) await store.mergeThread(taskId, found.t.id, threadId, `task:${o.writer}`, { sameDecision: true, record: false });
  const at = new Date().toISOString();
  const why = await store.writeThreadsFor<string | null>(taskId, (cur) => {
    const now = pick(cur);
    if (!now || 'why' in now) return { file: cur, out: now?.why ?? null };
    let next = cur, hit = saidSince([now.t], words, now.w.at);
    if (!hit || hit === 'early') {
      // On another card of his, or in another task's chat: a copy of that message, in its place by time.
      const from = saidSince(cur.threads, words, now.w.at), his = from && from !== 'early' ? from.m : theirs;
      if (!his) return { file: cur, out: none(from as 'early' | undefined) };
      next = withHisWordsFrom(cur, threadId, words, { at: his.at, text: his.text, via: his.via === 'follow-up' ? 'chat' : his.via }, now.w.at);
      hit = saidSince(next.threads.filter((x) => x.id === threadId), words, now.w.at);
      if (!hit || hit === 'early') return { file: cur, out: none(undefined) };
    }
    const after = answeredWith(hit.t, now.w, hit.m.id, words, at), m = after.messages.find((x) => x.id === (hit as { m: ThreadMessage }).m.id);
    const ended = settleSameDecision({ ...next, threads: next.threads.map((x) => (x.id === threadId ? after : x)) }, now.t, after, at, undefined, m);
    return { file: ended, out: null, changed: { kind: 'updated', threadId } };
  });
  log.task.info('thread decision answered by his chat words', { taskId, threadId, writer: o.writer, ended: !why, ...(why ? { why: why.slice(0, 120) } : {}) });
  return why;
}
