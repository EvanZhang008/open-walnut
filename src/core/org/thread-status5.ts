/**
 * The five statuses of his thread design (experiment threads_conversation_status; stage 2 of the
 * design, docs/reference/threads.md "The five statuses"). Every message has one of four, a thread one
 * of five, and the most urgent wins:
 *
 *   message   decide        the node's decision with choices, still standing (no Acknowledge reads it)
 *             read          the node's words for him he has not acted on
 *             wait          a message of the node he (or the node) snoozed, until its time
 *             acknowledged  acted on; his own messages and the node's holding words start here
 *   thread    decide > read > WIP > wait > done
 *
 * Inputs are only what is stored as acts: a reply's `acted`, its `snoozed`, its kind, whether its
 * decision stands (thread-requests.ts standingAsk) and where the node says the thread stands (any open
 * state is WIP, closed is Done). Only seeing changes nothing: on a numbered thread no read or seen mark
 * of the old layer (`readAt`, `known`, `entriesRead`, card seen marks) is read here
 * (tests/core/org/thread-status5-seen-guard.test.ts). A snoozed thread (thread-view.ts snoozedNow) is
 * Wait for itself and everything below it until its time: nothing reads above Wait.
 *
 * A thread written before numbers reads through its derived requests (requestsOf), as every reader of
 * the requests does: there a reply's act is derived from the old layer's marks of his acts (`known`
 * among them: thread-requests.ts answerReply's `legacy`), exactly what its next write stores as that
 * reply's `acted`, so the thread reads the same before and after it is numbered.
 * Nesting (a parent's status from its children) is stage 4: `threadStatus` takes the children's
 * statuses as given and walks no tree. Browser-safe and pure.
 */
import { liveHeld, type HeldKind, type HeldMark } from './held-marks.js';
import { isPointerThread, requestsOf, standingAsk, type ReplyKind, type RequestThread, type ThreadReply } from './thread-requests.js';
import { isOpenerCopy, type ReplySnooze } from './thread-message-fields.js';
import { snoozedNow } from './thread-view.js';

/** A message's status, most urgent first. */
export const MESSAGE_STATUSES5 = ['decide', 'read', 'wait', 'acknowledged'] as const;
export type MessageStatus5 = typeof MESSAGE_STATUSES5[number];

/** A thread's status, most urgent first: THE order the rule picks by. */
export const THREAD_STATUSES5 = ['decide', 'read', 'wip', 'wait', 'done'] as const;
export type ThreadStatus5 = typeof THREAD_STATUSES5[number];

/** The words the user reads for each (his design's words). */
export const STATUS5_WORDS: Record<ThreadStatus5 | MessageStatus5, string> = {
  decide: 'Need you to decide',
  read: 'Need you to read',
  wip: 'WIP',
  wait: 'Wait',
  done: 'Done',
  acknowledged: 'Acknowledged',
};

/** The key a thread's own decision (one stored on the thread, with no reply of its own) is served under: the card's decision box. */
export const DECISION_KEY = 'decision';

/** One message as the rule reads it. */
export interface StatusItem {
  /** His own message, or the node's (a reply, the first post, the thread's decision). */
  author: 'him' | 'node';
  kind?: ReplyKind;
  /** A decision with choices that still stands: his to decide. */
  decision?: boolean;
  /** He acted on it (Acknowledge, a reply to it, a choice, a close), or it is history (a decision that no longer stands). */
  acted?: boolean;
  snoozed?: Pick<ReplySnooze, 'until'>;
}

/** One message's status at `now` (ms). Pure. */
export function messageStatus(item: StatusItem, now: number): MessageStatus5 {
  if (item.author === 'him') return 'acknowledged';
  // Holding words ("OK, on it") are never for him.
  if (item.kind === 'working') return 'acknowledged';
  const waits = !!item.snoozed && Date.parse(item.snoozed.until) > now;
  // A decision is settled only by its answer, which ends its standing: an Acknowledge never reads it.
  if (item.decision) return waits ? 'wait' : 'decide';
  if (item.acted) return 'acknowledged';
  return waits ? 'wait' : 'read';
}

/** A thread as this rule reads it. */
export type Status5Thread = RequestThread & { state: string } & Pick<ChoicesThread, 'letter' | 'choice'>;

/** A message's status keyed by its id (his tm-, the node's rp-, the first post's own id, DECISION_KEY), with the thread's. */
export interface Status5 { thread: ThreadStatus5; messages: Record<string, MessageStatus5> }

type HeldChoices = HeldMark & { options?: ReadonlyArray<unknown> };
/** A thread's choices as this rule reads them: its own options, or those of the letter or the Board choice it holds. */
export interface ChoicesThread { options?: ReadonlyArray<unknown>; askId?: string; letter?: HeldChoices; choice?: HeldChoices }

const HELD_KINDS: readonly HeldKind[] = ['letter', 'choice'];
/** Whether the letter or the Board choice `t` still holds has buttons: its card asks him to pick one of them. */
const holdsChoices = (t: ChoicesThread): boolean => HELD_KINDS.some((k) => liveHeld(t, k) && !!t[k]?.options?.length);

/** Whether the node's decision `r` offers him choices: its own, those of what the thread holds, or the thread's for the same decision. Pure. */
export function askHasChoices(r: Pick<ThreadReply, 'options' | 'askId'>, t: ChoicesThread): boolean {
  if (r.options?.length || holdsChoices(t)) return true;
  return !!t.options?.length && (!r.askId || !t.askId || r.askId === t.askId);
}

