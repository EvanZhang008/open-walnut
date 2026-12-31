/**
 * Which questions that wait on him ask what he answered at another place, and their end (answered-there.ts). The store hands
 * this to its write (thread-requests-write.ts `twins`; undecided-write.ts endDecided runs it): the threads' model reads no judge
 * of a decision itself. Pure.
 */
import { decisionsAsked, offersMore, threadWords } from './ask-alike.js';
import { holdsDecisionIdCertainly } from './ask-id-words.js';
import { endedBy, followsAnswer, givenOn, owesHim, takenBackOn, wasAnsweredThere, type AnswerThere, type TakenThere } from './answered-there.js';
import { asideNotByHim } from './card-decision.js';
import { eachMessageRead } from './reads-nothing.js';
import type { AnsweredAsk } from './his-answers.js';
import { threadsOnNow } from './keeps-threads.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { FIRST_ROUND, askStands, decisionSettled, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { fileCarried } from './thread-requests-replies.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { asksDecision } from './undecided.js';
import { endOn } from './undecided-write.js';

/** `t` as it asks him the decision `id`, by the id it holds for certain and never by words; undefined: it asks another, or an agent put it out of his sight. Pure. */
export const askingById = (t: OrgThread, id: string): OrgThread | undefined => (threadsOnNow() && !asideNotByHim(t) ? decisionsAsked(t).find((as) => holdsDecisionIdCertainly(as, id)) : undefined);

/**
 * `t` as it asks what he answered in `said`, asked before he did: the decision whose id both hold for certain, or the one of the
 * card his answer's own session named (`same`, a report's same_as). Equal words are no sign of it: two tasks can
 * ask the same short question of two different things, and an answer to one must not end the other. Null: it asks another. An answer
 * that keeps no word of its choices proves nothing.
 */
export function asksWhatHeSaid(t: OrgThread, said: AnsweredAsk): OrgThread | null {
  const as = said.options && said.certain ? askingById(t, said.decision) : undefined;
  if (as) {
    // One id over other choices: he would never see the new one, nor be offered the one he picked.
    const asked = threadWords(as), his = { options: [...said.options!] };
    return offersMore(asked, his) || offersMore(his, asked) || (as.needsAt ?? as.createdAt) > said.at ? null : as;
  }
  // Said to be one by an agent, by a field, and he saw the other one only: his answer ends it whatever its choices, told there as
  // his own words (answered-there.ts endedBy), and its task judges whether they settle it.
  const named = said.certain && said.same ? askingById(t, said.same) : undefined;
  return named && (named.needsAt ?? named.createdAt) <= said.at ? named : null;
}

/** How each question of `t` that he answered in one of `said` ends; null: he answered none there, or `t` holds words of his that wait first. */
function endedThere(t: OrgThread, said: readonly AnswerThere[]): ((r: ThreadReply) => ThreadReply | undefined) | null {
  const hits = said.flatMap((a) => { const as = a.thread === t.id && !a.task ? null : asksWhatHeSaid(t, a.said); return as ? [{ a, as }] : []; });
  if (!hits.length || owesHim(t)) return null;
  const its = (r: ThreadReply, as: OrgThread): boolean => (as === t ? !r.undecided && (!r.askId || r.askId === t.askId) : !!r.undecided && r.at === as.needsAt && r.askId === as.askId);
  return (r) => {
    const hit = r.kind === 'ask' && !decisionSettled(r) && askStands(r, t) ? hits.find(({ as }) => its(r, as)) : undefined;
    return hit && endedBy(r, hit.a);
  };
}

/** The card `t` as it asks the question of its task's report it holds the place of (OrgThread.reportAsk), for asksWhatHeSaid; null: it holds none, or he wrote there since. */
function placeAsks(t: OrgThread): OrgThread | null {
  const held = t.reportAsk;
  if (!held?.ask || t.closed || t.movedTo || t.state === 'needs' || t.messages.some((m) => m.at > held.at && hisOwnMessage(m)) || wasAnsweredThere(t, held.id, Date.parse(held.at))) return null;
  const { askIdByWords: _mark, ...card } = t;
  return { ...card, state: 'needs', ask: held.ask, options: (held.options ?? []).map((label, i) => ({ id: String(i + 1), label })), askId: held.id, needsAt: held.at };
}

/** Whether `t` shows its task's own question, and he answered that one in one of `said`: which. */
function placeAnswered(t: OrgThread, said: readonly AnswerThere[]): AnswerThere | undefined {
  const as = said.length ? placeAsks(t) : null;
  return as && !owesHim(t) ? said.find((a) => !(a.thread === t.id && !a.task) && !!asksWhatHeSaid(as, a.said)) : undefined;
}

/**
 * The question of its task's report the card of `e` shows, ended as `a` says: kept there as the message it was, with its
 * choices and his. The place itself goes with the report's own ask (sessions/decision-twins.ts), and the card is its task's to go on with.
 */
