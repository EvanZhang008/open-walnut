/**
 * THE one reader of the decisions the user answered on a thread. A pick counts wherever it is made, in a lead's view or on
 * the task's own Threads: a mark that only one of them leaves would miss the other, and the same question would be asked
 * again. The answer stands on the message that asked (ThreadReply `acted`, judged by answeredByHim): the question, its
 * id, its choices, what he picked and when, through every later answer, report and question of the card. A pick he took
 * back clears it (thread-take-back.ts).
 *
 * What is no answer of his to a decision:
 *  - one the card asked again after it, in the same words or under the same id (a reworded question keeps its id): he never
 *    saw that one, and a stale answer must not stand for it;
 *  - one its task asks him anew somewhere else and still waits for (asksAnew, over the task's other cards and its report):
 *    what he chose is void until he answers that one (a choice can stop being valid, and the task then asks again with a
 *    reason on a second card: no other task may be told to act on the void choice);
 *  - words of his that end as a question: he asked back;
 *  - what another task answered for him, a session filed as his words, or he took back or never sent (hisOwnMessage).
 *
 * An answer in an older format may have no such record: it is read from the user's message, which names the decision
 * (`answers`) or keeps what it took off the card (`took`). Pure.
 */
import type { DecisionWords } from '../ask-decision.js';
import { cardAnswerWordsOn } from '../user-status.js';
import { decisionsAsked, sameDecisionExactly, threadWords } from './ask-alike.js';
import { certainAskId, holdsDecisionId, holdsDecisionIdCertainly, marksAskId, replyAsksDecision, sameDecisionId, wordsOnlyAskId } from './ask-id-words.js';
import { decisionNamedIn, decisionReply, hisOwnMessage } from './thread-answer-facts.js';
import { choicesOf } from './thread-ask-choices.js';
import { DECISION_ACK_TEXT, isDecisionAck } from './decision-ack.js';
import { ackedWithoutPick } from './thread-picked.js';
import { optionOf, pickLabelOf, waysRead } from './thread-repick.js';
import { answeredByHim, decisionSettled, validReplies, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { asksDecision } from './undecided.js';

/** A decision he answered. */
export interface AnsweredAsk {
  /** The question as it stood when he answered it. */
  ask: string;
  /** Its choices, [] for none; absent when the record is too old to say. */
  options?: readonly string[];
  /** Its id, '' for none, and whether the card held that id for certain (ask-id-words.ts). */
  decision: string;
  certain: boolean;
  /** The id the same question has on the card its task's session named as asking it too (StatusReport.decision_owner `named`). */
  same?: string;
  /** The choice he picked; absent when he answered in words of his own. */
  pick?: string;
  /** Words of his own that the agent said answer the question (his message's `quoted`, asked-answer.ts): his answer, as a pick is. */
  marked?: true;
  /** He closed its card and answered nothing (closedAsksOn). */
  closed?: true;
  /** He acknowledged it and picked nothing (decision-ack.ts): it is over everywhere it is asked, and may be asked again. */
  acked?: true;
  /** His words as filed: the choice, or what he typed. */
  chose: string;
  at: string;
}

/**
 * What he answered, and nothing else: his words as he wrote them, without the frame a card's answer is sent in (`Answer to
 * "<question>": <words>`), or the choice alone where he wrote no more than that. A choice with words of his under it is told with
 * them, since they may limit it ("Yes", and under it "but only once the shelf labels are printed", is no plain "Yes"). Pure.
 */
export function hisChoice({ ask, pick, chose, acked }: Pick<AnsweredAsk, 'ask' | 'pick' | 'chose' | 'acked'>): string {
  if (acked) return DECISION_ACK_TEXT;
  if (pick === undefined) return cardAnswerWordsOn(chose, [ask]);
  // The frame may quote the question in other words than the record keeps: what stands after it names the choice.
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase(), said = waysRead(chose).find((w) => flat(w).startsWith(flat(pick)));
  return said && flat(said) !== flat(pick) ? said.trim() : pick;
}

const QUESTION_BACK = /[?\uff1f]\s*$/;
/** Words of his that end as a question (either width of the mark), more than the choice he pressed: he asked back. Pure. */
export const asksBack = (text: string, pick?: string): boolean => text.trim() !== pick?.trim() && QUESTION_BACK.test(text);

const asksOf = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => (h?.replies?.length ? validReplies(h.replies) : [])).filter((r) => r.kind === 'ask');
/** A message of `t` may keep, or name, an answer of his: most cards of a node hold none, and nothing more of them is read. */
const mayHold = (t: OrgThread): boolean => t.messages.some((m) => !!m.answers || !!m.took || !!m.repick)
  || [t.opener, ...t.messages].some((h) => Array.isArray(h?.replies) && h.replies.some((r) => !!r?.acted && answeredByHim(r)));
