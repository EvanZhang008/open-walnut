/**
 * What a write does with a decision he has not made (the rule: undecided.ts), asked by the layer every write goes through
 * (thread-requests-write.ts withRequests). Pure but for the switch.
 */
import { eachMessageRead } from './reads-nothing.js';
import { FIRST_ROUND, askStands, decisionSettled, requestKey, standingAsk, validReplies, type ThreadReply } from './thread-requests.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { fileCarried, moveReply, wasAsked } from './thread-requests-replies.js';
import { answerOn, endedBy, owesHim, type TakenThere, type TwinsEnd } from './answered-there.js';
import { certainAskId } from './ask-id-words.js';
import { sameDecisionExactly } from './ask-alike.js';
import { asksBack } from './his-answers.js';
import { decisionKey } from './thread-merge-way.js';
import { decisionNamedIn } from './thread-answer-facts.js';
import { questionsOn, sameReply as same, waitingOnCard } from './asked-answer.js';
import { pickedIn, withReplies } from './thread-picked.js';
import { choicesOf } from './thread-ask-choices.js';
import type { OrgThread } from './threads-model.js';
import { asksDecision, heldOnClose, keptDecisions, leftOpen, ofItem, saysVoid, undecidedOn } from './undecided.js';

/**
 * A decision he has not made stays through a write of the agent that says nothing of it (undecided.ts): the ones that waited
 * before it, and that it neither answered, replaced (askedHere) nor called void, are left open, whatever state it gives the
 * thread; one called void keeps why beside it. His own words on the thread (`answer`: which they are, and what they make of it) end the one left open there; with
 * several, words that name none settle none here: under them on the card they end all that wait in their Request
 * (request-replied.ts), from the chat none. On a card this write opens again, a close had ended them: the agent's
 * write leaves them so (`shut`), and his words answer one as they do on an open card.
 */
export function keepUndecided(e: Edit, before: OrgThread, at: string, his: boolean, answer: { /** His new words since it was asked that name no other question. */ words: (r: ThreadReply) => Msg | undefined; settle: (r: ThreadReply, m: Msg) => ThreadReply }): void {
  if (!eachMessageRead()) return;
  const was = new Edit(before), shut = !!before.closed, kept = shut ? heldOnClose(before) : keptDecisions(before), isVoid = shut ? !his : saysVoid(before, e.t), why = shut ? undefined : e.t.outdated?.why;
  // Words of his filed here by the agent (they came by chat) are his answer as those he typed on the card are.
  const own = before.state !== 'needs' || !kept[0]?.askId || !before.askId || kept[0].askId === before.askId;
  // Of several his words answer the one whose choice they are, whole (a card in the installed app sends no more than that): the newest that offers it, the one his card asks.
  // A pick that names its question (ask_id) is of that one alone.
  const which = kept.length > 1 ? [...kept].sort((a, b) => b.at.localeCompare(a.at)).find((r) => { const m = answer.words(r); const named = m && decisionNamedIn(m); return !!m && (!named || named.toLowerCase() === r.askId?.toLowerCase()) && !!pickedIn(r, m); }) : kept[0];
  const said = own && which ? answer.words(which) : undefined;
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const stood = undecidedOn(before, was.head(key)?.replies() ?? [], e.t);
    const next = replies.map((r) => {
      if (r.kind !== 'ask' || decisionSettled(r)) return r;
      if (said && same(r, which!)) return answer.settle(r, said);
      // Asked again by this very write, it has lost its mark (askedHere): the question of the card once more.
      if (isVoid && ((stood && same(r, stood)) || (kept.some((k) => same(r, k)) && (!shut || r.undecided)))) return { ...wasAsked(r, at), ...(why ? { voidWhy: why } : {}) };
      return !his && stood && same(r, stood) && standingAsk(replies, e.t) !== r ? leftOpen(r, at, alike(r, before)) : r;
    });
    if (next.some((r, i) => r !== replies[i])) head!.set({ replies: next });
  }
}

