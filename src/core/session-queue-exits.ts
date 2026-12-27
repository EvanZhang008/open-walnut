/**
 * Every row that leaves the session message queue unsent, and every row set aside in it, leaves a
 * step in the delivery ledger (sessions/delivery-ledger.ts, from SESSION_QUEUE_LEFT), told where the
 * queue file is written (session-queue-store.ts persist), so no way out and no park can skip it
 * (2026-11-25, the Reflection VP's audit: 12 messages read `parked` for 31 to 39 hours and 3 `queued`
 * for up to 44 hours, all long gone from the queue; a Discard, a cleanup, a fold or a move took them
 * out and none of those ways wrote a step. 2026-11-26: a host's refusal parked a peer's message and a
 * trigger's reminder, and neither park was in the ledger: only the batch-failure event wrote one).
 *
 * A row that goes from waiting to `parked` is `parked` with its reason (its sender is told:
 * sessions/undelivered-tell.ts), and one put back in line from a park is `queued` again.
 *
 * A row that leaves while `processing` is in its session's hands: its delivery records its own steps
 * (`written`, `read`), so it is not recorded here, unless the way that took it out named its step
 * (noteQueueExit). A row that went to another session's queue (an id that changed, an engine switch
 * through its transit) is recorded `queued` there; a row taken into a transit has not left, and a
 * host hand its host took is the host's to record. Any other row that left is `removed`, with what it was, unless its way
 * out named another step (a retired park: `dropped`; a line the CLI said it took: `read`).
 * Ratchet: tests/core/sessions/delivery-ledger-facts-ratchet.test.ts.
 */
import type { QueuedMessage, QueueStore } from './session-queue-store.js';
import { HOLD_REASONS } from './relay-fates.js';
import { FOLDER_COMING_REASON } from './sessions/folder-gone-words.js';
import type { SessionQueueLeftEvent } from './event-types.js';
import { lostWordsOf, type LostWords } from './sessions/lost-words.js';

/**
 * Where each row was, by id: its session, its status, why it was parked, and `transit` for a row on
 * its way between queues (session-queue-transit.ts: an engine switch's or a host hand's), kept under
 * the session it was taken from. `message`: an agent's
 * words, for their sender when it leaves unsent; never a person's (he may have pasted an envelope).
 */
export type RowPlaces = Map<string, { sid: string; status: QueuedMessage['status']; parkedReason?: string; transit?: 'switch' | 'host'; parkedAt?: string; message?: string }>;

const agentWords = (m: QueuedMessage) => (m.sentBy === 'agent' ? { message: m.message } : {});

export function placesOf(s: QueueStore): RowPlaces {
  const out: RowPlaces = new Map();
  for (const t of Object.values(s.transit ?? {})) {
    for (const m of t.rows ?? []) out.set(m.id, { sid: t.from, status: m.status, transit: t.kind, ...agentWords(m) });
  }
  // A row in a queue is where it is, whatever a transit also names.
  for (const [sid, rows] of Object.entries(s.queues)) {
    for (const m of rows ?? []) {
      out.set(m.id, { sid, status: m.status, ...agentWords(m), ...(m.parkedReason ? { parkedReason: m.parkedReason } : {}), ...(m.parkedAt ? { parkedAt: m.parkedAt } : {}) });
    }
  }
  return out;
}

/** `silent`: the way out says nothing of it (a host giving back a line its leader delivers itself). */
export type ExitStep = 'removed' | 'dropped' | 'read' | 'written' | 'silent';
export type ExitNote = { step: ExitStep; why?: string; via?: string };
export interface QueueExit { step: Exclude<ExitStep, 'silent'> | 'queued' | 'parked'; id: string; sessionId: string; why?: string; via?: string; lost?: LostWords[] }

/** The ledger's `via` of a park that goes by itself: a hold on its own clock (relay-fates.ts HOLD_REASONS), or a wait for a folder Walnut is bringing back. */
export const PARK_WAIT_VIA = 'wait';

/** Steps the way out named, by row id, for the next write that takes the row out. */
const named = new Map<string, ExitNote>();
const NAMED_MAX = 2_000;

/**
 * Called INSIDE the queue mutation that takes `id` out, only for a row it does take out: the step the
 * ledger records for it. A note for a row the write left in place is forgotten after that write.
 */
export function noteQueueExit(id: string, step: ExitStep, opts?: { why?: string; via?: string }): void {
  if (named.size >= NAMED_MAX) named.clear();
  named.set(id, { step, ...(opts?.why ? { why: opts.why.slice(0, 200) } : {}), ...(opts?.via ? { via: opts.via } : {}) });
}

