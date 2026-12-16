/**
 * Only the chat agent files his messages; Walnut only proposes (experiment `threads_agent_files`,
 * 2026-12-16: the user saw the agent file a message of his on the right thread and a Walnut step of
 * its own put it on another). Which thread a chat message of his belongs to is the agent's word: its
 * reply's card lines, thread_update, thread_split. Walnut may tell the agent what it reads (the turn
 * end's SAME proposal, thread-for-now-propose.ts), never act on it. Time decides nothing, and a message
 * the agent says nothing about stays its own card.
 *
 * With the switch on, every place where Walnut itself would put his words somewhere asks here:
 *  - threads-model.ts fileMessage: no join for coming within minutes of his last message
 *    (`timingJoinsNow`); a bare "ok" goes to the node's newest answer only when that is the one answer
 *    he has not reacted to yet (`reactionHomeClear`).
 *  - thread-join-due.ts joinsDue: a remembered join with no reply turn on its mark is dropped
 *    (`no_turn`); only a join asked in a reply turn of the node is proof of the node's word.
 *  - thread-layers-auto-rules.ts mayAutoPlace: a thread holding his words is never put under a parent
 *    by Walnut's own read (`holdsHisWords`); threads with only the node's words still are.
 * Guard: tests/core/org/thread-followup-joins-doors-guard.test.ts (WALNUT_FILES).
 *
 * The switch as last read (`agentFilesNow`, sync for the pure rules), set at boot and on every config
 * change (server.ts followAgentFiles) and read again by the filing of each of his messages
 * (threads-store.ts fileThreadMessage). No store import here: the model imports this.
 */
import { experimentCache } from '../experimental-cache.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { threadReactionAt } from './thread-view.js';

const flag = experimentCache('threads_agent_files');

/** The switch as last read. Sync. */
export const agentFilesNow = (): boolean => flag.now();
/** The switch, read from the config now. */
export const agentFilesOn = (): Promise<boolean> => flag.on();
/** Test seam: set the switch as if read. */
export const setAgentFilesForTest = (on: boolean): void => flag.set(on);

/**
 * Read the switch now and again on each config change (`follow` subscribes the reader), as server.ts
 * starts it. Never throws.
 */
export async function followAgentFiles(follow: (fn: () => void) => void): Promise<void> {
  await flag.on().catch(() => false);
  follow(() => { void flag.on().catch(() => {}); });
}

/**
 * A thread holding a message of his, or one his message opened. Any message counts: a thread's
 * messages are only ever his words as filed (thread-capture.ts; an agent's reply on his card is his
 * action too), and the per-message rule (thread-readable.ts isHisMessage) needs the write's own
 * `posted` ids, which a later read does not have. Pure.
 */
export const hasHisMessage = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => t.messages.length > 0 || t.opened?.by === 'him';

/** With the switch on, a thread of his words Walnut never places on its own read (mayAutoPlace). Pure but for the switch. */
export const holdsHisWords = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => agentFilesNow() && hasHisMessage(t);

/** Walnut joins his chat message to the thread of his last one for its timing alone: only with the switch off. */
export const timingJoinsNow = (): boolean => !agentFilesNow();

/** The node's newest word on `t` (its opener, its summary or an answer) at most `within` before `at`, in ms; NaN when none. */
function newestNodeWord(t: OrgThread, at: number, within: number): number {
  let best = NaN;
  for (const when of [t.opener?.at, t.replyAt, ...t.messages.map((m) => m.answer?.at)]) {
    const ms = when ? Date.parse(when) : NaN;
    if (Number.isFinite(ms) && ms <= at + 60_000 && at - ms <= within && !(ms <= best)) best = ms;
  }
  return best;
}

/**
 * May Walnut join his bare reaction to `newest`, the open thread holding the node's newest word
 * (threads-model.ts latestAnswered)? Off: always, as before. On: only when no other open card holds
 * an answer of the node, within `within`, that he has not reacted to or acted on since (thread-view.ts
 * threadReactionAt): with two such, his "ok" may be about either, and the agent places it. Pure but
 * for the switch.
 */
export function reactionHomeClear(file: Pick<ThreadsFile, 'threads'>, at: string, newest: OrgThread, within: number): boolean {
  if (!agentFilesNow()) return true;
  const now = Date.parse(at);
  const unreacted = (t: OrgThread): boolean => {
    if (t.closed) return false;
    const word = newestNodeWord(t, now, within);
    if (!Number.isFinite(word)) return false;
    const reacted = Date.parse(threadReactionAt(t));
    return !(Number.isFinite(reacted) && reacted >= word);
  };
  return !file.threads.some((t) => t.id !== newest.id && unreacted(t));
}
