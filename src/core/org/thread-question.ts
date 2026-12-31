/**
 * His questions and the reply turn that answers them: the messages a reply answers (inReplyTurn)
 * and the state a merge leaves (mergedState). Nothing here reads whether his words ask something (2026-12-27). Once the home of the experiment threads_each_question (each question its
 * own thread, never merged before its answer), removed 2026-12-19: only the agent files his messages.
 * Pure. No store import here: the model and the stores import this.
 */
import type { OrgThread, ThreadMessage, ThreadState } from './threads-model.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import type { ReplyTurn } from './thread-mark-types.js';
export type { ReplyTurn } from './thread-mark-types.js';

/** Words compared as he wrote them, case and spacing aside. */
export const wordsKey = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The most ids ReplyTurn.queued names; past it, `queuedAll`. */
export const QUEUED_IDS_MAX = 200;
const REPLY_TURN_MS = 6 * 3600_000;

/** `q` is a message of his this reply answers (ReplyTurn). Pure. */
export function inReplyTurn(q: Pick<ThreadMessage, 'id' | 'sid' | 'at'>, turn?: ReplyTurn): boolean {
  if (!turn || turn.queuedAll || q.sid !== turn.sid || q.at > turn.upTo || turn.queued?.includes(q.id)) return false;
  if (turn.read) return turn.read.includes(q.id);
  return turn.after ? q.at > turn.after : Date.parse(turn.upTo) - Date.parse(q.at) <= REPLY_TURN_MS;
}

/**
 * The state of `into` once `from` joined it (mergeThreads), as the patch to spread. His words joined
 * it, so it is the node's turn again (working), unless they came in the merging reply's own turn: that reply
 * answers them, so they move nothing but a card put aside, which reads answered. Words answered in an
 * earlier turn move nothing: a card still waiting or worked on stays so (review 2026-11-30: such a
 * merge turned a card whose work went on into Done). Empty: the state stays. Pure.
 */
export function mergedState(
  from: Pick<OrgThread, 'opener' | 'createdAt' | 'messages' | 'state'>, into: Pick<OrgThread, 'state'>, turn?: ReplyTurn,
): { state?: ThreadState } {
  if (!from.messages.length) return {};
  // Every word of his that joined has its answer already: nothing new for the node, the target stays.
  if (from.messages.every((m) => !waitsForAnswer(from, m))) return {};
  // The rest came in the merging reply's own turn: that reply is their answer, read under them once
  // the turn ends (2026-11-30, real use: six merges by op, each with his words quoted, turned an
  // answered card working, and once those answers were read it stayed working with none owed).
  // Only a turn with its start known: with none (after a restart) every message of the last hours would read as this turn's.
  if (turn?.after && from.messages.every((m) => !waitsForAnswer(from, m) || inReplyTurn(m, turn))) return into.state === 'pending' ? { state: 'answered' } : {};
  return into.state === 'answered' || into.state === 'pending' ? { state: 'working' } : {};
}