/**
 * The last look of every write at the questions that waited on `before`: one that nothing ended (no act on it, not replaced, not called void)
 * waits on by its own mark, whoever wrote and through whichever door. A message that only comes after it ends nothing: an answer filed under
 * another question of the same Request would else hide it (thread-requests.ts standingAsk goes by the newest). One that waits under its own
 * id already is not asked twice, nor is one a merge of this write called one with the question the card asks (`asOne`: askSameOnce).
 */
export function leaveWaiting(e: Edit, before: OrgThread | undefined, at: string, asOne?: ReadonlySet<string>): void {
  if (!eachMessageRead() || !before || before.closed || e.t.closed || e.t === before) return;
  const was = questionsOn(before, e.t);
  if (!was.length) return;
  const stand = questionsOn(e.t), waits = (r: ThreadReply) => stand.some((s) => same(s, r) || (!!r.askId && s.askId === r.askId));
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const quiet = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && !(r.askId && asOne?.has(r.askId.toLowerCase())) && was.some((w) => same(w, r) && !ofItem(w, before, e.t)) && !waits(r);
    if (replies.some(quiet)) head!.set({ replies: replies.map((r) => (quiet(r) ? leftOpen(r, at, alike(r, before)) : r)) });
  }
}

/** `t`, closed, opened again for a message alone (news-opens-card.ts): what its close had ended stays over. Pure. */
export function withoutHeld(t: OrgThread, at: string): OrgThread {
  const held = heldOnClose(t);
  if (!held.length) return t;
  const e = new Edit(t);
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    if (replies.some((r) => held.some((k) => same(r, k)))) head!.set({ replies: replies.map((r) => (held.some((k) => same(r, k)) ? wasAsked(r, at) : r)) });
  }
  return e.t;
}

/** What his card says under a question that the agent's `supersedes` ended by its id. */
export const REPLACED_WHY = 'A newer question on this card replaces it.';
/**
 * The questions of the card that the agent's `supersedes` names by id are over, all but the one it asks after this write, which replaces them.
 * Their words stay where they were said, with why they are over and the id of that one: history, no act of his.
 */
export function endReplaced(e: Edit, ids: readonly string[], at: string): void {
  const now = e.t.askId, named = new Set(ids);
  if (!eachMessageRead() || e.t.closed || e.t.state !== 'needs' || !now) return;
  const its = (r: ThreadReply) => !!r.askId && r.askId !== now && named.has(r.askId), over = (r: ThreadReply): ThreadReply => ({ ...wasAsked(r, at), voidWhy: REPLACED_WHY, replacedBy: now });
  endOn(e, its, over);
  // The question of its task's report ended as this write put the card's own in its place: it says which one that is too, so the report lets it go (thread-report-ask.ts overThere).
  const byThis = (r: ThreadReply) => r.kind === 'ask' && its(r) && r.acted?.how === 'legacy' && r.acted.at === at && !r.replacedBy;
  for (const key of e.keys()) { const head = e.head(key), replies = head?.replies() ?? []; if (replies.some(byThis)) head!.set({ replies: replies.map((r) => (byThis(r) ? over(r) : r)) }); }
}

/**
 * A merge or a split takes no decision from him (undecided.ts): one that waited on the thread its message was on is left open
 * where it stands now, beside the one that thread asks. A thread still in needs with that very question keeps it, as a message
 * of its own, for one decision waits on one card. Words of his that it brings end no question there: they are
 * his message beside it (asked-answer.ts `judged`).
 */
