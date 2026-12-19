/**
 * Only the chat agent files his messages; Walnut only proposes (2026-12-16: the user saw the agent file
 * a message of his on the right thread and a Walnut step of its own put it on another; once the
 * experiment threads_agent_files, everyone's since 2026-12-19). Which thread a chat message of his
 * belongs to is the agent's word: its reply's card lines, thread_create, thread_update, thread_split.
 * Time decides nothing, and his chat message stays chat until the agent opens or joins a thread for it
 * (thread-chat-first.ts).
 *
 * Every place where Walnut itself would put his words somewhere asks here:
 *  - threads-model.ts fileMessage: a bare "ok" goes to the node's newest answer only when that is the
 *    one answer in his sight he has not reacted to yet (`reactionHomeClear`).
 *  - thread-layers-auto-rules.ts mayAutoPlace: a thread holding his words is never put under a parent
 *    by Walnut's own read (`holdsHisWords`); threads with only the node's words still are.
 *  - Walnut's own merges never move a thread holding his words (`holdsHisWords`): the answered check
 *    (thread-answered-check.ts markAnsweredGroup: the oldest question's thread takes the answer, the
 *    others are left) and one reply's cards (thread-one-reply.ts mergeOneReply).
 *  - The Stop check's exemption of his held chat (`owesNoLine`).
 * Guard: tests/core/org/thread-followup-joins-doors-guard.test.ts. No store import here: the model imports this.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { summaryReadText, threadReactionAt } from './thread-view.js';
import { reactedSince } from './thread-reacted.js';

/**
 * A thread holding a message of his, or one his message opened. Any message counts: a thread's
 * messages are only ever his words as filed (thread-capture.ts; an agent's reply on his card is his
 * action too), and the per-message rule (thread-readable.ts isHisMessage) needs the write's own
 * `posted` ids, which a later read does not have. Pure.
 */
export const hasHisMessage = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => t.messages.length > 0 || t.opened?.by === 'him';

/** A thread of his words Walnut never places on its own read (mayAutoPlace). Pure. */
export const holdsHisWords = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => hasHisMessage(t);

/** A thread his view can show for what it holds: open, not snoozed, waiting on him or answered. Pure. */
export function inHisSight(t: OrgThread, now: number): boolean {
  const snoozed = !!t.snoozed && Date.parse(t.snoozed.until) > now;
  return !t.closed && !snoozed && (t.state === 'needs' || t.state === 'answered');
}

/**
 * The node's newest word on `t` (its opener, its summary or an answer) at most `within` before `at`, with
 * its words for his reading time (a summary's through thread-view.ts summaryReadText); null when none.
 */
function newestNodeWord(t: OrgThread, at: number, within: number): { ms: number; at: string; text: string } | null {
  let best: { ms: number; at: string; text: string } | null = null;
  const words: Array<[string | undefined, () => string]> = [
    [t.opener?.at, () => t.opener?.text ?? ''],
    [t.replyAt, () => summaryReadText(t)],
    ...t.messages.map((m): [string | undefined, () => string] => [m.answer?.at, () => m.answer?.text ?? '']),
  ];
  for (const [when, text] of words) {
    const ms = when ? Date.parse(when) : NaN;
    if (Number.isFinite(ms) && ms <= at + 60_000 && at - ms <= within && !(best && ms <= best.ms)) best = { ms, at: when!, text: text() };
  }
  return best;
}

/**
 * May Walnut join his bare reaction to `newest`, the open thread holding the node's newest word
 * (threads-model.ts latestAnswered)? Only when no other card in his sight
 * (inHisSight: open, not snoozed, answered or waiting on him; a working card's status line rewrites
 * its summary every turn and is no answer for him) holds a word of the node's, within `within`, that he
 * has not reacted to since: not on that card (thread-view.ts threadReactionAt) and not anywhere on the
 * node (thread-reacted.ts reactedSince, the node-wide receipt: a request he typed after it, late enough
 * to have read it, read what came before). With two such, his "ok" may be about either, and the agent places
 * it. Pure.
 */
export function reactionHomeClear(file: ThreadsFile, at: string, newest: OrgThread, within: number): boolean {
  const now = Date.parse(at);
  const unreacted = (t: OrgThread): boolean => {
    if (!inHisSight(t, now)) return false;
    const word = newestNodeWord(t, now, within);
    if (!word) return false;
    const reacted = Date.parse(threadReactionAt(t));
    if (Number.isFinite(reacted) && reacted >= word.ms) return false;
    return !reactedSince(file, word);
  };
  return !file.threads.some((t) => t.id !== newest.id && unreacted(t));
}

/**
 * A chat-only thread owes no card line: the Stop check's "your reply holds no card line for thread ..."
 * hold skips it, as a reply that leaves his message as chat is a whole answer. Pure.
 */
export const owesNoLine = (t: Pick<OrgThread, 'forNow' | 'chatOnly'>): boolean => !!t.forNow && !!t.chatOnly;
