/**
 * A decision line (`state="needs"`) as the thread writes it stands for
 * (reply-card.ts reads the lines at the turn's end, reply-card-stop.ts before it). Every write goes
 * through the code that owns it, never a second copy of its rules:
 *  - the decision itself is the thread_update op's own write (threads-store.ts patchThread), so
 *    every refusal of that op holds;
 *  - a decision he must hear as new (`decision="new"` on a thread he wrote on since it last waited,
 *    or whose choices it replaces) is never a rewrite of that thread's card (thread-return.ts): Walnut
 *    carries out what the store asks of a thread_update for it, answering his message on that thread
 *    (state answered, the line's `since` words) and opening the new decision as its own thread
 *    through thread_create's own path (threads-store.ts openNodeThread, `supersedes` naming the old
 *    one), so no tool call is asked of a session whose one send-back a turn is a card line.
 */
import { othersAskNote, sameAsSaid } from './asked-answer.js';
import { keptById, leftOutFrom } from './undecided.js';
import { withNumbers } from './request-by-id.js';
import { sameDecisionId, shownAskId } from './ask-id-words.js';
import { cutEnd } from '../text-cut.js';
import type { CardRead, CardTag } from '../../lib/card-tag.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { asksOn, passedInSilence, returnLack, wroteSinceNeeds } from './thread-return.js';
import { linesNow, patchHandsToUser, THREAD_ASK_MAX, THREAD_TITLE_MAX, threadIdNow, ThreadError, type OrgThread, type ThreadPatch, type ThreadsFile } from './threads-model.js';
import { closedByHim, opensForNews } from './thread-closed-by.js';
import { noteLineWrote, opAskedThisTurn, opWroteThisTurn, saidThisTurn, type TurnBound } from './reply-card-op.js';
import { descriptionOf } from './thread-reply-view.js';
import { ownWordsOf, reportSaidOn } from './thread-reply-view.js';
import { endsMatter, replyPartText } from './reply-part.js';
import { asksHim } from './ask-alike.js';
import { slotsAmong } from '../../lib/card-merge-line.js';
import { saidOfLines } from './reply-said.js';
import { namesNoQuestion, unmarked } from '../../lib/card-question.js';
import { askedAlready, asksAnother, asksNothingNew, asksUnheard, asALineReads, givesItsChoices, lineWords, namesDecision, onItsThread, onlyItsQuestion, putBefore, sameAskAs, sameChoices, saysSame, theseChoices, wordsBeside, type DecisionThread } from './reply-card-asks.js';
import { askedOver, wordsThenAsk } from './thread-requests-replies.js';
import { waitsSaid } from './unnamed-answer.js';
import { answeredByHim, type ThreadReply } from './thread-requests.js';
import { choicesOf } from './thread-ask-choices.js';
import { liveHeld } from './held-marks.js';
import { standsIn, withoutAsk } from './thread-text-stands.js';
import { oneQuestions, saysNothingNew, summaryIsTheDecisions, wordsAsked } from './ask-words.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';
import { threadTitleOf } from './request-titles.js';
import { type SaidRefusal } from './thread-requests-said.js';

export { askedAlready, sameAskAs } from './reply-card-asks.js';
export { summaryIsTheDecisions } from './ask-words.js';

const cut = (s: string, max: number) => s.slice(0, cutEnd(s, max));

/**
 * The cards as they name threads now: an id a merge put under another thread names that thread
 * (threads-model.ts threadIdNow, linesNow), so a session that keeps the id it
 * was given writes where the subject lives. A merge whose two ends are one thread now, through such an id, is done
 * already: left out. One line per thread still: where two name one thread now, a decision stays
 * before a state line, then the one that wrote the thread's own id, then the last (`dropped` names
 * the others, `crossed` when a merge line and another kind of line of one thread met). A merge line
 * takes the state line's place too where the one slot rule says (lib/card-merge-line.ts slotsAmong,
 * asked here by the threads as they are now, so an id a merge put under the thread counts as the
 * thread: review rawcard r2, M1): beside a decision or a close of its thread, or two state lines,
 * the two are one line per thread, deduped and told as two lines of one thread always were; beside
 * one plain state line each keeps its own kind (lineSlot), so a merge line never takes the place of
 * that state line, nor it of the merge. The same for the lines of one message as for those joined
 * from several messages of a turn (reply-card.ts runs the join through this too: r2, M2). Both
 * readers of a reply's card lines (the check before the turn ends, the write after it) go through
 * this. Pure.
 */
