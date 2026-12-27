/**
 * Which questions that wait on him ask what he answered at another place, and their end (answered-there.ts). The store hands
 * this to its write (thread-requests-write.ts `twins`; undecided-write.ts endDecided runs it): the threads' model reads no judge
 * of a decision itself. Pure.
 */
import { offersMore, threadWords } from './ask-alike.js';
import { endedBy, givenOn, owesHim, takenBackOn, wasAnsweredThere, type AnswerThere, type TakenThere } from './answered-there.js';
import { decisionOn } from './card-decision.js';
import type { AnsweredAsk } from './his-answers.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { FIRST_ROUND, askStands, decisionSettled, type ThreadReply } from './thread-requests.js';
import type { Edit } from './thread-requests-edit.js';
import { fileCarried } from './thread-requests-replies.js';
import type { OrgThread } from './threads-model.js';
import { asksDecision } from './undecided.js';
import { endOn } from './undecided-write.js';

/** `t` as it asks what he answered in `said`, asked before he did; null: it asks something else, or not for certain. An answer that keeps no word of its choices proves nothing. */
export function asksWhatHeSaid(t: OrgThread, said: AnsweredAsk): OrgThread | null {
  if (!said.options) return null;
  const on = decisionOn([t], { ...(said.certain && said.decision ? { id: said.decision } : {}), ask: said.ask, options: [...said.options] });
  // decisionOn answers a card his words ended too, by likeness: that one asks him nothing.
  if (!on || (on.as === t && t.state !== 'needs')) return null;
  // One id over other choices: he would never see the new one, nor be offered the one he picked.
  const asked = threadWords(on.as), his = { options: [...said.options] };
  return offersMore(asked, his) || offersMore(his, asked) || (on.as.needsAt ?? on.as.createdAt) > said.at ? null : on.as;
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

/** The card `t` as it asks the question of its task's report it holds the place of (OrgThread.reportAsk), for the one judge of a decision; null: it holds none, or he wrote there since. */
function placeAsks(t: OrgThread): OrgThread | null {
  const held = t.reportAsk;
  if (!held?.ask || t.closed || t.movedTo || t.state === 'needs' || t.messages.some((m) => m.at > held.at && hisOwnMessage(m)) || wasAnsweredThere(t, { id: held.id }, Date.parse(held.at))) return null;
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
  const held = e.t.reportAsk!, its = (r: ThreadReply): boolean => r.kind === 'ask' && r.askId === held.id && !decisionSettled(r);
  const home = e.keys().find((k) => e.head(k)?.replies().some(its)), choices = held.options?.length ? { options: [...held.options] } : {};
  if (home) { const head = e.head(home)!; head.set({ replies: head.replies().map((r) => (its(r) ? endedBy({ ...choices, ...r, ask: r.ask ?? held.ask! }, a) : r)) }); }
  else {
    const key = e.latestRead() ?? e.latest(), head = key ? e.head(key) : null;
    if (!key || !head) return;
    const { name: _name, ...asked } = endedBy({ name: '', at: held.at, filedAt: at, kind: 'ask', text: held.ask!, from: 'ask', ask: held.ask, askId: held.id, ...choices, placed: true }, a);
    fileCarried(head, e.round(key, FIRST_ROUND), asked);
  }
  if (e.t.state === 'pending') e.setThread({ state: 'working' });
}

/**
 * Each question of `live` he answered ends: on another card of these in this very write (`before`: they as they were), or on one of
 * a task above or below (`there`). Another's stand-in answers nothing here.
 */
export function endTwins(live: readonly Edit[], before: ReadonlyMap<string, OrgThread>, at: string, o: { standIn?: boolean; there?: readonly AnswerThere[] } = {}): void {
  const there = [...(o.there ?? []), ...(o.standIn ? [] : live.flatMap((e) => givenOn(before.get(e.t.id), e.t).map((said): AnswerThere => ({ thread: e.t.id, title: e.t.title, said }))))];
  for (const e of there.length ? live : []) {
    const over = !e.t.closed && asksDecision(e.t) ? endedThere(e.t, there) : null, place = placeAnswered(e.t, there);
    if (over) endOn(e, (r) => !!over(r), (r) => over(r)!);
    if (place) endPlace(e, place, at);
  }
}

/** The question of `t`, in its own words, that waits on him and that his answer `a` ends; undefined: none. */
export function endsBy(t: OrgThread, a: AnswerThere): string | undefined {
  if (endedThere(t, [a])) return threadWords(asksWhatHeSaid(t, a.said)!).ask ?? undefined;
  return placeAnswered(t, [a]) ? t.reportAsk!.ask : undefined;
}

/** What a write changed of his answers on a task's cards: those he gave, with the tasks each card lists, and those he took back. */
export interface AnswersMoved { given: Array<AnswerThere & { lists?: readonly string[] }>; back: TakenThere[] }

/** AnswersMoved of the write that left `made` of `read`; null: none, as of nearly every write. */
export function answersMoved(read: readonly OrgThread[], made: readonly OrgThread[]): AnswersMoved | null {
  const was = new Map(read.map((t) => [t.id, t]));
  const given = made.flatMap((t) => givenOn(was.get(t.id), t).map((said) => ({ thread: t.id, title: t.title, said, ...(t.tasks ? { lists: t.tasks } : {}) })));
  const back = made.flatMap((t) => takenBackOn(was.get(t.id), t).map((a) => ({ thread: t.id, at: a.at })));
  return given.length || back.length ? { given, back } : null;
}
