/**
 * WHEN TWO ASKINGS ARE ONE QUESTION, AND WHEN A QUESTION IS OVER (read this before a change here or in thread-report-ask.ts):
 * 1. One question has one id. Two askings are one by that id, as the newer says it `replaces` the older, or, where the newer names no id, in
 *    the very same words; never as they read alike. Said to be "new" it is another, whatever its words, but for one write sent twice (sentTwice).
 * 2. Another id is another question: both wait, and neither ends, hides or renames the other.
 * 3. Over: he picked; he wrote in its own box, or below on the card (all that wait there; of two or more, his words are the answer of none);
 *    its card closed; he set the task's state himself; a lead answered it for him; its agent replaced it or took it back.
 * 4. Nothing else ends it: not his words in another box, a merge, a move, a snooze or a state an agent wrote, nor his words in the chat by
 *    themselves (the agent's next report that asks it no more lets it go: open-ask-kept.ts inChat).
 * 5. Asked again under its id while it waits, it is the same question: its new words stand on the card at once, also where a line
 *    of his there still waits for an answer, once its agent was told that line (rule 6).
 * 6. Over and asked again, its agent is told once what he said; then it may ask. After a choice he pressed, or his close, it must say what changed
 *    (same_ask_reason). What took a question's place always asks him.
 * 7. A look at a task may be old: read it again before a write, and take back nothing a newer write put.
 * Before a land: tests/e2e/press-stored-on-its-question, task-ask-card-leaves-needs and answered-question-refused.
 */

/**
 * A card's decision id that rests on likeness of words. Older releases gave a card line asking a
 * decision the decision id of the question its task asks when their words looked alike
 * (card-decision.ts cardDecision, and askNowOnThread too). Nothing gives one so any more;
 * cards written by those releases keep the mark, and are read by it as they were:
 * "Which day should the hedge be trimmed?" got the id of "Which day should the apple trees be
 * pruned?" (both Monday or Tuesday). A merge then read the shared id as certain and one of the two
 * decisions was gone. The rule of the merge (thread-merge-way.ts): two cards are one decision only by
 * a shared id or the caller's word, never by likeness; so an id given by likeness is no shared id.
 * The screen reads the same rule (holdsDecisionId): a card is the task's own ask, its Action needed
 * item or a teammate's fold only by an id it holds for certain. Every reader of the raw `askId` in
 * src/ and web/src is listed in ASK_ID_READERS with why it may read it so
 * (tests/core/org/ask-id-readers-guard.test.ts).
 *
 * The mark: `OrgThread.askIdByWords` holds the id it marks, the value `askId` had when Walnut gave it
 * by words. It applies only while it names `askId`, so every write that gives the card another id
 * (a mint, a move, an older release that spreads the thread with a new id) leaves it stale and inert
 * with no code of its own; normalizeThread drops a stale one on read. Absent: the id is certain,
 * as every thread file written before this mark reads. Two forms, so that an upgrade
 * splits no card: the bare id, written by releases whose screen did not read the mark, is no certain match
 * for a merge but still holds its place on screen, as the holds and folds of those releases rely on it;
 * `apart:<id>` (WORDS_APART), written by releases whose screen reads the mark, holds nothing anywhere. The merge carries the
 * value as it is (thread-merge-way.ts carriedDecision), so the form rides with the id. Pure.
 */
import type { OrgThread } from './thread-types.js';

/** How a card's decision id was given: by likeness of words, or certain (minted for it, carried with it, named). */
export type AskIdHow = 'words' | 'certain';

/** The mark's form written since the screen reads it: holds nothing on screen either. */
export const WORDS_APART = 'apart:';

/** Whether `mark` marks the id `id` (either form). Pure. */
export function marksAskId(mark: unknown, id: unknown): boolean {
  return typeof id === 'string' && !!id && (mark === id || mark === `${WORDS_APART}${id}`);
}

/** The card's decision id was given by likeness of words (and has not been given again since): no certain match for a merge. Pure. */
export function askIdByWords(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): boolean {
  return marksAskId(t.askIdByWords, t.askId);
}

/** The id the card holds on screen: none when it was given by words in the mark's newer form (WORDS_APART). Pure. */
export function shownAskId(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): string | undefined {
  return t.askId && t.askIdByWords === `${WORDS_APART}${t.askId}` ? undefined : t.askId;
}

/** The id the card holds only by likeness of words, in the mark's newer form: the status question lists it with its door. Pure. */
export function wordsOnlyAskId(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): string | undefined {
  return t.askId && !shownAskId(t) ? t.askId : undefined;
}

/** The card's decision id when it is certain, else undefined: what a merge may match on. Pure. */
export function certainAskId(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): string | undefined {
  return askIdByWords(t) ? undefined : t.askId;
}

/**
 * Whether the card `t` holds the decision `id` for certain: the one rule by which a card and another
 * place (the task's own ask, an Action needed item, a teammate's fold) are one decision on screen,
 * as they are for a merge (thread-merge-way.ts waitingOn): an id given by likeness of words agrees
 * with nothing, and words never do (2026-12-15: the hedge card hid the apple trees' question from
 * Needs you). Ids of a report's kind (`ask-`) match in any case; any other id only as written. A mark
 * in its older form (written before the screen read it) still holds here (shownAskId). Pure.
 */
export function holdsDecisionId(t: Pick<OrgThread, 'askId' | 'askIdByWords'>, id: string | null | undefined): boolean {
  const own = shownAskId(t);
  return sameDecisionId(own, id);
}
/** Two ids name one decision, by the ids alone: those of a report's kind (`ask-`) in any case, any other as written. Pure. */
export const sameDecisionId = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && (a === b || (/^ask-/i.test(a) && a.toLowerCase() === b.toLowerCase()));

/** `t` holds `id` with no mark of either form: certain for a merge too, nothing left to upgrade. Pure. */
export function holdsDecisionIdCertainly(t: Pick<OrgThread, 'askId' | 'askIdByWords'>, id: string | null | undefined): boolean {
  return holdsDecisionId(t, id) && !askIdByWords(t);
}

/** How the id `t` holds now was given. Pure. */
export function askIdHow(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): AskIdHow {
  return askIdByWords(t) ? 'words' : 'certain';
}

/** `t` holding the decision id `id`, given `how`: the mark set for words, gone for certain. Pure. */
export function withAskId<T extends OrgThread>(t: T, id: string, how: AskIdHow): T {
  const { askIdByWords: _mark, ...rest } = t;
  return { ...rest, askId: id, ...(how === 'words' ? { askIdByWords: `${WORDS_APART}${id}` } : {}) } as T;
}

/**
 * Every place in src/ that writes a card's decision id (`askId`, or the task's decision an
 * `askOwner` names), and how it decides; tests/core/org/ask-id-words-guard.test.ts enumerates the
 * writes from the source against this list, so a writer added later with no row fails it, and a
 * row of `words` must set the mark. Keyed `<file under src/core/org>#<enclosing function>`.
 *  - words: gives an id because words look alike; sets the mark (withAskId 'words', or passes 'words'). None does since 2026-12-28.
 *  - certain: mints a new id for this card, or the caller named it; the very same words at most decide to keep
 *    the card's own id, never to give it another's.
 *  - carries: moves an id with its mark from one card or value to another, deciding nothing.
 *  - clears: takes the id off.
 *  - view: a read's projection, never stored.
 */