export function cardsNowRead(file: ThreadsFile, cards: readonly CardTag[]): { cards: CardTag[]; dropped: Array<{ thread: string; under: string; crossed?: true }> } {
  const open: Array<{ c: CardTag; i: number }> = [];
  cards.forEach((c, i) => {
    const merge = c.merge ? threadIdNow(file, c.merge) : undefined;
    if (!mergeDoneAlready(file, c)) open.push({ c: merge && merge !== c.merge ? { ...c, merge } : c, i });
  });
  // Each line as the slot rule reads it, by the thread it names now.
  const now = open.map((x) => ({ ...x.c, thread: threadIdNow(file, x.c.thread) }));
  // A line not of the merge slot alone (a state line, or a merge line that shares its thread's state slot) is of the state kind.
  const stateKind = new Set(open.filter((x, k) => !x.c.merge || slotsAmong(now[k]!, now).length > 1));
  // A line that reached its thread through a merge keeps the id it named (`named`): it never writes that thread's title, and one kept apart nothing (reply-card-named.ts).
  const kinds = [open.filter((x) => stateKind.has(x)), open.filter((x) => !stateKind.has(x))].map((k) => linesNow(file, k, (x) => x.c.thread, (x, thread) => ({ c: { ...x.c, thread, ...(thread !== x.c.thread ? { named: x.c.thread } : {}) }, i: x.i }), (x) => (x.c.state === 'needs' ? 1 : 0)));
  // Each kind deduped on its own, the lines kept in the order they were written.
  const lines = kinds.flatMap((k) => k.lines).sort((a, b) => a.i - b.i).map((x) => (x.c.byId ? withNumbers(file.threads.find((t) => t.id === x.c.thread), x.c) : x.c));
  const mergeOn = new Set(kinds[0]!.lines.filter((x) => x.c.merge).map((x) => x.c.thread));
  const dropped = kinds.flatMap((k) => k.dropped).map((d) => ({ thread: d.line.c.thread, under: d.under, ...(d.line.c.merge || mergeOn.has(d.under) ? { crossed: true as const } : {}) }));
  return { cards: lines, dropped };
}

/** What the session is told of a line cardsNowRead dropped. Pure. */
export function droppedWhy(d: { thread: string; under: string; crossed?: true }): string {
  const named = d.thread === d.under ? `${d.thread} has` : `${d.thread} is under ${d.under} now, which has`;
  return d.crossed
    ? `${named} a merge line and a decision or close line (or two state lines) in this turn, and a merge line stands beside one plain state line of its thread only (wip, snoozed or done): the other was not written`
    : `${d.thread} is under ${d.under} now, which another line of the reply names: this one was not written`;
}

/**
 * A merge line whose two ends are one thread now (the session's own thread_update this turn, or an earlier turn):
 * nothing to write; its words still land where reply-card-merged.ts mergeWordsLand says (reply-card.ts). A thread the call
 * merged into one on another task (thread-tree-merge.ts) keeps a moved copy here that names it: done too. Pure.
 */
export function mergeDoneAlready(file: ThreadsFile, c: Pick<CardTag, 'thread' | 'merge'>): boolean {
  if (c.merge && file.threads.find((t) => t.id === c.thread)?.movedTo?.merged === c.merge) return true;
  const merge = c.merge ? threadIdNow(file, c.merge) : undefined;
  return !!merge && merge === threadIdNow(file, c.thread) && (merge !== c.merge || merge !== c.thread);
}

/**
 * A line's place in a turn's join: a merge line moves its thread and says nothing of it (no state, no
 * latest, no words: lib/card-tag.ts reads a state on every other line), so where two messages of a turn
 * name one thread the newer line takes the place only of an older one of its own kind. A merge-only last
 * message never drops the earlier message's answered line for that thread (2026-12-10: the answer was
 * stored nowhere). Whether a merge line may stand beside the other kind at all is the one slot rule's
 * (lib/card-merge-line.ts slotsAmong), asked over the whole join by cardsNowRead (reply-card.ts). Pure.
 */
export const lineSlot = (c: Pick<CardTag, 'thread' | 'merge'>): string => `${c.merge ? 'merge' : 'state'}:${c.thread}`;

export function cardsNow(file: ThreadsFile, cards: readonly CardTag[]): CardTag[] {
  return cardsNowRead(file, cards).cards;
}

/**
 * A turn's lines, each message's named as the threads are now (cardsNow): the one naming every reader
 * joins a thread's words over (turn-words.ts), so a line naming an id a merge put
 * under another thread joins that one, in every reader alike (review 1206 r1, M1: one reader joined by
 * the ids as written and lost the earlier message's answer). Pure.
 */
export function turnLinesNow(file: ThreadsFile, reads: readonly Pick<CardRead, 'cards'>[]): Array<{ cards: CardTag[] }> {
  return reads.map((r) => ({ cards: cardsNow(file, r.cards) }));
}

/**
 * What a line for a closed thread is told: who closed it when a task did (`reader`: the task whose
 * line it is; another task's close names that task and its reason, so the holder hears who closed
 * its thread: any task writes any thread, 2026-12-19). Pure.
 */