function endPlace(e: Edit, a: AnswerThere, at: string): void {
  const held = e.t.reportAsk!, its = (r: ThreadReply): boolean => r.askId === held.id;
  const choices = held.options?.length ? { options: [...held.options] } : {};
  if (!e.keys().some((k) => e.head(k)?.replies().some((r) => r.kind === 'ask' && its(r) && !decisionSettled(r)))) {
    const key = e.latestRead() ?? e.latest(), head = key ? e.head(key) : null;
    if (!key || !head) return;
    fileCarried(head, e.round(key, FIRST_ROUND), { at: held.at, filedAt: at, kind: 'ask', text: held.ask!, from: 'ask', ask: held.ask, askId: held.id, ...choices, placed: true });
  }
  endOn(e, its, (r) => endedBy({ ...choices, ...r, ask: r.ask ?? held.ask! }, a));
  if (e.t.state === 'pending') e.setThread({ state: 'working' });
}

/** Each question of `e` that ended by an answer another one of his took the place of says the one that stands now. */
function follow(e: Edit, there: readonly AnswerThere[]): void {
  const of = (r: ThreadReply) => there.find((a) => followsAnswer(r, a));
  for (const key of there.some((a) => a.was) && !e.t.movedTo && !e.t.mergedInto ? e.keys() : []) {
    const head = e.head(key), replies = head?.replies() ?? [];
    if (replies.some(of)) head!.set({ replies: replies.map((r) => { const a = of(r); return a ? endedBy(r, a) : r; }) });
  }
}

/** Whether a question of `t` ended by the answer that `a` took the place of. */
export const holdsOldAnswer = (t: OrgThread, a: AnswerThere): boolean => !!a.was && !t.movedTo && !t.mergedInto && [t.opener, ...t.messages].some((h) => (h as { replies?: ThreadReply[] } | undefined)?.replies?.some((r) => followsAnswer(r, a)));

/**
 * Each question of `live` he answered ends: on another card of these in this very write (`before`: they as they were), or on one of
 * a task above or below (`there`). Another's stand-in answers nothing here.
 */
export function endTwins(live: readonly Edit[], before: ReadonlyMap<string, OrgThread>, at: string, o: { standIn?: boolean; there?: readonly AnswerThere[] } = {}): void {
  const there = [...(o.there ?? []), ...(o.standIn ? [] : live.flatMap((e) => givenOn(before.get(e.t.id), e.t).map((a): AnswerThere => ({ thread: e.t.id, title: e.t.title, ...a }))))];
  for (const e of there.length ? live : []) {
    follow(e, there);
    const over = !e.t.closed && asksDecision(e.t) ? endedThere(e.t, there) : null, place = placeAnswered(e.t, there);
    if (over) endOn(e, (r) => !!over(r), (r) => over(r)!);
    if (place) endPlace(e, place, at);
  }
}

/** `next`, the cards of `was` once he took words of his back (thread-take-back.ts, the last step of that write): where a pick before them stands again, it is his answer in each other place too. Pure. */
export function pickStandsAgain(was: ThreadsFile, next: ThreadsFile, at: string): ThreadsFile {
  if (next === was || !eachMessageRead()) return next;
  const live = next.threads.map((t) => new Edit(t));
  endTwins(live, new Map(was.threads.map((t) => [t.id, t])), at);
  return live.some((e) => e.changed) ? { ...next, threads: live.map((e) => e.t) } : next;
}

/** The question of `t`, in its own words, that waits on him and that his answer `a` ends; undefined: none. */
export function endsBy(t: OrgThread, a: AnswerThere): string | undefined {
  if (endedThere(t, [a])) return threadWords(asksWhatHeSaid(t, a.said)!).ask ?? undefined;
  return placeAnswered(t, [a]) ? t.reportAsk!.ask : undefined;
}

/** What a write changed of his answers on a task's cards: those he gave, another pick of his included, with the tasks each card lists, and those he took back. */
export interface AnswersMoved { given: Array<AnswerThere & { lists?: readonly string[] }>; back: TakenThere[] }

/** AnswersMoved of the write that left `made` of `read`; null: none, as of nearly every write. */
export function answersMoved(read: readonly OrgThread[], made: readonly OrgThread[]): AnswersMoved | null {
  const was = new Map(read.map((t) => [t.id, t]));
  const given = made.flatMap((t) => givenOn(was.get(t.id), t).map((a) => ({ thread: t.id, title: t.title, ...a, ...(t.tasks ? { lists: t.tasks } : {}) })));
  const back = made.flatMap((t) => takenBackOn(was.get(t.id), t).map((a) => ({ thread: t.id, at: a.at })));
  return given.length || back.length ? { given, back } : null;
}