export const ASK_ID_WRITERS: Readonly<Record<string, { how: 'words' | 'certain' | 'carries' | 'clears' | 'view'; why: string }>> = {
  'thread-ask-ids.ts#askIdGiven': { how: 'carries', why: 'the one-shape step ask_ids: a card and the message that asks its own question, by the record (that question stored, or filed when the card began to wait), take the id one of them holds, or one made from the card' },
  'ask-unfiled.ts#placedAsk': { how: 'carries', why: 'the question of the task\'s report, kept as a message of the card with the id its report gave it, where another question hides its place' },
  'answered-twins.ts#placeAsks': { how: 'view', why: 'the task\'s own question a card shows, read as an ask to compare it; nothing is stored' },
  'answered-twins.ts#endPlace': { how: 'carries', why: 'that question, kept on its card with the id its report gave it, once he answered it on another card' },
  'core/sessions/decision-twins.ts#reportAnswered': { how: 'view', why: 'a report read as a card that asks, to compare it; nothing is stored' },
  'thread-take-back.ts#tookOf': { how: 'carries', why: 'his message keeps the id, and its mark, of the decision it ends' },
  'thread-take-back.ts#validTook': { how: 'carries', why: 'that record as read from disk' },
  'thread-take-back.ts#validOnQuestion': { how: 'carries', why: 'the question his message was filed on, as read from disk' },
  'thread-take-back.ts#decisionBack': { how: 'carries', why: 'he took his answer back unread: the card gets the id it had, with its mark' },
  'held-thread-model.ts#askedAgain': { how: 'carries', why: 'his answer to its letter or Board choice was taken back unread: the card gets the id its question was filed with there, minted for this card' },
  'thread-questions-back.ts#asking': { how: 'carries', why: 'the message of a decision he settled comes back with the id his own answer names' },
  'thread-popup-rules.ts#stampAskIds': { how: 'certain', why: 'mints a card id (ak-) when a card enters needs, else keeps the id the card holds' },
  'thread-popup-rules.ts#keepThreadDecisions': { how: 'certain', why: 'mints a new id when the card asks another question; the writer\'s word, its id or the very same words keep the card\'s own' },
  'kept-served.ts#asQuestion': { how: 'view', why: 'the card as it asks one question it keeps open: that question\'s own id and mark, never stored' },
  'kept-served.ts#servedAsking': { how: 'view', why: 'the card as it is served, asking the question it keeps by that one\'s own id; never stored' },
  'card-decision.ts#giveOwnCardsDecisions': { how: 'certain', why: 'mints a new id for a card its own task\'s session puts before him with none' },
  'thread-report-ask.ts#askOnNeedsThread': { how: 'certain', why: 'the session named this card (same_as) as the one that asks its report\'s question: a card with no id of its own takes that question\'s' },
  'thread-report-ask.ts#markThreadDecision': { how: 'carries', why: 'stores the id with the how its caller decided (cardDecision, declareTaskDecision)' },
  'thread-report-ask.ts#declareTaskDecision': { how: 'certain', why: 'the session named it: a line already up, given again with decision="ask-..."' },
  'thread-report-ask.ts#askNowOnThread': { how: 'certain', why: 'the card asks the report\'s question with its choices word for word (ask-alike.ts sameDecisionExactly): the same decision; a card found only by the id it holds (needsThreadOf) is upgraded by that test alone, never by the report\'s ask_said; nor an id another card had (card-decision.ts hadByAnother)' },
  'ask-beside-ask.ts#ownCardFor': { how: 'certain', why: 'the card Walnut keeps the task\'s older question on, under the id its report had for it' },
  'ask-named-again.ts#underId': { how: 'carries', why: 'the task said its question is the one of that id, in the very words it asks: the card goes by that one\'s id' },
  'ask-named-again.ts#placedBack': { how: 'clears', why: 'the report asks the card\'s question again, by the card\'s place: a card in needs no more' },
  'ask-on-reply.ts#askOnTurnReply': { how: 'certain', why: 'the card asks the report\'s own question, put there word for word in the same step: the same decision; a new id when another card had that one (card-decision.ts hadByAnother)' },
  'node-view-compute.ts#pointersOf': { how: 'view', why: 'a question left open on a card, put to the pointer rule (thread-task-ask.ts threadAskedIn) as the ask it is; never stored' },
  'held-ask-view.ts#heldOn': { how: 'view', why: 'the task\'s own question read on the card that holds its place; never stored' },
  'reply-card-decision.ts#applyNeedsCard': { how: 'carries', why: 'stores what cardDecision decided, with its how: the task\'s id by equal words only while no other card had it (hadByAnother)' },
  'thread-merge-way.ts#carriedDecision': { how: 'carries', why: 'the moving card\'s id and mark go onto the card that stays' },
  'thread-unmerge.ts#withoutAsk': { how: 'clears', why: 'a thread back from a merge whose decision is settled waits on none: the owner of it goes with the choices' },
  'thread-decision-pairs.ts#theirId': { how: 'carries', why: 'one decision a write stored twice on one card: the id something there names, with its mark, on the copy that stays' },
  'thread-message-numbers.ts#carryFirstPosts': { how: 'view', why: 'the task\'s own question standing on the kept card by its place, read as the ask it is; and a merged first post, a reply, keeps its question\'s id' },
  'thread-merge-way.ts#heldAsTaskAsk': { how: 'clears', why: 'a needs held as the task\'s ask holds no id of its own' },
  'threads-store.ts#patchThread': { how: 'certain', why: 'askOwner: the caller named the task (ask_owner); or taken off' },
  'threads-store.ts#underItsId': { how: 'certain', why: 'the id its caller gives with the write that puts the question up (ask-on-reply.ts askOnTurnReply): the report\'s own, or a new one when another card had that (card-decision.ts hadByAnother)' },
  'thread-supersede.ts#askElsewhere': { how: 'clears', why: 'a superseded card points at no task\'s ask' },
  'thread-return.ts#endedReportAsk': { how: 'certain', why: 'he wrote back on a card that showed its task\'s own question: the card keeps that question\'s id, the one it showed him, so it is known which decision his words ended' },
};

/** The decision id of a card's message, when it is certain: none for one its card had by likeness of words. Pure. */
export const replyDecisionId = (r: { askId?: string; askIdAlike?: true }): string | undefined => (r.askIdAlike ? undefined : r.askId);

/** The question a card's message asks is the decision `id`, for certain: never by an id its card had by likeness of words (ThreadReply.askIdAlike). Pure. */
export const replyAsksDecision = (r: { askId?: string; askIdAlike?: true }, id: string | null | undefined): boolean =>
  !!id && !!r.askId && !r.askIdAlike && r.askId.toLowerCase() === id.toLowerCase();

/**
 * Every place in src/ and web/src that reads a raw `askId` (`.askId`, `['askId']`, a destructuring), and why it may: none of them
 * makes a card one decision with another place; that is holdsDecisionId's alone (it reads the id
 * through certainAskId). tests/core/org/ask-id-readers-guard.test.ts enumerates the reads from the
 * source against this list, so a reader added later with no row fails: a new reader that matches a
 * card with another place's decision goes through holdsDecisionId or certainAskId instead. Keyed
 * `<path from the repo root>#<enclosing function>`.
 *  - own: the card's own id, read for that card itself (its replies, its pop-up row, its stamp, its
 *    request view): which question this card asks, never whether another place asks it too.
 *  - carries: moves the id with its mark, deciding nothing.
 *  - sentence: words only, picking a refusal's sentence, never what goes.
 *  - other: the `askId` of something that is no card (a reply record, an answer, an approval).
 */