export function closedWhy(t: Pick<OrgThread, 'id' | 'closed'>, reader?: string): string {
  const closer = t.closed?.by.startsWith('task:') ? t.closed.by.slice(5) : undefined;
  const byTask = closer && closer !== reader ? ` by task ${closer}${t.closed?.why ? ` (${t.closed.why.replace(/[.\s]+$/, '')})` : ''}:` : ':';
  return `${t.id} is closed${closedByHim(t) ? ' (he closed it himself)' : ''}${byTask} a new ask about it is a new thread, which Walnut files and names to you`;
}

/**
 * Why a line names no thread a line can write here, or null. A thread another node holds is written
 * where it lives before this is asked (card-line-below.ts linesForBelow; the Stop check alike): any
 * task may write any thread (a thread's status is not reserved to the task that holds it), so
 * what reaches here as missing is an id no node holds. Pure.
 */
export function notOpenReason(file: ThreadsFile, id: string): string | null {
  const t = file.threads.find((x) => x.id === id);
  // Words put on another thread would make that thread take his next messages: say where they never go.
  if (!t) return `${id} is no thread Walnut holds: a card line names a thread by the id you were given, never another thread's id for its words`;
  if (t.movedTo) return `${id} moved to ${t.movedTo.title} (${t.movedTo.task}) with its work, and no node holds it now: your line was not written`;
  // One Walnut or an agent closed takes a line with news: it opens again (thread-closed-by.ts opensForNews).
  if (t.closed && !opensForNews(t)) return closedWhy(t, file.taskId);
  return null;
}

/** He answered the decision `t` asked last, as its message says, and line `c` asks another: the summary is the answered one's. Pure. */
const answeredAnother = (t: DecisionThread, c: CardTag): boolean => t.state !== 'needs' && !sameAskAs(t, c) && asksOn(t).some((r) => answeredByHim(r) && sameAskAs(t, r));

/**
 * Whether the words of `line`, a line of the turn on thread `t`, are what a decision line with no words of its own says
 * under its question: those of a line that asks, or that brings him something. A line that only goes on ("Looking into it")
 * says nothing of what he decides, so a thread that holds this decision's description keeps it; one that holds none takes
 * those words too, for no other place takes them. The one rule of both readers (reply-card-earlier.ts, turn-words.ts). Pure.
 */
export const saysTheDecision = (t: DecisionThread | undefined, line: Pick<CardTag, 'state' | 'update'>): boolean =>
  line.state === 'needs' || endsMatter(line.state) || !!line.update || !t || !summaryIsTheDecisions(t);

/**
 * A decision line as the thread_update it stands for. Its question is never the card's summary
 * (a card would show its question twice and nothing else if a line
 * with no summary wrote its question over the full summary a thread_update or thread_create
 * of the same turn gave): a line with no summary of its own leaves the summary of a thread that
 * already waits on him as it stands (it was written for that decision). So does the summary of a decision he wrote on and
 * the node asks again (his words moved it out of needs; the summary is still that decision's:
 * summaryIsTheDecisions), not when he made that decision and the line asks something else, nor under a question of another text that takes its place. Any other summary is an earlier result's:
 * it never stands under the new question, so such a line carries no summary into the store's check, which
 * refuses a card with nothing but its question, what was done since his words included. Choices the line names again as the thread keeps
 * them, its pick still first, stay as stored, with the line each has under it. A line that asks the
 * decision the card asks already (asksStanding) puts no second one: that one's question, words, choices
 * and kind stay, and what the line's words say beyond them is added to it, or, in a later turn, takes
 * their place (standingNews); one he wrote on is asked again whole (askedAgainWhole). Every
 * field the store's refusal of a return reads is carried here or named in
 * tests/core/org/reply-card-carries-guard.test.ts. Pure.
 */
