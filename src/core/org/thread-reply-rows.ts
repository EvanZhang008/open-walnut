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
 *   the ledger says `queued`/`parked` on the owner's
 *     current session, whose queue another host holds      waits-on-host the claim stands across restarts
 *                                                                        (the row is mapped again for its
 *                                                                        delivered event); a day on, the
 *                                                                        host is asked once a sweep where
 *                                                                        the row is (`went`: delivered,
 *                                                                        `none`: lost; no answer: stands)
 *   the same on a session that is no longer the owner's
 *     (a move, a new session, a fork)                      session-moved sent again to the current session,
 *                                                                        taken back on the old one first
 *   the ledger says `cancelled` (a Stop handed it back
 *     to the composer), or `removed` by his own Delete      taken-back    dropped, as the live event does
 *   the ledger says `removed`/`failed`/`dropped`           left-unsent   sent again (rows taken back first)
 *   no trail that says where it is: a young claim
 *     mapped here                                          settling      waits for its delivered event
 *   otherwise                                              lost          sent again (rows taken back first)
 *
 * The ledger (sessions/delivery-ledger.ts) is read only for claimed replies whose row is not found
 * here, once a sweep, from the day before the oldest such claim, parsing only what was appended since
 * the last sweep (delivery-ledger-tail.ts). A trail's session is the one its last step names (a row
 * moves with its session). A reply sent again keeps the ids it
 * was sent under (`delivery.earlierRows`), so a read, a withdrawal or a delivered event of any of them
 * settles it; and before it is sent again every row of it is taken back here and on the host, which
 * must answer: a host that cannot be asked keeps the claim for the next sweep, never a second copy.
 */
import { log } from '../../logging/index.js';
import type { DeliveryLine, DeliveryState, DeliveryTrail } from '../sessions/delivery-ledger.js';
import type { QueuedMessage } from '../session-queue-store.js';
import type { ThreadDelivery, ThreadMessage } from './threads-model.js';
import { discardedByPerson } from '../sessions/person-row-guard.js';

/** A claim this young whose row left the queue with no step on record waits for its delivered event. */
export const CLAIM_SETTLES_MS = 10 * 60_000;
/** A claim standing on the host this long has the host asked where its row is. */
export const HOST_CHECK_AFTER_MS = 24 * 3600_000;
/** Every queue row of a reply is minted under this prefix (thread-reply.ts deliverPending). */
export const REPLY_ROW_PREFIX = 'qm-reply-';
/** The rows a reply keeps naming (a reply sent this often again is already a fault the log shows). */
const EARLIER_ROWS_MAX = 20;

export type RowPlace = 'here' | 'delivered' | 'waits-on-host' | 'session-moved' | 'taken-back' | 'left-unsent' | 'settling' | 'lost';

export interface RowFacts {
  /** The row is in this server's queue, or on its way into one (findQueuedMessage). */
  inQueueHere: boolean;
  /** It went out as a line from this server's queue (session-queue-lines.ts wentOutAsLine). */
  wentOutAsLine: boolean;
  /**
   * The ledger's trail of the row: where its steps got it, whether another host holds its session's
   * queue, and whether that session is still the owner's current one.
   */
  trail: { state: DeliveryState; onHost: boolean; current: boolean } | null;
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
  // turn_failed: in the conversation, read again by the next clean turn. Sent again, it would be there twice.
  if (s === 'read' || s === 'turn_failed' || s === 'written' || f.earlierWent) return 'delivered';
  if ((s === 'queued' || s === 'parked') && f.trail!.onHost) return f.trail!.current ? 'waits-on-host' : 'session-moved';
  if (s === 'cancelled') return 'taken-back';
  if (s === 'removed' || s === 'failed' || s === 'dropped') return 'left-unsent';
  // No trail, or one that does not say where it is (a row of a session judged here that left this
  // queue with no step: the ledger cannot tell more than the queue).
  if (f.mappedHere && f.claimAgeMs < CLAIM_SETTLES_MS) return 'settling';
  return 'lost';
}

/** A place that sends the reply again. */
export const sendsAgain = (p: RowPlace): boolean => p === 'left-unsent' || p === 'session-moved' || p === 'lost';

