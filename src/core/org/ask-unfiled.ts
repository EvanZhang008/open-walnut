/**
 * A decision that stands only on the card: its question and choices, and no message that asks them (a card written before
 * the requests kept every reply, or while the switch was off). What keeps a decision he has not made (undecided-write.ts)
 * looks for its message, so a write that moved such a card out of needs took the question from him with no trace
 * (2026-12-28, a trial on a copy of real cards). It is filed as the message it is before the write is read, on the card as
 * it was and as it is now, and from there it is a decision like any other: his act ends it, the agent's void ends it, a
 * plain write leaves it open. So is one whose message a later result stands over, on a card from before such a one was marked.
 *
 * `withAskFiled` alone is the whole conversion of one card, for a step that runs over the stored ones: once none is left,
 * `fileAsks` and this header's story can go. Pure but for the switch.
 */
import { eachMessageRead } from './reads-nothing.js';
import { waitingOnCard } from './asked-answer.js';
import { asideNow } from './thread-message-fields.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
import { sameQuestionText, standsIn } from './thread-text-stands.js';
import { asNamed, oneStoredSaysSummary } from './which-message-name.js';
import { SUMMARY_PLACE } from './which-message.js';
import { decisionSettled, FIRST_ROUND, hisOwnAct, isPointerThread, isTold, validReplies, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { askOf, fileCarried, holdsAsk, wordsThenAsk } from './thread-requests-replies.js';
import { asksAnother, leftOpen } from './undecided.js';
import { taskAskWaits } from './thread-decision-waits.js';
import { placeWords } from './report-said.js';
import type { OrgThread } from './threads-model.js';

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** `r` asks the decision the card shows now (`ask`, its words): by its id, or, with none, by those words or its time. An older question there is another one. */
const asksIt = (r: ThreadReply, t: OrgThread, ask: string): boolean => r.kind === 'ask' && (t.askId ? r.askId === t.askId : !r.askId && (flat(r.ask ?? r.text) === flat(ask) || r.at === t.needsAt));

/** The words that stand over the decision on the card. */
const over = (t: OrgThread): string => descriptionOf(t)?.trim() ?? '';
/** The agent's write took the card out of needs, still open: from here only its message asks the decision. */
const leftNeeds = (t: OrgThread): boolean => t.state !== 'needs' && !t.closed && t.by !== 'human';

/** The decision's message, on the request it goes under: a new one, or (`name`) the one there that a later result stands over. */
type Unfiled = { key: string; reply: Omit<ThreadReply, 'name'> & { name?: string }; /** Its words are the card's summary. */ sums?: true };

/** Why such a decision gets no message: nothing on the card has a number to put it under yet, its own id was asked and settled there before, or Requests are off here. */
export type AskUnplaced = 'no_number' | 'asked_before' | 'requests_off';
/** The decision of `t` that waits on him by its card alone, as its message, or why it can have none; null where there is none. */
function lookUnfiled(t: OrgThread): Unfiled | AskUnplaced | null {
  if (isPointerThread(t) || (!t.ask && !t.options?.length)) return null;
  const waits = waitingOnCard(t), bare = waits.find((w) => w.kind === 'own' && !w.r);
  // With no number on the card a reader shows the question as if it had its message: none is stored.
  if (!bare && waits.some((w) => w.kind === 'own') && !new Edit(t).keys().length) return eachMessageRead() ? 'no_number' : 'requests_off';
  // The task's own question shown there ends by its place, and is no message of the card.
  if (!bare || waits.some((w) => w.kind === 'report' && w.id === bare.id)) return null;
  if (!eachMessageRead()) return 'requests_off';
  const at = t.needsAt ?? t.replyAt ?? t.createdAt, e = new Edit(t), key = e.askedBy(at);
  // Its message is there, and a result filed after it hides it from the status rule: left open by its mark, as a write does today (undecided.ts).
  // Asked twice under one id, the newest wording is the card's.
  const asked = e.keys().flatMap((k) => e.head(k)!.replies().filter((r) => asksIt(r, t, bare.ask) && !decisionSettled(r)).map((r) => ({ k, r }))).reduce<{ k: string; r: ThreadReply } | null>((a, b) => (a && a.r.at > b.r.at ? a : b), null);
  if (asked) return asked.r.undecided ? null : { key: asked.k, reply: leftOpen(asked.r, at) };
  // One he answered under this id is no decision to ask again.
  if (!key) return 'no_number';
  if (bare.id && holdsAsk(e)) return 'asked_before';
  // The words over a decision are its own, unless a message says them already: said once.
  const words = over(t), said = !!words && oneStoredSaysSummary(t);
  return { key, ...(words && !said ? { sums: true as const } : {}), reply: {
    at, filedAt: at, kind: 'ask', from: 'ask', placed: true, text: (!said && words) || bare.ask, ...askOf(t, 'ask'),
    ...(t.reply_by && t.reply_by !== 'human' ? { by: t.reply_by } : {}), ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}),
  } };
}