export function needsPatch(t: DecisionThread, line: CardTag, op?: TurnBound): ThreadPatch {
  const c = onItsThread(t, line, op);
  const ask = cut(c.ask ?? '', THREAD_ASK_MAX);
  // With no summary of its own, the reply's words above the line are the decision's description (reply-part.ts).
  const title = threadTitleOf(c, t);
  if (asksStanding(t, c, op)) {
    // A letter's or a Board choice's live buttons hold it: whether the line still asks that is the line's own to say.
    const item = liveHeld(t as OrgThread, 'letter') || liveHeld(t as OrgThread, 'choice');
    return { state: 'needs', ...(item ? {} : { decision: 'same' as const }), ask: t.ask?.trim() ? t.ask : ask, ...standingNews(t, c, op), ...(c.latest ? { latest: c.latest } : {}), ...(title ? { title: cut(title, THREAD_TITLE_MAX) } : {}) };
  }
  const said = !c.summary?.trim() ? replyPartText(c.part) : '', inWords = !asksAnother(t, line, op) && onlyItsQuestion(t, c);
  const part = withoutAsk(inWords || saysSame(t, c) ? wordsBeside(t, c) : said, ask) ? said : ''; // the question alone is no words
  const stored = t.options ?? [];
  const again = askedAgainWhole(t, c), another = asksAnother(t, line, op);
  // What a choice leads to was written for one question: only a line that names that question keeps it. The same labels are no sign
  // ("Yes; No" fits any question), and his Yes would stand over a promise made for the other one (2027-01-01).
  const named = !another && namesDecision(t, c), kept = named && sameChoices(t, c) && stored.findIndex((o) => o.recommended) <= 0;
  const asked = (inWords || (saysSame(t, c) && namesNoQuestion(c))) && t.ask?.trim() ? t.ask : ask;
  return {
    state: 'needs', ask: asked, ...(c.summary?.trim() ? { reply: c.summary } : part ? { reply: part, reply_is: 'reply' as const } : again || (!(another && asksUnheard(t, line, op)) && !answeredAnother(t, c) && summaryIsTheDecisions(t)) ? {} : { reply: '' }), ...again,
    ...(c.latest ? { latest: c.latest } : {}),
    ...(c.options?.length && !kept && !again?.options ? { options: withDetails(c, named && theseChoices(stored.map((o) => o.label), c) ? stored : []) } : another && !c.options?.length && stored.length ? { options: [] } : {}),
    // The same question in other words: its choices go with it, as stored, for the store keeps none under a question it was not given them for.
    ...(kept && !again?.options && asked !== t.ask ? { options: stored } : {}),
    ...(c.kind ? { user_kind: c.kind } : {}), ...(c.why ? { user_kind_why: c.why } : {}),
    ...(c.since ? { since_you_wrote: c.since } : {}), ...(c.supersedes?.length ? { supersedes: c.supersedes } : {}), ...(c.decision === 'new' ? { decision: 'new' as const } : inWords || saysSame(t, c) ? { decision: 'same' as const } : {}),
    ...(title ? { title: cut(title, THREAD_TITLE_MAX) } : {}),
  };
}

/** One decision line as its own words: the same line again is the same write. */
export const needsKey = (c: CardTag): string => JSON.stringify([c.thread, c.ask, c.options ?? [], c.kind ?? '', c.why ?? '', c.summary ?? '', c.title ?? '', c.since ?? '', c.decision ?? '', c.decisionId ?? '', c.supersedes ?? []]);

/**
 * The line asks the decision its card waits on him for already, so it only draws the card (2026-12-26: the ask a
 * thread_update wrote whole, link and all, was replaced by the question alone). The same choices, and: the very same
 * question; or no question of its own and decision="same"; or words that decision says, its question alone too; or no question of its own in the turn (`op`) that put the decision, whichever
 * task or call wrote it, and whatever its words name. In a later turn the same choices alone are no sign: "Yes; No" fits
 * any question, and his Yes to one would stand under both. So is that line a new asking, and one whose words do not fit
 * beside the ones that stand. A question that waits with no choices and gets some from the line is that same question, in any
 * turn, when the line says it is that one (givesItsChoices). A question a report asked keeps its own rule. A line that
 * names another question of the card, by its id, says the two are one, so it is a write whatever its words. Pure.
 */
export function asksStanding(t: DecisionThread, line: CardTag, op?: TurnBound): boolean {
  const c = onItsThread(t, line, op);
  if (t.closed || t.state !== 'needs' || t.reportAsk || c.decision === 'new' || c.supersedes?.length || keptById({ ...t, messages: t.messages ?? [] }, c.decisionId)) return false;
  const gives = givesItsChoices(t, c);
  if (!gives && !theseChoices((t.options ?? []).map((o) => o.label), c)) return false;
  const said = descriptionOf(t) ?? '', words = lineWords(c);
  const same = gives || sameAskAs(t, c) || (asksNothingNew(c) && (namesDecision(t, c) || (!!words && standsIn(words, said)) || opAskedThisTurn(t, op) || opWroteThisTurn(t, op)));
  return same && (!saidThisTurn(t, op) || wordsThenAsk(said, words).length <= THREAD_ANSWER_MAX);
}

/** Line `x` of the turn says nothing on the card of `c` but its question, or what that card said already (ask-words.ts saysNothingNew). Pure. */
const onlyAsks = (t: OrgThread, c: CardTag, x: CardTag = c): boolean => [x.part, x.summary].every((w) => saysNothingNew(t, replyPartText(w), [t.ask, c.ask]));
/** A line that names his message with another question says what it answers by that question ("Which lamp fits?", answered by "Which lamp is it for?"). Pure. */
const asksNamed = (t: OrgThread, c: CardTag): boolean => !!c.continues?.length && !!c.ask?.trim() && !namesNoQuestion(c) && !namesDecision(t, c);
/** The turn says something on the card of `c` beside its question, on that line or another of its lines there: what answers his words. Pure. */
const speaksThere = (t: OrgThread, c: CardTag, turn: readonly CardTag[]): boolean => asksNamed(t, c) || [c, ...turn.filter((x) => x.thread === c.thread)].some((x) => !onlyAsks(t, c, x));