export function keepMoved(e: Edit, before: ReadonlyMap<string, OrgThread>, threadOf: ReadonlyMap<string, string>, at: string, live: readonly Edit[]): void {
  if (!eachMessageRead() || e.t.closed) return;
  const from = [...new Set(e.msgs.map((m) => threadOf.get(m.id)))].map((id) => (id === undefined ? undefined : before.get(id))).filter((t): t is OrgThread => !!t && t.id !== e.t.id && !t.closed);
  for (const t of from) for (const s of questionsOn(t)) {
    const its = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && same(s, r);
    const there = live.find((x) => x.t.id === t.id), stays = !!there && there.t.state === 'needs' && !there.t.closed && there.t.askId === s.askId;
    for (const key of e.keys()) {
      const head = e.head(key), replies = head?.replies() ?? [], r = replies.find(its);
      if (!r) continue;
      const home = stays ? there.latestRead() ?? there.latest() : null, under = e.msgs[head!.home(r)]?.id;
      if (!home) { head!.set({ replies: replies.map((x) => (x === r ? leftOpen(r, at, alike(r, t)) : x)) }); continue; }
      head!.set({ replies: replies.filter((x) => x !== r) });
      const { name: _name, ...asks } = r;
      fileCarried(there!.head(home)!, there!.round(home, FIRST_ROUND), { ...asks, ...(under ? { askedUnder: [...(r.askedUnder ?? []), under] } : {}) });
    }
  }
}

/** An Undo of such a move brings the message back (`e`): the question its thread kept stands under it again. */
export function askedUnderAgain(e: Edit): void {
  for (const key of e.keys()) for (const r of e.head(key)?.replies() ?? []) {
    const back = r.askedUnder?.findIndex((id) => e.msgs.some((m) => m.id === id)) ?? -1, i = e.msgs.findIndex((m) => m.id === r.askedUnder?.[back]), m = e.msgs[i];
    if (m?.req === undefined) continue;
    const { askedUnder, ...asks } = r, away = askedUnder!.slice(0, back);
    // It never left this thread, though its message did: its number here stays its own (thread-message-numbers.ts numberThread).
    const was = r.n === undefined ? {} : { was: { thread: e.t.id, n: r.n, ...(r.was ? { was: r.was } : {}) } };
    moveReply(e, { key, r }, requestKey(m.req, m.reqNode), { ...asks, ...was, ...(away.length ? { askedUnder: away } : {}), placed: true }, i);
  }
}

/**
 * The questions of the first post of `was` (`under`: its replies) that wait on him, as they go with that post onto `kept` (thread-message-numbers.ts
 * carryFirstPosts): each left open there, the newest and every one asked before it, for a merge ends none he has not answered. Not one
 * whose very decision the kept card asks, or asked: one decision waits on one card. `said`: the merge says the two cards ask one
 * decision, so the same question in its own words is that one too (askSameOnce).
 */
export function postQuestions(was: OrgThread, under: readonly ThreadReply[], kept: OrgThread, at: string, said?: boolean): ThreadReply[] {
  if (was.closed) return [];
  const own = undecidedOn(was, under), waits = questionsOn(was), there = repliesOn(kept).filter((x) => x.kind === 'ask');
  const askedThere = (r: ThreadReply): boolean => {
    const key = decisionOf(r, was);
    return there.some((x) => (!!key && decisionOf(x, kept) === key) || (!!said && askStands(x, kept) && oneQuestion(x, r)));
  };
  return under.filter((r) => (r === own || waits.some((w) => same(w, r))) && !askedThere(r)).map((r) => leftOpen(r, at, alike(r, was)));
}

/** The id of `r` on `t` was given by likeness of words (ask-id-words.ts), so no other card asks the same for certain. */
const alike = (r: ThreadReply, t: OrgThread): boolean => !!r.askIdAlike || (r.askId === t.askId && !!t.askId && !certainAskId(t));
/** What decision `r` of `t` asks, for certain (thread-merge-way.ts sameKey), as one text. */
function decisionOf(r: ThreadReply, t: OrgThread): string | undefined {
  const key = alike(r, t) ? undefined : decisionKey('askId', r.askId);
  return key && `${key.kind} ${key.value}`;
}
/** The replies on `t`; with `asks`, only the questions of those decision ids. */
const repliesOn = (t: OrgThread, asks?: ReadonlySet<string>): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => {
  const raw = (h as { replies?: ThreadReply[] } | undefined)?.replies;
  return Array.isArray(raw) && (!asks || raw.some((r) => !!r?.acted && typeof r.askId === 'string' && asks.has(r.askId.toLowerCase()))) ? validReplies(raw) : [];
});
/** He answered it himself: a choice of his, or words of his own (thread-picked.ts choseOn; another task's answer has neither). */
export const hisAnswer = (r: ThreadReply): ThreadReply['acted'] => (r.kind === 'ask' && (r.acted?.pick || r.acted?.ended) ? r.acted : undefined);

