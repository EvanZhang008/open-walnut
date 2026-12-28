/**
 * A result the node writes for a thread whose question it handed to a task (2026-12-06, the user, of a
 * card whose first box held his question, the lead's "handed to <task>" and "No answer yet", while the
 * box under it held that task's result, which answered the first question too).
 *
 * The node's turn wrote the result for the thread under his newest message only: the held question was
 * refused by mayFillHeld (thread-answer-facts.ts), which keeps holding words while a newer message of
 * his still waits, and that newer message was the one this very result answered.
 *
 * The link is exact or there is none (review of 2026-12-06: any message of the task, a progress note
 * or a notice, must never end the wait). The holding words keep the reply request their hand-off made
 * (ThreadAnswer.handedAsks, written when the send or start that handed the thread on made one). A
 * result the node writes on that thread is that request's result when, in the request's own durable
 * record (session-requests.ts), the task it went to answered it (`replied`) or completed (`notified`,
 * outcome `completed`), by the end of the turn that writes the result (`upTo`): whenever, for a request
 * the row recorded itself (the task may answer inside the hand-off turn, before the row is written);
 * after the session's turn before it ended (`since`), for one found for an older row. Then:
 *  - the result says so (ThreadAnswer.resultOfAsks), which the view reads (handedResultIn);
 *  - it fills the holding words of each question that hand-off held, whatever newer message of his
 *    still waits, where they are in a row with it: one answer, one box, one Acknowledge.
 * Anything else (a request still pending, a found request answered in an earlier turn, a reply to
 * another request of the same task, no request recorded or found) links nothing: the question keeps
 * its box and "No answer yet", as before. Each question follows its own request only. A settle is
 * also read from the records (thread-handed-settle.ts): once all of a hand-off's requests are
 * settled, the node's first result written since answers it.
 * Tests: tests/core/org/handed-result.test.ts; guard: tests/core/org/handed-result-guard.test.ts.
 */
import { HANDED_TO_MAX } from './thread-handed-on.js';
import { heldOpen, isInterim, recordedAsks, resultOfHandOff } from './thread-answer-facts.js';
import type { ThreadAnswer } from './thread-answer-write.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { markedAnswer } from './thread-said.js';

/** A hand-off request as its record stands: settled by its task (its answer, or its completion), and when. */
export interface HandOffLink { by: string; at: string }
/** Request id -> how it was settled; a request missing here settled no hand-off. */
export type HandOffLinks = ReadonlyMap<string, HandOffLink>;

/** The fields of a request record the link reads (session-requests.ts SessionRequest). */
interface RequestRow { id: string; toTaskId?: string; status: string; outcome?: string; settledAt?: string }

/** A request settled by its own task: answered by it, or ended by its completion. Null otherwise. Pure. */
export function linkOf(r: RequestRow | undefined): HandOffLink | null {
  if (!r?.toTaskId || !r.settledAt) return null;
  const settled = r.status === 'replied' || (r.status === 'notified' && r.outcome === 'completed');
  return settled ? { by: r.toTaskId, at: r.settledAt } : null;
}

/**
 * The requests the holding words still open on `file`'s threads made (ThreadAnswer.handedAsks), on
 * the threads holding one of the messages `on` when given (the ones a write files answers under). Pure.
 */
export function heldAsks(file: Pick<ThreadsFile, 'threads'>, on?: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const t of file.threads) if (!on || t.messages.some((m) => on.has(m.id))) for (const m of t.messages) if (heldOpen(t, m)) for (const id of m.answer?.handedAsks ?? []) out.add(id);
  return [...out];
}

/** Those requests as their durable records stand (session-requests.ts): the ones their task settled. */
export async function handOffLinks(file: Pick<ThreadsFile, 'threads'>, on?: ReadonlySet<string>): Promise<Map<string, HandOffLink>> {
  const ids = heldAsks(file, on);
  const out = new Map<string, HandOffLink>();
  if (!ids.length) return out;
  const { getSessionRequest } = await import('../session-requests.js');
  for (const id of ids) {
    const link = linkOf(await getSessionRequest(id).catch(() => undefined));
    if (link) out.set(id, link);
  }
  return out;
}

/**
 * `a`, a result filed on `t` by the turn that ended `upTo` and began after `since`, with `resultOfAsks`:
 * the hand-off requests of the questions held there that their own task settled by then (see the
 * header). `a` as given when it is no result, when nothing is known (no links, no `upTo`; no `since`
 * for found requests) or when no request is so settled. Pure.
 */
export function withResultOf(t: Pick<OrgThread, 'messages' | 'state' | 'lineState'>, a: ThreadAnswer, o: { links?: HandOffLinks; since?: string; upTo?: string }): ThreadAnswer {
  const { links, since, upTo } = o;
  if (!links?.size || !upTo || a.interim || a.handedTo !== undefined || a.resultOfAsks !== undefined) return a;
  const of = new Set<string>();
  for (const m of t.messages) {
    const h = markedAnswer(m);
    if (!h || !heldOpen(t, m)) continue;
    for (const id of h.handedAsks ?? []) {
      const l = links.get(id);
      // Settled by the task that hand-off went to, by this turn's end: a request the row recorded
      // itself whenever (the task may answer inside the hand-off turn, before the row is written;
      // review round 3, N6), one found for an older row only within this turn.
      if (l && (h.handedTo ?? []).includes(l.by) && l.at <= upTo && (recordedAsks(h) || (!!since && l.at > since))) of.add(id);
    }
  }
  return of.size ? { ...a, resultOfAsks: [...of].slice(0, HANDED_TO_MAX) } : a;
}

/**
 * The questions whose hand-off a result this write files answers (resultOfHandOff: the result of
 * one of its requests, or written once all of them were settled), each with that result, where it
 * keeps one exchange (see the header): walking back from each message given a result, his messages
 * given or holding the same result, or on holding words that result answers, are one run; any other
 * message ends it. `given`: the answers this write files,
 * by message. The writer files these through its one rule (thread-answer-write.ts setAnswers). Pure.
 */
export function handedFills(messages: readonly ThreadMessage[], given: ReadonlyMap<string, ThreadAnswer>): Map<string, ThreadAnswer> {
  const out = new Map<string, ThreadAnswer>();
  const same = (a: ThreadAnswer | undefined, r: ThreadAnswer) => !!a && a.at === r.at && a.text === r.text;
  for (let j = messages.length - 1; j >= 0; j--) {
    const r = given.get(messages[j]!.id);
    if (!r || r.interim || r.handedTo !== undefined) continue;
    for (let k = j - 1; k >= 0; k--) {
      const m = messages[k]!;
      if (same(given.get(m.id), r) || (!given.has(m.id) && same(markedAnswer(m), r))) continue;
      if (given.has(m.id) || out.has(m.id) || m.via === 'letter' || !isInterim(m) || !resultOfHandOff(m.answer, r)) break;
      out.set(m.id, r);
    }
  }
  return out;
}