/**
 * A decision line only asks again over words of his that wait (thread-return.ts passedInSilence): in the whole turn it says nothing
 * on that card beside the question, or only what the card said before he wrote (ask-words.ts saysNothingNew). Its words answer none of his, and he goes on
 * reading "No reply yet" (2026-12-28). A number alone is no answer: a line that names his message says what it answers only by
 * words, or by another question ("Which lamp fits?", answered by "Which lamp is it for?"). Never where this turn put the
 * card's words itself (saidThisTurn): he wrote to them while it ran, and they answer what he asked before. An answer that is
 * the card's own words once more reads as none too: he goes on waiting and the agent is told, which costs one line. Pure.
 */
export function asksOverHim(t: OrgThread, c: CardTag, turn: readonly CardTag[], op?: TurnBound): boolean {
  return !c.merge && passedInSilence(t) && !saidThisTurn(t, op) && !speaksThere(t, c, turn);
}

/** The cards whose decision line only asks again over words of his (asksOverHim), each with what its agent is told of them. */
export function passedOverBy(threads: readonly OrgThread[], needs: readonly CardTag[], turn: readonly CardTag[], op?: TurnBound): Map<string, SaidRefusal[]> {
  return new Map(needs.flatMap((c) => {
    const t = threads.find((x) => x.id === c.thread), waits = t && asksOverHim(t, c, turn, op) ? askedOver(t as never) : undefined;
    return waits === undefined ? [] : [[c.thread, waits ? [waitsSaid(c.thread, waits)] : []] as [string, SaidRefusal[]]];
  }));
}

/**
 * What this line adds to the decision that stands on `t`: its words, its choices when it had none, and its pick when it is
 * another choice. Nothing: the card says it all. Words of the same turn as those that stand go after them. In a later turn the
 * line's words are the decision's, whole, as the agents are told ("its words hold all unread of that question"), and the ones before stay on the
 * thread as the asking it replaces (thread-requests-replies.ts fileOne), one press behind them on the decision's box
 * (ask-earlier.ts). Two drafts of one text never stand in one
 * message: he could read the old one and approve the new. How alike the two are is never asked.
 */
function standingNews(t: DecisionThread, c: CardTag, op?: TurnBound): Pick<ThreadPatch, 'reply' | 'reply_is' | 'options'> {
  // The card's own words, never its report's part: what a line says goes with them, and is newer than the report (report-said.ts).
  const said = reportSaidOn(t) ? ownWordsOf(t) : descriptionOf(t) ?? '', words = wordsBeside(t, c), stored = t.options ?? [];
  const reply = !words ? said || (saysSame(t, c) ? wordsAsked(t, true) : '') : saidThisTurn(t, op) ? wordsThenAsk(said, words) : words;
  return {
    ...(reply === said ? {} : { reply, reply_is: 'reply' as const }),
    ...(stored.length && pickOf(stored) === c.options?.[0] ? {} : { options: withDetails(c, stored) }),
  };
}

type Choice = { label: string; detail?: string };
/** A stored choice as a line names it, by the first piece of a label that holds ";" (reply-card-asks.ts asALineReads). */
const firstPiece = (o: Choice): string | undefined => asALineReads([o.label])[0];
/** The pick of `stored` as a line names it: the one marked so, in its own field or in its label, else the first. */
const pickOf = (stored: ReadonlyArray<Choice & { recommended?: boolean }>): string | undefined => { const best = stored.find((o) => o.recommended); return best ? firstPiece(best) : asALineReads(stored.map((o) => o.label))[0]; };

/** The choices of `stored` in the order the line gives them, its pick first, each whole with what it leads to; the line's own where `stored` has none. */
const withDetails = (c: CardTag, stored: readonly Choice[]): NonNullable<ThreadPatch['options']> => {
  const at = (o: Choice): number => (c.options ?? []).indexOf(firstPiece(o) ?? '');
  const list: readonly Choice[] = stored.length ? [...stored].sort((a, b) => at(a) - at(b)) : (c.options ?? []).map((label) => ({ label }));
  return list.map(({ label, detail }, i) => ({ label: unmarked(label), ...(detail ? { detail } : {}), ...(i === 0 ? { recommended: true } : {}) }));
};

/**
 * The decision he wrote on and did not press, asked again by the first line after his words, when the line names it
 * (namesDecision): a new asking, with its question and what each choice leads to on the buttons (2026-12-26). His words took
 * it off the thread with its choices: they are read from the message that asked it. The line's words are the decision's now,
 * whole, and the older ones stay in the message that asked before, else both
 * stand; with no words, it keeps its own (ask-words.ts). A line that does not name it asks what it says itself: "Yes; No" fits any question. Pure.
 */
