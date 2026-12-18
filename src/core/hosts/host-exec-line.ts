/**
 * host_exec's line: the calls waiting at a full cap (host-exec-slots.ts) get its places in the order
 * they came, and a call the line could not serve in its time is told when its place comes.
 *
 * 2026-12-18: one task's subagents called host_exec at once at its own full four (cap=task); each
 * call waited 20 s on the server, was refused, and its agent sent it again 15 to 20 s later, so the
 * refusals came in rounds: 810 in a day (192 the day before). Whichever waiter looked first after a
 * place freed took it, a new call as often as one that had waited, and the refusal said only "try
 * again in a few minutes". Now:
 *
 *   - every call at a full cap takes a ticket; an in-cap place goes to the earliest ticket waiting at
 *     that cap, never to a later call (the places beside a cap, placeFor, are no one's turn: short
 *     and quick runs still go beside long ones);
 *   - a call whose deadline is known waits in the line for most of it (host-exec.ts takeSlot), so a
 *     burst is served as the holders end, each call answered once;
 *   - a call refused when its wait ran out gets `retryAfterMs`: when its turn comes, worked out from
 *     the deadlines of the runs that hold the cap and of the calls ahead of it in the line. Holders
 *     end by their deadlines, so a caller that comes back no sooner finds its place (unless new
 *     calls of another caller came ahead of it in a shared cap, or the projection was capped);
 *   - a refused call's ticket stays in the line for RESEND_GAP_MS, so the host's gateway asking it
 *     again a second later (gateway-core.ts busyRelayAgainMs) keeps its turn. The caller's next call
 *     takes it, whichever job id it carries: a caller's own turns are all the same to it.
 *
 * Only this module takes a new place (a pending run in `running`); host-exec.ts confirms or
 * adopts one (host-exec-slots.ts confirmPlace, adoptRun). Ratchet: tests/core/hosts/host-exec-line-ratchet.test.ts.
 */
import { besideMarks, capSize, inCapOf, placeFor, running, slotFreed, type Cap, type Place } from './host-exec-slots.js'

/** How long a refused call's turn waits for the same caller to ask again (the gateway asks 1 s later). */
export const RESEND_GAP_MS = 3_000
/** The longest wait a refusal names: past it, the runs ahead are long ones whose deadlines say little. */
export const RETRY_AFTER_MAX_MS = 30 * 60_000
const RETRY_AFTER_MIN_MS = 1_000

interface Ticket {
  seq: number; owner: string; host: string; waitOnly: boolean
  /** How long its run holds a place once it has one (its deadline and the reply margin). */
  runMs: number
  /** The cap it last waited at (keyOf), or null before it met a full one. */
  waitsAt: string | null
  /** A refused call's turn, kept until then for its caller's next ask. */
  heldUntil?: number
}

const line: Ticket[] = []
let seq = 0

const keyOf = (cap: Cap, owner: string, host: string): string => cap === 'task' ? `task\u0000${owner}` : `${cap}\u0000${host}`

function leave(t: Ticket): void {
  const i = line.indexOf(t)
  if (i >= 0) line.splice(i, 1)
}

function dropExpired(now: number): void {
  for (const t of [...line]) if (t.heldUntil !== undefined && t.heldUntil <= now) leave(t)
}

/** A call's ticket: the caller's own refused turn when one is still kept for it, else a new one at the end. */
function join(owner: string, host: string, waitOnly: boolean, runMs: number): Ticket {
  dropExpired(Date.now())
  const taskKey = keyOf('task', owner, host)
  const kept = line.find((t) => t.heldUntil !== undefined && t.owner === owner && (t.waitsAt === taskKey || (t.host === host && t.waitOnly === waitOnly)))
  if (kept) {
    Object.assign(kept, { host, waitOnly, runMs, heldUntil: undefined })
    return kept
  }
  const t: Ticket = { seq: ++seq, owner, host, waitOnly, runMs, waitsAt: null }
  line.push(t)
  return t
}

/** The tickets before `t` that wait at `key`, in the order they came. */
function ahead(t: Ticket, key: string): Ticket[] {
  return line.filter((o) => o !== t && o.seq < t.seq && o.waitsAt === key)
}

/** The caps a place takes one of its own places in (not the ones it goes beside). */
function inCapKeys(p: Place, owner: string, host: string, waitOnly: boolean): Array<[Cap, string]> {
  const out: Array<[Cap, string]> = []
  if (!p.besideTask) out.push(['task', keyOf('task', owner, host)])
  if (waitOnly) out.push(['host-waits', keyOf('host-waits', owner, host)])
  else if (!p.besideHost) out.push(['host', keyOf('host', owner, host)])
  return out
}

/** Where `t`'s run goes now, or the cap it waits at: placeFor, and an in-cap place only when no earlier ticket waits for it. */
function placeInLine(t: Ticket, short: boolean, quick: boolean): Place | Cap {
  dropExpired(Date.now())
  const place = placeFor(t.owner, t.host, t.waitOnly, short, quick)
  if (typeof place === 'string') { t.waitsAt = keyOf(place, t.owner, t.host); return place }
  for (const [cap, key] of inCapKeys(place, t.owner, t.host, t.waitOnly)) {
    if (ahead(t, key).length) { t.waitsAt = key; return cap }
  }
  // A place: the call leaves the line, or keeps its turn through the look a place beside needs first.
  return place
}