/** The exits between two states of the store (before a write, after it). Pure but for the named steps it consumes. */
export function exitsBetween(was: RowPlaces, now: QueueStore): QueueExit[] {
  const after = placesOf(now);
  const out: QueueExit[] = [];
  for (const [id, before] of was) {
    const at = after.get(id);
    if (at) {
      // Into a transit is not an exit; out of one, or straight, into another session's queue is a move.
      if (!at.transit && at.sid !== before.sid) out.push({ step: 'queued', id, sessionId: at.sid, why: `moved from session ${before.sid}` });
      else if (!at.transit && !before.transit) {
        const step = parkStep(before, at);
        if (step) out.push({ ...step, id, sessionId: at.sid });
      }
      continue;
    }
    const step = named.get(id);
    named.delete(id);
    if (step?.step === 'silent') continue;
    // In its delivery's hands, or a host hand its host took (the host records its steps): not an exit here.
    if (!step && (before.status === 'processing' || before.transit === 'host')) continue;
    const what = before.status === 'parked' && before.parkedReason ? `parked: ${before.parkedReason}` : before.status;
    const left = step?.step ?? 'removed';
    // Out unsent: who sent it and its words go with the step, as the row is gone (undelivered-tell.ts).
    const lost = left === 'removed' || left === 'dropped' ? lostWordsOf(before.message ?? '') : [];
    out.push({ step: left, id, sessionId: before.sid, why: (step?.why ?? `left the queue unsent (it was ${what})`).slice(0, 200), ...(step?.via ? { via: step.via } : {}), ...(lost.length ? { lost } : {}) });
  }
  // A note for a row this write left where it was (a recheck under the lock kept it) is not for a later write.
  for (const id of [...named.keys()]) if (after.has(id)) named.delete(id);
  return out;
}

/**
 * A row set aside where it is (into `parked`, or parked again for another reason) or put back in line
 * from a park. Any other change of a row that stays is no step here.
 */
function parkStep(
  before: NonNullable<ReturnType<RowPlaces['get']>>, at: NonNullable<ReturnType<RowPlaces['get']>>,
): { step: 'parked' | 'queued'; why: string; via?: string } | null {
  if (at.status === 'parked' && (before.status !== 'parked' || (at.parkedReason ?? '') !== (before.parkedReason ?? '') || at.parkedAt !== before.parkedAt)) {
    // A hold on its own clock goes by itself: `wait` (sessions/undelivered-tell.ts tells it only if it lasts).
    return { step: 'parked', why: (at.parkedReason || 'set aside in its queue').slice(0, 200), ...(HOLD_REASONS.has(at.parkedReason ?? '') || at.parkedReason === FOLDER_COMING_REASON ? { via: PARK_WAIT_VIA } : {}) };
  }
  if (before.status === 'parked' && at.status === 'pending') {
    return { step: 'queued', why: `back in line (it was parked: ${before.parkedReason || 'no reason given'})`.slice(0, 200) };
  }
  return null;
}

/**
 * Tell the exits a write made (after it reached the disk), one event per session. An event, not a
 * ledger write: a host's queue (a host that judges its sessions) reaches its leader's ledger only as
 * a channel fact (session-channel/event-classes.ts). Never throws.
 */
export function recordQueueExits(exits: readonly QueueExit[]): Promise<void> {
  if (exits.length === 0) return Promise.resolve();
  const bySession = new Map<string, SessionQueueLeftEvent>();
  for (const e of exits) {
    const ev = bySession.get(e.sessionId) ?? { sessionId: e.sessionId, messageIds: [], exits: {} };
    ev.messageIds.push(e.id);
    ev.exits[e.id] = { step: e.step, ...(e.why ? { why: e.why } : {}), ...(e.via ? { via: e.via } : {}), ...(e.lost ? { lost: e.lost } : {}) };
    bySession.set(e.sessionId, ev);
  }
  // Resolves once every event is out: the queue's write resolves its callers after that, so a
  // caller's own later event (a batch delivered or failed) never reaches the ledger before these.
  return import('./event-bus.js').then(({ bus, EventNames }) => {
    for (const ev of bySession.values()) {
      try { bus.emit(EventNames.SESSION_QUEUE_LEFT, ev, ['main-ai'], { source: 'session-queue' }); } catch { /* best effort */ }
    }
  }).catch(() => {});
}

export function _resetQueueExitsForTesting(): void {
  named.clear();
}