function askedAgainWhole(t: DecisionThread, c: CardTag): Pick<ThreadPatch, 'ask' | 'reply' | 'reply_is' | 'options'> | undefined {
  if (t.state === 'needs' || !namesDecision(t, c)) return undefined;
  const asked = asksOn(t).reduce<ThreadReply | undefined>((a, r) => (a && a.at > r.at ? a : r), undefined);
  if (!asked || (asked.acted && asked.acted.how !== 'reply')) return undefined;
  const stored = choicesOf(asked), words = wordsBeside(t, c) && lineWords(c);
  if (t.closed || !theseChoices(stored.map((o) => o.label), c)) return undefined;
  return { ...(words ? { reply: words, reply_is: 'reply' as const } : {}), ...(t.ask?.trim() ? { ask: t.ask } : {}), options: withDetails(c, stored) };
}

/**
 * A line that yields to the op still says what the card asks: a card the op put before him with no
 * question of its own takes the line's, under the same choices. Without it the task's own ask worded
 * as the line is no decision of that card, and is shown beside it. Nothing the op wrote is replaced.
 * Only a line that says it is that decision (saysSame): the same choices are no sign, for "Approve; Not now" fits any
 * order, and a question about the path would stand over words about the bed. Another ask= is told instead (asksUnheard). Answers the
 * question it wrote, so the session is told what the card asks now.
 */
async function giveLineQuestion(taskId: string, card: CardTag): Promise<string | undefined> {
  const ask = cut(card.ask ?? '', THREAD_ASK_MAX).trim();
  if (!ask || namesNoQuestion(card) || !card.options?.length) return undefined;
  const [{ writeThreadsFor }, { askNowOnThread }] = await Promise.all([import('./threads-store.js'), import('./thread-report-ask.js')]);
  const wrote = await writeThreadsFor(taskId, (cur) => {
    const t = cur.threads.find((x) => x.id === card.thread);
    if (!t || !asksHim(t) || t.ask?.trim() || !sameChoices(t, card) || !saysSame(t, card)) return { file: cur, out: false };
    return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? { ...t, ask } : x)) }, out: true, changed: { kind: 'updated', threadId: t.id } };
  }).catch(() => false);
  // The task's own ask, when its report asks it in these words already, is the card's from now on.
  if (wrote) await askNowOnThread(taskId);
  return wrote ? ask : undefined;
}

/** The line's decision is up already: on its thread, or (a new decision) on the thread Walnut opened for it. Pure. */
export function upAlready(threads: readonly OrgThread[], c: CardTag, op?: TurnBound): boolean {
  const own = threads.find((t) => t.id === c.thread);
  if (own && asksStanding(own, c, op)) { if (own.ask?.trim() && !Object.keys(standingNews(own, c, op)).length) return true; }
  // The very question with words that do not fit beside the ones that stand is asked anew, never dropped.
  // Only where the card's question is the report's: one of its own beside that takes what the line says, or its new words would be lost unsaid.
  else if (own?.reportAsk && askedAlready(own, c, op) && (!own.askId || sameDecisionId(own.askId, own.reportAsk.id))) return true;
  return c.decision === 'new' && threads.some((t) => (t !== own && askedAlready(t, c, op)) || !!putBefore(t, c));
}

export { closesNow } from '../../lib/card-turn.js';

/** One close line as its own words: the same line again is the same write. */
export const closeKey = (c: CardTag): string => JSON.stringify(['close', c.thread, c.words ?? '', c.summary ?? '']);

/** What a close files on its card: its summary, else the words of the answer it ends (CardTag `close` files). Pure. */
export function closeReply(c: CardTag): Pick<ThreadPatch, 'reply' | 'reply_is'> {
  if (c.summary?.trim()) return { reply: c.summary };
  const words = c.close === 'files' ? replyPartText(c.part) : '';
  return words ? { reply: words, reply_is: 'reply' } : {};
}

/** A line that ends an answer (CardTag `close` files) whose close was not made: that answer, its words filed as any line's. Pure. */
export function unclosed(c: CardTag): CardTag {
  const { words: _w, close: _c, ...line } = c;
  return { ...line, state: 'answered' };
}

/**
 * Write one close line the way thread_update does (close with user_words: the store reads his words
 * against what he wrote, threads-store.ts patchThread), with what it files on the closed card
 * (closeReply). Throws the store's own refusal. `turnAt`: the turn's end. `saidOut`: gets the line's places the store refused.
 */
