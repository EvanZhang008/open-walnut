/**
 * PRIMARY: what became of each phone message the companion relayed into this
 * Mac's queue. Kept INSIDE the queue file (session-message-queue.ts), so a row
 * and its fate always change in the same write.
 *
 * Why the same write (gate r2, M3 and M4): with the fates in a file of their
 * own, a crash between the two writes left a lie behind. Either the queue took
 * a message and the fates never heard of it (a later "not received" let the
 * companion deliver it again by the host's direct path: two turns), or a
 * withdraw removed the row and died before the fates changed (a later
 * "delivered" for a message that never ran: a lost message). One write has no
 * such point.
 *
 * Fates (id -> [fate, ms]; at most MAX_FATES ids, each kept FATE_HORIZON_MS):
 *  - 'taken':     this queue took it. Its row is here, or it ran.
 *  - 'removed':   a person removed its row here before it ran.
 *  - 'withdrawn': the companion asked for it back and its pending row was
 *                 removed. The companion delivers it another way.
 *  - 'fenced':    the companion asked about an id this queue never took. A relay
 *                 of it that arrives later (a frame still on its way) is refused,
 *                 because the companion delivers it another way.
 * 'withdrawn' and 'fenced' are FENCES: a relay of that id is never taken again
 * (gate r2, B1: a late frame used to become a second delivery).
 */

import { MAC_PROBE_AFTER_MS } from './leader/mac-heard.js';

export type RelayFate = 'taken' | 'removed' | 'withdrawn' | 'fenced';
/** What became of an id and when; a third entry marks a 'removed' one a person gave up (their Discard, or a Stop that gave the words back). */
export type RelayFates = Record<string, [RelayFate, number] | [RelayFate, number, 'discarded']>;

/**
 * The companion's answer for one message (mobile-relay-ledger.ts):
 *  - 'withdrawn' / 'not-received': this queue will not deliver it; the companion may.
 *  - 'delivering': its row is being delivered right now, or went back to the
 *                  queue while its line may be in a CLI (only this Mac resends it).
 *  - 'delivered':  it ran here.
 *  - 'removed':    a person removed it here; it will not run anywhere.
 *  - 'behind':     an earlier message of the session is still queued here, so
 *                  nothing may deliver this one yet (it would overtake that one).
 *  - 'stopped':    a stop on this Mac parked its row: it never runs, by any path.
 *  - 'parked':     its row is parked here for another reason (a delivery that
 *                  cannot succeed); a person retries or discards it here, so
 *                  nothing else may deliver it.
 * A parked row is never given back (gate r3, M7): handed to the companion, it
 * went by the host's direct path and ran past the stop that parked it. An older
 * companion reads the two new answers as "wait", which is safe.
 */
export type WithdrawState =
  | 'withdrawn' | 'not-received' | 'delivering' | 'delivered' | 'removed' | 'behind' | 'stopped' | 'parked';

/** Why a stop parks a pending row (session-message-queue.ts markProcessing). */
export const STOP_PARKED_REASON = 'Session stopped by user; retry explicitly to send';
/**
 * Why a row whose turn was cancelled before it ran is set aside when the cancel was not a
 * person's Stop (an engine switch, a lane drain, a send-now interrupt): Walnut sends it again by
 * itself (core/sessions/delivery-retry.ts). A person's Stop moved the session's stop fence, so
 * a row it cancelled is still left for their Retry.
 */
export const CANCELLED_UNRUN_REASON = 'Not delivered yet: the turn it was going to was cancelled before it ran. Walnut sends it again by itself.';

/** Why a message a person lined up for after the running turn waits (core/sessions/queue-after-turn.ts). */
/** Rows a start death holds until restart recovery starts the session again (session-queue-park.ts holdForStartRecovery). */
export const START_RECOVERY_HELD_REASON = 'Waiting for Walnut to start the session again: its process ended before it read this message';

export const AFTER_TURN_REASON = 'Waiting for the running turn to finish';

/** Why a message waits on a session its task is moving away from (never auto-delivered while parked; sessions/engine-switch-io.ts). */
export const MOVE_HELD_REASON = 'Held while its task moves to another host';
/** The same hold when the task stays on its host: another engine or folder, or a new start from a brief (sessions/switch-flight.ts switchHeldReason picks). */
export const SWITCH_HELD_REASON = 'Held until its task\'s new session is ready';
/** Why a message waits while a person changes its words in its queued bubble (sessions/edit-hold.ts). */
export const EDIT_HELD_REASON = 'Held while you edit it';
/** Whether a parked row waits for its task's next session, on this host or another: the one test of either reason. */
export function heldForNextSession(reason: string | undefined): boolean {
  return reason === MOVE_HELD_REASON || reason === SWITCH_HELD_REASON;
}