const later = (a: string | undefined, b: string): boolean => !!a && Date.parse(a) > Date.parse(b);
const idOf = (r: ThreadReply): string => certainAskId(r) ?? '';
const words = (r: ThreadReply) => ({ ask: r.ask, options: choicesOf(r).map((c) => c.label) });

/** A decision that waits on him now: since when, its question and choices, and the id it holds for certain. */
export interface Asking extends DecisionWords { at?: string }

/** Every decision the cards of one task wait on him for now, one a plain reply left open too. Pure. */
export const askingNow = (threads: readonly OrgThread[]): Asking[] =>
  threads.filter((t) => !t.mergedInto).flatMap(decisionsAsked).map((as) => ({ at: as.needsAt ?? as.createdAt, ...threadWords(as), id: certainAskId(as) }));

/** `x`, of the same task, asks the decision he answered in `a` anew: later, and the same for certain (the id both hold, or the question and choices word for word). Pure. */
export const asksAnew = (x: Asking, a: AnsweredAsk): boolean => later(x.at, a.at)
  && ((a.certain && !!a.decision && x.id?.toLowerCase() === a.decision.toLowerCase()) || (!!a.options && sameDecisionExactly(x, { ask: a.ask, options: a.options })));

/**
 * The question offers choices and the user's reply picks none of them. Such a reply settles the decision only on the card it
 * is written on: the task that gets it, once it has replied, is never turned away when it asks again (ask-repeat.ts
 * answersFor), since no choice has been made and the task still needs one. Words under a question with no choices are an
 * answer to it, and so are words the agent said answer it (`marked`). Pure.
 */
export const picksNone = (a: Pick<AnsweredAsk, 'pick' | 'options' | 'marked' | 'acked' | 'closed'>): boolean => !!a.acked || (a.pick === undefined && !a.marked && !a.closed && !!a.options?.length);

/** He closed the card on `r` and answered nothing. */
const shutUnanswered = (r: ThreadReply): boolean => r.acted?.how === 'close' && !r.acted.ended;

/** The message of his that a session quoted as it closed `t` for him; none when he took it back. */
const closingWords = (t: OrgThread): ThreadMessage | undefined => t.messages.find((m) => m.id === t.closed?.quoted?.message && hisOwnMessage(m));
/** His words that ended `r` picked no choice and are the very words `t` was closed on: he asked for the close with them, so it ended as his own close ends it. */
const shutByWords = (t: OrgThread, r: ThreadReply): boolean => r.acted?.how === 'reply' && !!r.acted.ended && closingWords(t)?.at === r.acted.at && pickLabelOf(r, t) === undefined;
/** The user closed the card after words to `r` that picked none of its choices: that close is the last word on it, whether or not those words were answered. */
const shutAfterWords = (t: OrgThread, r: ThreadReply): boolean => t.closed?.by === 'human' && r.acted?.how === 'reply' && !!r.acted.ended && pickLabelOf(r, t) === undefined;

/** The answer the asking message `r` of `t` keeps, or null; `shut`: his close of it, in place of an answer, which the caller judged. */
function kept(t: OrgThread, r: ThreadReply, asks: readonly ThreadReply[], shut = false): AnsweredAsk | null {
  if (!r.acted || !(shut || answeredByHim(r))) return null;
  // A close is told with the words it was made on alone: those the session quoted, where they were written to this question. What was written to it before is not them.
  const { at } = r.acted, on = shut ? closingWords(t) : undefined;
  const said = !shut ? t.messages.find((m) => m.at === at) : on && (on.at === at || sameDecisionId(on.onQuestion?.askId, idOf(r))) ? on : undefined;
  if (said && !hisOwnMessage(said)) return null;
  const its = words(r);
  // In an older format a press on a report's card is filed as a plain reply with no pick, and an asking message may keep its
  // choices apart (choicesOf): the choice his words name, alone or with words of his under it, is his pick.
  const pick = shut ? undefined : pickLabelOf(r, t) ?? optionOf(said, its.options, its.ask);
  // His words stand on the card he wrote them on: another card his answer ended too keeps what he wrote under his pick, else has none to tell.
  const chose = said?.text?.trim() || (pick && r.acted.there?.words) || pick;
  // The agent said these words of his answer this very question (asked-answer.ts answeredWith names it on his message): one
  // sentence may stand under two questions of a card, and the word for one says nothing of the other.
  const id = idOf(r), named = said && decisionNamedIn(said);
  const marked = !pick && !!said?.quoted && !!said.onQuestion?.named && (named ? !!id && named.toLowerCase() === id.toLowerCase() : asks.filter((x) => x.acted?.at === at).length === 1);
  // Words that end as a question asked back, unless the agent read them and said they answer it.
  if (!shut && (!chose || !(pick || r.acted.ended) || (!marked && asksBack(chose, pick)))) return null;
  const ask = its.ask?.trim() || said?.took?.ask?.trim();
  if (!ask) return null;
  // Asked again since, answered or not: that asking is the one to read.
  if (asks.some((x) => x !== r && later(x.at, at) && ((!!id && idOf(x).toLowerCase() === id.toLowerCase()) || sameDecisionExactly(words(x), its)))) return null;
  if (later(t.needsAt, at) && ((!!id && (holdsDecisionId(t, id) || wordsOnlyAskId(t) === id)) || sameDecisionExactly({ ask: t.ask, options: t.options?.map((o) => o.label) }, its))) return null;
  const certain = !!id && !r.askIdAlike && !marksAskId(t.askIdByWords, id) && !marksAskId(said?.took?.askIdByWords, id);
  return { ask, options: its.options, decision: id, certain, ...(pick ? { pick } : ackedWithoutPick(r) ? { acked: true as const } : marked ? { marked: true as const } : {}), ...(shut ? { closed: true as const } : {}), chose: chose ?? '', at: shut ? t.closed?.at ?? at : at };
}

