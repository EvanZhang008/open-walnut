/**
 * Where the queue row of his reply on its way is (thread-reply.ts), and how a row of it is taken back.
 *
 * A reply is claimed under one queue row (`delivery.queued`). For a session another host runs and
 * judges (sessions/judge-of.ts), the leader hands an after-turn row to that host with its hold
 * (sessions/handed-holds.ts), so the row is in neither this server's queue nor its settled lines
 * while it waits there, maybe for hours. Before 2026-11-29 the sweep read such a row as lost and sent
 * the reply again under a new row id, three times in one afternoon; each older row went into the
 * session at the end of its turn, and the task read one click of his as four.
 *
 *   in this server's queue (or on its way into one)       here          the claim stands
 *   went out as a line here, or the ledger says
 *     `written`/`read` (an earlier row of it too)          delivered     marked delivered, never sent again
 *   the ledger says `queued`/`parked` on a session
 *     whose queue another host holds                       waits-on-host the claim stands, however old,
 *                                                                        across restarts (the row is mapped
 *                                                                        again for its delivered event)
 *   the ledger says `cancelled` (a Stop handed it back
 *     to the composer)                                     taken-back    dropped, as the live event does
 *   the ledger says `removed`/`failed`/`dropped`           left-unsent   sent again (rows taken back first)
 *   no trail that says where it is: a young claim
 *     mapped here                                          settling      waits for its delivered event
 *   otherwise                                              lost          sent again (rows taken back first)
 *
 * The ledger (sessions/delivery-ledger.ts) is read only for claimed replies whose row is not found
 * here, once a sweep, only the days since the oldest such claim. A reply sent again keeps the ids it
 * was sent under (`delivery.earlierRows`), so a read, a withdrawal or a delivered event of any of them
 * settles it; and before it is sent again every row of it is taken back here and on the host, which
 * must answer: a host that cannot be asked keeps the claim for the next sweep, never a second copy.
 */
import { log } from '../../logging/index.js';
import type { DeliveryState, DeliveryTrail } from '../sessions/delivery-ledger.js';
import type { QueuedMessage } from '../session-queue-store.js';
import type { ThreadDelivery, ThreadMessage } from './threads-model.js';

/** A claim this young whose row left the queue with no step on record waits for its delivered event. */
export const CLAIM_SETTLES_MS = 10 * 60_000;
/** The rows a reply keeps naming (a reply sent this often again is already a fault the log shows). */
const EARLIER_ROWS_MAX = 20;

export type RowPlace = 'here' | 'delivered' | 'waits-on-host' | 'taken-back' | 'left-unsent' | 'settling' | 'lost';

export interface RowFacts {
  /** The row is in this server's queue, or on its way into one (findQueuedMessage). */
  inQueueHere: boolean;
  /** It went out as a line from this server's queue (session-queue-lines.ts wentOutAsLine). */
  wentOutAsLine: boolean;
  /** The ledger's trail of the row: where its steps got it, and whether another host holds its session's queue. */
  trail: { state: DeliveryState; onHost: boolean } | null;
  /** An earlier row of the reply reads `written` or `read` in the ledger. */
  earlierWent: boolean;
  /** This process mapped the row when it queued it (its delivered event is listened for). */
  mappedHere: boolean;
  claimAgeMs: number;
}

/** Where a claimed reply's row is, from the facts the sweep gathered. Pure. */
export function placeOfRow(f: RowFacts): RowPlace {
  if (f.inQueueHere) return 'here';
  if (f.wentOutAsLine) return 'delivered';
  const s = f.trail?.state;
  if (s === 'read' || s === 'written' || f.earlierWent) return 'delivered';
  if ((s === 'queued' || s === 'parked') && f.trail!.onHost) return 'waits-on-host';
  if (s === 'cancelled') return 'taken-back';
  if (s === 'removed' || s === 'failed' || s === 'dropped') return 'left-unsent';
  // No trail, or one that does not say where it is (a row of a session judged here that left this
  // queue with no step: the ledger cannot tell more than the queue).
  if (f.mappedHere && f.claimAgeMs < CLAIM_SETTLES_MS) return 'settling';
  return 'lost';
}

/** A place that sends the reply again. */
export const sendsAgain = (p: RowPlace): boolean => p === 'left-unsent' || p === 'lost';

/** Every queue row the reply was sent under, oldest first. */
export function rowsOf(d: ThreadDelivery | undefined): string[] {
  if (!d) return [];
  return [...new Set([...(d.earlierRows ?? []), ...(d.queued ? [d.queued] : [])])];
}

/** Was the reply sent under row `qm` (now or before)? */
export const carries = (d: ThreadDelivery | undefined, qm: string): boolean => rowsOf(d).includes(qm);

/** The reply back to pending, to be claimed again: the rows it went under stay named (`earlierRows`). */
export function backToPending(d: ThreadDelivery, at: string): ThreadDelivery {
  const earlier = rowsOf(d).slice(-EARLIER_ROWS_MAX);
  return { state: 'pending', at, ...(d.via ? { via: d.via } : {}), ...(d.by ? { by: d.by } : {}), ...(earlier.length ? { earlierRows: earlier } : {}) };
}

/** The ledger's days a claim made at `sinceIso` can span (today included), within its keep. Pure. */
export function ledgerDaysSince(sinceIso: string, nowMs: number, keepDays: number): number {
  const since = Date.parse(sinceIso);
  if (!Number.isFinite(since)) return keepDays;
  const day = (ms: number) => Math.floor(ms / 86_400_000);
  return Math.max(1, Math.min(keepDays, day(nowMs) - day(since) + 1));
}

