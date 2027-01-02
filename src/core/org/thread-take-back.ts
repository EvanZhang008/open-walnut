/**
 * He took his words back before the task read them (Discard on the row that did not arrive, his Delete of
 * a queued one, a Stop that handed it back): the decision they had ended waits on him again.
 *
 * 2026-12-24: a choice that never reached the agent, then Discard: the card went on saying "Chose ...",
 * its buttons gone, while the agent still waited for the answer. The filing keeps what it took off the
 * thread on his message (ThreadMessage.took); this puts it back, as an Undo does: the store runs it last
 * (WriteOpts.last), so no wrapper reads it as a decision asked anew (no new id, no push, no second record).
 * Only while nothing came after but words he took back too: a message of his that goes, words of the
 * node, another decision or a close stands as it is. A question his words ended that a plain reply had left
 * open, and the same decision on another card (one-decision-answered.ts), wait again by their own mark
 * (undecided-write.ts answerTakenBack): an answer he took back is none anywhere.
 */
import { storedOptions } from '../ask-options.js';
import { THREAD_STATES } from './threads-model-facts.js';
import type { OnQuestion, ThreadMessage, TookDecision } from './thread-message-types.js';
import { personsReply, wentAs } from './thread-answer-facts.js';
import { closedByWalnut } from './ask-threads.js';
import { reopened } from './thread-closed-by.js';
import { pickBefore } from './thread-picked.js';
import { optionOf, pickNow, repickHeld, type RepickThread } from './thread-repick.js';
import { answeredAsk } from './same-question.js';
import { answerTakenBack } from './undecided-write.js';
import { isDecisionAck } from './decision-ack.js';
import type { ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

const str = (x: unknown): x is string => typeof x === 'string' && !!x;

/** What his words on a thread that asks him take off it: its own decision, or the task's question it shows (`state`: the one it stood in). Pure. */
export function tookOf(t: Pick<OrgThread, 'state' | 'ask' | 'options' | 'askId' | 'askIdByWords' | 'needsAt' | 'userKind'>): TookDecision {
  return {
    ...(t.state !== 'needs' ? { state: t.state } : {}), ...(t.ask ? { ask: t.ask } : {}), ...(t.options?.length ? { options: t.options } : {}),
    ...(t.askId ? { askId: t.askId } : {}), ...(t.askIdByWords ? { askIdByWords: t.askIdByWords } : {}), ...(t.needsAt ? { needsAt: t.needsAt } : {}), ...(t.userKind ? { userKind: t.userKind } : {}),
  };
}

/** `took` as read from disk; undefined when it is no such record. Pure. */
export function validTook(raw: unknown): TookDecision | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const x = raw as Record<string, unknown>;
  const options = x.options === undefined ? undefined : storedOptions(x.options);
  const state = THREAD_STATES.find((v) => v === x.state);
  return { ...(state ? { state } : {}), ...(str(x.ask) ? { ask: x.ask } : {}), ...(options ? { options } : {}), ...(str(x.askId) ? { askId: x.askId } : {}), ...(str(x.askIdByWords) ? { askIdByWords: x.askIdByWords } : {}), ...(str(x.needsAt) ? { needsAt: x.needsAt } : {}), ...(str(x.userKind) ? { userKind: x.userKind as TookDecision['userKind'] } : {}) };
}

/** `onQuestion` as read from disk; undefined when it is no such record, an empty one kept (none was open). Pure. */
export function validOnQuestion(raw: unknown): OnQuestion | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const x = raw as Record<string, unknown>;
  return { ...(str(x.askId) ? { askId: x.askId } : {}), ...(str(x.under) ? { under: x.under } : {}), ...(x.thanks === true ? { thanks: true as const } : {}), ...(x.named === true ? { named: true as const } : {}), ...(str(x.pick) ? { pick: x.pick } : {}), ...(x.by === 'press' || x.by === 'typed' ? { by: x.by } : {}), ...(x.several === true ? { several: true as const } : {}) };
}

/** The thread still asks nothing newer than what message `m` ended: its own decision's id and time, or the task's question it shows. Pure. */
function sameAsking(t: OrgThread, took: TookDecision): boolean {
  if (took.state) return t.askId === took.askId || (!!t.reportAsk && t.askId === t.reportAsk.id);
  // A later write may have dropped the id of a decision no longer asked (thread-popup-rules.ts keepThreadDecisions).
  return (!t.askId || t.askId === took.askId) && t.needsAt === took.needsAt;
}

