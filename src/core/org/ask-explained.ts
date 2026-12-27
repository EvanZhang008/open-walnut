/**
 * What a report says under a question a card asks already reaches that card (2026-12-26: a task reported its question
 * again a week later with "checked again at 09:00 ..."; the question was the card's (thread-report-ask.ts askOnNeedsThread,
 * askNowOnThread), so the whole ask went into the report's `ask_taken`, and the new words were on nothing he sees).
 *
 * The question stays one: its words, its choices, its id and since when it waits. Only what is said under it changes, in
 * place (report-said.ts): the card's own words stay, and the report's stand after them in the place of the ones the
 * report before put there. It is no news of its own, for the card is in Needs you already.
 *
 * Every time here is the report's own, never the write's, so what came in between (his answer, the agent's own newer
 * words) is told from what came before. Run once the report is stored, never before: a report refused at its door has
 * told him nothing. A write that failed is made good by the next report, or by the status pass (keepAskOnThread): both
 * come here again, and words he has write nothing. Guard, every way a task's words reach a card:
 * tests/core/org/ask-explained.test.ts.
 */
import type { StatusReport } from '../user-status.js';
import { log } from '../../logging/index.js';
import { holdsDecisionId } from './ask-id-words.js';
import { askTakenOf, takenWords, type AskTaken } from './ask-taken-report.js';
import { decisionOn, inNeeds } from './card-decision.js';
import { questionAt } from './choice-reads.js';
import { reportSaidOn } from './thread-reply-view.js';
import { keepBehindOwn, keepWithAnswered, saidUnder, saysElse, sayUnderOpen, sayUnderQuestion } from './report-said.js';
import { personsReply } from './thread-answer-facts.js';
import { validReplies } from './thread-requests.js';
import { standsIn } from './thread-text-stands.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** Some message of the node on `t` says these words, read or not. */
const saidOn = (t: OrgThread, words: string): boolean =>
  [t.opener, ...t.messages].some((m) => validReplies((m as { replies?: unknown } | undefined)?.replies).some((r) => standsIn(words, r.text)));

/** He answered the decision `askId` on `t` once the report had asked it. */
const heAnswered = (t: OrgThread, askId: string | undefined, asked: string): boolean =>
  !!askId && t.messages.some((m) => m.answers?.ask_id === askId && !m.answers.stale && !m.delivery?.withdrawn && personsReply(m) && m.at >= asked);

/**
 * `file` with the explanation of `taken` on the card that asks it; the same file when he has it, or when the card asks that
 * question no more (a close). One he answered since the report asked keeps them with that question (keepWithAnswered). A card its agent wrote after the report asked says the newer thing: the report's
 * words are behind Earlier then, whoever wrote first in the store (2026-12-27: they were nowhere). Pure.
 */
export function withTakenExplained(file: ThreadsFile, taken: AskTaken, at: string): ThreadsFile {
  const more = saidUnder(taken.ask.ask_more), t = file.threads.find((x) => x.id === taken.thread);
  const on = more && t ? decisionOn([t], takenWords(taken)) : null;
  if (!more || !t) return file;
  const own = on?.as === t, askId = on ? on.as.askId : taken.ask.ask_id, asked = taken.asked_at ?? taken.at;
  const put = (next: OrgThread): ThreadsFile => (next === t ? file : { ...file, threads: file.threads.map((x) => (x === t ? next : x)) });
  // His words ended it and wait for their answer: the task's question never puts it back first (thread-return.ts).
  if (!on || (own && !inNeeds(t)) || heAnswered(t, askId, asked)) return put(keepWithAnswered(t, askId, more, asked, at));
  const later = (when: string | undefined): boolean => (when ?? '') > asked;
  if (own) {
    if (later(questionAt(t)) || later(t.replyAt)) return put(keepBehindOwn(t, askId, more, asked, at));
    return put(sayUnderQuestion(t, more, asked, at));
  }
  // One left open under later words is asked by its own message, and the report's words stand under it. Words the card said since took older ones behind Earlier.
  if (!askId) return file;
  if (later(on.as.needsAt)) return put(keepBehindOwn(t, askId, more, asked, at));
  // The card says nothing else since (its state alone moved): its words are the question's still, and take the report's in their place.
  if (holdsDecisionId(t, askId) && !later(t.replyAt) && (reportSaidOn(t) || (t.replyAt ?? '') <= (on.as.needsAt ?? ''))) return put(sayUnderQuestion(t, more, asked, at));
  if (later(t.replyAt) && saidOn(t, more)) return file;
  return put(sayUnderOpen(t, askId, more, asked, at));
}

/** Writes `next` of the threads of `taskId`, a change of the card `threadId`; with `read`, the threads as a pass read them, only when it changes those. True when it wrote. */
async function writeOn(taskId: string, threadId: string, next: (cur: ThreadsFile) => ThreadsFile, read: readonly OrgThread[] | null): Promise<boolean> {
  if (read) {
    const seen: ThreadsFile = { version: 1, taskId, threads: [...read] };
    if (next(seen) === seen) return false;
  }
  return (await import('./threads-store.js')).writeThreadsFor(taskId, (cur) => {
    const file = next(cur);
    return { file, out: file !== cur, ...(file === cur ? {} : { changed: { kind: 'updated' as const, threadId } }) };
  });
}

/**
 * The same for the report's own question `ask`, whose place a card holds: he answered it after the report of `said` was stored
 * and before a pass put its words on the place, so his status asks nothing now and no later pass does. Throws only what the write throws.
 */
export async function explainAnswered(taskId: string, ask: { id: string; explained?: string }, said: string, threads: readonly OrgThread[]): Promise<boolean> {
  const on = ask.explained?.trim() ? threads.find((t) => t.reportAsk?.id === ask.id && saysElse(t, ask)) : undefined;
  if (!on) return false;
  return writeOn(taskId, on.id, (cur) => {
    const t = cur.threads.find((x) => x.id === on.id), next = t && saysElse(t, ask) ? keepWithAnswered(t, ask.id, ask.explained!, said, new Date().toISOString()) : t;
    return next === t ? cur : { ...cur, threads: cur.threads.map((x) => (x === t ? next! : x)) };
  }, threads);
}

/**
 * The report of `taskId` as stored took its question to a card: what it says under it goes there too. `prev`: the report
 * before it, whose own words are told now if they were not. `threads`: the task's threads as a pass read them, to write
 * only what is missing. Never throws.
 */
export async function explainOnCard(taskId: string, prev: StatusReport | null | undefined, o: { threads?: readonly OrgThread[] } = {}): Promise<boolean> {
  try {
    const report = (await (await import('../task-manager.js')).getTask(taskId).catch(() => null))?.status_report;
    const taken = askTakenOf(report);
    // One carried from an older report was told when that one came, or at the report right after it.
    if (!report || !taken?.ask.ask_more?.trim() || ((taken.asked_at ?? '') !== report.at && taken.asked_at !== prev?.at)) return false;
    const next = (cur: ThreadsFile): ThreadsFile => withTakenExplained(cur, taken, new Date().toISOString());
    const wrote = await writeOn(taskId, taken.thread, next, prev ? null : o.threads ?? (await (await import('./threads-store.js')).readThreads(taskId)).threads);
    if (wrote) log.task.info('task ask: what the report says under a question its card asks went on that card', { taskId, threadId: taken.thread, decision: taken.ask.ask_id });
    return wrote;
  } catch (err) {
    log.task.warn('task ask: what the report says under its question did not reach the card that asks it', { taskId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
