/**
 * He answers a decision at one place, and another place asks him the same: how that one is known and how it ends (2026-12-27:
 * two cards asked one question, he picked on one, and the other asked on; the same between a task and its subtask). The same
 * decision is one id both hold for certain, never equal words (answered-twins.ts asksWhatHeSaid); who ends the card's question is
 * undecided-write.ts endDecided; which tasks are read is sessions/decision-twins.ts. This file holds the words and facts of it.
 *
 * The question that ends keeps its words and choices, gets his choice as its own (`acted`, with `there`: where he answered),
 * and one sentence that says so (`voidWhy`, which the page draws under it). What keeps waiting: a card with another decision's id,
 * whatever its words, one with other choices, one asked after his answer, and one with words of his nobody answered: those he is owed first. Pure.
 */
import { withoutCredentials } from '../credential-text.js';
import { replyAsksDecision } from './ask-id-words.js';
import { isDecisionAck } from './decision-ack.js';
import { answeredAsksOn, hisChoice, type AnsweredAsk } from './his-answers.js';
import { owesHim as owes } from './thread-answer-ack.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { choicesOf } from './thread-ask-choices.js';
import { ackedOn, choseOn } from './thread-picked.js';
import type { ThreadReply } from './thread-requests.js';
import type { Edit } from './thread-requests-edit.js';
import type { OrgThread } from './threads-model.js';

/** A decision he answered on the card `thread`, of the task `task` when that is another one than the reader's. `byIds`: the reader may not be told a word of it (sessions/card-end.ts mayBeTold). */
export interface AnswerThere { thread: string; title: string; task?: { id: string; title: string }; byIds?: true; said: AnsweredAsk; /** The time of the answer of his this one took the place of: he picked again, or took another pick back. */ was?: string }
/** An answer he took back: the card it was on, that card's task when it is another one, and its time. */
export interface TakenThere { thread: string; task?: string; at: string }

/** What ends those questions among the cards of one write (answered-twins.ts endTwins), handed in by the store. */
export type TwinsEnd = (live: readonly Edit[], before: ReadonlyMap<string, OrgThread>) => void;

const TITLE_MAX = 80, CHOICE_MAX = 200, WORDS_MAX = 400;
const cutLines = (s: string, max: number): string => { const chars = Array.from(withoutCredentials(s).trim()); return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join(''); };

const cut = (s: string, max: number): string => cutLines(withoutCredentials(s).replace(/\s+/g, ' '), max);

/** Why a question asks him no more, in one sentence he reads under it. */
export function whyThere(a: AnswerThere): string {
  const did = a.said.acked ? 'acknowledged' : 'answered';
  if (a.byIds) return `You ${did} this on the card ${a.thread}${a.task ? ` of the task ${a.task.id}` : ''}.`;
  const place = `"${cut(a.title, TITLE_MAX)}"${a.task ? ` of "${cut(a.task.title, TITLE_MAX)}"` : ''}`;
  if (a.said.acked) return `You acknowledged this on ${place} without choosing.`;
  const said = `You answered this on ${place}: ${cut(hisChoice(a.said), CHOICE_MAX)}`;
  return /[.!?\u3002\uff01\uff1f\u2026]$/.test(said) ? said : `${said}.`;
}

/** His answer `said` on the card `on`, as another card of the same task is told of it. */
export const answerOn = (on: Pick<OrgThread, 'id' | 'title'>, ask: string | undefined, said: Pick<AnsweredAsk, 'pick' | 'acked' | 'chose' | 'at'>): AnswerThere => {
  // His press is known by its own text here too, whichever record it was read from.
  const acked = said.pick === undefined && (said.acked || isDecisionAck(said.chose));
  return { thread: on.id, title: on.title, said: { ask: ask ?? '', decision: '', certain: false, chose: said.chose, at: said.at, ...(said.pick === undefined ? {} : { pick: said.pick }), ...(acked ? { acked: true as const } : {}) } };
};

/** Two answers on one card to one question of it, given at two times: the later took the place of the earlier. */
const sameQuestion = (a: AnsweredAsk, b: AnsweredAsk): boolean => a.at !== b.at && a.decision === b.decision && a.ask === b.ask;

/**
 * The answers that stand on `t` and did not on `was`, the card before this write: one with words of his new there (or that the
 * agent says only now answer it), and one that took the place of another (`was`: that one's time), by another pick or by one he
 * took back. None for an answer of his that ended it from another card.
 */