/** `t` asking him as before the words he took back; null when they ended no decision or something else came after. Pure. */
export function decisionBack(t: OrgThread): OrgThread | null {
  const back = (x: ThreadMessage): boolean => !x.answer && !!x.delivery?.withdrawn;
  let i = t.messages.map((m) => !!m.took).lastIndexOf(true);
  if (i < 0 || !t.messages.slice(i).every(back)) return null;
  // The task's question stays on the card he wrote on, so his later words there kept a record too: the first of those taken back holds how it stood.
  while (t.messages[i]!.took!.state && i > 0 && t.messages[i - 1]!.took?.state && back(t.messages[i - 1]!)) i--;
  const m = t.messages[i]!;
  if (!m.took) return null;
  const took = m.took;
  // His Acknowledge leaves the card answered, not the node's turn (threads-model.ts fileMessage).
  if ((t.state !== 'working' && !(t.state === 'answered' && isDecisionAck(m.text))) || t.closed || t.movedTo || t.mergedInto) return null;
  if (!sameAsking(t, took) || (t.replyAt && t.replyAt > m.at)) return null;
  // The decision's own reply is marked answered at his message's time, or as the write that filed it closed it.
  const open = (r: ThreadReply): ThreadReply => {
    if (r.kind !== 'ask' || !r.acted || r.acted.at < m.at || (r.askId && took.askId && r.askId !== took.askId)) return r;
    const { acted: _answered, ...rest } = r;
    return rest;
  };
  const asking = <T extends { replies?: ThreadReply[] }>(x: T): T => (x.replies?.some((r) => open(r) !== r) ? { ...x, replies: x.replies.map(open) } : x);
  const { ask: _k, askId: _i, askIdByWords: _w, needsAt: _n, options: _o, userKind: _u, ...rest } = t;
  const { state = 'needs', ...asked } = took;
  return { ...rest, ...asked, state, ...(t.opener ? { opener: asking(t.opener) } : {}), messages: t.messages.map(asking) };
}

/**
 * The node's file once he took back the words sent as queue row `row`: they say so, and the decision they
 * ended is open again (decisionBack). `cur` itself when no such words are here, or something read them. Pure.
 */
export const wordsTakenBack = (cur: ThreadsFile, row: string, at: string): ThreadsFile => messagesTakenBack(cur, (m) => wentAs(m, row), at);

/** The same for the messages `its` names. Pure. */
function messagesTakenBack(cur: ThreadsFile, its: (m: ThreadMessage) => boolean, at: string): ThreadsFile {
  let threads = cur.threads;
  for (const t of cur.threads) {
    // A reply a card above sent is settled first (thread-reply.ts settleByRow): one that is not taken back there went.
    if (!t.messages.some((m) => its(m) && !m.answer && (!m.delivery || m.delivery.withdrawn))) continue;
    const marked: OrgThread = t.messages.some((m) => its(m) && !m.delivery && !m.answer)
      ? { ...t, messages: t.messages.map((m) => (its(m) && !m.delivery && !m.answer ? { ...m, delivery: { state: 'dropped' as const, at, withdrawn: true as const } } : m)) } : t;
    // Walnut closed the card it had opened for the question, as he had answered it: open again with that answer gone, or the question waits on him nowhere.
    const card = closedByWalnut(marked) ? { ...reopened(marked, at), by: 'human' as const } : marked;
    // Another pick he took back leaves the decision made, with the pick before it.
    const back = decisionBack(card) ?? pickBefore(card);
    let next = threads.map((x) => (x.id === t.id ? back : x));
    // What they ended anywhere else, or on a question left open here, waits again too.
    for (const m of marked.messages) if (its(m) && m.delivery?.withdrawn && !m.answer) next = answerTakenBack(next, t, next.find((x) => x.id === t.id)!, m, at);
    threads = next.map((x, i) => (x === threads[i] ? x : { ...x, updatedAt: at }));
  }
  return threads.some((x, i) => x !== cur.threads[i]) ? { ...cur, threads } : cur;
}

/** His pick taken back: the file, his messages as they stood before it (the one that stood last), and what it was. */
export interface PickTakenBack { file: ThreadsFile; messages: ThreadMessage[]; pick: string; ask?: string; /** The same messages as he sent them, each with the option it picked: words and pictures with it go back into his field. */ sent: SentWithPick[] }
export interface SentWithPick { pick: string; text: string; images?: string[] }

/**
 * His Undo of the option he picked on the decision `askId` of thread `id`: every pick of his on it is taken back, one he had
 * changed too, so the question waits on him and no earlier pick stands. Null while no other option could be pressed either
 * (thread-repick.ts repickHeld: the agent wrote since, a letter holds it, the thread is over). Pure.
 */
export function pickTakenBack(cur: ThreadsFile, id: string, askId: string, at: string): PickTakenBack | null {
  const t = cur.threads.find((x) => x.id === id), view = t as unknown as RepickThread | undefined;
  const now = view && repickHeld(view, { askId }) ? pickNow(view, askId) : undefined;
  if (!t || !now) return null;
  const messages = t.messages.filter((m) => m.id === now.by.id || (!m.delivery?.withdrawn && !m.answer && m.at <= now.by.at && personsReply(m)
    && [answeredAsk(m), m.repick?.askId].includes(askId) && optionOf(m, now.options, undefined) !== undefined));
  const ids = new Set(messages.map((m) => m.id));
  const marked = { ...cur, threads: cur.threads.map((x) => (x.id === id ? { ...x, messages: x.messages.map((m) => (ids.has(m.id) ? { ...m, delivery: { ...m.delivery, state: 'dropped' as const, at, withdrawn: true as const, ...(m.delivery?.state === 'delivered' ? { wasRead: true as const } : {}) } } : m)) } : x)) };
  const ask = t.messages.find((m) => m.id === now.by.id)?.took?.ask;
  const sent = messages.map((m): SentWithPick => ({ pick: optionOf(m, now.options, undefined) ?? now.label, text: m.text, ...(m.images?.length ? { images: m.images } : {}) }));
  return { file: messagesTakenBack(marked, (m) => ids.has(m.id), at), messages, pick: now.label, ...(ask ? { ask } : {}), sent };
}