/** A question of the node's in words (an ask with no choices): his to read, so his Acknowledge reads it like any reply (thread-requests-ack.ts). Pure. */
export const askInWords = (r: Pick<ThreadReply, 'kind' | 'options' | 'askId'>, t: ChoicesThread): boolean => r.kind === 'ask' && !askHasChoices(r, t);

/** Every message of `t` with the key it is served under (none for a reply written before ids). Pure. */
export function statusItemsOf(t: Status5Thread): Array<{ key?: string; item: StatusItem }> {
  if (isPointerThread(t)) return [];
  const out: Array<{ key?: string; item: StatusItem }> = [];
  for (const m of t.messages) out.push({ key: m.id, item: { author: 'him' } });
  const opener = t.opener as (Status5Thread['opener'] & { id?: string; snoozed?: ReplySnooze }) | undefined;
  let standing = false;
  for (const v of requestsOf(t)) {
    const stood = standingAsk(v.replies, t);
    for (const r of v.replies) {
      // The first post's copy among its replies is the first post: its id and its snooze are on the post.
      const copy = isOpenerCopy(r);
      const key = r.id ?? (copy ? opener?.id : undefined);
      const snoozed = r.snoozed ?? (copy ? opener?.snoozed : undefined);
      if (r.kind === 'ask') {
        const stands = r === stood;
        if (stands) standing = true;
        // A question in words that stands is for him to read; one that no longer stands is history.
        out.push({ key, item: { author: 'node', kind: r.kind, decision: stands && askHasChoices(r, t), acted: !stands || !!r.acted, ...(snoozed ? { snoozed } : {}) } });
        continue;
      }
      out.push({ key, item: { author: 'node', kind: r.kind, acted: !!r.acted, ...(snoozed ? { snoozed } : {}) } });
    }
  }
  // A decision held on the thread with no reply of its own (a task's held ask read onto it, an older
  // writer's choices): with choices the node waits on his choice; a task's held ask in words is his to
  // read. One asked in a task is answered there.
  if (!standing && !t.closed && t.state === 'needs' && !(t.askedIn && !t.askedIn.answered)) {
    if (t.options?.length || holdsChoices(t)) out.push({ key: DECISION_KEY, item: { author: 'node', kind: 'ask', decision: true } });
    else if (t.heldAsk) out.push({ key: DECISION_KEY, item: { author: 'node', kind: 'ask' } });
  }
  return out;
}

/**
 * The soonest time after `now` (ms) a message of `t` comes back from its snooze, or null: when its
 * status (and maybe its thread's) changes with no write at all, so a reader reads again then. Pure.
 */
export function nextWaitEnd(t: { messages?: ReadonlyArray<{ replies?: ReadonlyArray<{ snoozed?: { until: string } }> }>; opener?: { snoozed?: { until: string }; replies?: ReadonlyArray<{ snoozed?: { until: string } }> } }, now: number): number | null {
  let soonest: number | null = null;
  const see = (s: { until: string } | undefined) => {
    const end = s ? Date.parse(s.until) : NaN;
    if (end > now && (soonest === null || end < soonest)) soonest = end;
  };
  see(t.opener?.snoozed);
  for (const r of t.opener?.replies ?? []) see(r.snoozed);
  for (const m of t.messages ?? []) for (const r of m.replies ?? []) see(r.snoozed);
  return soonest;
}

const RANK: Record<ThreadStatus5, number> = Object.fromEntries(THREAD_STATUSES5.map((s, i) => [s, i])) as Record<ThreadStatus5, number>;
/** The most urgent of `a` and `b`. */
export const moreUrgent5 = (a: ThreadStatus5, b: ThreadStatus5): ThreadStatus5 => (RANK[b] < RANK[a] ? b : a);

/** What a message's status counts for its thread: an acknowledged one counts for nothing. */
const COUNTS: Record<MessageStatus5, ThreadStatus5 | null> = { decide: 'decide', read: 'read', wait: 'wait', acknowledged: null };

/**
 * The thread's status and each message's at `now` (ms): the most urgent of its messages, the node's
 * own WIP (any open state) or Done (closed), and `children` (stage 4's roll-up; none now). A thread
 * snoozed now reads no more urgent than Wait. A thread record that holds no conversation here (a
 * merge's or a move's pointer) is Done. Pure.
 */
export function status5Of(t: Status5Thread, now: number, children: readonly ThreadStatus5[] = []): Status5 {
  const messages: Record<string, MessageStatus5> = {};
  const pointer = isPointerThread(t) || !!t.movedTo || !!t.mergedInto;
  let s: ThreadStatus5 = t.closed || pointer ? 'done' : 'wip';
  if (!pointer) for (const { key, item } of statusItemsOf(t)) {
    const m = messageStatus(item, now);
    if (key) messages[key] = m;
    const c = COUNTS[m];
    if (c) s = moreUrgent5(s, c);
  }
  for (const c of children) s = moreUrgent5(s, c);
  if (!pointer && snoozedNow(t, now) && RANK[s] < RANK.wait) s = 'wait';
  return { thread: s, messages };
}

/** The thread's status alone (status5Of). Pure. */
export function threadStatus(t: Status5Thread, now: number, children: readonly ThreadStatus5[] = []): ThreadStatus5 {
  return status5Of(t, now, children).thread;
}