/** Why a message that can wait is held for an idle session whose prompt cache expired (core/sessions/cold-hold.ts). */
export const COLD_HOLD_REASON = 'Held for the session\'s next wake: it is idle and its prompt cache has expired';

/** Why a message waits in a session a person stopped: it goes in with their next words (core/sessions/person-stop.ts). */
export const PERSON_STOP_REASON = 'Held: you stopped this session. It goes in with your next message';

/**
 * Why a message a person removed or reworded while the primary was away waits: the change is not made yet, and until it is no
 * clock may send the old words (core/offline-merge/apply-session-act.ts takes it out, or puts the new words in line).
 */
export const CHANGE_WAITS_REASON = 'Not sent: you changed this message while your Mac was away, and the change is still being made. Walnut goes on by itself.';

/**
 * The parks that are holds on their own clock: the row goes by itself when that clears (a turn's
 * end, a cold session's wake, a restart's recovery, a move's end, a person's word after their Stop, a change of theirs made, an edit's end), never a failure. The delivery
 * ledger marks such a park `via: wait` (session-queue-exits.ts), and its sender is told only if it
 * still waits long after (sessions/undelivered-tell.ts WAIT_TELL_MS).
 */
export const HOLD_REASONS: ReadonlySet<string> = new Set([COLD_HOLD_REASON, AFTER_TURN_REASON, START_RECOVERY_HELD_REASON, MOVE_HELD_REASON, SWITCH_HELD_REASON, PERSON_STOP_REASON, CHANGE_WAITS_REASON, EDIT_HELD_REASON]);

/** The slice of the queue store the fates work on. */
export interface FateStore {
  queues: Record<string, Array<{ id: string; status: string; parkedReason?: string; lineInDoubt?: true }>>;
  relay?: RelayFates;
  reworded?: RewordedRelays;
  transit?: Record<string, { rows: Array<{ id: string }> }>;
}

/** Message id -> [the new words, ms, who edited it (RowCaller `by`; absent: the person, or an older record)]: an edit made while this Mac was away, before its message came here. */
export type RewordedRelays = Record<string, [string, number, string?]>;
export const MAX_REWORDED = 200;

/** The words a relayed message that arrives now goes in, when it was edited before it came, and by whom. */
export function rewordedTo(s: FateStore, id: string, now = Date.now()): { text: string; by?: string } | undefined {
  const entry = s.reworded?.[id];
  return entry && now - entry[1] <= FATE_HORIZON_MS ? { text: entry[0], ...(entry[2] ? { by: entry[2] } : {}) } : undefined;
}

function forgetReworded(s: FateStore, id: string): void {
  if (!s.reworded) return;
  delete s.reworded[id];
  if (Object.keys(s.reworded).length === 0) delete s.reworded;
}

/**
 * A change, made through the companion, of a message no row of the session's queue holds:
 *   'row'      one holds it after all, or is on its way between queues: look again
 *   'moved'    another session's queue holds it (its task went on there): this change does not reach it
 *   'kept'     a copy that arrives later is not taken (removed), or goes in its new words (edited)
 *   'unknown'  an edit of a message no relay brings: nothing later can carry the new words
 *   a fate     this queue settled that id before (above)
 */
export function settleAbsent(s: FateStore, sessionId: string, id: string, change: { remove: true } | { text: string; by?: string }, now = Date.now()): 'row' | 'moved' | 'kept' | 'unknown' | RelayFate {
  if (s.queues[sessionId]?.some((m) => m.id === id) || Object.values(s.transit ?? {}).some((t) => t.rows.some((r) => r.id === id))) return 'row';
  if (Object.values(s.queues).some((q) => q.some((m) => m.id === id))) return 'moved';
  const fate = fateOf(s, id, now);
  if (fate !== undefined) return fate;
  if ('remove' in change) {
    forgetReworded(s, id);
    setFate(s, id, 'removed', now, 'discarded');
    return 'kept';
  }
  if (!isPhoneMessageId(id)) return 'unknown';
  noteReworded(s, id, change.text, now, change.by);
  return 'kept';
}

/** Keep the newest words of a relayed message: also after its row is stored, for a relay of it that comes again. */
export function noteReworded(s: FateStore, id: string, text: string, now = Date.now(), by?: string): void {
  const { [id]: _before, ...rest } = s.reworded ?? {};
  const live = Object.entries(rest).filter(([, [, at]]) => now - at <= FATE_HORIZON_MS);
  s.reworded = Object.fromEntries([...live, [id, by ? [text, now, by] : [text, now]] as [string, [string, number, string?]]].slice(-MAX_REWORDED));
}

