/**
 * What a write does with a decision he has not made (the rule: undecided.ts), asked by the layer every write goes through
 * (thread-requests-write.ts withRequests). Pure but for the switch.
 */
import { eachMessageRead } from './reads-nothing.js';
import { FIRST_ROUND, askStands, decisionSettled, isTold, requestsOf, standingAsk, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { fileCarried, wasAsked } from './thread-requests-replies.js';
import { endedBy, owesHim, type TakenThere, type TwinsEnd } from './answered-there.js';
import { certainAskId } from './ask-id-words.js';
import { asksBack } from './his-answers.js';
import { decisionKey } from './thread-merge-way.js';
import { decisionNamedIn, personsReply } from './thread-answer-facts.js';
import { pickedIn, settledBy, withReplies } from './thread-picked.js';
import type { OrgThread } from './threads-model.js';
import { asksDecision, heldOnClose, keptDecisions, leftOpen, saysVoid, undecidedOn } from './undecided.js';

/** The same message of the agent, before a write and after it. */
const same = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);

/**
 * A decision he has not made stays through a write of the agent that says nothing of it (undecided.ts): the ones that waited
 * before it, and that it neither answered, replaced (askedHere) nor called void, are left open, whatever state it gives the
 * thread; one called void keeps why beside it. His own words on the thread (`answer`: which they are, and what they make of it) end the one left open there; with
 * several they say not which, so each waits for its own. On a card this write opens again, a close had ended them: the agent's
 * write leaves them so (`shut`), and his words answer one as they do on an open card.
 */
