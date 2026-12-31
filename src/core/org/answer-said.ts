/**
 * The agent says that words he wrote in the chat answer a decision that waits on him (asked-answer.ts, the rule): words="..."
 * on a card line, thread_update `user_words`, thread_file `answers`. The one write behind the three. Walnut reads nothing
 * into the words: it checks that he wrote them, after he was asked, puts that message on the card and ends the question by it.
 *
 * What the words do on a card that is open:
 *  - a decision waits there: they answer it.
 *  - they stand in a message that answered one there already (the same line again, two turns at once): nothing changes.
 *  - they ended the one it names with another of their Request, and nobody said which they answer: this one, so its twins end too.
 *  - its newest question holds an answer from his chat, and these are newer: they take that answer's place (the latest answer counts).
 *    Not on a "done" line that names no decision: words that only ask to close the card close it, and the answer it holds stays as it is.
 *  - else they answer nothing (`none`), and a line's state="done" closes the card.
 * In the first four a line never closes the card, whatever state it gives: he may have a reply there to read.
 */
import { keptFromTask } from './thread-kept-from.js';
import { ambientAnswerBy } from '../../lib/answer-by.js';
import { log } from '../../logging/index.js';
import type { CardTag } from '../../lib/card-tag.js';
import { ANSWER_RETURN_MS } from '../fast-model-call.js';
import { answeredWith, chatAnswered, endedBeside, waitingOnCard, whichDecision, type Waiting } from './asked-answer.js';
import { settleSameDecision } from './one-decision-answered.js';
import { personsReply } from './thread-answer-facts.js';
import { hisWordsOn, type HisWords } from './thread-elsewhere.js';
import { validReplies } from './thread-requests.js';
import { mustBeWhole, quotesHim, withHisMessage, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';

/** Why his words ended no decision, in one line for the agent that says what to do next; `none`: no decision is there to end. */
export interface Unended { why: string; none?: true }

/** The messages of his that answered a question of `t` already: the one `decision` names, else any. */
function answering(t: OrgThread, decision?: string): (m: ThreadMessage) => boolean {
  const at = new Set([t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).flatMap((r) => (r.kind === 'ask' && r.acted ? [r.acted.at] : [])));
  return (m) => (decision ? m.answers?.ask_id.toLowerCase() === decision.toLowerCase() : !!m.answers || at.has(m.at));
}

/** The line's words are about a decision of its thread `t` (the first four above): it closes nothing. Never a merge's words. Pure. */
export const answersNow = (t: OrgThread, c: Pick<CardTag, 'words' | 'merge' | 'state' | 'answersId'>): boolean => !!c.words && !c.merge && !t.closed
  && (waitingOnCard(t).length > 0 || t.messages.some((m) => m.quoted && quotesHim(m.text, c.words)) || ((c.state !== 'done' || !!c.answersId) && !!chatAnswered(t, c.answersId)));

/** Such a line as the reply it is, its words filed as any reply's (no `close`: turn-words.ts closing). `keptOpen`: it said "done", and the agent is told that its card stays open. Pure. */
export function toAnswer(c: CardTag): CardTag {
  const { close: _c, ...line } = c;
  return c.state === 'done' ? { ...line, state: 'answered', keptOpen: true } : line;
}

type On = { t: OrgThread; w: Waiting; was?: ThreadMessage };
/** What `words` are about on thread `threadId` now; null: they answered it already. */
function aboutOn(file: ThreadsFile, threadId: string, words: string, decision?: string, quiet?: boolean): On | Unended | null {
  const t = file.threads.find((x) => x.id === threadId);
  if (!t) return { why: `${threadId} is no thread there` };
  const hit = whichDecision(t, decision, quiet);
  if ('w' in hit) return { t, w: hit.w };
  if (t.messages.some((m) => answering(t, decision)(m) && quotesHim(m.text, words))) return null;
  const beside = decision ? endedBeside(t, decision) : undefined;
  if (beside && quotesHim(beside.by.text, words)) return { t, w: beside.w, was: beside.by };
  const last = hit.none || decision ? chatAnswered(t, decision) : undefined;
  return last ? { t, w: last.w, was: last.by } : hit;
}

/** How long his chats may take to be read for his words, all together: a host that hangs must not hold a turn's end, and a call (10 s, ops/executor.ts) is answered well inside its limit. */
export const CHAT_READ_MS = 5_000;

/** Why `words` were found in no message of his (`unread`: his chat could not be read). Pure. */
export const notHisWords = (words: string, unread: boolean): string => {
  const quoted = JSON.stringify(words.slice(0, 60));
  if (unread) return `his chat could not be read just now to find ${quoted}: give it again in your next reply`;
  return mustBeWhole(words) ? `no message of his says just ${JSON.stringify(words)}, and a quote under 6 letters must be all he wrote: quote the whole message` : `no message of his says ${quoted}: quote one message of his, exactly`;
};

const sameWords = (a: string, b: string): boolean => quotesHim(a, b) && quotesHim(b, a);

/**
 * End the decision that waits on thread `threadId` of `taskId` by his words `words`, on the word of task `writer` (its chat may
 * hold them when the thread is another task's). `decision`: which one, where several wait. Null when his answer stands there;
 * else why not: the question stays. Once the caller of this request stops waiting (lib/answer-by.ts) nothing is written: it was told that the call failed.
 */
export async function answerSaid(taskId: string, threadId: string, words: string, o: { writer: string; decision?: string }): Promise<Unended | null> {
  const store = await import('./threads-store.js');
  const file = await store.readThreads(taskId), thread = file.threads.find((x) => x.id === threadId);
  // A thread kept from the writer is told by its decisions' ids alone (thread-kept-from.ts).
  const first = aboutOn(file, threadId, words, o.decision, await keptFromTask(o.writer, taskId, thread));
  if (!first || 'why' in first) return first;
  const by = (ambientAnswerBy() ?? Infinity) - ANSWER_RETURN_MS, until = Math.min(by, Date.now() + CHAT_READ_MS);
  const found = await Promise.all([...new Set([taskId, o.writer])].map((task) => hisWordsOn(task, words, first.w.at, until)));
  const his = found.find((x): x is HisWords => !!x && x !== 'unread' && x.at > first.w.at), unread = found.includes('unread'), early = found.some((x) => !!x && x !== 'unread');
  const stands = first.was ? 'his answer there stands' : `${threadId} still asks him`;
  if (!his) return { why: !unread && early ? `he wrote those words before ${first.was ? 'his answer there' : 'it was asked, so they answer another question'}: quote what he wrote after it; ${stands}`
    : `${notHisWords(words, unread)}; ${stands}` };
  const late = (): Unended | null => (Date.now() < by ? null : { why: `this call ran out of time before it was written: give it again; ${stands}` });
  const tooLate = late();
  if (tooLate) return tooLate;
  const said = his, itself = (m: ThreadMessage): boolean => m.at === said.at && sameWords(m.text, said.text);
  // His chat of this turn, on no card yet: it goes onto the card whole, so his words are there once.
  const chat = file.threads.find((t) => t.chatOnly && t.id !== threadId && t.messages.some(itself));
  if (chat) await store.mergeThread(taskId, chat.id, threadId, `task:${o.writer}`, { sameDecision: true, record: false });
  const at = new Date().toISOString();
  const why = await store.writeThreadsFor<Unended | null>(taskId, (cur) => {
    const now = late() ?? aboutOn(cur, threadId, words, o.decision);
    if (!now || 'why' in now) return { file: cur, out: now };
    if (said.at <= now.w.at) return { file: cur, out: { why: `he wrote those words before what ${threadId} asks him now: quote what he wrote after it; it still asks him` } };
    // That message on the card, or what a session filed there of the very same words; else (on another card of his, in a chat) a copy of it, in its place by time.
    const held = now.t.messages.find(itself) ?? now.t.messages.find((m) => m.via === 'import' && personsReply(m) && m.at > now.w.at && sameWords(m.text, said.text));
    if (held && !o.decision && answering(now.t)(held)) return { file: cur, out: null };
    const next = held ? { file: cur, id: held.id } : withHisMessage(cur, threadId, { at: said.at, text: said.text, via: said.via === 'follow-up' ? 'chat' : said.via });
    const after = answeredWith(next.file.threads.find((x) => x.id === threadId)!, now.w, next.id, at, now.was), m = after.messages.find((x) => x.id === next.id);
    const ended = settleSameDecision({ ...next.file, threads: next.file.threads.map((x) => (x.id === threadId ? after : x)) }, now.t, after, at, undefined, m);
    return { file: ended, out: null, changed: { kind: 'updated', threadId } };
  });
  log.task.info('thread decision answered by his chat words', { taskId, threadId, writer: o.writer, ended: !why, ...(why ? { why: why.why.slice(0, 120) } : {}) });
  return why;
}