/** What he wrote as that answer ends as a question: he asked back, which answers no other card. */
const askedBack = (t: OrgThread, act: NonNullable<ThreadReply['acted']>): boolean => { const m = t.messages.find((x) => x.at === act.at); return !!m && asksBack(m.text, act.pick?.label); };

/** The questions of `e` that `its` names end as `end` gives them; a thread in needs with one of them is the agent's turn, its choices gone (as fileMessage leaves it). */
export function endOn(e: Edit, its: (r: ThreadReply) => boolean, end: (r: ThreadReply) => ThreadReply): void {
  let own = false;
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [], over = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && its(r);
    if (!replies.some(over)) continue;
    own ||= replies.some((r) => over(r) && !r.undecided && (!r.askId || r.askId === e.t.askId));
    head!.set({ replies: replies.map((r) => (over(r) ? end(r) : r)) });
  }
  if (own && e.t.state === 'needs') e.setThread({ state: 'working', options: undefined });
}

/** The questions left open on `t` that it asks a second time (`over`), each with the asking that stands (`by`): of each decision, the card's own, else its newest. */
function askedTwice(t: OrgThread): Array<{ over: ThreadReply; by: ThreadReply }> {
  const by = new Map<string, ThreadReply[]>();
  for (const r of repliesOn(t)) { const key = askStands(r, t) ? decisionOf(r, t) : undefined; if (key) by.set(key, [...(by.get(key) ?? []), r]); }
  return [...by.values()].flatMap((rs) => { const kept = rs.find((r) => !r.undecided) ?? rs.reduce((a, r) => (r.filedAt >= a.filedAt ? r : a)); return rs.filter((r) => r !== kept && r.undecided).map((over) => ({ over, by: kept })); });
}

/** Two askings of one question word for word, with the same choices (ask-alike.ts). */
const oneQuestion = (a: ThreadReply, b: ThreadReply): boolean => { const words = (r: ThreadReply) => ({ ask: r.ask, options: choicesOf(r).map((c) => c.label) }); return sameDecisionExactly(words(a), words(b)); };
/**
 * A merge that says the two ask one decision (MergeOptions.sameDecision): a question it brought that is the card's own word for word,
 * with the same choices, is asked there once; the card's own, else the newest, stands. Never by the words alone: "Shall I go on?"
 * on two cards is two decisions until someone says it is one, and the merge says it of what it brought alone: two the card
 * (`before`, as it stood) kept already stay two. And by ids alone: the question a card it took (`took`, as each stood) waited on
 * under its own id, where this card holds the task's own question in its place for it (thread-merge-way.ts carriedDecision), is
 * asked once, as the task's question; its words stay as asked before (kept open beside the task's question, what the
 * merge called one would be asked twice). Answers the ids that are that question now, the kept card's own among them, for the last look
 * of the write (leaveWaiting): none while the card asks it no other way. Pure.
 */
