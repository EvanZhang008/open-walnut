/**
 * Which decision a card line asks, read against the one its thread holds: that one again, or another. THE one place for both
 * (reply-card-decision.ts writes the line by it: asksStanding, needsPatch, applyNeedsCard). Pure.
 */
import { cutEnd } from '../text-cut.js';
import type { CardTag } from '../../lib/card-tag.js';
import { choicesRead, namesNoQuestion } from '../../lib/card-question.js';
import { replyPartText } from './reply-part.js';
import { THREAD_ASK_MAX, type OrgThread } from './threads-model.js';
import { withoutAsk } from './thread-text-stands.js';
import { putTwice } from './ask-alike.js';
import { opAskedThisTurn, opWroteThisTurn, type TurnBound } from './reply-card-op.js';
import { asksDecision, oneWaiting, questionsOn } from './undecided.js';
import { LINE_PARTS } from '../../lib/card-line-words.js';

/** What a decision line reads of its thread. */
export type DecisionThread = Pick<OrgThread, 'id' | 'title' | 'titled' | 'state' | 'closed'> & Partial<Pick<OrgThread, 'ask' | 'reply' | 'lineReplyAt' | 'reply_sid' | 'reportAsk' | 'reportAskedAt' | 'opener' | 'options' | 'needsAt' | 'replyAt' | 'messages' | 'letter' | 'askId' | 'turnWrites'>>;

/**
 * The decision this line asks is already up on its thread (the same question and choices): the
 * check at the turn's end wrote it and its hold was lost (a check that outlived its time, a restart
 * between the two), or an earlier turn's line is repeated. Written again it is refused as an ask
 * already up, or rewrites a card he has seen. One the line calls new is another question in the very same words too
 * (ask-id-words.ts, rule 1), or the one that waits ends with no answer and nobody hears of it: it is up already only as the same write
 * sent twice, with every word he reads there, or as what this turn's own op put up, which the line of that turn draws. Pure.
 */
export function askedAlready(t: DecisionThread, c: CardTag, op?: TurnBound): boolean {
  if (t.closed || t.state !== 'needs' || !sameAskAs(t, c) || !sameChoices(t, c)) return false;
  if (c.decision !== 'new' || opPutIt(t, op)) return true;
  return putBefore(t, c) === t.askId;
}

/** The id of the question waiting on `t` that the line calls new and put there before, in every word he reads (ask-alike.ts putTwice). Its choices have no lines under them, so those are not compared. */
export const putBefore = (t: DecisionThread, c: CardTag): string | undefined => (c.decision !== 'new' || t.closed ? undefined
  : putTwice({ ...t, messages: t.messages ?? [] } as OrgThread, (was) => ({ ...was, ask: sameAskAs(was, c) ? was.ask : c.ask, ask_more: lineWords(c), ask_options: sameChoices({ options: was.ask_options as OrgThread['options'] }, c) ? was.ask_options : [] })));

/** This turn's own op put the question `t` asks: by the time it waits since, or, beside one that waited there before, by its own message's. */
const opPutIt = (t: DecisionThread, op?: TurnBound): boolean => opAskedThisTurn(t, op)
  || (!!op?.since && opWroteThisTurn(t, op) && questionsOn({ ...t, messages: t.messages ?? [] }).some((r) => !!r.askId && r.askId === t.askId && r.at > op.since!));

/** The line asks the question its thread asks, or asked last (his answer leaves it there). Pure. */
export const sameAskAs = (t: Pick<OrgThread, 'ask'>, c: Pick<CardTag, 'ask'>): boolean => (t.ask ?? '').trim() === (c.ask ?? '').slice(0, cutEnd(c.ask ?? '', THREAD_ASK_MAX)).trim();

/** A card's labels as a line that gives them is read: the pick's mark off, one that holds ";" in its pieces (lib/card-question.ts choicesRead). Pure. */
export const asALineReads = (labels: readonly string[]): string[] => choicesRead(labels.join('; '));

/** The line names the card's choices, label for label. Pure. */
export const sameChoices = (t: Pick<OrgThread, 'options'>, c: Pick<CardTag, 'options'>): boolean =>
  JSON.stringify(asALineReads((t.options ?? []).map((o) => o.label))) === JSON.stringify(c.options ?? []);

/** The words a decision line gives: its summary, else those above it. */
export const lineWords = (c: CardTag): string => c.summary?.trim() || replyPartText(c.part);

/** The line gave no ask= of its own (lib/card-question.ts). */
export const asksNothingNew = (c: CardTag): boolean => c.decision !== 'new' && namesNoQuestion(c);

/** The line read on its thread: one it calls new that is up there already is that one (askedAlready). */
export const onItsThread = (t: DecisionThread, line: CardTag, op?: TurnBound): CardTag => {
  const { decision, ...same } = line;
  return decision === 'new' && askedAlready(t, line, op) ? same : line;
};

