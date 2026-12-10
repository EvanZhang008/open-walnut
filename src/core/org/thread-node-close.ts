/**
 * A node closes its own finished thread without his click (experiment threads_node_closes_finished;
 * 2026-12-10, the user, paraphrased: a card he did not reply to, whose matter clearly changed status
 * and is no longer valid, may be closed directly by the node). Before it, a node could close a
 * thread only after he reacted (threads-model.ts checkClose, the rule of 2026-11-01: an answer he had
 * not acknowledged was removed from his list), so finished work stayed as cards asking for his
 * Acknowledge. Both hold together this way: nothing he has not read may VANISH (the card goes to his
 * Done group for a day, then to the folded Archived group as every close does, readable with its
 * result and the node's one line of why, and kept while unread: threads-model.ts closedKept), and
 * nothing finished asks for his click.
 *
 * The close is the existing one (close: acked, or dropped for a matter no longer wanted) plus its
 * reason (`close_why`), stored as `closed.why`. No new close kind: `closed.how` is a value an older
 * phone decodes strictly, while an added optional field is one it ignores. Every door a node closes
 * through applies this one rule (tests/core/org/node-close-doors.test.ts): there is one, thread_update
 * close with close_why (threads-model.ts updateThread). A reply's card line state="done" is not such a
 * close: it is read as before the switch (sessions/status-thread-line.ts). Refused: a thread that waits on his
 * decision (needs, its options, a decision a task asks), one that holds a question of his without its
 * answer (holding words only, or none), and a thread of another node. Such a close marks nothing as
 * read or known by him and asks no model whether he reacted (thread-seen-check.ts): it claims no
 * reaction of his.
 */
import { experimentCache } from '../experimental-cache.js';
import { heldOpen } from './thread-answer-facts.js';
import { owesHim } from './thread-answer-ack.js';
import { cardView, sharedAnswers } from './thread-view.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';

const flag = experimentCache('threads_node_closes_finished');
/** The switch as last read (the status sync and the prompt inputs set it). */
export const nodeClosesNow = flag.now;
/** The switch read from the config now (threads-store.ts patchThread, before its seen check). */
export const nodeClosesOn = flag.on;
export const setNodeCloses = flag.set;
/** Tests only. */
export const forgetNodeCloses = flag.forget;

/** The longest reason stored: one line his card shows. */
export const NODE_CLOSE_WHY_MAX = 200;

/** A refusal of a node's finished close, as threads-model.ts throws it (a ThreadError). */
export interface NodeCloseRefusal { code: 'bad_input' | 'not_reacted' | 'no_answer'; status: number; message: string }

/** The field a node adds to close a finished thread, named in every refusal that sends it there. */
export const CLOSE_WHY_FIELD = 'close_why';

/** Words of the refusals below that the op's corrected call reads (ops/org-threads.ts withCorrectedCall). */
export const OTHER_NODE_WORDS = 'only that node closes it as finished';
export const HIS_DECISION_WORDS = 'waits on his decision';

/** The words the not_reacted refusal adds while the switch is on (threads-model.ts notReacted). */
export const FINISHED_DOOR = `Finished or no longer valid, with nothing for him to decide? close it with its reason: ${CLOSE_WHY_FIELD} "<one line: what finished it, or what changed>".`;

/** The reason as stored (one line, cut to its cap), or the refusal of an empty one. Pure. */
export function closeWhyOf(raw: unknown): string | NodeCloseRefusal {
  const w = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!w) return { code: 'bad_input', status: 400, message: `${CLOSE_WHY_FIELD} is empty: add one line saying why it is over (what finished it, or what changed that makes it no longer valid).` };
  return w.length <= NODE_CLOSE_WHY_MAX ? w : `${w.slice(0, NODE_CLOSE_WHY_MAX - 1).trimEnd()}\u2026`;
}

