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
import { clipTo, THREAD_ANSWER_MAX } from './thread-answer-max.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
import { standsIn } from './thread-text-stands.js';
import { saysSummary } from './thread-status5.js';
import { decisionSettled, FIRST_ROUND, isPointerThread, validReplies, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { askOf, fileCarried, holdsAsk } from './thread-requests-replies.js';
import { leftOpen } from './undecided.js';
import type { OrgThread } from './threads-model.js';

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** `r` asks the decision the card shows now (`ask`, its words): by its id, or, with none, by those words or its time. An older question there is another one. */
const asksIt = (r: ThreadReply, t: OrgThread, ask: string): boolean => r.kind === 'ask' && (t.askId ? r.askId === t.askId : !r.askId && (flat(r.ask ?? r.text) === flat(ask) || r.at === t.needsAt));

/** The words that stand over the decision on the card. */
const over = (t: OrgThread): string => descriptionOf(t)?.trim() ?? '';
/** The agent's write took the card out of needs, still open: from here only its message asks the decision. */
const leftNeeds = (t: OrgThread): boolean => t.state !== 'needs' && !t.closed && t.by !== 'human';

/** The decision's message, on the request it goes under: a new one, or (`name`) the one there that a later result stands over. */
type Unfiled = { key: string; reply: Omit<ThreadReply, 'name'> & { name?: string } };

/** The decision of `t` that waits on him by its card alone, as its message; null where there is none, or nowhere to put it. */
function unfiledAsk(t: OrgThread): Unfiled | null {
  if (!eachMessageRead() || isPointerThread(t) || (!t.ask && !t.options?.length)) return null;
  const waits = waitingOnCard(t), bare = waits.find((w) => w.kind === 'own' && !w.r);
  // The task's own question shown there ends by its place, and is no message of the card.
  if (!bare || waits.some((w) => w.kind === 'report' && w.id === bare.id)) return null;
  const at = t.needsAt ?? t.replyAt ?? t.createdAt, e = new Edit(t), key = e.askedBy(at);
  // Its message is there, and a result filed after it hides it from the status rule: left open by its mark, as a write does today (undecided.ts).
  // Asked twice under one id, the newest wording is the card's.
  const asked = e.keys().flatMap((k) => e.head(k)!.replies().filter((r) => asksIt(r, t, bare.ask) && !decisionSettled(r)).map((r) => ({ k, r }))).reduce<{ k: string; r: ThreadReply } | null>((a, b) => (a && a.r.at > b.r.at ? a : b), null);
  if (asked) return asked.r.undecided ? null : { key: asked.k, reply: leftOpen(asked.r, at) };
  // One he answered under this id is no decision to ask again.
  if (!key || (bare.id && holdsAsk(e))) return null;
  // The words over a decision are its own, unless a message says them already: said once.
  const words = over(t), said = !!words && [t.opener, ...t.messages].some((m) => validReplies(m?.replies).some((r) => saysSummary(t, r.text)));
  return { key, reply: {
    at, filedAt: at, kind: 'ask', from: 'ask', placed: true, text: (!said && words) || bare.ask, ...askOf(t, 'ask'),
    ...(t.reply_by && t.reply_by !== 'human' ? { by: t.reply_by } : {}), ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}),
  } };
}

/** Puts it on `e`, as it is named there. */
function put(e: Edit, { key, reply }: Unfiled): ThreadReply | null {
  const head = e.head(key);
  if (!head) return null;
  const { name, ...said } = reply;
  if (!name) return fileCarried(head, e.round(key, FIRST_ROUND), said);
  head.set({ replies: head.replies().map((r) => (r.name === name && !r.acted ? leftOpen(r, reply.keptOpen!) : r)) });
  return null;
}

/** `t` with the decision only its card shows filed as a message; `t` itself where there is none. */
export function withAskFiled(t: OrgThread): OrgThread {
  const ask = unfiledAsk(t), e = new Edit(t);
  if (ask && !ask.reply.name) put(e, ask);
  return e.t;
}

/**
 * The message that asks the decision `t` waits on, holding every word he reads over it: on an older card the explanation stands on
 * the card alone, or in a message counted as handled, and the message asks the bare question. A write that takes the card out of
 * needs then left him the question without what he decides by (2026-12-28: 8 of 90 real cards). Null where it says them, or an unread message does.
 */
function explainedAsk(t: OrgThread): { key: string; name: string; text: string } | null {
  if (!eachMessageRead() || isPointerThread(t) || t.state !== 'needs' || t.reply_by === 'human') return null;
  const words = splitEarlier(over(t)).head.trim(), asks = waitingOnCard(t).find((w) => w.kind === 'own' && w.r && asksIt(w.r, t, w.ask))?.r;
  if (!words || !asks || [t.opener, ...t.messages].some((m) => validReplies(m?.replies).some((r) => (r.name === asks.name && r.at === asks.at || !r.acted) && standsIn(words, r.text)))) return null;
  const e = new Edit(t), key = e.keys().find((k) => e.head(k)!.replies().some((r) => r.name === asks.name && r.at === asks.at));
  return key ? { key, name: asks.name, text: clipTo(standsIn(asks.text, words) || flat(asks.text) === flat(asks.ask ?? '') ? words : `${asks.text}\n\n${words}`, THREAD_ANSWER_MAX) } : null;
}

/** `was` with the numbers this write gives the messages of a card that had none (`now`). */
function numberedAs(was: OrgThread, now: OrgThread): OrgThread {
  if (new Edit(was).keys().length) return was;
  type Numbered = { req?: number; reqNode?: string; round?: string };
  const as = <M extends object>(m: M, n: Numbered | undefined): M => (n?.req === undefined ? m : { ...m, req: n.req, ...(n.reqNode ? { reqNode: n.reqNode } : {}), ...(n.round ? { round: n.round } : {}) });
  const by = new Map(now.messages.map((m) => [m.id, m]));
  return { ...was, messages: was.messages.map((m) => as(m, by.get(m.id))), ...(was.opener ? { opener: as(was.opener, now.opener) } : {}) };
}

/** The same for each card a write changes, once its messages have numbers: the very same message on the card as it was (`before`) and as the write leaves it. */
export function fileAsks(changed: readonly Edit[], before: Map<string, OrgThread>): void {
  for (const e of changed) {
    const stored = before.get(e.t.id), was = stored && numberedAs(stored, e.t), ask = was && unfiledAsk(was);
    // One hidden by a later result is asked by the card's own state while it is in needs: only a write of the agent that takes it out needs the mark.
    if (!ask || (ask.reply.name && !leftNeeds(e.t))) continue;
    // By the name it has now: numbering a card files its old answers too, and a message with no id yet is known by its name.
    const filed = put(e, ask), had = new Edit(was), head = had.head(ask.key)!;
    if (filed) head.set({ replies: [...head.replies(), filed] }); else if (ask.reply.name) put(had, ask);
    before.set(was.id, had.t);
  }
  for (const e of changed) {
    const was = before.get(e.t.id), told = was && leftNeeds(e.t) ? explainedAsk(was) : null;
    if (!was || !told) continue;
    const had = new Edit(was);
    for (const on of [had, e]) { const head = on.head(told.key); head?.set({ replies: head.replies().map((r) => (r.name === told.name && !r.acted ? { ...r, text: told.text } : r)) }); }
    before.set(was.id, had.t);
  }
}