export const MAX_FATES = 2000;
/**
 * Trigger fire message ids (providers/trigger-check-core.ts fireMessageId) the queue took once (onceById, with the
 * leader switch's automatic takeover on): a fire delivered again after a restart or a takeover queues nothing.
 * About 55 bytes each in the queue file, so at most about 55 KB, each kept FATE_HORIZON_MS.
 */
export const MAX_TRIGGER_FATES = 1000;
const TRIGGER_FIRE_ID = /^qm-trigger-/;

/** A trigger fire's message id (one fireMessageId minted). */
export function isTriggerFireMessageId(id: string): boolean {
  return TRIGGER_FIRE_ID.test(id);
}
/** The companion's own horizon (send-outcomes.ts SEND_HORIZON_MS). */
export const FATE_HORIZON_MS = 24 * 60 * 60_000;

/** Ids the phone relay mints (session-stream-v1.ts); a delivered one counts as taken. */
const MOBILE_ID = /^qm-mobile-/;

/** A phone message id (one a companion may ask about), whether or not a fate was recorded for it. */
export function isPhoneMessageId(id: string): boolean {
  return MOBILE_ID.test(id);
}

export function isRelayFence(fate: RelayFate | undefined): boolean {
  return fate === 'withdrawn' || fate === 'fenced';
}

export function fateOf(s: FateStore, id: string, now = Date.now()): RelayFate | undefined {
  const entry = s.relay?.[id];
  if (!entry || now - entry[1] > FATE_HORIZON_MS) return undefined;
  return entry[0];
}

/** A person gave up this message before it ran: no later copy of it, whichever way it comes, may run. */
export function givenUpByPerson(s: FateStore, id: string, now = Date.now()): boolean {
  return fateOf(s, id, now) === 'removed' && s.relay?.[id]?.[2] === 'discarded';
}

/** Record a fate (newest last, so the oldest is dropped first). */
export function setFate(s: FateStore, id: string, fate: RelayFate, now = Date.now(), by?: 'discarded'): void {
  const relay = (s.relay ??= {});
  delete relay[id];
  relay[id] = by ? [fate, now, by] : [fate, now];
  pruneFates(s, now);
}

export function pruneFates(s: FateStore, now = Date.now()): void {
  const relay = s.relay;
  if (!relay) return;
  const ids = Object.keys(relay);
  // Trigger fire ids have a cap of their own: a busy trigger never pushes a phone fate out, nor the other way round.
  const triggers = ids.filter(isTriggerFireMessageId).length;
  let overTrigger = triggers - MAX_TRIGGER_FATES;
  let overOther = ids.length - triggers - MAX_FATES;
  for (const id of ids) {
    const trigger = isTriggerFireMessageId(id);
    const over = trigger ? overTrigger > 0 : overOther > 0;
    if (over || now - relay[id][1] > FATE_HORIZON_MS) {
      delete relay[id];
      if (trigger) overTrigger--;
      else overOther--;
    }
  }
}

/**
 * Rows a delivery just removed (removeProcessed): a phone message among them
 * ran here. Recorded in the same write, so it holds for an id whose enqueue
 * predates the fates as well.
 */
export function noteDelivered(s: FateStore, rows: Array<{ id: string }>, now = Date.now()): void {
  for (const row of rows) {
    const fate = fateOf(s, row.id, now);
    if (fate === 'taken' || (fate === undefined && MOBILE_ID.test(row.id))) setFate(s, row.id, 'taken', now);
  }
}

/** Is a row of the session that may still run ahead of `beforeIndex` (all of the queue when absent)? */
function earlierQueued(queue: Array<{ status: string }>, beforeIndex = queue.length): boolean {
  for (let i = 0; i < beforeIndex; i++) {
    if (queue[i].status === 'pending' || queue[i].status === 'processing') return true;
  }
  return false;
}

/**
 * The companion's question for one relayed message, answered and recorded in
 * one write (the caller holds the queue's lock). The row is looked for in every
 * session's queue (a migration moves rows between session ids).
 */
