/**
 * A node closes its own finished thread without the user's click (experiment threads_node_closes_finished):
 * a card with no reply whose matter no longer applies may be closed by the node itself. If a close had
 * to wait for a reaction, finished work would stay as cards asking for an Acknowledge; if a close
 * removed the card, an unread answer could be lost. Both needs hold together this way: nothing
 * unread may VANISH (the card goes to the
 * Done group for a day, then to the folded Archived group as every close does, readable with its
 * result and the node's one line of why, and kept while unread: threads-model.ts closedKept), and
 * nothing finished asks for a click.
 *
 * The close is the existing one (close: acked, or dropped for a matter no longer wanted) plus its
 * reason when it gives one (`close_why`), stored as `closed.why`. No new close kind: `closed.how` is a value an older
 * phone decodes strictly, while an added optional field is one it ignores. Every door a node closes
 * through applies this one rule (tests/core/org/node-close-doors.test.ts): there is one, thread_update
 * close (threads-model.ts updateThread), a reply's card line state="done" beside it
 * (sessions/status-thread-line.ts). The switch says it in the prompt; the store takes such a close either way, with or
 * without its reason (a refusal that only teaches an agent how to close costs a call and protects nothing). Refused: a thread that waits on the user's
 * decision (needs or its options, as the read's Needs you group reads it), one that holds a user's question
 * without its answer (holding words only, or none) or with an unread one, all by the read's own rule (thread-owed.ts). Any
 * node may close any thread this way, whoever holds it.
 * Such a close claims no reaction of the user: what is unread is handled with it, by the node's
 * word (thread-close-handled.ts). An unread answer to a user's question refuses the close
 * in code, because prompt words alone do not guarantee that a node leaves such a card.
 */
import { experimentCache } from '../experimental-cache.js';
import { owedRefusal, type OwedRefusal } from './thread-owed.js';
import type { OrgThread } from './threads-model.js';

const flag = experimentCache('threads_node_closes_finished');
/** The switch as last read (the status sync and the prompt inputs set it). */
export const nodeClosesNow = flag.now;
export const setNodeCloses = flag.set;
/** Tests only. */
export const forgetNodeCloses = flag.forget;

/** The longest reason stored: one line the card shows. */
export const NODE_CLOSE_WHY_MAX = 200;

/** The field of a close's reason. */
export const CLOSE_WHY_FIELD = 'close_why';

/** The reason as stored: one line, cut to its cap; '' when none was given. Pure. */
export function closeWhyOf(raw: unknown): string {
  const w = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return w.length <= NODE_CLOSE_WHY_MAX ? w : `${w.slice(0, NODE_CLOSE_WHY_MAX - 1).trimEnd()}\u2026`;
}

/**
 * Why thread `t` may not be closed as finished, or null when it may: never while it waits on the user's
 * decision, nor while a user's question has no answer or an unread one, all by the rule its read uses
 * (thread-owed.ts owedRefusal). Any node's close meets the same rule, whoever holds the thread. `why`: the reason the agent
 * gives, which also says that its own question there is void (undecided.ts); a close Walnut or a tidy considers gives none. Pure.
 */
export function finishedCloseRefusal(t: OrgThread, why?: string): OwedRefusal | null {
  return owedRefusal(t, 'closed', !!why);
}

/**
 * The Threads rules a node reads, with this rule said in place of the sentence it changes, never
 * longer in bytes but in the card rules (tests/core/org/thread-node-close.test.ts): `[old, new]`. One door, thread_update
 * close with close_why.
 */
export const NODE_CLOSE_SWAPS: ReadonlyArray<readonly [string, string]> = [
  // The card rules (thread-rules.ts CARD_REST). They are short enough that this one sentence may say
  // the close in a few more bytes than the clause it extends.
  ['thread_update: split, move or tidy. ',
    'thread_update: split, move, tidy; close one with nothing left (close_why). '],
];

/** `text` with the rule said, while the switch is on; byte for byte the same when off. Pure but for the switch. */
export function withNodeCloses(text: string, on: boolean = nodeClosesNow()): string {
  if (!on) return text;
  let out = text;
  // split/join, never a replacement string: a `$` in a rule's words would be read as a pattern.
  for (const [was, now] of NODE_CLOSE_SWAPS) out = out.split(was).join(now);
  return out;
}