/** The ledger's trails of these rows, read from the day of `sinceIso` on (async, chunked: never a long parse on the loop). */
export async function ledgerTrailsOf(ids: ReadonlySet<string>, sinceIso: string, nowMs = Date.now()): Promise<Map<string, DeliveryTrail>> {
  if (!ids.size) return new Map();
  const { DELIVERY_KEEP_DAYS, readDeliveryLines, trailsOf } = await import('../sessions/delivery-ledger.js');
  const lines = (await readDeliveryLines(ledgerDaysSince(sinceIso, nowMs, DELIVERY_KEEP_DAYS), nowMs))
    .filter((l) => (!!l.id && ids.has(l.id)) || !!l.ids?.some((x) => ids.has(x)));
  return new Map(trailsOf(lines).filter((t) => ids.has(t.id)).map((t) => [t.id, t] as const));
}

/** A trail as the rule reads it: its state, and whether another host holds its session's queue. */
export async function trailFact(t: DeliveryTrail | undefined): Promise<RowFacts['trail']> {
  if (!t) return null;
  const { judgingHostOf } = await import('../sessions/judge-of.js');
  return { state: t.state, onHost: !!t.sessionId && judgingHostOf(t.sessionId) !== null };
}

/**
 * Take back row `qm` from the queue of the host that runs session `sid` (sessions/host-queue-rows.ts
 * discardOnHost). True when that is settled: taken back, not there (already gone, or in its CLI's
 * hands), or no host holds the session's queue; false when the host could not be asked (try again).
 */
export async function withdrawOnHost(sid: string, qm: string): Promise<boolean> {
  try {
    const { discardOnHost } = await import('../sessions/host-queue-rows.js');
    const out = await discardOnHost(sid, qm);
    if (out === true) log.task.info('org thread reply: its row was taken back from the host that runs the session', { sessionId: sid, messageId: qm });
    return true;
  } catch (err) {
    log.task.warn('org thread reply: the host could not take back a row of a reply; asked again at the sweep', { sessionId: sid, messageId: qm, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Take back row `qm` wherever it waits: this server's queue (unless its CLI has it: `processing`), else
 * the host that runs `sid`. `asked`: false when that host could not be asked.
 */
export async function takeBackRow(qm: string, sid: string | undefined): Promise<{ row: QueuedMessage | null; asked: boolean }> {
  const { deleteMessage, findQueuedMessage } = await import('../session-message-queue.js');
  const row = await findQueuedMessage(qm);
  if (row) {
    if (row.status !== 'processing') await deleteMessage(row.sessionId, qm).catch(() => false);
    return { row, asked: true };
  }
  // Not here: the host that runs the session may hold it (a row handed with its hold).
  return { row: null, asked: !sid || await withdrawOnHost(sid, qm) };
}

/**
 * Before a reply is sent again: every row it went under is taken back, here and on the host. False
 * (not sent now, the next sweep tries again) when one is in its CLI's hands here, or a host could not
 * be asked: never a second live row.
 */
export async function takeBackAllRows(rows: readonly string[], sidOf: (qm: string) => string | undefined): Promise<boolean> {
  for (const qm of rows) {
    const { row, asked } = await takeBackRow(qm, sidOf(qm));
    if (!asked || row?.status === 'processing') return false;
  }
  return true;
}

/** Rows seen waiting on a host, logged once each. */
const loggedOnHost = new Set<string>();

/**
 * Place reply `m`, claimed under a row the sweep did not find in this server's queue nor its settled
 * lines. `row`: for `delivered`, the row that went. `ready`: for a place that sends it again, every
 * row of it is taken back (false: not now, the next sweep tries again).
 */
export async function placeUnplaced(m: ThreadMessage, trails: ReadonlyMap<string, DeliveryTrail>, mappedHere: boolean, ownerSid: () => Promise<string | undefined>): Promise<{ place: RowPlace; row?: string; ready?: boolean }> {
  const d = m.delivery!;
  const qm = d.queued;
  const went = (r: string) => trails.get(r)?.state === 'read' || trails.get(r)?.state === 'written';
  const wentEarlier = rowsOf(d).find((r) => r !== qm && went(r));
  const place = placeOfRow({
    inQueueHere: false, wentOutAsLine: false, trail: qm ? await trailFact(trails.get(qm)) : null, earlierWent: !!wentEarlier,
    mappedHere, claimAgeMs: Date.now() - Date.parse(d.at),
  });
  if (place === 'delivered') return { place, row: qm && went(qm) ? qm : wentEarlier ?? qm! };
  if (place === 'waits-on-host' && !loggedOnHost.has(qm!)) {
    if (loggedOnHost.size >= 2_000) loggedOnHost.clear();
    loggedOnHost.add(qm!);
    log.task.info('org thread reply: its row waits in the queue of the host that runs the session; not sent again', { messageId: qm, reply: m.id });
  }
  if (!sendsAgain(place)) return { place };
  const sid = await ownerSid();
  const ready = await takeBackAllRows(rowsOf(d), (r) => trails.get(r)?.sessionId ?? sid);
  if (!ready) log.task.info('org thread reply: not sent again yet, a row of it could not be taken back', { messageId: qm, reply: m.id, place });
  return { place, ready };
}
