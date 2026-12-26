/**
 * Which of the node's messages on a thread is a decision that waits on him, for a write that reads ONE message of the
 * node there (an agent's seen="yes", thread-goes-on.ts; its `known`, threads-model.ts updateThread). Needs you is two
 * kinds of message, one he acknowledges and one he decides (2026-12-26, the user: each message has its own status, and
 * what he does on one touches that one alone). Until then such a write asked the thread, by a rule of its own: with a
 * question of the task's report on the card, the answer beside it could be read by nothing the agent said.
 *
 * What is a decision is said by the status rule alone (thread-status5.ts statusItemsOf). The thread is stored as it was
 * before the task's own question is read onto it (thread-report-ask.ts heldOn), so it is read here as his page reads it. Pure.
 */
import { decisionsSaid, inDecision, type DecisionSaid } from './choice-reads.js';
import { repliedSinceAsk } from './ask-threads.js';
import { heldAskSeen } from './held-marks.js';
import { heldOn } from './thread-report-ask.js';
import { isOpenerCopy } from './thread-message-fields.js';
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

/** `t` with its task's question as his card shows it: it waits on him unless he answered it before `at` (when given: his words from then on are what is being judged). */
function asHeRead(t: OrgThread, at: string | undefined): OrgThread {
  const ask = t.reportAsk;
  if (!ask || !openNotWaiting(t) || repliedSinceAsk(at === undefined ? t : { messages: t.messages.filter((m) => m.at < at) }, ask.at)) return t;
  return heldOn(t, { id: ask.id, ask: ask.ask ?? '', ...(ask.options?.length ? { options: ask.options.map((label, i) => ({ id: `o${i + 1}`, label })) } : {}) }, ask.at);
}

/** The decisions that wait on him on `t`; `at`: his message judged (its own words are no answer to them yet). Pure. */
export function waitingDecisions(t: OrgThread, at?: string): WaitingDecisions {
  const read = asHeRead(t, at);
  const items = statusItemsOf(read as unknown as Status5Thread).filter((x) => x.item.author === 'node' && x.item.decision);
  if (!items.length) return { asked: [], says: () => false, is: () => false };
  const same = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at && a.kind === b.kind);
  const replies = items.flatMap((x) => (x.reply ? [x.reply.r] : []));
  const said: DecisionSaid[] = decisionsSaid(read as never).filter((d) => replies.some((r) => same(r, d.reply)));
  // The first post (and a summary written with it) of a thread that holds the letter, the Board choice or the question it was opened for.
  const post = heldAskSeen(read as never);
  const { needsAt, heldAsk } = read as { needsAt?: string; heldAsk?: { at?: string } };
  return {
    asked: items.map((x) => x.reply?.r.at ?? heldAsk?.at ?? needsAt ?? ''),
    says: (id, when, text) => post.some((p) => p.id === id && p.at === when)
      || said.some((d) => inDecision(text, id === 'opener' || id === 'description' ? [] : exchangesOf(t).find((x) => x.messages.some((m) => m.id === id))?.messages ?? [{ id }], d)),
    is: (r) => replies.some((x) => same(x, r)) || (post.length > 0 && isOpenerCopy(r)),
  };
}