const unfiledAsk = (t: OrgThread): Unfiled | null => { const u = lookUnfiled(t); return typeof u === 'string' ? null : u; };
/** Why the decision `t` waits on by its card alone is filed nowhere; undefined: it can be, or there is none. */
export const askUnplaced = (t: OrgThread): AskUnplaced | undefined => { const u = lookUnfiled(t); return typeof u === 'string' ? u : undefined; };

/** Puts it on `e`, as it is named there. */
function put(e: Edit, { key, reply }: Unfiled, more: Pick<ThreadReply, 'putOn'> = {}): ThreadReply | null {
  const head = e.head(key);
  if (!head) return null;
  const { name, ...said } = reply;
  if (!name) return fileCarried(head, e.round(key, FIRST_ROUND), { ...said, ...more });
  head.set({ replies: head.replies().map((r) => (r.name === name && !r.acted ? leftOpen(r, reply.keptOpen!) : r)) });
  return null;
}

/** `t` with the decision only its card shows filed as a message; `t` itself where there is none. */
export function withAskFiled(t: OrgThread): OrgThread {
  const ask = unfiledAsk(t), e = new Edit(t);
  if (!ask || ask.reply.name || !put(e, ask, ask.sums ? { putOn: [SUMMARY_PLACE] } : {})) return t;
  return asNamed(e.t as never, t as never) as OrgThread;
}

/** On a card an older version took out of needs, the question left bare: the words the agent wrote in the same call as it (one time), on the card or in a message; '' for none. */
function saidWith(t: OrgThread, ask: ThreadReply): string {
  const by = [...(t.replyAt === ask.at && t.reply_by !== 'human' ? [splitEarlier(over(t)).head.trim()] : []),
    ...[t.opener, ...t.messages].flatMap((m) => validReplies(m?.replies)).filter((r) => r.kind !== 'ask' && r.at === ask.at && r.by !== 'human' && !isTold(r)).map((r) => r.text)];
  return by.find((w) => w && flat(w) !== flat(ask.text)) ?? '';
}

/**
 * The message that asks the decision `t` waits on, holding every word he reads over it: on an older card the explanation stands on
 * the card alone, or in a message counted as handled, and the message asks the bare question. A write that takes the card out of
 * needs then left him the question without what he decides by (2026-12-28: 8 of 90 real cards). So a question that stays open always
 * holds all its words. An unread message of the agent with those very words is that explanation, and stood as one with the question
 * until now: it is held by it (`holds`), as releaseHeld gives it back when the question ends unanswered. Null where nothing is to do.
 */
function explainedAsk(t: OrgThread, now: number): { key: string; name: string; at: string; text: string; /** The words it takes in are the card's summary. */ sums: boolean; holds: (r: ThreadReply) => boolean } | null {
  if (!eachMessageRead() || isPointerThread(t)) return null;
  const own = waitingOnCard(t).filter((w) => w.kind === 'own' && w.r), needs = t.state === 'needs';
  const asks = needs ? own.find((w) => asksIt(w.r!, t, w.ask))?.r : own.find((w) => flat(w.r!.text) === flat(w.ask) && saidWith(t, w.r!))?.r;
  const words = !asks ? '' : needs ? (t.reply_by === 'human' ? '' : splitEarlier(over(t)).head.trim()) : saidWith(t, asks);
  if (!words || !asks) return null;
  const holds = (r: ThreadReply): boolean => r.kind !== 'ask' && !r.acted && !isTold(r) && r.by !== 'human' && !asideNow(r, t.opener, now) && flat(r.text) === flat(words);
  const said = standsIn(words, asks.text);
  if (said && ![t.opener, ...t.messages].some((m) => validReplies(m?.replies).some(holds))) return null;
  const e = new Edit(t), key = e.keys().find((k) => e.head(k)!.replies().some((r) => r.name === asks.name && r.at === asks.at));
  return key ? { key, name: asks.name, at: asks.at, holds, sums: needs, text: said ? asks.text : flat(asks.text) === flat(asks.ask ?? '') ? words : wordsThenAsk(asks.text, words) } : null;
}

/** `was` with the numbers this write gives the messages of a card that had none (`now`). */
function numberedAs(was: OrgThread, now: OrgThread): OrgThread {
  if (new Edit(was).keys().length) return was;
  type Numbered = { req?: number; reqNode?: string; round?: string };
  const as = <M extends object>(m: M, n: Numbered | undefined): M => (n?.req === undefined ? m : { ...m, req: n.req, ...(n.reqNode ? { reqNode: n.reqNode } : {}), ...(n.round ? { round: n.round } : {}) });
  const by = new Map(now.messages.map((m) => [m.id, m]));
  return { ...was, messages: was.messages.map((m) => as(m, by.get(m.id))), ...(was.opener ? { opener: as(was.opener, now.opener) } : {}) };
}

/**
 * The question of the task's report that `t` shows by its place alone (`reportAsk`), as its message, where this write puts another question on
 * the card (`now`): the place shows nothing then, so only a message can keep it before him beside that one, or say that it was replaced. Null for any other write.
 */