export function askSameOnce(e: Edit, at: string, before: OrgThread | undefined, took: readonly OrgThread[] = []): ReadonlySet<string> {
  const by = (r: ThreadReply): string => r.askId ?? r.at, stood = new Set(before ? repliesOn(before).filter((r) => r.kind === 'ask').map(by) : []);
  const open = repliesOn(e.t).filter((r) => r.kind === 'ask' && askStands(r, e.t));
  const twice = open.filter((r) => r.undecided && open.some((x) => x !== r && stood.has(by(x)) !== stood.has(by(r)) && (!x.undecided || x.at > r.at) && oneQuestion(x, r)));
  // The card holds the task's own question in its place and no needs of its own (thread-merge-way.ts heldAsTaskAsk): the needs ids of
  // the cards it took are that question. Two needs of their own stay two, each told to who waits on it (two-decisions-one-card.test.ts).
  const needsOf = (cards: readonly OrgThread[]): Set<string> => new Set(!e.t.askId && e.t.reportAsk ? cards.flatMap((t) => (asksDecision(t) && t.askId ? [t.askId.toLowerCase()] : [])) : []);
  const held = needsOf(took), asOne = needsOf([...took, ...(before ? [before] : [])]), asksBeside = (ids: ReadonlySet<string>): boolean => ids.size > 0 && waitingOnCard(e.t).some((w) => w.kind === 'report');
  const heldHere = (r: ThreadReply): boolean => !!r.undecided && !!r.askId && held.has(r.askId.toLowerCase()) && !stood.has(by(r));
  // Only while the card still asks him that decision another way, which is the task's own question and no other that waits there: one
  // he answered already ends no question asked since (a wrong "waits" is seen, a wrong "ended" is not).
  const asksElse = asksBeside(held);
  if (twice.length) endOn(e, (r) => twice.some((x) => same(x, r)), (r) => wasAsked(r, at));
  // Only the mark the merge gave it as it came (keepMoved, leftOpen) comes off: it is the taken card's own question again, which
  // asks by that card's needs alone (askStands). No act is written, so an Undo, which gives that card its needs back, asks it again.
  if (asksElse && open.some(heldHere)) endOn(e, heldHere, ({ undecided: _u, keptOpen: _k, askIdAlike: _a, ...own }) => own);
  return asksBeside(asOne) ? asOne : new Set();
}

/** Whether the question `r` of `t` (as it was, or as the write leaves it) is only a pointer to one a task asks him, or asked and he answered there. */
export type PointsThere = (t: OrgThread, r: ThreadReply) => boolean;

/**
 * THE one place that asks whether a question that waits on him is decided already, anywhere it is asked (2026-12-26: he
 * answered one of two cards that asked him one decision and the other asked it for ever; and a lead's card that only pointed
 * at a task's question asked him that question again, after he had answered it in the task). The last look of every write:
 *  - another card holds his answer to the same decision (its id, for certain), given since this one was asked: it is his
 *    answer here too. A card in needs ends only by an answer of this very write, for cards of before are not changed;
 *  - left open on a card that only points at a task's question, it is no question of its own: it ends with that task's;
 *  - one card asks one decision once, whatever a merge brought together;
 *  - he answered the same for certain in this very write on another card here, or on one of a task above or below (`twins`:
 *    answered-twins.ts endTwins): it ends as answered there and says so (answered-there.ts, 2026-12-27).
 * What an agent calls void on one card, and a card he closes, say nothing of another. Pure but for the switch.
 */
export function endDecided(live: readonly Edit[], before: ReadonlyMap<string, OrgThread>, at: string, o: { points?: PointsThere; standIn?: boolean; twins?: TwinsEnd } = {}): void {
  if (!eachMessageRead()) return;
  o.twins?.(live, before);
  const waits = live.filter((e) => !e.t.closed && asksDecision(e.t));
  if (!waits.length) return;
  // Only the answers to a decision that waits are looked at: every write of the node comes by here.
  const wanted = new Set(waits.flatMap((e) => repliesOn(e.t).flatMap((r) => (r.askId && askStands(r, e.t) ? [r.askId.toLowerCase()] : []))));
  const answered = (t: OrgThread) => (wanted.size ? repliesOn(t, wanted) : []).flatMap((r) => { const act = hisAnswer(r), key = act && !act.there && !askedBack(t, act) && decisionOf(r, t); return key ? [{ key, made: act!, on: t }] : []; });
  const answers = new Map<string, { made: NonNullable<ThreadReply['acted']>; on: OrgThread }>(), old = new Set<string>();
  for (const e of live) for (const { key, ...a } of answered(e.t)) if (a.made.at > (answers.get(key)?.made.at ?? '')) answers.set(key, a);
  for (const t of answers.size ? before.values() : []) for (const { key, made } of answered(t)) old.add(`${key} ${made.at}`);
  for (const e of waits) {
    const answer = (r: ThreadReply) => {
      const key = askStands(r, e.t) ? decisionOf(r, e.t) : undefined, a = key ? answers.get(key) : undefined, now = !!a && !old.has(`${key} ${a.made.at}`);
      return a && a.made.at >= r.at && (now ? !o.standIn : !!r.undecided) && (a.on.id === e.t.id || !owesHim(e.t)) ? a : undefined;
    };
    endOn(e, (r) => !!answer(r), (r) => {
      const { made, on } = answer(r)!, chose = on.messages.find((m) => m.at === made.at)?.text ?? '';
      return on.id === e.t.id ? { ...r, acted: made } : endedBy(r, answerOn(on, r.ask, { pick: made.pick?.label, chose, at: made.at }));
    });
    const was = before.get(e.t.id);
    if (o.points) endOn(e, (r) => !!r.undecided && ((!!was && o.points!(was, r)) || o.points!(e.t, r)), (r) => wasAsked(r, at));
    const twice = askedTwice(e.t);
    if (!twice.length) continue;
    endOn(e, (r) => twice.some((x) => same(x.over, r)), (r) => wasAsked(r, at));
    tookPlace(e, twice);
  }
}

