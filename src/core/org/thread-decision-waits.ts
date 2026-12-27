/**
 * Which of the node's messages on a thread is a decision that waits on him, for a write that reads ONE message of the
 * node there (an agent's seen="yes", thread-goes-on.ts; its `known`, threads-model.ts updateThread). Needs you is two
 * kinds of message, one he acknowledges and one he decides (2026-12-26, the user: each message has its own status, and
 * what he does on one touches that one alone). Until then such a write asked the thread, by a rule of its own: with a
 * question of the task's report on the card, the answer beside it could be read by nothing the agent said.
 *
 * What is a decision is said by the status rule alone (thread-status5.ts statusItemsOf). The thread is stored as it was
 * before the task's own question is read onto it (held-ask-view.ts heldOn), so it is read here as his page reads it. Pure.
 */
import { decisionsSaid, inDecision, type DecisionSaid } from './choice-reads.js';
import { repliedSinceAsk } from './ask-threads.js';
import { heldAskSeen } from './held-marks.js';
import { heldOn } from './held-ask-view.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { askingUnder } from './same-question.js';
import type { OnQuestion } from './thread-message-types.js';
import type { ThreadReply } from './thread-requests.js';
import { statusItemsOf, type Status5Thread } from './thread-status5.js';
import { exchangesOf, openNotWaiting } from './thread-view.js';
import type { OrgThread } from './threads-model.js';

/** The decisions that wait on him on one thread. */
export interface WaitingDecisions {
  /** When each was asked ('' for one with no time on record). */
  asked: readonly string[];
  /** The box `id` of the card, saying `text` at `at`, is a decision's own words: its summary, the words it came with, or the first post that waits with it. */
  says: (id: string, at: string, text: string) => boolean;
  /** This reply of the thread is such a decision, or its words. */
  is: (r: ThreadReply) => boolean;
}

/** The question of the task's report waits on him on `t`, which may be stored in another state: he answered it not yet, or not before `at` (when given: his words from then on are what is being judged). Pure. */
export function taskAskWaits(t: OrgThread, at?: string): boolean {
  return !!t.reportAsk && openNotWaiting(t) && !repliedSinceAsk(at === undefined ? t : { reportAsk: t.reportAsk, messages: t.messages.filter((m) => m.at < at) }, t.reportAsk.at);
}

/** The question `t` asks him now, as his words on it keep it (ThreadMessage.onQuestion): the thread's own while it waits on him, else its task's while that one does; never the id an older decision left there. `thanks`: they only thank for it. Pure. */
export function questionOn(t: OrgThread, thanks: boolean): OnQuestion {
  const own = t.state === 'needs', askId = own ? t.askId : taskAskWaits(t) ? t.reportAsk!.id : undefined;
  const under = own && !askId ? askingUnder(t) : undefined;
  return { ...(askId ? { askId } : {}), ...(under ? { under } : {}), ...(thanks && (askId || under) ? { thanks: true as const } : {}) };
}

/** `t` with its task's question as his card shows it while it waits on him (taskAskWaits). */
function asHeRead(t: OrgThread, at: string | undefined): OrgThread {
  const ask = t.reportAsk;
  if (!ask || !taskAskWaits(t, at)) return t;
  return heldOn(t, { id: ask.id, ask: ask.ask ?? '', ...(ask.options?.length ? { options: ask.options.map((label, i) => ({ id: `o${i + 1}`, label })) } : {}) }, ask.at);
}

const sameReply = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at && a.kind === b.kind);

/** The decisions the status rule says wait on `t`, read as it is: when each was asked, the reply it is, and all its words. */
function decisionsOn(t: OrgThread): { asked: string[]; replies: ThreadReply[]; said: DecisionSaid[] } {
  const items = statusItemsOf(t as unknown as Status5Thread).filter((x) => x.item.author === 'node' && x.item.decision);
  const replies = items.flatMap((x) => (x.reply ? [x.reply.r] : []));
  const { needsAt, heldAsk } = t as { needsAt?: string; heldAsk?: { at?: string } };
  return {
    asked: items.map((x) => x.reply?.r.at ?? heldAsk?.at ?? needsAt ?? ''),
    replies,
    said: replies.length ? decisionsSaid(t as never).filter((d) => replies.some((r) => sameReply(r, d.reply))) : [],
  };
}

/** The decisions that wait on him on `t`; `at`: his message judged (its own words are no answer to them yet). Pure. */
export function waitingDecisions(t: OrgThread, at?: string): WaitingDecisions {
  const read = asHeRead(t, at);
  // The task's question read onto the card stands over the card's own decision, which waits on him just the same: both readings count.
  const on = (read === t ? [t] : [read, t]).map(decisionsOn);
  const asked = on.flatMap((x) => x.asked), replies = on.flatMap((x) => x.replies), said = on.flatMap((x) => x.said);
  if (!asked.length) return { asked, says: () => false, is: () => false };
  // The first post (and a summary written with it) of a thread that holds the letter, the Board choice or the question it was opened for.
  const post = heldAskSeen(read as never);
  return {
    asked,
    says: (id, when, text) => post.some((p) => p.id === id && p.at === when)
      || said.some((d) => inDecision(text, id === 'opener' || id === 'description' ? [] : exchangesOf(t).find((x) => x.messages.some((m) => m.id === id))?.messages ?? [{ id }], d)),
    is: (r) => replies.some((x) => sameReply(x, r)) || (post.length > 0 && isOpenerCopy(r)),
  };
}
