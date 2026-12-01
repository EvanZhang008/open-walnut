/**
 * Pending triage (2026-12-01, the user, in Threads only: "when i type a chat, it shoud immediately
 * show up ... we creat a thread, also shoudl have a new category, Pending triage", then "put it first
 * in pending triage not in working so messy"). A thread Walnut opened for his chat message and the
 * turn that answers it has not placed yet (its `forNow` mark, core/org/thread-for-now.ts, experiment
 * threads_one_matter) waits in a group of its own at the top of his Threads, never in Working: the
 * agent decides there whether it joins an open thread (it flies into that one) or keeps its own card
 * (it moves to its state's group). The server's groups stay as they are (core/org/thread-groups.ts:
 * it is still the agent's move, counted as Working); this is how the web draws it, and its card's
 * word is this group's (thread-badge.ts). Pure.
 */
import { FOR_NOW_MAX_MS } from '@/components/sessions/hidden-card-lines-model';

export const TRIAGE_LABEL = 'Pending triage';

/**
 * Its `forNow` mark is on and fresh (a mark older than FOR_NOW_MAX_MS is one no turn end cleared),
 * nothing waits on him there, and the agent has not answered on it yet: an answer is the turn that
 * placed it, even while the mark's clearing is still on its way.
 */
export function awaitsTriage(t: { forNow?: string; closed?: unknown; state: string; messages?: readonly { answer?: { at: string } }[] }, now: number = Date.now()): boolean {
  if (t.closed || !t.forNow || t.state === 'needs') return false;
  const at = Date.parse(t.forNow);
  if (!Number.isFinite(at) || now - at >= FOR_NOW_MAX_MS) return false;
  return !(t.messages ?? []).some((m) => m.answer && Date.parse(m.answer.at) >= at);
}

/**
 * A thread of Pending triage the agent joined to another stays where it was this long, as its merged
 * record ("Merged into <the other>"), so he sees where his words went without any fold opening
 * (2026-12-01, the user: "when it is merged with other, just show it in the triagte place and show
 * it for like 1 min, and show it has been merged to xxx without open the in progress").
 */
export const MERGED_SHOWN_MS = 60_000;

/** His message's own thread carries it within this of the thread's making (both stamped by one filing). */
const OPENED_BY_SLACK_MS = 5_000;

type Merged = { id: string; closed?: unknown; mergedInto?: { id: string; at: string }; opener?: unknown; createdAt: string };
type Target = { id: string; messages?: readonly { at: string; via?: string }[] };

/**
 * When a merged record leaves Pending triage (ms), or null when it is none: a thread his chat message
 * opened, joined to another while still waiting to be placed (its forNow mark's life). The record
 * keeps no message (thread-merged-record.ts mergedRecord): the message that opened it is the one in
 * the thread it went into, from his chat, at the record's making. Pure.
 */
export function triageMergeEnds(t: Merged, list: readonly Target[]): number | null {
  if (!t.closed || !t.mergedInto || t.opener) return null;
  const at = Date.parse(t.mergedInto.at);
  const made = Date.parse(t.createdAt);
  if (!Number.isFinite(at) || !Number.isFinite(made) || at - made >= FOR_NOW_MAX_MS) return null;
  const into = list.find((x) => x.id === t.mergedInto!.id);
  const his = (into?.messages ?? []).some((m) => m.via === 'chat' && Math.abs(Date.parse(m.at) - made) <= OPENED_BY_SLACK_MS);
  return his ? at + MERGED_SHOWN_MS : null;
}