/** The newest answer of `t` that its asking message does not keep (an older format), read from the user's message `m`; undefined: not this one. */
function marked(t: OrgThread, m: ThreadMessage, asks: readonly ThreadReply[]): AnsweredAsk | null | undefined {
  const named = decisionNamedIn(m), took = m.took, options = took?.options?.map((o) => o.label), id = named ?? (took && certainAskId(took));
  if (!id || m.answers?.stale || !decisionReply(m)) return undefined;
  const pick = options && optionOf(m, options, took?.ask);
  // No mark of the decision: only one of its choices says he answered it.
  if (!named && !pick) return undefined;
  // The card's own record of that question says he has not answered it.
  if (asks.some((r) => replyAsksDecision(r, id) && !decisionSettled(r))) return null;
  // A card that asked again after his words holds a question he never saw (the id stays with a reworded ask).
  if (asksBack(m.text, pick) || later(t.needsAt, m.at)) return null;
  const its = !!took?.ask && (certainAskId(took) ?? id) === id, onCard = holdsDecisionId(t, id) || wordsOnlyAskId(t) === id;
  const ask = its ? took.ask : onCard ? t.ask : t.reportAsk?.id === id ? t.reportAsk.ask : undefined;
  // An older answer is to words the card no longer holds: nothing certain to read.
  if (!ask?.trim()) return null;
  return { ask, ...(its && options ? { options } : {}), decision: id, certain: its ? !marksAskId(took.askIdByWords, id) : onCard ? holdsDecisionIdCertainly(t, id) : true, ...(pick ? { pick } : isDecisionAck(m.text) ? { acked: true as const } : {}), chose: m.text, at: m.at };
}

/**
 * Every decision he answered on `t`, of any age. None for a letter's or a Board choice's card (they answer through their own
 * door), a pointer to another task's ask, or a card moved or merged away (its copy is read where it went).
 */
export function answeredAsksOn(t: OrgThread): AnsweredAsk[] {
  if (t.letter || t.choice || t.askOwner || t.movedTo || t.mergedInto || !mayHold(t)) return [];
  const asks = asksOf(t), out = asks.flatMap((r) => kept(t, r, asks) ?? []);
  // One waiting on him now holds a decision he has not answered, or one asked anew.
  if (asksDecision(t)) return out;
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i]!;
    // The asking message keeps this one, or says why it is no answer.
    if (asks.some((r) => r.acted?.at === m.at && (r.acted.pick || r.acted.ended))) break;
    const a = marked(t, m, asks);
    if (a === undefined) continue;
    if (a && !out.some((x) => x.at === a.at)) out.push(a);
    break;
  }
  return out;
}

/**
 * Every decision of `t` he closed the card on and answered nothing: over for him, and no answer to act on. Asked again since, it is none (kept).
 * A new line on the card opens it and leaves that question over, so it counts on an open card as well; a close taken back leaves no such mark (thread-report-ask.ts closeTakenBack).
 * One his words ended counts too where a session closed the card on those words: read as a reply that picks nothing, it was asked of him again.
 */
export function closedAsksOn(t: OrgThread): AnsweredAsk[] {
  if (t.letter || t.choice || t.askOwner || t.movedTo || t.mergedInto) return [];
  const asks = asksOf(t), out = asks.filter((r) => shutUnanswered(r) || shutByWords(t, r) || shutAfterWords(t, r)).flatMap((r) => kept(t, r, asks, true) ?? []);
  // Words that named no question ended the card's own: the card holds it, and no message of it says so.
  const said = closingWords(t), id = said?.took && said.onQuestion?.askId;
  if (id && t.ask?.trim() && holdsDecisionId(t, id) && !later(t.needsAt, said.at) && !asks.some((r) => idOf(r).toLowerCase() === id.toLowerCase())) {
    out.push({ ask: t.ask, decision: id, certain: holdsDecisionIdCertainly(t, id), closed: true, chose: said.text, at: t.closed!.at });
  }
  return out;
}