export function keepUndecided(e: Edit, before: OrgThread, at: string, his: boolean, answer: { words: (since: string) => Msg | undefined; settle: (r: ThreadReply, m: Msg) => ThreadReply }): void {
  if (!eachMessageRead()) return;
  const was = new Edit(before), shut = !!before.closed, kept = shut ? heldOnClose(before) : keptDecisions(before), isVoid = shut ? !his : saysVoid(before, e.t), why = shut ? undefined : e.t.outdated?.why;
  // Words of his filed here by the agent (they came by chat) are his answer as those he typed on the card are.
  const own = before.state !== 'needs' || !kept[0]?.askId || !before.askId || kept[0].askId === before.askId;
  // Of several his words answer the one whose choice they are, whole (a card in the installed app sends no more than that): the newest that offers it, the one his card asks.
  // A pick that names its question (ask_id) is of that one alone.
  const which = kept.length > 1 ? [...kept].sort((a, b) => b.at.localeCompare(a.at)).find((r) => { const m = answer.words(r.at); const named = m && decisionNamedIn(m); return !!m && (!named || named.toLowerCase() === r.askId?.toLowerCase()) && !!pickedIn(r, m); }) : kept[0];
  const said = own && which ? answer.words(which.at) : undefined;
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const stood = undecidedOn(before, was.head(key)?.replies() ?? []);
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

/** His own words that a write of the agent brought to `e` from another card, new to the agent (nothing of its answers them) and said since `since`. */
const wordsBrought = (e: Edit, threadOf: ReadonlyMap<string, string>, since: string): Msg | undefined =>
  (e.t.by === 'human' ? undefined : e.msgs.find((m) => { const from = threadOf.get(m.id); return from !== undefined && from !== e.t.id && m.at > since && personsReply(m) && !m.inBox && !m.re && !m.answer && validReplies(m.replies).every(isTold); }));

/**
 * A merge or a split takes no decision from him (undecided.ts): one that waited on the thread its message was on is left open
 * where it stands now, beside the one that thread asks. A thread still in needs with that very question keeps it, as a message
 * of its own, for one decision waits on one card. Chat words of his that opened a card, put by the agent on the card that asks,
 * answer its one question as words filed there do, where the merge says they are about it (`sameDecision`): words about
 * something else, on a card he only asked to put away with this one, answer nothing.
 */
export function keepMoved(e: Edit, before: ReadonlyMap<string, OrgThread>, threadOf: ReadonlyMap<string, string>, at: string, live: readonly Edit[], sameDecision = false): void {
  if (!eachMessageRead() || e.t.closed) return;
  const own = before.get(e.t.id), asked = sameDecision && own ? questionsOn(own) : [], said = asked.length === 1 ? wordsBrought(e, threadOf, asked[0]!.at) : undefined;
  if (said) endOn(e, (r) => same(r, asked[0]!), (r) => settledBy(r, said));
  const from = [...new Set(e.msgs.map((m) => threadOf.get(m.id)))].map((id) => (id === undefined ? undefined : before.get(id))).filter((t): t is OrgThread => !!t && t.id !== e.t.id && !t.closed);
  for (const t of from) for (const s of questionsOn(t)) {
    const its = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && same(s, r);
    const there = live.find((x) => x.t.id === t.id), stays = !!there && there.t.state === 'needs' && !there.t.closed && there.t.askId === s.askId;
    for (const key of e.keys()) {
      const head = e.head(key), replies = head?.replies() ?? [], r = replies.find(its);
      if (!r) continue;
      const home = stays ? there.latestRead() ?? there.latest() : null;
      if (!home) { head!.set({ replies: replies.map((x) => (x === r ? leftOpen(r, at, alike(r, t)) : x)) }); continue; }
      head!.set({ replies: replies.filter((x) => x !== r) });
      const { name: _name, ...asks } = r;
      fileCarried(there!.head(home)!, there!.round(home, FIRST_ROUND), asks);
    }
  }
}

/** The questions that wait on `t`, that no item ends. */
const questionsOn = (t: OrgThread): ThreadReply[] => (t.closed ? [] : requestsOf(t as unknown as RequestThread).flatMap((v) => undecidedOn(t, v.replies) ?? []));

/**
 * The question of the first post of `was` (`under`: its replies) that waits on him, as it goes with that post onto `kept` (thread-message-numbers.ts
 * carryFirstPosts): left open there. None where the kept card asks that very decision, or asked it: one decision waits on one card.
 */
export function postQuestion(was: OrgThread, under: readonly ThreadReply[], kept: OrgThread, at: string): ThreadReply | undefined {
  const r = was.closed ? null : undecidedOn(was, under), key = r ? decisionOf(r, was) : undefined;
  return r && !(key && repliesOn(kept).some((x) => x.kind === 'ask' && decisionOf(x, kept) === key)) ? leftOpen(r, at, alike(r, was)) : undefined;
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
const hisAnswer = (r: ThreadReply): ThreadReply['acted'] => (r.kind === 'ask' && (r.acted?.pick || r.acted?.ended) ? r.acted : undefined);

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

/** The questions left open on `t` that it asks a second time: of each decision, all but the card's own, else its newest asking. */
function askedTwice(t: OrgThread): ThreadReply[] {
  const by = new Map<string, ThreadReply[]>();
  for (const r of repliesOn(t)) { const key = askStands(r, t) ? decisionOf(r, t) : undefined; if (key) by.set(key, [...(by.get(key) ?? []), r]); }
  return [...by.values()].flatMap((rs) => { const kept = rs.find((r) => !r.undecided) ?? rs.reduce((a, r) => (r.filedAt >= a.filedAt ? r : a)); return rs.filter((r) => r !== kept && r.undecided); });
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
  const answered = (t: OrgThread) => (wanted.size ? repliesOn(t, wanted) : []).flatMap((r) => { const act = hisAnswer(r), key = act && !act.there && !askedBack(t, act) && decisionOf(r, t); return key ? [{ key, act, on: t }] : []; });
  const answers = new Map<string, { act: NonNullable<ThreadReply['acted']>; on: OrgThread }>(), old = new Set<string>();
  for (const e of live) for (const { key, ...a } of answered(e.t)) if (a.act.at > (answers.get(key)?.act.at ?? '')) answers.set(key, a);
  for (const t of answers.size ? before.values() : []) for (const { key, act } of answered(t)) old.add(`${key} ${act.at}`);
  for (const e of waits) {
    const answer = (r: ThreadReply) => {
      const key = askStands(r, e.t) ? decisionOf(r, e.t) : undefined, a = key ? answers.get(key) : undefined, now = !!a && !old.has(`${key} ${a.act.at}`);
      return a && a.act.at >= r.at && (now ? !o.standIn : !!r.undecided) && (a.on.id === e.t.id || !owesHim(e.t)) ? a : undefined;
    };
    endOn(e, (r) => !!answer(r), (r) => {
      const { act, on } = answer(r)!, chose = on.messages.find((m) => m.at === act.at)?.text ?? '';
      return on.id === e.t.id ? { ...r, acted: act } : endedBy(r, { thread: on.id, title: on.title, said: { ask: r.ask ?? '', decision: '', certain: false, ...(act.pick ? { pick: act.pick.label } : {}), chose, at: act.at } });
    });
    const was = before.get(e.t.id);
    if (o.points) endOn(e, (r) => !!r.undecided && ((!!was && o.points!(was, r)) || o.points!(e.t, r)), (r) => wasAsked(r, at));
    const twice = askedTwice(e.t);
    if (twice.length) endOn(e, (r) => twice.some((x) => same(x, r)), (r) => wasAsked(r, at));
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