/** A claim waiting on the host has the host asked where its row is once both it and the row's last step are a day old. Pure. */
export const needsHostCheck = (claimAgeMs: number, lastStepAgeMs: number): boolean => claimAgeMs >= HOST_CHECK_AFTER_MS && lastStepAgeMs >= HOST_CHECK_AFTER_MS;

/** The host's answer to where a waiting row is: it went (delivered), it has none (lost), else it still waits. Pure. */
export function placeByHostAnswer(answer: 'queued' | 'went' | 'none' | 'unknown'): RowPlace {
  return answer === 'went' ? 'delivered' : answer === 'none' ? 'lost' : 'waits-on-host';
}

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
  return { state: 'pending', at, ...(d.via ? { via: d.via } : {}), ...(d.by ? { by: d.by } : {}), ...(d.from ? { from: d.from } : {}), ...(d.standIn ? { standIn: d.standIn } : {}), ...(d.seen ? { seen: d.seen } : {}), ...(d.whole ? { whole: d.whole } : {}), ...(earlier.length ? { earlierRows: earlier } : {}) };
}

/** The ledger's days a claim made at `sinceIso` can span (today included), within its keep. Pure. */
export function ledgerDaysSince(sinceIso: string, nowMs: number, keepDays: number): number {
  const since = Date.parse(sinceIso);
  if (!Number.isFinite(since)) return keepDays;
  const day = (ms: number) => Math.floor(ms / 86_400_000);
  return Math.max(1, Math.min(keepDays, day(nowMs) - day(since) + 1));
}

/** Lines about a reply's rows: the only ones the sweep reads (kept by the tail reader). */
const replyLine = (l: DeliveryLine): boolean => !!l.id?.startsWith(REPLY_ROW_PREFIX) || !!l.ids?.some((x) => x.startsWith(REPLY_ROW_PREFIX));
let tail: { read(days: number, nowMs?: number): Promise<DeliveryLine[]> } | null = null;

/**
 * The ledger's trails of these rows, from the day before `sinceIso` on (an earlier row of a reply was
 * claimed before its current claim; review L2), each file parsed only past what an earlier read took
 * (async, chunked: never a long parse on the loop).
 */
export async function ledgerTrailsOf(ids: ReadonlySet<string>, sinceIso: string, nowMs = Date.now()): Promise<Map<string, DeliveryTrail>> {
  if (!ids.size) return new Map();
  const [{ DELIVERY_KEEP_DAYS, trailsOf }, { deliveryLineTail }] = await Promise.all([import('../sessions/delivery-ledger.js'), import('../sessions/delivery-ledger-tail.js')]);
  tail ??= deliveryLineTail(replyLine);
  const lines = (await tail.read(Math.min(DELIVERY_KEEP_DAYS, ledgerDaysSince(sinceIso, nowMs, DELIVERY_KEEP_DAYS) + 1), nowMs))
    .filter((l) => (!!l.id && ids.has(l.id)) || !!l.ids?.some((x) => ids.has(x)));
  return new Map(trailsOf(lines).filter((t) => ids.has(t.id)).map((t) => [t.id, t] as const));
}

/** The session a trail's row is in now: the one its last step names (a row moves with its session). */
export const trailSession = (t: DeliveryTrail | undefined): string | undefined => (t ? [...t.steps].reverse().find((s) => s.sessionId)?.sessionId : undefined);

/** When a trail's last step was written. */
const lastStepAt = (t: DeliveryTrail | undefined): number => Date.parse(t?.steps.at(-1)?.at ?? '') || 0;

/**
 * A trail as the rule reads it: its state, whether another host holds its session's queue, and
 * whether that session is the owner's current one (`ownerSid`; none known, as when its host is out of
 * reach: taken as current, so nothing moves on a guess).
 */
export async function trailFact(t: DeliveryTrail | undefined, ownerSid?: string): Promise<RowFacts['trail']> {
  if (!t) return null;
  const sid = trailSession(t);
  const { judgingHostOf } = await import('../sessions/judge-of.js');
  return { state: t.state, onHost: !!sid && judgingHostOf(sid) !== null, current: !ownerSid || sid === ownerSid };
}