function placedAsk(t: OrgThread, now: OrgThread, at: string): Unfiled | null {
  const held = t.reportAsk;
  if (!held?.ask || !eachMessageRead() || isPointerThread(t) || t.closed || !asksAnother(now, held.id) || !taskAskWaits(t)) return null;
  const e = new Edit(t), key = e.askedBy(held.at), last = e.keys().flatMap((k) => e.head(k)!.replies().filter((r) => r.kind === 'ask' && r.askId === held.id)).sort((a, b) => a.at.localeCompare(b.at)).pop();
  if (!key || (last && !decisionSettled(last))) return null;
  return { key, reply: { at: held.at, filedAt: at, kind: 'ask', from: 'ask', placed: true, text: placeWords(held), ask: held.ask, askId: held.id, ...(held.options?.length ? { options: [...held.options] } : {}) } };
}

/**
 * The same for each card a write changes, once its messages have numbers: the very same message on the card as it was (`before`) and as the write leaves it.
 * `apart`: the write puts a question there that is another than the report's, whatever its words; by the words alone they are one, and the
 * report's, which the card shows no more, would be before him nowhere.
 */
export function fileAsks(changed: readonly Edit[], before: Map<string, OrgThread>, at: string, apart: (id: string) => boolean = () => false): void {
  for (const e of changed) {
    const stored = before.get(e.t.id), was = stored && numberedAs(stored, e.t), ask = was && unfiledAsk(was);
    // One hidden by a later result is asked by the card's own state while it is in needs with it: only a write of the agent that takes it out, or asks another, needs the mark.
    if (!ask || (ask.reply.name && !leftNeeds(e.t) && !(e.t.state === 'needs' && !!e.t.ask && !sameQuestionText(was, e.t)))) continue;
    // By the name it has now: numbering a card files its old answers too, and a message with no id yet is known by its name.
    const sums = ask.sums ? { putOn: [SUMMARY_PLACE] } : {}, filed = put(e, ask, over(e.t) === over(was) ? sums : {}), had = new Edit(was), head = had.head(ask.key)!;
    if (filed) head.set({ replies: [...head.replies(), { ...filed, ...sums }] }); else if (ask.reply.name) put(had, ask);
    before.set(was.id, had.t);
  }
  for (const e of changed) {
    const stored = before.get(e.t.id), was = stored && numberedAs(stored, e.t), ask = was && (apart(e.t.id) || !(was.reportAsk && sameQuestionText(was.reportAsk, e.t))) && placedAsk(was, e.t, at), had = was && new Edit(was);
    if (!ask || !had || !e.head(ask.key)) continue;
    const filed = put(e, ask)!, head = had.head(ask.key)!;
    head.set({ replies: [...head.replies(), filed] });
    before.set(was.id, had.t);
  }
  for (const e of changed) {
    const was = before.get(e.t.id), told = was && leftNeeds(e.t) ? explainedAsk(was, Date.parse(at)) : null;
    if (!was || !told) continue;
    const had = new Edit(was);
    for (const on of [had, e]) {
      const head = on.head(told.key), sums = told.sums && over(on.t) === over(was) ? [SUMMARY_PLACE] : [];
      head?.set({ replies: head.replies().map((r) => (r.name === told.name && !r.acted ? { ...r, text: told.text, ...(sums.length ? { putOn: [...new Set([...(r.putOn ?? []), ...sums])] } : {}) } : r)) });
    }
    const acted = { at, how: 'done' as const, in: told.at };
    for (const k of e.keys()) { const head = e.head(k)!, all = head.replies(); if (all.some(told.holds)) head.set({ replies: all.map((r) => (told.holds(r) ? { ...r, acted } : r)) }); }
    before.set(was.id, had.t);
  }
}

/**
 * A message a question held for him (fileAsks: `acted.in`, the question's time) is his to read again once that question waits no more
 * as it was, unless he answered it, for then he decided on the words: void, or its words changed, it took unread words with it. A card
 * that closes ends everything on it its own way (thread-close-handled.ts).
 */
export function releaseHeld(e: Edit, before: OrgThread | undefined): void {
  if (!before || e.t.closed) return;
  const waited = [before.opener, ...before.messages].flatMap((m) => validReplies(m?.replies)).filter((r) => r.kind === 'ask' && !decisionSettled(r));
  if (!waited.length) return;
  const all = e.keys().flatMap((k) => e.head(k)!.replies()), asks = all.filter((r) => r.kind === 'ask');
  const same = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);
  const free = (r: ThreadReply): boolean => {
    // An explanation filed under the question (`placed`, ask-on-reply.ts) was never a message of its own.
    const by = r.kind !== 'ask' && !r.placed && r.acted?.how === 'done' ? waited.find((a) => a.at === r.acted!.in) : undefined, now = by && asks.find((a) => same(a, by));
    return !!by && !(now && (decisionSettled(now) ? hisOwnAct(now.acted?.how) : now.text === by.text));
  };
  for (const k of e.keys()) { const head = e.head(k)!, on = head.replies(); if (on.some(free)) head.set({ replies: on.map((r) => { if (!free(r)) return r; const { acted: _was, ...rest } = r; return rest; }) }); }
}