/**
 * Why the node `by` may not close thread `t` of `file` as finished, or null when it may. Only the
 * node whose Threads hold it (a lead never closes a task's thread below this way); never while it
 * waits on his decision; never while a question of his on it has no answer. `shared`: the file's
 * sharedAnswers, when a caller judging many threads of one file computed it once. Pure.
 */
export function finishedCloseRefusal(file: Pick<ThreadsFile, 'taskId' | 'threads'>, t: OrgThread, by: ThreadWriter, shared?: ReadonlySet<string>): NodeCloseRefusal | null {
  if (by !== `task:${file.taskId}`) {
    return { code: 'not_reacted', status: 409, message: `Not closed: thread ${t.id} is on the Threads of ${file.taskId}; ${OTHER_NODE_WORDS} (${CLOSE_WHY_FIELD}). Tell it instead.` };
  }
  if (t.state === 'needs' || (t.options?.length ?? 0) > 0 || t.askOwner) {
    return { code: 'not_reacted', status: 409, message: `Not closed: thread ${t.id} ${HIS_DECISION_WORDS}. His answer, or his own words asking to close it (user_words), closes it; a decision no longer wanted is taken off its card first (state answered or pending, with what changed).` };
  }
  const held = t.messages.find((m) => heldOpen(t, m));
  const card = held ? null : cardView(t, shared ?? sharedAnswers(file.threads), { reply: true });
  if (held || (card && owesHim(card))) {
    // His question as the card draws it owed (thread-answer-ack.ts owesHim), or the one on holding words.
    const words = held?.text ?? (card!.asks ?? card!.waiting)[0]?.messages.at(-1)?.text ?? '';
    return { code: 'no_answer', status: 409, message: `Not closed: his question ${JSON.stringify(words.length > 120 ? `${words.slice(0, 119)}\u2026` : words)} on thread ${t.id} has no answer yet: give him its answer first (a closed card must not hide a question of his).` };
  }
  return null;
}

/**
 * The Threads rules a node reads, with this rule said in place of the sentence it changes, never
 * longer in bytes (tests/core/org/thread-node-close.test.ts): `[old, new]`. One door, thread_update
 * close with close_why, in each form of the rules: the card rules (thread-rules.ts, the summary line
 * and the reply as the card), the op form and the kept form.
 */
export const NODE_CLOSE_SWAPS: ReadonlyArray<readonly [string, string]> = [
  // The card rules with a summary line apart (thread-rules.ts ONE_TAG_CARD).
  ['Use thread_update to split or move a thread, for a fuller summary, and for what a "threads to tidy" note names. ',
    'thread_update: split, move, a fuller summary, tidy; close one over, nothing of his open (close, close_why). '],
  // The card rules with the reply as the card (thread-rules.ts cardReply).
  ['Use thread_update to split or move a thread, and for what a "threads to tidy" note names. ',
    'thread_update: split, move, tidy; close one over, nothing of his open (close, close_why). '],
  // The op form (thread-rules.ts THREADS_KNOWN_RULE).
  ['Silence after your answer is NOT knowing, however clear the answer: the thread stays open in answered with your answer on its card, and you never mark it known or close it then (Walnut refuses). ',
    'Silence is NOT knowing: an answer he asked for and should read stays answered; one finished or no longer valid, nothing for him to decide, no question of his unanswered: close it with close_why. '],
  // The kept form (thread-rules.ts KEPT_BODY).
  ['a close he asked for in his own words (close with user_words quoting him)',
    'a close (user_words quoting him; close_why: why a finished one is over)'],
];

/** `text` with the rule said, while the switch is on; byte for byte the same when off. Pure but for the switch. */
export function withNodeCloses(text: string, on: boolean = nodeClosesNow()): string {
  if (!on) return text;
  let out = text;
  // split/join, never a replacement string: a `$` in a rule's words would be read as a pattern.
  for (const [was, now] of NODE_CLOSE_SWAPS) out = out.split(was).join(now);
  return out;
}
