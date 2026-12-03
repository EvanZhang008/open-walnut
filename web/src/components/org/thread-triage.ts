/**
 * Pending triage (2026-12-01, the user, in Threads only: "when i type a chat, it shoud immediately
 * show up ... we creat a thread, also shoudl have a new category, Pending triage", then "put it first
 * in pending triage not in working so messy"). A thread Walnut opened for his chat message and the
 * turn that answers it has not placed yet (its `forNow` mark, core/org/thread-for-now.ts, experiment
 * threads_one_matter) waits in a group of its own, never in Working: after the cards for him and
 * before In progress (2026-12-03, the user: "should be after the need before inprogress"). The
 * agent decides there whether it joins an open thread (it flies into that one) or keeps its own card
 * (it moves to its state's group). The server's groups stay as they are (core/org/thread-groups.ts:
 * it is still the agent's move, counted as Working); this is how the web draws it, and its card's
 * word is this group's (thread-badge.ts). Pure.
 */
import { FOR_NOW_MAX_MS } from '@/components/sessions/hidden-card-lines-model';
import { inAcknowledged } from '@open-walnut/thread-groups';

export const TRIAGE_LABEL = 'Pending triage';

/**
 * Its `forNow` mark is on and fresh (a mark older than FOR_NOW_MAX_MS is one no turn end cleared),
 * nothing waits on him there, and the agent has neither answered on it nor written its card yet:
 * either is the agent placing it, even while the mark's clearing is still on its way.
 */
export function awaitsTriage(t: { forNow?: string; closed?: unknown; state: string; replyAt?: string; messages?: readonly { answer?: { at: string } }[] }, now: number = Date.now()): boolean {
  if (t.closed || !t.forNow || t.state === 'needs') return false;
  const at = Date.parse(t.forNow);
  if (!Number.isFinite(at) || now - at >= FOR_NOW_MAX_MS) return false;
  // The agent wrote its card (thread_update reply) since: it placed it, even while its long turn still runs.
  if (t.replyAt && Date.parse(t.replyAt) >= at) return false;
  return !(t.messages ?? []).some((m) => m.answer && Date.parse(m.answer.at) >= at);
}

/**
 * A thread of Pending triage the agent joined to another stays where it was this long, as its merged
 * record ("Merged into <the other>"), so he sees where his words went without any fold opening
 * (2026-12-01, the user: "when it is merged with other, just show it in the triagte place and show
 * it for like 1 min, and show it has been merged to xxx without open the in progress").
 */
export const MERGED_SHOWN_MS = 60_000;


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
  // One filing stamps the thread and his message with the same time (threads-model.ts fileMessage).
  // A thread split out of another keeps its message's time too: what tells it apart is that it was
  // never drawn in Pending triage (wasInTriage, the caller).
  const his = (into?.messages ?? []).some((m) => m.via === 'chat' && Date.parse(m.at) === made);
  return his ? at + MERGED_SHOWN_MS : null;
}

/**
 * He acknowledged it and the AI is still deciding where it goes ("AI is deciding where this goes.",
 * core/org/thread-known.ts inAcknowledged): it waits in Pending triage too, its card saying it was
 * acknowledged, never in In progress (2026-12-01, the user: "why this acked is in inprgess ... good
 * to be in triateed, and then mention it is ackoneldged"). A thread of a task below or one asked in
 * a task is that task's to place. Pure.
 */
export function ackAwaitsPlace(t: Parameters<typeof inAcknowledged>[0] & { owner?: unknown; askedIn?: unknown }, now: number = Date.now()): boolean {
  if (t.owner || t.askedIn || !inAcknowledged(t)) return false;
  // One nobody placed (the fallback never ran: a node or daemon down) goes back to its quiet
  // Acknowledged group, never stays on top for days.
  const at = Date.parse(t.ackedAt ?? '');
  return Number.isFinite(at) && now - at < FOR_NOW_MAX_MS;
}

/**
 * The threads this page drew in Pending triage, and when: a merged record keeps that place only for
 * one that was there. A thread he split out himself and the agent merged back never was, and its
 * record reads the same as one from triage (thread-merged-record.ts keeps no mark; a split thread's
 * createdAt is its message's time). Page memory, never stored.
 */
const seenInTriage = new Map<string, number>();
export function noteInTriage(ids: Iterable<string>, now: number = Date.now()): void {
  for (const id of ids) seenInTriage.set(id, now);
  for (const [id, at] of seenInTriage) if (now - at > FOR_NOW_MAX_MS) seenInTriage.delete(id);
}
export function wasInTriage(id: string): boolean { return seenInTriage.has(id); }
/** Test seam. */
export function resetTriageMemoryForTest(): void { seenInTriage.clear(); }

/** Every thread drawn in Pending triage at `now`: his new subject not placed yet, his Acknowledge not placed yet, a merged record's minute (one that was drawn there). */
export function inPendingTriage(t: Parameters<typeof ackAwaitsPlace>[0] & Parameters<typeof awaitsTriage>[0] & Merged, list: readonly Target[], now: number = Date.now()): boolean {
  return awaitsTriage(t, now) || ackAwaitsPlace(t, now) || (wasInTriage(t.id) && (triageMergeEnds(t, list) ?? 0) > now);
}
