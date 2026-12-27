/**
 * He answers a decision at one place, and another place asks him the same: how that one is known and how it ends (2026-12-27:
 * two cards asked one question, he picked on one, and the other asked on; the same between a task and its subtask). The same
 * decision for certain is card-decision.ts decisionOn's alone to say (answered-twins.ts asks it); who ends the card's question is
 * undecided-write.ts endDecided; which tasks are read is sessions/decision-twins.ts. This file holds the words and facts of it.
 *
 * The question that ends keeps its words and choices, gets his choice as its own (`acted`, with `there`: where he answered),
 * and one sentence that says so (`voidWhy`, which the page draws under it). What keeps waiting: a card with other choices or
 * other words, one asked after his answer, and one with words of his nobody answered: those he is owed first. Pure.
 */
import { withoutCredentials } from '../credential-text.js';
import type { DecisionWords } from '../ask-decision.js';
import { sameDecisionExactly } from './ask-alike.js';
import { answeredAsksOn, hisChoice, type AnsweredAsk } from './his-answers.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { choicesOf } from './thread-ask-choices.js';
import { choseOn } from './thread-picked.js';
import type { ThreadReply } from './thread-requests.js';
import type { Edit } from './thread-requests-edit.js';
import { unansweredOf, type Status5Thread } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';

/** A decision he answered on the card `thread`, of the task `task` when that is another one than the reader's. `byIds`: the reader may not be told a word of it (sessions/card-end.ts mayBeTold). */
export interface AnswerThere { thread: string; title: string; task?: { id: string; title: string }; byIds?: true; said: AnsweredAsk }
/** An answer he took back: the card it was on, that card's task when it is another one, and its time. */
export interface TakenThere { thread: string; task?: string; at: string }

/** What ends those questions among the cards of one write (answered-twins.ts endTwins), handed in by the store. */
export type TwinsEnd = (live: readonly Edit[], before: ReadonlyMap<string, OrgThread>) => void;

const TITLE_MAX = 80, CHOICE_MAX = 200;
const cut = (s: string, max: number): string => { const chars = Array.from(withoutCredentials(s).replace(/\s+/g, ' ').trim()); return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join(''); };

/** Why a question asks him no more, in one sentence he reads under it. */
export function whyThere(a: AnswerThere): string {
  if (a.byIds) return `You answered this on the card ${a.thread}${a.task ? ` of the task ${a.task.id}` : ''}.`;
  const said = `You answered this on "${cut(a.title, TITLE_MAX)}"${a.task ? ` of "${cut(a.task.title, TITLE_MAX)}"` : ''}: ${cut(hisChoice(a.said), CHOICE_MAX)}`;
  return /[.!?\u3002\uff01\uff1f\u2026]$/.test(said) ? said : `${said}.`;
}

/** The answers he gave on `t` with words new since `was`, the card before this write; none for an answer of his that ended it from another card. */
export function givenOn(was: OrgThread | undefined, t: OrgThread): AnsweredAsk[] {
  if (t === was) return [];
  const had = new Set(was?.messages.map((m) => m.id));
  return answeredAsksOn(t).filter((a) => t.messages.some((m) => m.at === a.at && !had.has(m.id) && hisOwnMessage(m)));
}

/** The answers on `was` whose words he has taken back on `t`, the same card now. */
export function takenBackOn(was: OrgThread | undefined, t: OrgThread): AnsweredAsk[] {
  if (!was || t === was || !t.messages.some((m) => m.delivery?.withdrawn)) return [];
  return answeredAsksOn(was).filter((a) => t.messages.some((m) => m.at === a.at && m.delivery?.withdrawn) && was.messages.some((m) => m.at === a.at && !m.delivery?.withdrawn));
}

/** His words on `t` that nobody answered: no answer given elsewhere stands for those (2026-12-23). */
export const owesHim = (t: OrgThread): boolean => { const owed = new Set(unansweredOf(t as unknown as Status5Thread)); return owed.size > 0 && t.messages.some((m) => owed.has(m.id) && hisOwnMessage(m)); };

const same = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The question `r` as his answer at another place leaves it: his pick as `r` itself offers it, wherever it stands among its choices. */
export function endedBy(r: ThreadReply, a: AnswerThere): ThreadReply {
  const { pick } = a.said;
  const own = pick === undefined || a.byIds ? undefined : choicesOf(r).find((c) => same(c.label, pick)) ?? { label: pick };
  const { keptOpen: _open, undecided: _left, ...asked } = choseOn(r, a.said.at, own);
  return { ...asked, acted: { ...asked.acted!, there: { thread: a.thread, ...(a.task ? { task: a.task.id } : {}) } }, voidWhy: whyThere(a) };
}

/** Whether a question of `t` that is the decision `d` (its id, or word for word) ended by his answer at another place, at or after `since` (ms). */
export const wasAnsweredThere = (t: OrgThread, d: DecisionWords, since = 0): boolean => [t.opener, ...t.messages].some((h) =>
  ((h as { replies?: ThreadReply[] } | undefined)?.replies ?? []).some((r) => !!r?.acted?.there && Date.parse(r.acted.at) >= since
    && ((!!d.id && r.askId === d.id) || sameDecisionExactly({ ask: r.ask, options: choicesOf(r).map((c) => c.label) }, d))));
