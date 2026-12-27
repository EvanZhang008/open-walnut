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
import { ANSWER_RETURN_MS } from '../fast-model-call.js';
import { CHAT_READ_MS, notHisWords } from './answer-said.js';
import { snoozedNow, staysToRead, questionLeft } from './thread-view.js';
import { hisWordsOn, type HisWords } from './thread-elsewhere.js';
import { ThreadError, type OrgThread, type ThreadPatch, type ThreadWriter } from './threads-model.js';

/** How old the words may be: his "wait for Monday" of last week says nothing about a question of today. */
export const SNOOZE_WORDS_MS = 24 * 3_600_000;

/** When he wrote `words`, for a snooze of `t` that task `writer` sets (`tasks`: whose chats may hold them). Throws when he did not, or they are spent. */
export async function snoozeSaid(t: OrgThread, words: string, tasks: readonly string[], nowMs = Date.now()): Promise<string> {
  const no = (why: string): ThreadError => new ThreadError('bad_input', 409, `Nothing written: ${why}. Without user_words the snooze is your own: it wakes you, and what waits on him may stay in his sight.`);
  const since = new Date(nowMs - SNOOZE_WORDS_MS).toISOString();
  const until = Math.min((ambientAnswerBy() ?? Infinity) - ANSWER_RETURN_MS, nowMs + CHAT_READ_MS);
  const found = await Promise.all([...new Set(tasks)].map((task) => hisWordsOn(task, words, since, until)));
  const his = found.filter((x): x is HisWords => !!x && x !== 'unread').sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!his || his.at <= since) throw no(his && !found.includes('unread') ? 'he wrote those words more than 24 hours ago: quote what he said since, or leave the card with him' : notHisWords(words, found.includes('unread')));
  // Once per saying: a card that came back at its time is not put away again by the words that put it away before.
  const s = t.snoozed;
  if (s?.by === 'human' && (s.wordsAt ?? s.at) >= his.at && Date.parse(s.until) <= nowMs) throw no(`that wait ended at ${s.until}, and he said nothing newer about it`);
  return his.at;
}

/** What the agent is told of the snooze its call set on `t`: put aside on his words, or its own over a card that still waits on him; none otherwise. Pure. */
export function snoozeStandsNote(t: OrgThread, patch: Pick<ThreadPatch, 'snooze'>, by: ThreadWriter, nowMs = Date.now()): string | undefined {
  const s = t.snoozed;
  if (by === 'human' || !patch.snooze?.trim() || !s || t.closed || s.at !== t.updatedAt) return undefined;
  if (s.wordsAt) return `Put aside as his own Snooze until ${s.until}: his question and unread replies come back under Needs you then, and you are woken. A new result or question from you there brings it back sooner.`;
  if (s.by !== by || snoozedNow(t, nowMs) || !(staysToRead(t, nowMs) || questionLeft(t))) return undefined;
  return 'This card stays under Needs you: your snooze wakes you, but hides nothing he has not read or decided. If he said himself until when it waits, send the snooze again with user_words, his exact words.';
}
