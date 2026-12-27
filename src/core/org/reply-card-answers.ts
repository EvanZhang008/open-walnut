/**
 * A card line whose words="..." answer a decision of its thread (answer-said.ts, what they do there): the one step the reply
 * card writer takes for it, on a card of the task's own (reply-card.ts) and on one of a task below (card-line-below.ts).
 */
import type { CardTag } from '../../lib/card-tag.js';
import { answerSaid, answersNow, toAnswer } from './answer-said.js';
import { closesNow } from './reply-card-decision.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';

type Refuse = (...rs: LineRefusal[]) => void;

/** `cards` with each such line as the reply it is: it closes nothing, so every reader after this files the line's own words. Pure. */
export const linesAnswering = (file: Pick<ThreadsFile, 'threads'>, cards: readonly CardTag[]): CardTag[] => cards.map((c) => {
  const t = c.words ? file.threads.find((x) => x.id === threadIdNow(file, c.thread)) : undefined;
  return t && answersNow(t, c) ? toAnswer(c) : c;
});

/** The words of line `c` answer the decision of thread `threadId` of `node`, on the word of task `writer`; false: they did not, and the agent is told why. */
async function answerByLine(node: string, threadId: string, c: CardTag, writer: string, refuse: Refuse): Promise<boolean> {
  const no = await answerSaid(node, threadId, c.words!, { writer, ...(c.answersId ? { decision: c.answersId } : {}) });
  if (no) refuse(refusal.words(c, no.why)); else if (c.keptOpen) refuse(refusal.keptOpen(c));
  return !no;
}

/** Before the turn's other lines are written, so what they write stands beside a question that is over: each of `cards` whose words answer one. */
export async function writeAnswers(taskId: string, cards: readonly CardTag[], applied: string[], refuse: Refuse): Promise<void> {
  for (const c of cards) if (c.words && !c.merge && !c.close && !closesNow(c) && await answerByLine(taskId, c.thread, c, taskId, refuse)) applied.push(c.thread);
}

/** Line `c` on thread `t` of another task `node`: its words answer first where they are about a decision there, and the line goes on without them. The thread is read again now: a turn beside this one may have written it since. */
export async function answeredBelow(node: string, t: OrgThread, c: CardTag, writer: string, refuse: Refuse): Promise<CardTag> {
  const now = c.words ? (await (await import('./threads-store.js')).readThreads(node)).threads.find((x) => x.id === t.id) ?? t : t;
  if (!answersNow(now, c)) return c;
  const line = toAnswer(c), { words: _w, keptOpen: _k, ...rest } = line;
  await answerByLine(node, t.id, line, writer, refuse);
  return rest;
}