/** The line gives these choices, in any order. */
export const theseChoices = (labels: readonly string[], c: CardTag): boolean =>
  !!labels.length && JSON.stringify(asALineReads(labels).sort()) === JSON.stringify([...(c.options ?? [])].sort());

/** The line names the decision that waits on `t` in decision=: "same", or that one's id. */
const namesSame = (t: DecisionThread, c: CardTag): boolean => c.decision === 'same' && (!c.decisionId || c.decisionId.toLowerCase() === t.askId?.toLowerCase());
/** The line says itself that it asks that decision: so, or by covers="yes" where it is the only one that waits, for its words hold that one's (undecided.ts oneWaiting). */
export const saysSame = (t: DecisionThread, c: CardTag): boolean => namesSame(t, c)
  || (!!c.covers && !c.decision && !!t.askId && oneWaiting({ ...t, messages: t.messages ?? [] }) === t.askId);

/** The words of a line with no ask= are the question the card of `t` keeps and nothing else. */
export const onlyItsQuestion = (t: DecisionThread, c: CardTag): boolean => {
  const words = asksNothingNew(c) ? lineWords(c) : '';
  return !!words && !!t.ask?.trim() && !withoutAsk(words, t.ask);
};

/** The words a line that asks the decision of `t` gives beside its question, as the card keeps it or as the line puts it; '' for the question alone. */
export const wordsBeside = (t: DecisionThread, c: CardTag): string => withoutAsk(withoutAsk(lineWords(c), t.ask), asksNothingNew(c) ? undefined : c.ask);

/** The line itself names the decision `t` asks, or asked last: by its question, in ask= or in its words, or by decision="same". Its words are that decision's, whole. */
export const namesDecision = (t: DecisionThread, c: CardTag): boolean => saysSame(t, c) || (!!t.ask?.trim() && sameAskAs(t, c)) || onlyItsQuestion(t, c);

/**
 * The question that waits on `t` has no choices, and the line gives it some: only when it says it is that question, by its text in
 * ask= or by decision="same". With no ask= they may be another question's ("Yes; No" of a new one stood under an older one, and his
 * Yes was told as his answer to that, 2026-12-27). Pure.
 */
export const givesItsChoices = (t: DecisionThread, c: CardTag): boolean =>
  !!c.options?.length && !t.options?.length && c.decision !== 'new' && namesDecision(t, c);

/**
 * The line asks another decision than the one that waits on `t`, so it is asked beside it, or in its place (saysSame), in the turn whose op asked the
 * first too (2026-12-27: the line yielded to that op, its words were filed as a plain answer, and he was never asked the second).
 * Only by what the line says: decision="new", or choices of its own that are not the ones that wait, as a set of labels (a
 * question that waits with no choices has none to differ from: a line may give it some, givesItsChoices). No
 * words, links or numbers are compared: a reply's closing line names a run where the question names a change, and took the
 * question off his card. Asked in other words with those choices, or none, it is told how to ask another (asksUnheard). Pure.
 */
export function asksAnother(t: DecisionThread, line: CardTag, op?: TurnBound): boolean {
  const c = onItsThread(t, line, op);
  if (t.closed || t.state !== 'needs' || namesSame(t, c)) return false;
  return c.decision === 'new' || (!!c.options?.length && !!t.options?.length && !theseChoices(t.options.map((o) => o.label), c));
}

/** A line that yields gave an ask= that is not the text of the question that waits, or choices to a question that has none without saying it is that one: it may be another decision, which he does not see. Pure. */
export function asksUnheard(t: DecisionThread, line: CardTag, op?: TurnBound): boolean {
  const c = onItsThread(t, line, op);
  return !saysSame(t, c) && (asksNothingNew(c) ? !!c.options?.length && !t.options?.length : !sameAskAs(t, c));
}

/** `t` asks him, and neither the card nor the question it asked last has a choice: he is shown no buttons for it. Pure. */
export function showsNoChoices(t: OrgThread): boolean {
  const newest = questionsOn(t).reduce<{ at: string; options?: unknown[] } | undefined>((a, q) => (!a || q.at >= a.at ? q : a), undefined);
  return asksDecision(t) && !t.options?.length && !newest?.options?.length;
}

/** What a thread_update that put a question with no choices is told: the one call that adds them. Pure. */
export const noOptionsNote = (t: OrgThread): string[] => (showsNoChoices(t) ? [`${t.id}: his question has no options, so his decision has no buttons. Add them: ${LINE_PARTS.options.call(t.id)}.`] : []);

/** What a thread_update that gave choices is told where its card has no question over them: none is read out of its words (lib/card-question.ts). Pure. */
export const noAskNote = (t: OrgThread): string[] => (asksDecision(t) && !t.ask?.trim() ? [`${t.id}: no ask= was given, so the card shows him no question over its choices. Add it: thread_update {"id":"${t.id}","ask":"<the question>","decision":"same"}.`] : []);