/**
 * Take back row `qm` from the queue of the host that runs session `sid` (sessions/host-queue-rows.ts
 * discardOnHost). Settled (truthy) when taken back (`taken`), or not there (`none`: already gone, or
 * in its CLI's hands, or no host holds the session's queue); false when the host could not be asked
 * (try again). `of`: whose row it is, for the log (a reply's, or the thread check's note).
 */
export async function withdrawOnHost(sid: string, qm: string, of = 'org thread reply'): Promise<'taken' | 'none' | false> {
  try {
    const { discardOnHost } = await import('../sessions/host-queue-rows.js');
    const out = await discardOnHost(sid, qm);
    if (out === true) log.task.info(`${of}: its row was taken back from the host that runs the session`, { sessionId: sid, messageId: qm });
    return out === true ? 'taken' : 'none';
  } catch (err) {
    log.task.warn(`${of}: the host could not take back its row; asked again later`, { sessionId: sid, messageId: qm, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Take back row `qm` wherever it waits: this server's queue (unless its CLI has it: `processing`), else
 * the host that runs `sid`. `asked`: false when that host could not be asked; `taken`: the row was
 * removed before anything read it (here, or on the host).
 */
export async function takeBackRow(qm: string, sid: string | undefined, of?: string): Promise<{ row: QueuedMessage | null; asked: boolean; taken: boolean }> {
  const { deleteMessage, findQueuedMessage } = await import('../session-message-queue.js');
  const row = await findQueuedMessage(qm);
  if (row) {
    const taken = row.status !== 'processing' && await deleteMessage(row.sessionId, qm).catch(() => false);
    return { row, asked: true, taken };
  }
  // Not here: the host that runs the session may hold it (a row handed with its hold).
  const host = sid ? await withdrawOnHost(sid, qm, of) : 'none';
  return { row: null, asked: host !== false, taken: host === 'taken' };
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
  const went = (r: string) => { const s = trails.get(r)?.state; return s === 'read' || s === 'turn_failed' || s === 'written'; };
  const wentEarlier = rowsOf(d).find((r) => r !== qm && went(r));
  const sid = await ownerSid();
  const t = qm ? trails.get(qm) : undefined;
  const now = Date.now();
  let place = placeOfRow({
    inQueueHere: false, wentOutAsLine: false, trail: await trailFact(t, sid), earlierWent: !!wentEarlier,
    mappedHere, claimAgeMs: now - Date.parse(d.at),
  });
  // He deleted that row himself (sessions/person-row-guard.ts): taken back, as a Stop's hand-back, never sent again.
  // Any step of his removal counts: the host's own `removed` of that row may be written after the leader's.
  if (place === 'left-unsent' && t?.steps.some((s) => s.step === 'removed' && discardedByPerson(s.why))) place = 'taken-back';
  // A day on the host: the host says where the row is (read only; no answer changes nothing).
  if (place === 'waits-on-host' && needsHostCheck(now - Date.parse(d.at), now - lastStepAt(t))) {
    const { hostRowOf } = await import('../sessions/host-queue-rows.js');
    const answer = await hostRowOf(trailSession(t)!, qm!);
    place = placeByHostAnswer(answer);
    log.task.info('org thread reply: a day on the host, the host was asked where its row is', { messageId: qm, reply: m.id, answer, place });
    if (place === 'delivered') return { place, row: qm! };
  }
  if (place === 'delivered') return { place, row: qm && went(qm) ? qm : wentEarlier ?? qm! };
  if (place === 'waits-on-host' && !loggedOnHost.has(qm!)) {
    if (loggedOnHost.size >= 2_000) loggedOnHost.clear();
    loggedOnHost.add(qm!);
    log.task.info('org thread reply: its row waits in the queue of the host that runs the session; not sent again', { messageId: qm, reply: m.id });
  }
  if (!sendsAgain(place)) return { place };
  // Each row taken back on the session it is in now (its trail's last), else the owner's.
  const ready = await takeBackAllRows(rowsOf(d), (r) => trailSession(trails.get(r)) ?? sid);
  if (!ready) log.task.info('org thread reply: not sent again yet, a row of it could not be taken back', { messageId: qm, reply: m.id, place });
  return { place, ready };
}