export function withdrawIn(s: FateStore, sessionId: string, id: string, now = Date.now()): WithdrawState {
  const order = [sessionId, ...Object.keys(s.queues).filter((k) => k !== sessionId)];
  for (const key of order) {
    const queue = s.queues[key];
    const at = queue?.findIndex((m) => m.id === id) ?? -1;
    if (!queue || at === -1) continue;
    if (queue[at].status === 'processing') return 'delivering';
    if (queue[at].status === 'parked') return queue[at].parkedReason === STOP_PARKED_REASON ? 'stopped' : 'parked';
    // Its line may be in a CLI already: only a resend under the same uuid may deliver it.
    if (queue[at].lineInDoubt) return 'delivering';
    if (earlierQueued(queue, at)) return 'behind';
    queue.splice(at, 1);
    if (queue.length === 0) delete s.queues[key];
    setFate(s, id, 'withdrawn', now);
    return 'withdrawn';
  }
  switch (fateOf(s, id, now)) {
    case 'taken': return 'delivered';
    case 'removed': return 'removed';
    case 'withdrawn': return 'withdrawn';
    case 'fenced': return 'not-received';
    default: break;
  }
  // Never seen here. An earlier message of the session still queued here must
  // go first; the id stays unfenced, so a relay of it later queues behind it.
  const own = s.queues[sessionId];
  if (own && earlierQueued(own)) return 'behind';
  setFate(s, id, 'fenced', now);
  return 'not-received';
}

/**
 * The companion could deliver a fenced id no other way and gives it back (its own disk says relay-only first):
 * the fence goes, so the next relay is taken. 'open': no fence stands. Any other fate stays: it ran, or a person removed it.
 */
export function retakeIn(s: FateStore, id: string, now = Date.now()): 'open' | RelayFate {
  const fate = fateOf(s, id, now);
  if (fate !== undefined && !isRelayFence(fate)) return fate;
  if (s.relay) delete s.relay[id];
  return 'open';
}

/**
 * When a relayed row now being handed out was sent (QueuedMessage.relayedAt), until its session's host
 * was asked about it (providers/taken-on-host.ts). The row itself loses the field in the write that
 * hands it out: once this server may have written the line, a delivery marker on the host can be its
 * own, which proves nothing (providers/line-fate-core.ts), so a redelivery never asks. A row given back
 * unwritten and unasked gets it back (session-queue-lines.ts unmarkUnwritten).
 */
const handedOut = new Map<string, { at: number; offered?: true }>();

export function noteRelayedHandOut(rows: ReadonlyArray<{ id: string; relayedAt?: number; offered?: true; ownLine?: true }>, now = Date.now()): void {
  for (const row of rows) {
    if (row.relayedAt === undefined) continue;
    if (goesAlone(row, now)) row.ownLine = true;
    handedOut.set(row.id, { at: row.relayedAt, ...(row.offered ? { offered: true } : {}) });
    delete row.relayedAt;
    delete row.offered;
  }
}

/** Sent this long ago and not handed out yet: the companion may have taken another road with it meanwhile. */
export function waitedForAnotherRoad(sentAt: number, now = Date.now()): boolean {
  return now - sentAt > MAC_PROBE_AFTER_MS;
}

/**
 * The row may have reached its session another way: a phone message the companion relayed that did not go out at once,
 * or a held send its host offered to it (asOffered, whose time is 0). It is a line of its own for good. The other road
 * writes that one message under the uuid of its id (providers/batch-uuid.ts lineUuidFor), so the host knows the line
 * whenever it comes again: after an ask nobody answered, and after a restart between the hand-out and the answer. In
 * one line with another row it has a uuid no host knows, and runs twice. A phone message handed out at once went no
 * other way, and joins the rows beside it as any row does.
 */
export function goesAlone(row: { relayedAt?: number; ownLine?: true }, now = Date.now()): boolean {
  return row.ownLine === true || (row.relayedAt !== undefined && waitedForAnotherRoad(row.relayedAt, now));
}

export function relayedAtOf(id: string): number | undefined {
  return handedOut.get(id)?.at;
}

/** The row is a held send its host offered to the companion (asOffered), not a phone message. */
export function wasOffered(id: string): boolean {
  return handedOut.get(id)?.offered === true;
}

/** What a row given back unwritten and unasked gets back (session-queue-lines.ts unmarkUnwritten). */
export function relayMarksOf(id: string): { relayedAt?: number; offered?: true } {
  const h = handedOut.get(id);
  return h ? { relayedAt: h.at, ...(h.offered ? { offered: true as const } : {}) } : {};
}

/** The message ids of held sends being replayed now that may have reached their target already. */
const offered = new Set<string>();

/**
 * Run `fn`, the drain's replay of a held send whose host offered it to the companion and got no clear answer
 * (the record's `offeredAt`, providers/held-sends-core.ts): its row goes the way of a relayed message, so the
 * target's host is asked for its id before this server's first write.
 */
export async function asOffered<T>(id: unknown, fn: () => Promise<T>): Promise<T> {
  if (typeof id !== 'string' || !id || offered.has(id)) return fn();
  offered.add(id);
  try { return await fn(); } finally { offered.delete(id); }
}

export function offeredNow(id: string | undefined): boolean {
  return id !== undefined && offered.has(id);
}

export function forgetRelayedHandOut(ids: readonly string[]): void {
  for (const id of ids) handedOut.delete(id);
}