export async function applyCloseCard(taskId: string, sessionId: string, card: CardTag, turnAt: string, saidOut?: SaidRefusal[]): Promise<void> {
  const store = await import('./threads-store.js');
  const why = notOpenReason(await store.readThreads(taskId), card.thread);
  if (why) throw new Error(why);
  const { resolveThreadCaller } = await import('./thread-caller.js');
  const { source } = await resolveThreadCaller(sessionId).catch(() => ({ source: undefined }));
  const said = saidOfLines([card]);
  await store.patchThread(taskId, card.thread, { close: 'acked', user_words: card.words, ...closeReply(card) }, `task:${taskId}`, source, { turnAt, ...(said ? { said, ...(saidOut ? { saidOut } : {}) } : {}) });
}

/**
 * Write one decision line the way thread_update does; a new decision opens its own thread. Throws
 * the store's own refusal (ThreadError). Answers the
 * thread Walnut opened, if any. `op`: the turn's bound (reply-card-op.ts): when the session's own
 * op asked that decision there this turn (or wrote the one that waits; another one takes its place: asksAnother), it answers `yielded` and writes nothing but a question the op gave none
 * of (`question`: giveLineQuestion), with `unheard` when its own ask= is not on the card (asksUnheard: the session is told how to ask another) (2026-12-02: a
 * decision line of the same turn would replace the op's summary, and its choices with their detail
 * lines); the same decision again never reaches here (upAlready). Both callers pass it. `saidOut`: as applyCloseCard's. `turn`: every line of the turn.
 */
export async function applyNeedsCard(taskId: string, sessionId: string, card: CardTag, op?: TurnBound, saidOut?: SaidRefusal[], turn: readonly CardTag[] = [], onPress = false): Promise<{ opened?: string; beside?: [thread: string, ask: string, note: string]; yielded?: true; question?: string; unheard?: true; others?: [askId: string, note: string] }> {
  const store = await import('./threads-store.js');
  const file = oneQuestions(await store.readThreads(taskId));
  const why = notOpenReason(file, card.thread);
  if (why) throw new Error(why);
  // Only over a decision: what the op told or answered this turn asks him nothing, so the line's decision goes up beside it (2026-12-25: it was lost, its words filed as an answer).
  const own = file.threads.find((t) => t.id === card.thread)!;
  if (own.state === 'needs' && opWroteThisTurn(own, op) && !asksStanding(own, card, op) && !asksAnother(own, card, op)) {
    const question = await giveLineQuestion(taskId, card);
    return { yielded: true, ...(question ? { question } : asksUnheard(own, card, op) ? { unheard: true as const } : {}) };
  }
  const { resolveThreadCaller } = await import('./thread-caller.js');
  const { source } = await resolveThreadCaller(sessionId).catch(() => ({ source: undefined }));
  const before = file.threads.find((t) => t.id === card.thread)!;
  const report = (await (await import('../task-manager.js')).getTask(taskId).catch(() => null))?.status_report;
  const by = `task:${taskId}` as const;
  const asOwn = needsPatch(before, card, op);
  // It names a question left open beside the card's own: what the line leaves out is that one's (threads-model.ts askedById).
  // Its choices are told apart from the ones it is written over, never from the ones the card shows.
  const over = leftOutFrom(before, card.decisionId, namesNoQuestion(card) ? undefined : card.ask), stored = over ? choicesOf(over) : [];
  const patch: ThreadPatch = over ? { ...asOwn, ...(namesNoQuestion(card) ? { ask: undefined } : {}), options: card.options?.length ? withDetails(card, theseChoices(stored.map((o) => o.label), card) ? stored : []) : undefined, decision: card.decisionId as `ask-${string}` } : asOwn;
  const spoke = speaksThere(before, card, turn);
  const lack = returnLack(before, patch, by, patchHandsToUser(before, patch), spoke);
  const [asks, cards] = await Promise.all([import('./thread-report-ask.js'), import('./card-decision.js')]);
  let target = card.thread;
  /** The ids its `supersedes` names that ended nothing. */
  let idle: string | undefined;
  let opened: string | undefined;
  if (lack === 'new') {
    opened = await openNewDecision(taskId, before, card, patch, source, saidOut, op);
    target = opened;
  } else {
    // A line's write, never an op's for the next line (reply-card-op.ts noteLineWrote).
    const said = saidOfLines([card])?.map((s) => (onPress ? { ...s, onPress: true as const } : s));
    const { newId } = await asks.apartAhead(taskId, card.thread, patch, op?.since);
    noteLineWrote([await store.patchThread(taskId, card.thread, patch, by, source, { author: true, idleOut: (x) => { idle = x; }, ...(newId ? { newId } : {}), ...(spoke ? { spoke } : {}), ...(said ? { said, ...(saidOut ? { saidOut } : {}) } : {}) })], op, before.replyAt);
  }
  // Written: a mark left by an earlier refusal of this thread's decision goes (status-thread-asked.ts).
  noteLineAsks(taskId, [], [card.thread, ...(opened ? [opened] : [])]);
  // The decision it carries, by id: the task's own when the line asks it, so the folds under it follow it (thread-held-decision.ts).
  // Never the task's by equal words when another card had that one (hadByAnother): read now, so a line of this reply written before this one counts.
  const { threads } = await store.readThreads(taskId), others = threads.filter((t) => t.id !== target);
  // Said to be new, it is another than the report asks in the same words, or asked last and a card took: it never takes that one's id.
  const { askedOn, newOnCard } = await import('./ask-apart.js'), read = patch.decision === 'new' ? newOnCard(report, askedOn(threads.find((t) => t.id === target)), op?.since) : undefined, apart = !!read && 'apart' in read;
  const given = cards.cardDecision(threads.find((t) => t.id === target), { ask: patch.ask, options: card.options, decision: card.decision, ...(card.decisionId ? { decisionId: card.decisionId } : {}) }, patch.decision === 'new' && !(read && 'same' in read) ? null : report, others, Date.now(), before);
  await asks.markThreadDecision(taskId, target, given.id, given.how);
  if (apart) await asks.keepApartFromCard(taskId, target, op?.since);
  // The task's own ask, when it is this decision, is the thread's from now on: shown once (thread-report-ask.ts).
  await asks.askNowOnThread(taskId);
  if (read && !apart) await (await import('./ask-explained.js')).explainOnCard(taskId, null, { counted: true });
  const beside = await (await import('./ask-beside-reply.js')).besideLine(taskId, target, { covers: !!card.covers, sid: sessionId, ...(op?.since ? { since: op.since } : {}) });
  const now = opened ? undefined : (await store.readThreads(taskId)).threads.find((t) => t.id === target), told = now && [idle && `${target}: ${idle}`, read && !apart && sameAsSaid(shownAskId(now)), othersAskNote(before, now, patch)].filter(Boolean).join(' ');
  return { ...(opened ? { opened } : {}), ...(beside ? { beside } : {}), ...(told ? { others: [now.askId ?? '', told] as [string, string] } : {}) };
}