/** Each asking that stands says which one under the same message of the user it took the place of, as a question put otherwise does (ThreadReply.replaces): without it the page draws the two as two decisions, each with the one answer. */
function tookPlace(e: Edit, twice: ReturnType<typeof askedTwice>): void {
  for (const key of e.keys()) {
    const head = e.head(key)!, replies = head.replies(), over = (r: ThreadReply) => twice.find((x) => same(x.by, r) && x.over.at < r.at && replies.some((y) => same(x.over, y)))?.over;
    if (replies.some((r) => !r.replaces && over(r))) head.set({ replies: replies.map((r) => { const was = r.replaces ? undefined : over(r); return was ? { ...r, replaces: was.name } : r; }) });
  }
}

/**
 * He took his answer `m` on `t` back before the agent had it: it is an answer nowhere (2026-12-26: a question left open by a
 * plain reply stayed over, and one card went on ending the same decision on the other by a pick he had taken back). Every
 * question it ended waits on him again, on `t` and on each card of `threads` that took it from there (endDecided,
 * one-decision-answered.ts): left open, so nothing the agent wrote since takes it. `back`: `t` as the rest of the taking back
 * left it (thread-take-back.ts), whose own question may wait already, or hold the pick before that one. Pure but for the switch.
 */
export function answerTakenBack(threads: readonly OrgThread[], t: OrgThread, back: OrgThread, m: Pick<Msg, 'at'>, at: string): OrgThread[] {
  if (!eachMessageRead()) return threads.map((x) => (x.id === t.id ? back : x));
  const its = (r: ThreadReply) => hisAnswer(r)?.at === m.at, keys = new Set(repliesOn(t).flatMap((r) => (its(r) ? [decisionOf(r, t)] : [])));
  return threads.map((x) => waitsAgain(x.id === t.id ? back : x, at, (r) => its(r) && (x.id === t.id || r.acted!.there?.thread === t.id || keys.has(decisionOf(r, x) ?? ''))));
}

/** The cards of a task above or below the one he took his answer `gone` back on: what that answer ended here waits on him again. */
export const takenBackThere = (threads: readonly OrgThread[], gone: readonly TakenThere[], at: string): OrgThread[] =>
  threads.map((x) => waitsAgain(x, at, (r) => gone.some((g) => r.acted?.at === g.at && r.acted.there?.thread === g.thread && r.acted.there.task === g.task)));

/** `x` with each question of `its` left open, as it was asked: no answer on it, nor why it was over. */
const waitsAgain = (x: OrgThread, at: string, its: (r: ThreadReply) => boolean): OrgThread => (x.closed || x.movedTo || x.mergedInto ? x : withReplies(x, (r) => {
  if (!its(r)) return r;
  const { acted, voidWhy, ...asks } = r;
  return leftOpen({ ...asks, ...(voidWhy && !acted?.there ? { voidWhy } : {}) }, at, alike(r, x));
}));