/**
 * When `t`'s turn at `cap` comes, at the latest: the places in the cap free by their runs'
 * deadlines, each ticket ahead of it takes the first that frees and holds it for its own run, and
 * `t` gets the next one. A run still being started frees by its start and its run (runMs).
 */
function turnAt(t: Ticket, cap: Cap, now: number): { at: number; capped: boolean } {
  const fills = inCapOf(cap, t.owner, t.host)
  const frees: number[] = []
  for (const r of running.values()) {
    if (r.until < now || !fills(r, now)) continue
    frees.push(r.pending && r.runMs !== undefined ? Math.max(r.at, now) + r.runMs : r.until)
  }
  frees.sort((a, b) => a - b)
  // Over full (quick runs past their time beside): the first ends only bring it down to its size.
  const size = capSize(cap)
  if (frees.length > size) frees.splice(0, frees.length - size)
  // A place free now (kept for a ticket ahead) is one that frees now.
  while (frees.length < size) frees.unshift(now)
  for (const o of ahead(t, keyOf(cap, t.owner, t.host))) {
    const start = Math.max(now, frees.shift()!)
    const end = start + o.runMs
    const i = frees.findIndex((f) => f > end)
    frees.splice(i < 0 ? frees.length : i, 0, end)
  }
  const at = Math.max(now, frees[0])
  const capped = at - now > RETRY_AFTER_MAX_MS
  return { at: capped ? now + RETRY_AFTER_MAX_MS : at, capped }
}

export interface LineCall {
  jobId: string; taskId: string; owner: string; host: string
  waitOnly: boolean; short: boolean; quick: boolean
  /** A foreground run whose call waits for its end (Slot.inCall). */
  inCall: boolean
  /** How long its run holds a place once sent (its deadline and the reply margin). */
  runMs: number
  /** Until when the call may wait in the line. */
  waitUntil: number
  /** How long a place taken for a run not sent yet counts before it is given up (Slot.until). */
  pendingMs: number
}

export interface LineHooks {
  /** A look at the grant and the host's stop before each try: a revoke throws, and the call leaves the line. */
  recheck(): Promise<unknown>
  /** Ask the hosts which runs still go at that cap (a background job nobody read again may have ended). */
  look(full: Cap): Promise<void>
  lookEveryMs: number
  pollMs: number
}

export type LineAnswer =
  | { place: Place; waitedMs: number }
  | { full: Cap; waitedMs: number; retryAfterMs: number; retryCapped: boolean; ahead: number }

/**
 * Wait in the line for a place, until `waitUntil`. A place is taken in the same step as the count
 * (2026-11-04: the count and the slot were apart by a dial, so 16 calls at once all passed a cap of
 * 2), as a pending run under `jobId`. A place beside a full cap is taken only after a look at the
 * hosts found the cap still full. Refused: the cap, and when the call's turn comes (turnAt).
 */
export async function waitInLine(c: LineCall, hooks: LineHooks): Promise<LineAnswer> {
  const t0 = Date.now()
  const ticket = join(c.owner, c.host, c.waitOnly, c.runMs)
  let refreshAt = 0
  let looked = false
  try {
    for (;;) {
      await hooks.recheck()
      const place = placeInLine(ticket, c.short, c.quick)
      if (typeof place === 'object' && (place.full === null || looked)) {
        leave(ticket)
        running.set(c.jobId, { taskId: c.taskId, owner: c.owner, host: c.host, until: Date.now() + c.pendingMs, at: Date.now(), pending: true, waitOnly: c.waitOnly, inCall: c.inCall, runMs: c.runMs, ...besideMarks(place) })
        return { place, waitedMs: Date.now() - t0 }
      }
      // The cap that is full: the one that refuses, or the one a place beside would pass.
      const full = typeof place === 'string' ? place : place.full!
      if (Date.now() >= refreshAt) {
        refreshAt = Date.now() + hooks.lookEveryMs
        await hooks.look(full)
        looked = true
        continue
      }
      const left = c.waitUntil - Date.now()
      if (left <= 0) {
        const now = Date.now()
        const turn = turnAt(ticket, full, now)
        ticket.heldUntil = now + RESEND_GAP_MS
        return { full, waitedMs: now - t0, retryAfterMs: Math.max(RETRY_AFTER_MIN_MS, turn.at - now), retryCapped: turn.capped, ahead: ahead(ticket, keyOf(full, c.owner, c.host)).length }
      }
      await slotFreed(Math.min(left, hooks.pollMs, Math.max(1, refreshAt - Date.now())))
    }
  } catch (err) {
    leave(ticket)
    throw err
  }
}

/** Tests: how many tickets the line holds (waiting or kept for a resend). */
export function lineLengthForTest(): number {
  return line.length
}

/** Tests: an empty line. */
export function resetLineForTest(): void {
  line.length = 0
}