export const ASK_ID_READERS: Readonly<Record<string, { how: 'own' | 'carries' | 'sentence' | 'other'; why: string }>> = {
  'web/src/components/org/thread-decision-words.ts#saidBeforeHeld': { how: 'own', why: 'whether the last message of the one card is the question it holds, so what was said before it is drawn beside it once' },
  'web/src/components/org/EachResponse.tsx#askOf': { how: 'own', why: 'which kept asking of the one card is the question that card asks now, watched on his screen under its own reply id' },
  'src/core/org/request-groups.ts#onPost': { how: 'own', why: 'whether his words answer a question kept under the first post of the same card: a place to draw them, by the id his answer names' },
  'src/core/org/ask-threads.ts#standsOnItsQuestion': { how: 'own', why: 'the message the card itself stands on asks the question the card was opened for' },
  'src/core/org/ask-named-again.ts#reportNow': { how: 'other', why: 'an answer given in his place goes by the id of the question its task says it is' },
  'src/core/org/ask-named-again.ts#underId': { how: 'carries', why: 'everything the card holds of a question goes by the id its task says it has' },
  'src/core/org/ask-named-again.ts#hisActOn': { how: 'own', why: 'the message of the card that asked that question, with what he did about it' },
  'src/core/org/ask-named-again.ts#asksIn': { how: 'own', why: 'a message of the card that asks that question' },
  'src/core/org/ask-named-again.ts#placedBack': { how: 'own', why: 'the open message of that question on its own card' },
  'src/core/org/answered-twins.ts#endedThere': { how: 'own', why: 'the message that ends is the one the card itself asks by; asksWhatHeSaid said it is the decision he answered, by the id both hold for certain' },
  'src/core/org/ask-in-words.ts#withoutSaidAsk': { how: 'own', why: 'whether the marked message is the one its own card asks by, so the card is served without its question too' },
  'src/core/org/thread-question-given.ts#given': { how: 'own', why: 'whether the message named on the card is the decision that card asks now, so the card takes its question too' },
  'src/core/org/thread-requests-replies.ts#besideAsked': { how: 'own', why: 'which questions of the one card are the one its own write puts again, so the others stay open' },
  'src/core/org/thread-return.ts#pickUnheard': { how: 'own', why: 'whether the question put on this card is the one his pick there answered, so he is not asked it again before a word of what came of it' },
  'src/core/org/held-press.ts#answersAnother': { how: 'own', why: 'the question his late press names on this card is the one the card itself asks now, so its own time of asking counts' },
  'src/core/org/answered-twins.ts#endPlace': { how: 'own', why: 'the message on the card that asks the very question the card shows for its report' },
  'src/core/sessions/settled-asks.ts#decisionHolds': { how: 'own', why: 'whether the question stored on a message of the card is the one that same card waits on, so only its request\'s messages are read back whole; an id no message has holds the whole card' },
  'src/core/sessions/decision-twins.ts#leftToMerged': { how: 'own', why: 'the question the kept card itself asks now: the other task\'s report is left to that card by its own id' },
  'src/core/sessions/decision-twins.ts#followMerged': { how: 'own', why: 'a question a merge brought onto the card: its task follows it there by the very id it was asked under' },
  'src/core/sessions/decision-twins.ts#reportAsksAgain': { how: 'own', why: 'whether a card of the same task keeps the report\'s question: that card asks it again itself' },
  'src/core/org/undecided-write.ts#askSameOnce': { how: 'own', why: 'the questions of one card, told as brought by this merge or kept there before it, and the needs id each card it took asked by, which the questions it brought carry' },
  'src/core/org/thread-holds.ts#keepsOpen': { how: 'other', why: 'a question a card keeps open, by the id of its own reply against the id of an item that waits, by the ids alone' },
  'src/core/org/held-thread-model.ts#askedAgain': { how: 'carries', why: 'a letter or a Board choice asked again on its card keeps the id its question had there' },
  'src/core/org/thread-take-back.ts#tookOf': { how: 'own', why: 'keeps the card\'s own id on his message that ends its decision' },
  'src/core/org/thread-take-back.ts#validTook': { how: 'own', why: 'the same record as read from disk' },
  'src/core/org/thread-take-back.ts#validOnQuestion': { how: 'own', why: 'the question his message on the card was filed on, as read from disk' },
  'src/core/org/thread-take-back.ts#sameAsking': { how: 'own', why: 'the card still asks what his message ended: its id now against the one it had' },
  'src/core/org/thread-take-back.ts#decisionBack': { how: 'own', why: 'the card gets back the id it had, and its own reply of that id is open again' },
  'src/core/org/thread-take-back.ts#pickTakenBack': { how: 'own', why: 'his own changed pick names the question of the thread it is on: that pick is taken back too' },
  'web/src/components/org/light-request.ts#askedAt': { how: 'own', why: 'since when a decision waits: the first time the question with this id was put on the card' },
  'web/src/components/org/picked-since.ts#askIdsOf': { how: 'own', why: 'the ids the greyed box of a card was asked by, for his answer and the stored question of the same card' },
  'web/src/components/org/picked-since.ts#pickSince': { how: 'own', why: 'the stored question of the greyed box, on the same card: what he picked on it last' },
  'web/src/components/org/sent-in-place.ts#answerNow': { how: 'own', why: 'his earlier send to the same question of one thread, which the server never took' },
  'web/src/components/org/stay-said.tsx#HeldField': { how: 'carries', why: 'the id of the question whose field he sent from goes on the record of that send' },
  'web/src/components/org/sent-in-place.ts#sentNow': { how: 'carries', why: 'the record of his send keeps the id of the question it answers' },
  'web/src/components/org/sent-in-place.ts#canBe': { how: 'own', why: 'which message of the same card his answer from the decision\'s field was filed as, by the question both name' },
  'web/src/components/org/thread-decided.ts#askedAs': { how: 'own', why: 'the reply of a card that keeps the question of the greyed box on it, first stored with his answer' },
  'web/src/components/org/thread-decided.ts#questionOf': { how: 'own', why: 'a key for the question one card asks now, told from every other it asked' },
  'src/core/org/thread-requests-replies.ts#fileReplies': { how: 'own', why: 'a card\'s own ask changed since its last reply: a new reply' },
  'src/core/org/thread-requests-replies.ts#sameAskRenamed': { how: 'own', why: 'a write that changed only the card\'s own id: the reply that asks it follows' },
  'src/core/org/ask-words.ts#itsMessage': { how: 'own', why: 'which message of the same card asks what the card asks: the one of its id' },
  'src/core/org/ask-words.ts#oneQuestion': { how: 'own', why: 'the card and its own message get the one id either of them has' },
  'src/core/org/ask-unfiled.ts#placedAsk': { how: 'own', why: 'whether a message of this very card asks the question its place holds, by the id the place gives' },
  'src/core/org/asked-answer.ts#endedOn': { how: 'own', why: 'whether the message of this very card that asks the question of its place is over' },
  'src/core/org/ask-unfiled.ts#asksIt': { how: 'own', why: 'whether a reply of the same card asks the question its card shows' },
  'src/core/org/thread-requests-replies.ts#kindFollows': { how: 'own', why: 'the card\'s own ask named another kind: the reply that asks it follows' },
  'src/core/org/thread-requests-replies.ts#holdsAsk': { how: 'own', why: 'the card\'s own ask is among its replies' },
  'src/core/org/thread-requests-replies.ts#askOf': { how: 'own', why: 'the reply event names the ask its card shows' },
  'src/core/org/thread-answer-replaced.ts#draftReplaced': { how: 'other', why: 'the askings of one card: an earlier one and the later one of the same id' },
  'src/core/org/ask-earlier.ts#sameQuestion': { how: 'own', why: 'a question of one card against the other wordings of it kept beside it, all of that card' },
  'src/core/org/ask-earlier.ts#wordingsOn': { how: 'own', why: 'a question of one card against his own messages on that card: the one that answered this wording of it' },
  'src/core/org/ask-earlier.ts#earlierAsksOf': { how: 'own', why: 'the question this very card asks, among its own askings: the one whose earlier versions are wanted' },
  'src/core/org/ask-earlier.ts#putBefore': { how: 'other', why: 'the askings of one card: the earlier versions of the one that waits, by its id or its very question' },
  'src/core/org/thread-requests-replies.ts#fileOne': { how: 'other', why: 'a reply record against an event of the same card' },
  'src/core/org/one-decision-answered.ts#withQuestionsAnswered': { how: 'own', why: 'which message asks the card\'s own question; another card\'s is compared by its key, never one given by words' },
  'src/core/org/reply-card-asks.ts#opPutIt': { how: 'own', why: 'the message of its own card that asks what that card asks now, for the time it was put' },
  'src/core/org/reply-held-decision.ts#settledSince': { how: 'own', why: 'whether what he pressed on this very card names another of its questions, while its own waits' },
  'src/core/org/reply-card-asks.ts#namesSame': { how: 'own', why: 'whether the line names the very decision its own card asks now, by its id' },
  'src/core/org/reply-card-asks.ts#saysSame': { how: 'own', why: 'whether the line names the very decision its own card asks now' },
  'src/core/org/asked-answer.ts#waitingOnCard': { how: 'own', why: 'the ids of the decisions that wait on one card, for the agent to name one by' },
  'src/core/org/asked-answer.ts#chatAnswered': { how: 'own', why: 'which question of the same card the agent named, whose answer newer words of his may take the place of' },
  'src/core/org/asked-answer.ts#endedBeside': { how: 'own', why: 'which decision of the same card, ended with others by one sentence of his, the agent says he answered' },
  'src/core/org/asked-answer.ts#answeredWith': { how: 'own', why: 'which reply of the same card asks the decision his words were said to answer' },
  'src/core/org/undecided-write.ts#keepMoved': { how: 'own', why: 'the card a message left asks the very question that message holds' },
  'src/core/org/undecided-write.ts#alike': { how: 'own', why: 'whether the card\'s own id was given by likeness of words, so its question is no other card\'s' },
  'src/core/org/undecided-write.ts#decisionOf': { how: 'carries', why: 'the key of a question whose id is certain (alike), compared as a merge compares it' },
  'src/core/org/undecided-write.ts#repliesOn': { how: 'other', why: 'only picks which messages are read; decisionOf says which are one decision' },
  'src/core/org/undecided-write.ts#endOn': { how: 'own', why: 'the message that ends is the one the card itself asks by' },
  'src/core/org/undecided-write.ts#endDecided': { how: 'other', why: 'the ids of the questions that wait, to read no other messages; decisionOf says which are one decision' },
  'src/core/org/node-view-compute.ts#pointersOf': { how: 'own', why: 'the owner a card names is of the question the card itself asks' },
  'src/core/org/undecided.ts#asksAnother': { how: 'own', why: 'a question of this card against the one the card asks now' },
  'src/core/org/undecided.ts#questionsOn': { how: 'own', why: 'the message of this card that asks the question its report put there' },
  'src/core/org/undecided.ts#leftBeside': { how: 'own', why: 'whether a question the card keeps open is the one that very card asks now' },
  'src/core/org/thread-requests-replies.ts#putsAgain': { how: 'own', why: 'another question of this card against the one this write puts on it' },
  'src/core/org/thread-requests-replies.ts#ownIdOn': { how: 'own', why: 'the id this card has for its own question' },
  'src/core/org/undecided-write.ts#leaveWaiting': { how: 'own', why: 'the questions of one card, before a write and after it' },
  'src/core/org/threads-store.ts#askedAgainAs': { how: 'own', why: 'the questions of this very card: its own, and the one that waits beside it' },
  'src/core/org/thread-requests-replies.ts#staysBeside': { how: 'own', why: 'which message asks this card\'s own question' },
  'src/core/org/thread-requests-replies.ts#ownWaitsOn': { how: 'own', why: 'whether this card\'s own question is the one this write puts' },
  'src/core/org/undecided.ts#oneWaiting': { how: 'own', why: 'the ids of the questions that wait on this very card' },
  'src/core/org/undecided-write.ts#endReplaced': { how: 'own', why: 'the questions of this very card that a write names, all but the one it asks now' },
  'src/core/org/threads-store.ts#underItsId': { how: 'own', why: 'whether the card has the id its own write gives it already' },
  'src/core/org/ask-words.ts#bareAskNote': { how: 'own', why: 'whether this card asks another question after the write than before it' },
  'src/core/org/thread-requests-replies.ts#namesOne': { how: 'own', why: 'whether a question waiting on this very card is the one its own write names' },
  'src/core/org/thread-requests-replies.ts#putsOther': { how: 'own', why: 'whether the one it names waits beside this card\'s own' },
  'src/core/org/ask-alike.ts#putTwice': { how: 'own', why: 'the ids of the questions of this very card, which a write sent twice goes by' },
  'src/core/org/reply-card-asks.ts#askedAlready': { how: 'own', why: 'whether the write sent before put this very card\'s own question, or one beside it' },
  'src/core/org/reply-card-decision.ts#upAlready': { how: 'own', why: 'whether the card\'s own question is the report\'s it shows, or one beside that' },
  'src/core/org/reply-card-decision.ts#applyNeedsCard': { how: 'own', why: 'the id of the question the line put, which its note is told once by' },
  'src/core/org/asked-answer.ts#othersAskNote': { how: 'own', why: 'which of the questions of this card its write put, and whether it had that one before' },
  'src/core/org/undecided.ts#keptById': { how: 'own', why: 'the question left open on this very card that a write names by its id' },
  'src/core/org/thread-requests-replies.ts#olderRecord': { how: 'own', why: 'whether an older message of this very card has no id at all' },
  'src/core/org/undecided.ts#leftOutFrom': { how: 'own', why: 'another question that waits on this very card, not the one the write names' },
  'src/core/org/thread-report-ask.ts#hisWordsTo': { how: 'own', why: 'the questions of this card asked in the very words and choices of the one asked again, by their own ids: his words to them are looked up on it' },
  'src/core/org/thread-report-ask.ts#wroteTo': { how: 'own', why: 'the question he had before him as he wrote on this very card, against the one the task\'s own report asks there' },
  'src/core/org/threads-model.ts#fileMessage': { how: 'own', why: 'his message keeps the id of the question in the box he answered on this very card' },
  'src/core/org/threads-model.ts#askedById': { how: 'own', why: 'a write that names this very card\'s own question by its id says decision="same"' },
  'src/core/org/undecided.ts#ofItem': { how: 'own', why: 'which reply of the card is the question of the item the card holds (its report, letter or Board choice)' },
  'src/core/org/undecided-write.ts#keepUndecided': { how: 'own', why: 'whether the question left open on the card is the one the card asks now' },
  'src/core/org/thread-requests-write.ts#decisionEnded': { how: 'own', why: 'which reply of the card its own decision is: his choice on that one ended it' },
  'src/core/org/thread-requests-replies.ts#askToItsPlace': { how: 'own', why: 'which reply of the card asks what it asks now: its line names the requests that one is the reply to' },
  'src/core/org/thread-requests-replies.ts#placeCardReply': { how: 'own', why: 'which reply of the card is the decision it asks now: the turn\'s line put its words into that one' },
  'src/core/org/thread-requests-replies.ts#askedHere': { how: 'other', why: 'a reply record against an event of the same thread, filed under another message of his' },
  'src/core/org/thread-requests.ts#askStands': { how: 'own', why: 'a reply of the card asks what the card asks now' },
  'src/core/org/thread-status5.ts#statusItemsOf': { how: 'own', why: 'whether he acted on the card\'s own decision, among the card\'s own replies' },
  'src/core/org/thread-status5.ts#askHasChoices': { how: 'own', why: 'a reply of the card takes the card\'s own choices only for the decision the card asks' },
  'src/core/org/thread-requests.ts#standingAsk': { how: 'own', why: 'one question of a Request stored twice, told from two' },
  'src/core/org/thread-requests.ts#derivedOf': { how: 'own', why: 'the card\'s request view names the ask it shows' },
  'src/core/org/thread-reply.ts#replyThere': { how: 'own', why: 'his reply names the ask his card showed (its needs or the task ask it holds); stale when the card asks another now' },
  'src/core/sessions/given-back.ts#answeredBy': { how: 'own', why: 'the questions of the same card his message answered, by the names the card keeps them under' },
  'src/core/sessions/given-back.ts#pressedBefore': { how: 'own', why: 'the question of the same card whose choice he pressed, before the answer it keeps' },
  'src/core/org/same-question.ts#spokeOf': { how: 'own', why: 'the question of the same card his message speaks to' },
  'src/core/org/same-question.ts#askingUnder': { how: 'own', why: 'the message of the same card the question it asks now was asked under' },
  'src/core/org/same-question.ts#answeredAsk': { how: 'own', why: 'the question of the same card his message was filed on' },
  'src/core/org/same-question.ts#placeOf': { how: 'own', why: 'the message of the same card that question was asked under' },
  'src/core/org/same-question.ts#wroteOnAsk': { how: 'own', why: 'whether his message was filed on a question of the same card' },
  'src/core/org/thread-decision-waits.ts#questionOn': { how: 'own', why: 'the question the card asks him as he writes on it, kept on his message' },
  'src/core/org/thread-requests-write.ts#openAsks': { how: 'own', why: 'the open asks of one card, by its own id' },
  'src/core/org/thread-requests-write.ts#numberRequests': { how: 'other', why: 'a reaction names the ask it answers' },
  'src/core/org/thread-requests-write.ts#newestAsk': { how: 'own', why: 'the newest asking on the same card of the question his pick, or its place, names' },
  'src/core/org/thread-requests-write.ts#fileHeldAsk': { how: 'own', why: 'whether a reply of the same card already keeps the question its place names' },
  'src/core/org/thread-requests-write.ts#keepShut': { how: 'own', why: 'each question that waited on this very card, which his close of it ends' },
  'src/core/org/thread-requests-write.ts#fileAskOver': { how: 'own', why: 'the message of this very card that asks the question the task\'s report ended by its id' },
  'src/core/org/thread-requests-write.ts#placedElsewhere': { how: 'own', why: 'whether the card itself holds the id of the question its place named, which his words ended there' },
  'src/core/org/held-send.ts#askedNow': { how: 'own', why: 'the question his Acknowledge names on the one card he pressed on, to read the words it is asked in now' },
  'src/core/org/pressed-question.ts#chosenInBox': { how: 'own', why: 'the question the box on this card draws, against the one his page named with the press in that box' },
  'src/core/org/unnamed-answer.ts#addedTo': { how: 'own', why: 'the question he pressed on this card, against the one his next words on the same card were written on' },
  'src/core/org/ack-of-answered.ts#acksAnswered': { how: 'own', why: 'the question his Acknowledge names on the one card he pressed on, among the askings that card keeps of it, to see whether he answered it' },
  'src/core/org/pressed-question.ts#idOverPlace': { how: 'own', why: 'the question of the place a send names on this card, against the one it names by its id' },
  'src/core/org/pressed-question.ts#questionsOf': { how: 'own', why: 'the questions of the one card he pressed on, to find the one his page named' },
  'src/core/org/same-question.ts#namesAnother': { how: 'own', why: 'whether his message names another question of the same card than this one' },
  'src/core/org/thread-pressed.ts#pressOf': { how: 'own', why: 'the question his filed message names on the same card, for the words that tell its press' },
  'src/core/org/thread-requests-write.ts#answerOf': { how: 'own', why: 'the question the card asked, so words of his that name another are no answer to it' },
  'src/core/org/thread-requests-write.ts#askNamedBy': { how: 'own', why: 'an open ask of the same card, which his message may say it does not answer' },
  'web/src/components/org/thread-card-decision.tsx#CardDecisionBoxes': { how: 'carries', why: 'the id of the question his card draws, kept beside the words he writes for it and sent with them' },
  'web/src/components/org/thread-card-answer.tsx#useThreadChoice': { how: 'carries', why: 'the id of the question his card draws, sent with his press' },
  'web/src/components/org/thread-card-answer.tsx#DecisionChoices': { how: 'carries', why: 'the id of the question this card draws, sent with his Undo' },
  'web/src/components/org/pick-undo.tsx#fieldOfAsk': { how: 'own', why: 'the question of the thread he takes his pick back on, by the id this card showed on it: whose field gets his words again' },
  'src/core/org/thread-requests-write.ts#placeReactions': { how: 'other', why: 'his answer finds the request of the same card that asked it' },
  'src/core/org/thread-capture.ts#closesNothing': { how: 'own', why: 'whether the question his Acknowledge names was over on the same card before it came' },
  'src/core/org/ask-named-again.ts#byEarlierWords': { how: 'own', why: 'whether a message of the task\'s own cards that used these very words asks a question of its report that waits, by its id' },
  'src/core/org/ask-alike.ts#endsAlone': { how: 'own', why: 'another question the same card asks beside the one that ends, whose id that write names' },
  'src/core/org/ask-alike.ts#stillAsks': { how: 'own', why: 'whether the card asks this very decision still, by the id his press on it carried' },
  'src/core/org/thread-requests-write.ts#actOnAsk': { how: 'other', why: 'a reply record of the same card' },
  'src/core/org/thread-requests-write.ts#askingOf': { how: 'own', why: 'which message of the card asks the decision the card holds, to keep its choices on and to read with his answer' },
  'src/core/org/thread-requests-write.ts#askedAgain': { how: 'own', why: 'whether the card asked the question of his message again after he answered it' },
  'src/core/org/thread-merge-way.ts#needsWordsOf': { how: 'sentence', why: 'the words of a card for a refusal\'s sentence; the merge keys by certainAskId (waitingOn)' },
  'src/core/org/thread-merge-way.ts#carriedDecision': { how: 'carries', why: 'the moving card\'s id and mark go onto the card that stays' },
  'src/core/org/thread-merge-way.ts#heldAsTaskAsk': { how: 'carries', why: 'a needs held as the task\'s ask drops its id and mark (destructured away)' },
  'src/core/org/thread-merged-record.ts#mergeKeptOf': { how: 'own', why: 'the record of a merge names the decision the kept card asks after it' },
  'src/core/org/thread-unmerge.ts#unmergeThread': { how: 'own', why: 'the kept card still asks what it asked when the merge was made: its id now against the one the record kept' },
  'src/core/org/thread-popup-rules.ts#stampAskIds': { how: 'own', why: 'keeps or mints the card\'s own id' },
  'src/core/org/thread-popup-rules.ts#keepThreadDecisions': { how: 'own', why: 'the same card asking another question gets a new id' },
  'src/core/org/split-ask-id.ts#splitAskId': { how: 'own', why: 'whether the card names the question that waits on it, so a card split from its message takes the message\'s id' },
  'src/core/org/choice-reads.ts#questionMessage': { how: 'own', why: 'the card\'s own message that asked the question it shows, by that question\'s id' },
  'src/core/org/card-pointer.ts#splitOut': { how: 'other', why: 'the card a split put the pointed question on: a stored question with that id, never one given by its words, that says it was on the card pointed at' },
  'src/core/org/card-pointer.ts#pointedOn': { how: 'own', why: 'which question of one card is the one that waited there as an old pointer with no id was set, among that card\'s own' },
  'src/core/org/card-pointer.ts#answersPointed': { how: 'own', why: 'which of the questions of one card his reply there is to: the id his reply names or was filed on, against the ids of that card\'s questions, and two wordings of one question there; whether a question is the pointed one is asked of the id shown (cardDecisionIdOf)' },
  'src/core/org/kept-served.ts#asQuestion': { how: 'own', why: 'the ids of the card\'s own questions, each handed on with its mark: holdsDecisionId judges them' },
  'src/core/org/kept-served.ts#asksNow': { how: 'own', why: 'a question of one card against a later wording of it kept beside it, all of that card' },
  'src/core/org/kept-served.ts#askedUnder': { how: 'own', why: 'the message of the same card the question it asks now is stored under' },
  'src/core/org/kept-served.ts#servedAsking': { how: 'own', why: 'the card is served with the id of the question it keeps itself' },
  'src/core/org/card-decision.ts#askedOnThreads': { how: 'own', why: 'the newest message of the card that asks the decision the card itself lists, for the time it was asked' },
  'src/core/org/card-decision.ts#cardDecision': { how: 'own', why: 'a card asking its own question again keeps its id, with how it was given (askIdHow)' },
  'src/core/org/card-decision.ts#giveOwnCardsDecisions': { how: 'own', why: 'whether the card holds a decision id of its own already' },
  'src/core/org/ask-on-reply.ts#withExplanation': { how: 'other', why: 'the id on the card\'s question reply, to file what the report said about it under the same head' },
  'src/core/org/ask-explained.ts#withTakenExplained': { how: 'own', why: 'the id of the card\'s own question, to file what the report said about it under that very message' },
  'src/core/org/report-said.ts#isAsk': { how: 'own', why: 'which message of the thread asks the question the card itself names' },
  'src/core/org/held-ask-view.ts#saidBefore': { how: 'own', why: 'whether the message the card\'s own words are asks the question this card holds' },
  'src/core/org/report-said.ts#worded': { how: 'own', why: 'which messages of this card ask the question the report asks here, to tell whether words were said for it' },
  'src/core/org/ask-wordings.ts#askingOf': { how: 'own', why: 'which message of this card asks the question whose earlier words are kept with it' },
  'src/core/org/thread-requests-replies.ts#saidAgain': { how: 'own', why: 'the words of this card\'s own question that stand as his answer, which the question says again' },
  'src/core/org/thread-requests-replies.ts#putAgain': { how: 'own', why: 'whether the write asks the question this message asks, to put its new words there or keep the old ones as his answer' },
  'src/core/org/thread-one-shape-counts.ts#factsOf': { how: 'own', why: 'counts the messages of one card that ask, by the question they ask' },
  'src/core/org/report-said.ts#agentAsked': { how: 'own', why: 'whether the card asks by itself the question its own place holds' },
  'src/core/org/report-said.ts#saidNewest': { how: 'own', why: 'whether the card asks another question than the one its own place holds' },
  'src/core/org/report-said.ts#keepWithAnswered': { how: 'other', why: 'the id on the message of the question he answered, to keep under it what the report said about it' },
  'src/core/org/report-said.ts#settlePlace': { how: 'other', why: 'the id on the message of the question the place asked, to keep under it what the place said' },
  'src/core/org/report-said.ts#sayUnderQuestion': { how: 'own', why: 'the card\'s own question, whose message says the report\'s words' },
  'src/core/org/report-said.ts#settleReport': { how: 'own', why: 'the same card\'s question before the write, whose message says the report\'s words no more, but for a write that asks another one' },
  'src/core/org/thread-report-ask.ts#overOnCard': { how: 'own', why: 'the newest message of the task\'s open cards that asked its report\'s question, by its id: whether the task ended it there' },
  'src/core/org/thread-report-ask.ts#overThere': { how: 'own', why: 'the message that asked the report\'s question, where its task put a newer one in its place by that id' },
  'src/core/org/ask-threads.ts#repliedSinceAsk': { how: 'own', why: 'the question a line on the card names by its send, against the task\'s question standing there' },
  'src/core/org/thread-requests-write.ts#keepAnswered': { how: 'own', why: 'whether a choice typed on the card is of the task\'s question standing there, by the id the card kept with that line' },
  'src/core/org/ask-ended-by-him.ts#endedByHisAct': { how: 'own', why: 'the message that asks the report\'s question, on any card of the task, by its id' },
  'src/core/org/his-answers.ts#closedAsksOn': { how: 'own', why: 'the question his own words on this card ended, by the id his message kept of it, held to the card with holdsDecisionId' },
  'src/core/org/thread-report-ask.ts#spokeSince': { how: 'own', why: 'his act on the message that asks the report\'s question, on the card that act was found on' },
  'src/core/org/thread-report-ask.ts#offByHisAct': { how: 'own', why: 'the same message: whether his close of the card ended it' },
  'src/core/org/thread-report-ask.ts#askingLast': { how: 'own', why: 'the newest message of the task\'s own cards that asks its report\'s question, by its id' },
  'src/core/org/thread-report-ask.ts#markThreadDecision': { how: 'own', why: 'the card holds this id already: nothing to write' },
  'web/src/components/org/useAckStay.tsx#useAckStay': { how: 'own', why: 'the key of his pick while it is on its way, told from his pick on another question of the same card' },
  'web/src/components/org/thread-light-reply.tsx#Field': { how: 'own', why: 'his words from the foot of a card that waits on him name the question that card shows' },
  'web/src/components/org/thread-follow-up-send.ts#replyBelow': { how: 'own', why: 'his reply on a card of a task below names the ask that card showed' },
  'web/src/components/org/ThreadRefCard.tsx#useRefParts': { how: 'own', why: 'his reply on a reference card names the ask that card shows' },
  'src/core/org/thread-popup.ts#rowOf': { how: 'own', why: 'the pop-up row names the ask its card shows' },
  'src/core/org/threads-model.ts#normalizeThread': { how: 'own', why: 'a mark of an id the card no longer holds is dropped' },
  'src/core/org/request-records.ts#placeLess': { how: 'own', why: 'the message of the same card that asks the question his pick there names' },
  'src/core/org/request-replied.ts#repliedTo': { how: 'own', why: 'the question his press on this card names by its id' },
  'src/core/org/thread-missed.ts#asksUnsaid': { how: 'own', why: 'the question a card waits on, among the messages of that very card' },
  'src/core/org/thread-missed.ts#missedOn': { how: 'own', why: 'which question of the card his own message in it answered, and two questions of one Request told apart' },
  'src/core/org/request-replied.ts#askNamed': { how: 'own', why: 'that question among the replies of the same card' },
  'src/core/org/request-replied.ts#isOwn': { how: 'own', why: 'which decision of a Request of the card is the one the card itself asks' },
  'src/core/org/thread-requests-ack.ts#boxAnswersDecision': { how: 'own', why: 'a reply of the card answers what the card asks' },
  'src/core/org/choice-reads.ts#drawnFromReport': { how: 'own', why: 'whether the card asks a question of its own beside the report it holds: its own id against that report\'s' },
  'src/core/org/choice-reads.ts#decisionMessage': { how: 'own', why: 'which reply of the thread its own standing decision is' },
  'src/core/org/thread-one-shape-once.ts#saidOnce': { how: 'own', why: 'two copies of one question in one Request of the thread: a copy whose id is still named there stays' },
  'src/core/org/thread-decision-pairs.ts#joinTwo': { how: 'own', why: 'one decision a write stored twice on this card: which of its two ids the card, his choice or the report names' },
  'src/core/org/thread-decision-pairs.ts#theirId': { how: 'own', why: 'the id of the one that goes, kept by the one that stays' },
  'src/core/org/thread-decision-pairs.ts#decisionsHold': { how: 'own', why: 'that the one that stays has one of those two ids' },
  'src/core/org/thread-questions-lost.ts#asksIt': { how: 'own', why: 'whether the thread his answer is on asks that decision still' },
  'src/core/org/thread-questions-lost.ts#saidOn': { how: 'other', why: 'his own message that names that very decision of the thread' },
  'src/core/org/thread-questions-lost.ts#askedIn': { how: 'other', why: 'the decision his own answer names, found in an older version of the node by that very id' },
  'src/core/org/thread-ask-ids.ts#askIdGiven': { how: 'own', why: 'whether the card waits with no decision id of its own, and which of its messages asks with none: the step gives both one; a card split from its question keeps its old id in the report' },
  'src/core/org/thread-one-shape-steps.ts#askedTime': { how: 'own', why: 'the thread\'s own waiting question, and whether another id was asked on it before' },
  'src/core/org/thread-questions-back.ts#asking': { how: 'other', why: 'whether the question his answer names came back onto the thread by itself since it was looked for, by that very id' },
  'src/core/org/thread-questions-lost.ts#questionsLost': { how: 'other', why: 'which decisions his answers name have a message, or are asked still: the same id, counted' },
  'src/core/org/thread-requests.ts#wasQuestion': { how: 'own', why: 'a reply that carries an id was a question; matched with nothing' },
  'src/core/org/thread-first-post-filed.ts#postInAsk': { how: 'own', why: 'the first post\'s own reply was a question; matched with nothing' },
  'src/core/org/thread-requests.ts#postReplies': { how: 'own', why: 'the first post of the card Walnut opened for a question names that question, by the id the card reads it with' },
  'src/core/org/thread-requests.ts#mergedReplies': { how: 'own', why: 'a first post a merge filed here goes by the question it was written with, or the one the merge brought' },
  'src/core/org/thread-status5.ts#askEnd': { how: 'own', why: 'whether a message of his on the card names that question of it: he answered it' },
  'src/core/org/thread-requests-write.ts#keepDecisions': { how: 'own', why: 'the message of the card that keeps the task\'s question its place names, which his words answer' },
  'src/core/org/thread-requests-replies.ts#lastSaysAll': { how: 'own', why: 'words kept behind the card\'s own decision name it as what they stood under' },
  'src/core/org/thread-capture.ts#namedAsk': { how: 'own', why: 'the agent is told which decisions of the card his words ended, by their own ids' },
  'src/core/org/thread-requests-replies.ts#onlyAsks': { how: 'own', why: 'the card puts the very question it asks again, with words under it' },
  'src/core/org/held-marks.ts#openedForAsk': { how: 'own', why: 'the first reply under the card\'s own first post is the question the card was opened for' },
  'src/core/org/thread-message-numbers.ts#carryFirstPosts': { how: 'own', why: 'a merged card\'s first post keeps the id of the question it put' },
  'web/src/components/org/ack-stay.ts#withAskTimeOf': { how: 'own', why: 'the same card before and after his answer: still the decision he answered' },
  'web/src/components/org/answered-there-stay.ts#nameOf': { how: 'own', why: 'the question a card asked, among the ended ones of that very card' },
  'web/src/components/org/answered-there-stay.ts#picksFollowed': { how: 'own', why: 'the same question on that very card, for the pick that stands now' },
  'web/src/components/org/ack-stay-draw.ts#choiceTakenBack': { how: 'own', why: 'the same card before and after an answer taken back: that very question asked again' },
  'web/src/components/org/ended-for-none.ts#endedForNone': { how: 'own', why: 'a question of a card against another of the same Request: the same one asked again is no second question' },
  'web/src/components/org/decision-ended.ts#endedOf': { how: 'own', why: 'an ended message of a card against the later asking of that very question on the same card' },
  'web/src/components/org/kept-question.ts#askNameOf': { how: 'own', why: 'one stored question\'s own name, to hold his press to that question of that very card' },
  'web/src/components/org/kept-question.ts#boxAskOf': { how: 'own', why: 'the name of the question this very card\'s box asks now, to tell it from the one his press answered' },
  'web/src/components/org/kept-question.ts#heldAsAsked': { how: 'own', why: 'what a card asked at his press, held on that very card while his answer stands' },
  'web/src/components/org/kept-question.ts#drawnBeside': { how: 'own', why: 'one stored question of a card against another reading of that same question' },
  'web/src/components/org/kept-question.ts#answerTakenBack': { how: 'own', why: 'whether his answer to the question this very card asks was taken back, by the id the answer names' },
  'web/src/components/org/kept-question.ts#inBoxOf': { how: 'own', why: 'the box of this very card his words were written in stands under that question of it' },
  'web/src/components/org/answer-held.ts#askedByOther': { how: 'own', why: 'the question a card was drawn with, against what the same card asks now: the same one, answered in another field of it' },
  'web/src/components/org/answer-held.ts#gaveAnswer': { how: 'other', why: 'the question a card was drawn with, against the messages of the same thread since: whether one of his answers it' },
  'web/src/components/org/answer-held.ts#asksOther': { how: 'own', why: 'the question a card was drawn with, among those the same card still asks' },
  'web/src/components/org/top-stays.ts#onIt': { how: 'own', why: 'whether his message on the card on show above a chat answers the question that very card asks' },
  'web/src/components/org/top-stays.ts#waitsAs': { how: 'own', why: 'the question the card on show above a chat asks, as a name of what waits on it: compared with its own name alone' },
  'web/src/components/org/card-field-target.ts#decisionOf': { how: 'own', why: 'the id of the question this very card asks, carried beside it as the field it is answered in is told' },
  'web/src/components/org/thread-box-draft.ts#askedDrafts': { how: 'own', why: 'the draft kept for a question of this very card, under the key its field had while the task asked it' },
  'web/src/components/org/kept-question.ts#askedAs': { how: 'own', why: 'the question a card keeps open, put on that very card as the one it asks' },
  'web/src/components/org/request-words-home.ts#aboutOf': { how: 'own', why: 'the message of the same card the question his words were written on is stored under' },
  'web/src/components/org/thread-light-reply.tsx#askedUnder': { how: 'own', why: 'which message of this card holds the question the card itself asks' },
  'web/src/components/org/thread-drawn-now.ts#heardOn': { how: 'own', why: 'the question his words on this card answer, drawn as the server keeps it on them' },
  'web/src/components/org/news-later.ts#askingOf': { how: 'own', why: 'a key for the question one thread asks and keeps no reply for, told from every other it asked' },
  'web/src/components/org/news-later.ts#heldIn': { how: 'carries', why: 'the question of its task the card holds, made a message of that very card' },
  'web/src/components/org/kept-question.ts#askingsOf': { how: 'own', why: 'each time the question this very card asks was put, as the same card holds them' },
  'web/src/components/org/same-ask.ts#sameAsked': { how: 'own', why: 'the question one card was drawn with, against what the same card asks now: the same one in new words, or put again' },
  'web/src/components/org/kept-question.ts#boxesAsking': { how: 'own', why: 'the question this very card asks, told to the box it stands in, so one put again stays where he reads it' },
  'web/src/components/org/news-later.ts#questionOf': { how: 'own', why: 'the one name a card has for a question of its own, whichever of its messages asks it' },
  'web/src/components/org/news-later.ts#saysAsk': { how: 'own', why: 'which message of the thread asks what that very thread asks' },
  'web/src/components/org/news-later.ts#askedIn': { how: 'own', why: 'which message of the thread holds the question his own words there answered' },
  'web/src/components/org/news-later.ts#readOn': { how: 'own', why: 'which reply of the thread asks what that very thread asks: the one that came, and the one his card still draws' },
  'web/src/components/sessions/chat-card-ask-held.ts#asksWith': { how: 'own', why: 'which question a card of the chat asked while it was on his screen, against what that very thread asks now' },
  'web/src/components/org/decision-answer.ts#answersIn': { how: 'other', why: 'a question of the thread against his own messages in it: the words he answered it with' },
  'web/src/components/org/request-decided.ts#choseOn': { how: 'other', why: 'a question of the thread against his own messages in it: the one that answered it, and its id for his Undo' },
  'src/core/org/thread-answer-facts.ts#decisionNamedIn': { how: 'own', why: 'the decision his own message names: the one he answered, or whose pick he changed' },
  'src/core/org/thread-picked.ts#answeredBy': { how: 'own', why: 'each question of this card that keeps his message as its answer' },
  'src/core/org/thread-picked.ts#decisionNamedOn': { how: 'own', why: 'the question of this card that keeps his message as its answer' },
  'src/core/org/thread-picked.ts#pickBefore': { how: 'own', why: 'a changed pick he took back, on the question of this thread it was on' },
  'src/core/org/reply-part-answers.ts#sayingStanding': { how: 'own', why: 'the message that asks the decision the card holds, whose words the line without words says' },
  'src/core/org/thread-repick.ts#validRepick': { how: 'own', why: 'the record of a changed pick as read from disk' },
  'src/core/org/thread-repick.ts#putElsewhere': { how: 'own', why: 'the question whose box his message was put in, against another of the same thread' },
  'src/core/org/thread-repick.ts#pickOf': { how: 'other', why: 'a question of the thread against his own messages in it: the one that answered it' },
  'src/core/org/thread-repick.ts#pickNow': { how: 'own', why: 'the question of the thread his pick stands on, given with that pick' },
  'src/core/org/thread-repick.ts#actedAsks': { how: 'own', why: 'the question of the thread whose pick he changes, by the id his page showed on it' },
  'src/core/org/thread-repick.ts#repickAt': { how: 'own', why: 'the question the card holds in the visit he picked in, against the thread\'s own reply that asks it' },
  'src/core/org/thread-merged-untold.ts#mergedQuestions': { how: 'own', why: 'a question a merge brought onto the card, against what its own task was told and follows there, by the very id it was asked under' },
  'src/core/org/thread-merged-untold.ts#countMerged': { how: 'own', why: 'a count: whether that very question of the card keeps a choice as its answer' },
  'web/src/components/org/words-taken-back.ts#wordsToField': { how: 'own', why: 'the question of the thread the words he takes back were for, by the id their own send carried' },
  'src/core/org/thread-repick.ts#repickHeld': { how: 'own', why: 'the question the card drew as he picked, by its own id' },
  'src/core/org/thread-repick.ts#repicksHeld': { how: 'own', why: 'each question of the thread he picked on, by its own id, for the page that drew them' },
  'src/core/org/thread-repick.ts#changedPicks': { how: 'other', why: 'his own messages on one question of the thread: which one took the place of which' },
  'src/core/org/thread-repick.ts#repickBy': { how: 'own', why: 'his changed pick keeps the id of the question it is on' },
  'src/core/sessions/ask-withdraw.ts#withdrawAskAnswer': { how: 'other', why: 'the id of the answer taken back, kept on the record of that' },
  'src/core/sessions/ask-answer.ts#prepareAskAnswer': { how: 'other', why: 'the id its caller names the question by, handed on as given, and the one the answer is recorded under, for the question the report keeps beside its own' },
  'src/core/org/ask-taken-report.ts#withoutAnswered': { how: 'other', why: 'the id a recorded answer is under, against the questions the task\'s report keeps: no card' },
  'src/core/open-ask-kept.ts#overHere': { how: 'other', why: 'the ids of the answers the task has, or that were taken back: whether the id a reason names was a question of the task, no card' },
  'src/core/sessions/session-send-core.ts#performSessionSend': { how: 'other', why: 'the same id, handed on as given' },
  'src/core/sessions/ask-answer.ts#questionOf': { how: 'other', why: 'the question an answer to a task was given to, against the items a close left on that task' },
  'src/core/same-ask.ts#answerHolds': { how: 'other', why: 'an answer to a task\'s ask against the decision a fold kept (card-decision.ts threadDecisionsOf gives only certain ids)' },
  'src/core/same-ask.ts#answersToDecision': { how: 'other', why: 'the answers recorded on a task for the decision its new report carries: what refuses that report' },
  'src/core/same-ask.ts#recordOfAsk': { how: 'other', why: 'an answer given or taken back on a task against the decision a fold keeps or a stored pointer names there, both ids Walnut minted' },
  'src/core/same-ask.ts#sameAnswered': { how: 'other', why: 'two answers recorded on one task, one maybe taken back: one to another decision never takes the place of the first' },
  'src/core/approvals/led-mirrors.ts#readLedAskState': { how: 'other', why: 'an approval\'s journal row' },
};