/**
 * What thread_update asks for a new decision on this thread (thread-return.ts), done for the line:
 * his message is answered here (state answered, with the line's `since` words), then the new
 * decision opens as its own thread that supersedes this one, with thread_create's door and checks
 * (threads-store.ts openNodeThread). A thread still waiting on him with nothing of his since is not
 * answered: `supersedes` steps it aside (thread-supersede.ts). Answers the new thread's id.
 */
async function openNewDecision(taskId: string, before: OrgThread, card: CardTag, patch: ThreadPatch, source: Parameters<typeof import('./threads-store.js').patchThread>[4], saidOut?: SaidRefusal[], op?: TurnBound): Promise<string> {
  const store = await import('./threads-store.js');
  const by = `task:${taskId}` as const;
  const input = {
    title: cut(threadTitleOf(card, {}) ?? before.title, THREAD_TITLE_MAX), text: patch.ask ?? '', reply: patch.reply, from: 'node' as const, state: 'needs' as const, ask: patch.ask,
    ...(card.options?.length ? { options: card.options.map((label, i) => ({ label, ...(i === 0 ? { recommended: true } : {}) })) } : {}),
    ...(patch.user_kind ? { user_kind: patch.user_kind } : {}), ...(patch.user_kind_why ? { user_kind_why: patch.user_kind_why } : {}),
    // threads_explicit_open: the new decision is the same request asked again, so it keeps what he asked and why (thread-label-check.ts).
    ...(before.description?.trim() ? { description: before.description, ...(before.descriptionBy ? { description_by: before.descriptionBy } : {}) } : {}),
    supersedes: [before.id],
  };
  // Every refusal of the new thread first: a refused decision leaves his message unanswered here,
  // never an answered card with no decision behind it (review 2026-11-25).
  await store.openNodeThreadChecks(taskId, input, by, source, { author: true });
  if (wroteSinceNeeds(before)) {
    const said = saidOfLines([card]);
    // With no `since` words and no answer under his message the old card would read answered with
    // nothing to read (thread-answered-readable.ts): it stays as it is, and the new decision opens all
    // the same, stepping it aside (supersedes; review r1 of 2026-12-11, B m5).
    try {
      noteLineWrote([await store.patchThread(taskId, before.id, { state: 'answered', reply: card.since ?? '' }, by, source, said ? { said, ...(saidOut ? { saidOut } : {}) } : {})], op, before.replyAt);
    } catch (err) { if (!(err instanceof ThreadError && err.code === 'nothing_to_read')) throw err; }
  }
  // The open looks nothing up again (`checked`): a second answer could refuse what the first let through.
  const opened = await store.openNodeThread(taskId, input, by, source, { author: true });
  noteLineWrote([opened], op);
  return opened.id;
}