export function givenOn(was: OrgThread | undefined, t: OrgThread): Array<Pick<AnswerThere, 'said' | 'was'>> {
  // Only a choice of his ends another place, his Acknowledge of that question, or words of his the agent said answer the decision (`quoted`, asked-answer.ts):
  // what else he writes there ("wait, let me think") is for the card he wrote it on, and Walnut reads nothing into it.
  const now = t === was ? [] : answeredAsksOn(t).flatMap((said) => { const m = t.messages.find((x) => x.at === said.at && hisOwnMessage(x)); return m && (said.pick !== undefined || said.marked || said.acked) ? [{ said, m }] : []; });
  if (!now.length) return [];
  // Before this write, only what ended other places then: words nobody had said answer it took no place a newer answer could take.
  const had = new Set(was?.messages.map((m) => m.id)), before = (was ? answeredAsksOn(was) : []).filter((b) => b.pick !== undefined || !!b.marked || !!b.acked);
  // New in this write: his message, or the agent's word that words of his which stood there already answer this question
  // (his chat words are put on the card first; one sentence may be said to answer a second question of the card later).
  const stood = (a: AnsweredAsk): boolean => before.some((b) => b.at === a.at && b.decision === a.decision && b.ask === a.ask);
  const isNew = (said: AnsweredAsk, m: OrgThread['messages'][number]): boolean => !had.has(m.id) || (!!m.quoted && !stood(said));
  return now.flatMap(({ said, m }) => { const old = before.find((b) => sameQuestion(b, said)); return old ? [{ said, was: old.at }] : isNew(said, m) ? [{ said }] : []; });
}

/** The answers on `was` whose words he has taken back on `t`, the same card now, with no answer of his left to that question. */
export function takenBackOn(was: OrgThread | undefined, t: OrgThread): AnsweredAsk[] {
  if (!was || t === was || !t.messages.some((m) => m.delivery?.withdrawn)) return [];
  const gone = answeredAsksOn(was).filter((a) => t.messages.some((m) => m.at === a.at && m.delivery?.withdrawn) && was.messages.some((m) => m.at === a.at && !m.delivery?.withdrawn));
  const left = gone.length ? answeredAsksOn(t) : [];
  return gone.filter((a) => !left.some((b) => sameQuestion(a, b)));
}

/** His words on `t` that nobody answered: no answer given elsewhere stands for those (2026-12-23). */
export const owesHim = (t: OrgThread): boolean => owes(t, (m) => hisOwnMessage(m as OrgThread['messages'][number]));

const same = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The question `r` as his answer at another place leaves it: his pick as `r` itself offers it, wherever it stands among its choices. */
export function endedBy(r: ThreadReply, a: AnswerThere): ThreadReply {
  const { pick, acked } = a.said, words = a.byIds || acked ? undefined : hisChoice(a.said);
  const offered = pick === undefined ? undefined : choicesOf(r).find((c) => same(c.label, pick));
  // A question an agent said is the one he answered (his-answers.ts AnsweredAsk `same`) that does not offer his pick: his words
  // answer it as they are, never mapped to one of its choices.
  const own = pick === undefined || a.byIds || (a.said.same && !offered) ? undefined : offered ?? { label: pick };
  const { keptOpen: _open, undecided: _left, ...asked } = acked ? ackedOn(r, a.said.at) : choseOn(r, a.said.at, own);
  return { ...asked, acted: { ...asked.acted!, there: { thread: a.thread, ...(a.task ? { task: a.task.id } : {}), ...(words && (words !== pick || !own) ? { words: cutLines(words, WORDS_MAX) } : {}) } }, voidWhy: whyThere(a) };
}

/** Whether the question `r` ended by the answer that `a` took the place of. */
export const followsAnswer = (r: ThreadReply, a: AnswerThere): boolean => !!a.was && r.kind === 'ask' && r.acted?.at === a.was && r.acted.there?.thread === a.thread && r.acted.there.task === a.task?.id;

/** Whether a question of `t` that is the decision `id` for certain ended by his answer at another place, at or after `since` (ms). */
export const wasAnsweredThere = (t: OrgThread, id: string | null | undefined, since = 0): boolean => [t.opener, ...t.messages].some((h) =>
  ((h as { replies?: ThreadReply[] } | undefined)?.replies ?? []).some((r) => !!r?.acted?.there && Date.parse(r.acted.at) >= since && replyAsksDecision(r, id)));
