/**
 * Only the chat agent files the user's messages; Walnut only proposes, because a separate Walnut step
 * could move a message the agent already filed correctly to another thread. This applies to everyone
 * (formerly the experiment threads_agent_files). Which thread a user's chat message belongs to is the
 * agent's word: its reply's card lines, thread_create, thread_update, thread_split.
 * Time decides nothing, and a chat message stays chat until the agent opens or joins a thread for it
 * (thread-chat-first.ts).
 *
 * Every place where Walnut itself would put the user's words somewhere asks here:
 *  - threads-model.ts fileMessage: a bare "ok" goes to the node's newest answer only when that is the
 *    one answer in the user's sight without a reaction yet (`reactionHomeClear`).
 *  - status-thread-title.ts: a thread holding the user's words is never merged by an answer's title (`hasHisMessage`).
 *  - The Stop check's exemption of the user's held chat (`owesNoLine`).
 * Guard: tests/core/org/thread-followup-joins-doors-guard.test.ts. No store import here: the model imports this.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { hasThreadNews, threadReactionAt } from './thread-view.js';
import { answerTo } from './thread-said.js';

/**
 * A thread holding a message of his, or one his message opened. Any message counts: a thread's
 * messages are only ever his words as filed (thread-capture.ts; an agent's reply on his card is his
 * action too), and the per-message rule (is it his) needs the write's own
 * `posted` ids, which a later read does not have. Pure.
 */
export const hasHisMessage = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => t.messages.length > 0 || t.opened?.by === 'him';

/** A thread his view can show for what it holds: open, not snoozed, waiting on him or answered. Pure. */
export function inHisSight(t: OrgThread, now: number): boolean {
  const snoozed = !!t.snoozed && Date.parse(t.snoozed.until) > now;
  return !t.closed && !snoozed && (t.state === 'needs' || t.state === 'answered');
}

/**
 * When the node last spoke on `t` (its opener, its summary or an answer), at most `within` before `at`; null when it did not.
 */
function newestNodeWord(t: OrgThread, at: number, within: number): number | null {
  let best: number | null = null;
  for (const when of [t.opener?.at, t.replyAt, ...t.messages.map((m) => answerTo(m)?.at)]) {
    const ms = when ? Date.parse(when) : NaN;
    if (Number.isFinite(ms) && ms <= at + 60_000 && at - ms <= within && !(best !== null && ms <= best)) best = ms;
  }
  return best;
}

/**
 * May Walnut join his bare reaction to `newest`, the open thread holding the node's newest word
 * (threads-model.ts latestAnswered)? Only when no other card in his sight
 * (inHisSight: open, not snoozed, answered or waiting on him; a working card's status line rewrites
 * its summary every turn and is no answer for him) holds a word of the node's, within `within`, that he
 * has not read by its marks nor reacted to on that card since (thread-view.ts hasThreadNews, threadReactionAt). With two such,
 * his "ok" may be about either, and the agent places it. Pure.
 */
export function reactionHomeClear(file: ThreadsFile, at: string, newest: OrgThread, within: number): boolean {
  const now = Date.parse(at);
  const unreacted = (t: OrgThread): boolean => {
    if (!inHisSight(t, now)) return false;
    const word = newestNodeWord(t, now, within);
    return word !== null && !(Date.parse(threadReactionAt(t)) >= word) && hasThreadNews(t);
  };
  return !file.threads.some((t) => t.id !== newest.id && unreacted(t));
}

/**
 * A chat-only thread owes no card line: the Stop check's "your reply holds no card line for thread ..."
 * hold skips it, as a reply that leaves his message as chat is a whole answer. Pure.
 */
export const owesNoLine = (t: Pick<OrgThread, 'forNow' | 'chatOnly'>): boolean => !!t.forNow && !!t.chatOnly;
