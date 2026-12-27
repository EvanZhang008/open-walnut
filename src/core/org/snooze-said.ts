/**
 * He said in his own words until when a card may wait ("wait for Monday to review it"): thread_update `snooze` with
 * `user_words`. The snooze is then his own, stored as his press on the card's Snooze stores it (threads-model.ts
 * updateThread): the card leaves Needs you with its question, its choices and its unread replies kept, and comes back at
 * the time. An agent's own snooze does not hide what he has not read, nor a decision left open (thread-view.ts snoozedNow).
 *
 * Walnut checks that he wrote the words, lately, and reads nothing into them: the time, and that they are about this card,
 * are the agent's reading. They answer no decision.
 */
import { ambientAnswerBy } from '../../lib/answer-by.js';
import { clause } from '../../utils/format.js';
import { ANSWER_RETURN_MS } from '../fast-model-call.js';
import { CHAT_READ_MS, notHisWords } from './answer-said.js';
import { waitingOnCard } from './asked-answer.js';
import { hisWordsOn, type HisWords } from './thread-elsewhere.js';
import { isTold, validReplies } from './thread-requests.js';
import { sweepUnseen } from './thread-sweep.js';
import { questionLeft, snoozedNow, staysToRead } from './thread-view.js';
import { ThreadError, type OrgThread, type ThreadPatch, type ThreadWriter } from './threads-model.js';

/** How old the words may be: his "wait for Monday" of last week says nothing about a question of today. */
export const SNOOZE_WORDS_MS = 24 * 3_600_000;

const refused = (why: string): ThreadError => new ThreadError('bad_input', 409, `Nothing written: ${clause(why)}. Without user_words the snooze is your own: it wakes you, and what waits on him may stay in his sight.`);

/**
 * Words he wrote at `saidAt` count as a press of Snooze at that moment. So they are over once he pressed Snooze, Unsnooze or
 * Undo here since, or once they put the card aside (OrgThread.snoozeHeardAt; while that snooze runs they may set its time
 * right), and they put aside only what stood on the card then: a question or reply that came later he has never seen.
 * Throws when they do not count. `shared`: thread-view.ts nodeShared. Pure.
 */
export function checkSnoozeWords(t: OrgThread, saidAt: string, shared: ReadonlySet<string>, nowMs: number): void {
  const s = t.snoozed, runs = !!s && Date.parse(s.until) > nowMs && !s.ended;
  const pressed = s?.by === 'human' && !s.wordsAt ? s.at : '', heard = [t.snoozeHeardAt ?? '', pressed].sort().pop()!;
  if (heard >= saidAt && !(runs && s.wordsAt === saidAt)) throw refused('those words put this card aside once already, or he set its snooze himself since he wrote them: leave it with him until he says so again');
  const replies = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).filter((r) => !r.acted && !isTold(r));
  const newest = (of: ReadonlyArray<{ at: string }>): string | undefined => of.map((x) => x.at).filter((at) => at > saidAt).sort().pop();
  // A second question on a card that asks him already keeps the first one's time on the card (needsAt): its own message says when it came.
  const asked = newest([...waitingOnCard(t), ...replies.filter((r) => r.kind === 'ask')]), said = asked ?? newest([...replies, ...sweepUnseen(t, nowMs, shared)]);
  if (said) throw refused(`${asked ? 'the question' : 'a reply he has not read'} of ${said} came after his words of ${saidAt}, so they are not about it, and the card stays with him`);
}

/** When he wrote `words`, for a snooze of `t` (`tasks`: whose chats may hold them). Throws when he did not write them, or not lately. The rest is checked under the lock (checkSnoozeWords). */
export async function snoozeSaid(words: string, tasks: readonly string[], nowMs = Date.now()): Promise<string> {
  const since = new Date(nowMs - SNOOZE_WORDS_MS).toISOString();
  const until = Math.min((ambientAnswerBy() ?? Infinity) - ANSWER_RETURN_MS, nowMs + CHAT_READ_MS);
  const found = await Promise.all([...new Set(tasks)].map((task) => hisWordsOn(task, words, since, until)));
  const his = found.filter((x): x is HisWords => !!x && x !== 'unread').sort((a, b) => b.at.localeCompare(a.at))[0];
  if (his && his.at > since) return his.at;
  const unread = found.includes('unread');
  throw refused(his && !unread ? 'he wrote those words more than 24 hours ago: quote what he said since, or leave the card with him' : notHisWords(words, unread));
}

/** What the agent is told of the snooze its call set on `t`: put aside on his words, or its own over a card that still waits on him; none otherwise. Pure. */
export function snoozeStandsNote(t: OrgThread, patch: Pick<ThreadPatch, 'snooze'>, by: ThreadWriter, nowMs = Date.now()): string | undefined {
  const s = t.snoozed;
  if (by === 'human' || !patch.snooze?.trim() || !s || t.closed || s.at !== t.updatedAt) return undefined;
  if (s.wordsAt) return `Put aside as his own Snooze until ${s.until}: his question and unread replies come back under Needs you then, and you are woken. A new result or question from you there brings it back sooner.`;
  if (s.by !== by || snoozedNow(t, nowMs) || !(staysToRead(t, nowMs) || questionLeft(t))) return undefined;
  return 'This card stays under Needs you: your snooze wakes you, but hides nothing he has not read or decided. If he said himself until when it waits, send the snooze again with user_words, his exact words.';
}
