/**
 * host_exec's line: the calls waiting at a full cap (host-exec-slots.ts) get its places in the order
 * they came, and a call the line could not serve in its time is told when to send it again.
 *
 * 2026-12-18: one task's subagents called host_exec at once at its own full four (cap=task); each
 * call waited 20 s on the server, was refused, and its agent sent it again 15 to 20 s later, so the
 * refusals came in rounds: 810 in a day (192 the day before). Whichever waiter looked first after a
 * place freed took it, a new call as often as one that had waited, and the refusal said only "try
 * again in a few minutes". Now:
 *
 *   - every call at a full cap takes a ticket; an in-cap place goes to the earliest live ticket
 *     waiting at that cap, never to a later call (the places beside a cap, placeFor, are no one's
 *     turn: short and quick runs still go beside long ones). A freed place wakes only the earliest
 *     ticket at each cap; the others look again on their own every second;
 *   - a call whose deadline is known waits in the line for most of it (host-exec.ts takeSlot), so a
 *     burst is served as the holders end, each call answered once. A call whose caller went away
 *     (`signal`: the request closed) leaves the line at once and never runs;
 *   - a call refused when its wait ran out gets two times: `retryAfterMs`, when its turn comes at
 *     the latest (every run ahead of it held to its deadline: a caller that comes back no sooner
 *     finds its place, unless new calls of another caller came ahead in a shared cap or the
 *     projection was capped), and `firstRetryMs`, a realistic first try (the median time recent runs
 *     held their places, never later than the worst case). Until its worst case a refused call is
 *     counted in the later calls' (it was told to come back then), and holds no place;
 *   - a refused call that came through a host's gateway (`relayed`) keeps its turn RESEND_GAP_MS
 *     for that same call asked again (`callId`, the op id the gateway resends it under:
 *     gateway-core.ts busyRelayAgainMs). A kept turn never holds a free place from a live waiter.
 *
 * Only this module takes a new place (a pending run in `running`); host-exec.ts confirms or
 * adopts one (host-exec-slots.ts confirmPlace, adoptRun). Ratchet: tests/core/hosts/host-exec-line-ratchet.test.ts.
 */
import { besideMarks, callerScope, capSize, inCapOf, isCallerCap, medianHeldMs, onPlaceFreed, placeFor, running, type Cap, type Place } from './host-exec-slots.js'
import { onServerStopping } from '../server-stopping.js'

/** How long a relayed refused call's turn waits for its gateway to ask it again (it asks 1 s later). */
export const RESEND_GAP_MS = 3_000
/** The longest wait a refusal names: past it, the runs ahead are long ones whose deadlines say little. */
export const RETRY_AFTER_MAX_MS = 30 * 60_000
const RETRY_AFTER_MIN_MS = 1_000
/** A realistic first retry: the median hold of recent runs, this when none ended yet, at least FIRST_RETRY_MIN_MS. */
const FIRST_RETRY_DEFAULT_MS = 60_000
const FIRST_RETRY_MIN_MS = 5_000

interface Ticket {
  seq: number; owner: string; host: string; waitOnly: boolean
  /** How long its run holds a place once it has one (its deadline and the reply margin). */
  runMs: number
  /** The cap it last waited at (keyOf), or null before it met a full one. */
  waitsAt: string | null
  /** The call's id as its gateway resends it (the op id), for a kept turn. */
  callId?: string
  /**
   * A refused call, told when its turn comes: counted in the later calls' worst cases until then
   * (it was told to come back then), never holding a place from a live waiter.
   */
  toldUntil?: number
  /** A refused relayed call's turn, kept until then for the same call asked again by its gateway. */
  keptUntil?: number
  /** Wakes its wait (waitTurn), while it waits. */
  wake?: () => void
}

const line: Ticket[] = []
let seq = 0

const keyOf = (cap: Cap, owner: string, host: string): string => `${cap}\u0000${isCallerCap(cap) ? `${owner}\u0000${callerScope(host)}` : host}`
const live = (t: Ticket): boolean => t.toldUntil === undefined

/** A place freed, or a call left the line: the earliest live ticket at each cap looks again (and any not at one yet). */
function wakeHeads(): void {
  const heads = new Map<string, Ticket>()
  for (const t of line) {
    if (!live(t) || !t.wake) continue
    if (t.waitsAt === null) { t.wake(); continue }
    if (!heads.has(t.waitsAt)) heads.set(t.waitsAt, t)
  }
  for (const t of heads.values()) t.wake?.()
}
onPlaceFreed(wakeHeads)
/** Every waiting call looks again now: its recheck says that this server stops (host-exec.ts takeSlot). */
onServerStopping(() => { for (const t of [...line]) t.wake?.() })

function leave(t: Ticket): void {
  const i = line.indexOf(t)
  if (i < 0) return
  line.splice(i, 1)
  // The next ticket at its cap may have its turn now.
  wakeHeads()
}

function dropExpired(now: number): void {
  for (const t of [...line]) if (t.toldUntil !== undefined && t.toldUntil <= now) leave(t)
}

/** A call's ticket: its own kept turn when its gateway asks it again, else a new one at the end. */
function join(c: LineCall): Ticket {
  dropExpired(Date.now())
  const now = Date.now()
  const kept = c.callId ? line.find((t) => t.keptUntil !== undefined && t.keptUntil > now && t.callId === c.callId && t.owner === c.owner) : undefined
  if (kept) {
    Object.assign(kept, { host: c.host, waitOnly: c.waitOnly, runMs: c.runMs, toldUntil: undefined, keptUntil: undefined })
    return kept
  }
  const t: Ticket = { seq: ++seq, owner: c.owner, host: c.host, waitOnly: c.waitOnly, runMs: c.runMs, waitsAt: null, ...(c.callId ? { callId: c.callId } : {}) }
  line.push(t)
  return t
}

/** The live tickets before `t` that wait at `key`, in the order they came: whose turn comes first. */
function ahead(t: Ticket, key: string): Ticket[] {
  return line.filter((o) => o !== t && live(o) && o.seq < t.seq && o.waitsAt === key)
}

/** The caps a place takes one of its own places in (not the ones it goes beside). */
function inCapKeys(p: Place, owner: string, host: string, waitOnly: boolean): Array<[Cap, string]> {
  const caps: Cap[] = waitOnly ? ['task-waits', 'host-waits'] : [...(p.besideTask ? [] : ['task' as const]), ...(p.besideHost ? [] : ['host' as const])]
  return caps.map((cap) => [cap, keyOf(cap, owner, host)])
}

/** Where `t`'s run goes now, or the cap it waits at: placeFor, and an in-cap place only when no earlier live ticket waits for it. */
function placeInLine(t: Ticket, short: boolean, quick: boolean): Place | Cap {
  dropExpired(Date.now())
  const place = placeFor(t.owner, t.host, t.waitOnly, short, quick)
  if (typeof place === 'string') { t.waitsAt = keyOf(place, t.owner, t.host); return place }
  for (const [cap, key] of inCapKeys(place, t.owner, t.host, t.waitOnly)) {
    if (ahead(t, key).length) { t.waitsAt = key; return cap }
  }
  // A place: the call leaves the line, or (a place beside a full cap) looks at the hosts first and
  // keeps the turn it had meanwhile, if any.
  return place
}

/**
 * The tickets ahead of `t` that will take one of `cap`'s places, the calls told to come back
 * included: at its caller's cap, those that wait at it; at a host's, every earlier call on that host
 * for the same kind of run, whichever cap it waits at now (one waiting at its own task's cap needs a
 * place on the host after it).
 */
function aheadFor(t: Ticket, cap: Cap): Ticket[] {
  const key = keyOf(cap, t.owner, t.host)
  return line.filter((o) => o !== t && o.seq < t.seq && o.waitsAt !== null
    && (isCallerCap(cap) ? o.waitsAt === key : o.host === t.host && o.waitOnly === t.waitOnly))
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
  const size = capSize(cap, t.host)
  if (frees.length > size) frees.splice(0, frees.length - size)
  // A place free now is one that frees now.
  while (frees.length < size) frees.unshift(now)
  for (const o of aheadFor(t, cap)) {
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
  /** Aborted when the caller stopped waiting (its request closed): the call leaves the line and nothing runs. */
  signal?: AbortSignal
  /** The call came through a host's gateway, which asks a refused call again under `callId`. */
  relayed?: boolean
  callId?: string
}

export interface LineHooks {
  /** A look at the grant and the host's stop before each try: a revoke, or this server's stop, throws, and the call leaves the line. */
  recheck(): Promise<unknown>
  /** Ask the hosts which runs still go at that cap (a background job nobody read again may have ended). */
  look(full: Cap): Promise<void>
  lookEveryMs: number
  pollMs: number
}

/** A place; a refusal with when to try again; or `left`: the caller stopped waiting, and nothing was started. */
export type LineAnswer =
  | { place: Place; waitedMs: number }
  | { full: Cap; waitedMs: number; retryAfterMs: number; retryCapped: boolean; firstRetryMs: number; ahead: number }
  | { left: true; waitedMs: number }

/** Until `ms` passes, its turn may have come (wakeHeads), or its caller left. */
function waitTurn(t: Ticket, ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); if (t.wake === done) t.wake = undefined; resolve() }
    const timer = setTimeout(done, Math.max(1, ms))
    signal?.addEventListener('abort', done)
    t.wake = done
  })
}

/**
 * Wait in the line for a place, until `waitUntil`. A place is taken in the same step as the count
 * (2026-11-04: the count and the slot were apart by a dial, so 16 calls at once all passed a cap of
 * 2), as a pending run under `jobId`. A place beside a full cap is taken only after a look at the
 * hosts found the cap still full. Refused: the cap, and when to send the call again (turnAt).
 */
export async function waitInLine(c: LineCall, hooks: LineHooks): Promise<LineAnswer> {
  const t0 = Date.now()
  if (c.signal?.aborted) return { left: true, waitedMs: 0 }
  const ticket = join(c)
  const gone = () => c.signal?.aborted === true
  const leftLine = (): LineAnswer => { leave(ticket); return { left: true, waitedMs: Date.now() - t0 } }
  let refreshAt = 0
  let looked = false
  try {
    for (;;) {
      await hooks.recheck()
      if (gone()) return leftLine()
      const place = placeInLine(ticket, c.short, c.quick)
      if (typeof place === 'object' && (place.full === null || looked)) {
        running.set(c.jobId, { taskId: c.taskId, owner: c.owner, host: c.host, until: Date.now() + c.pendingMs, at: Date.now(), pending: true, waitOnly: c.waitOnly, inCall: c.inCall, runMs: c.runMs, ...besideMarks(place) })
        leave(ticket)
        return { place, waitedMs: Date.now() - t0 }
      }
      // The cap that is full: the one that refuses, or the one a place beside would pass.
      const full = typeof place === 'string' ? place : place.full!
      if (Date.now() >= refreshAt) {
        refreshAt = Date.now() + hooks.lookEveryMs
        await hooks.look(full)
        if (gone()) return leftLine()
        looked = true
        continue
      }
      const left = c.waitUntil - Date.now()
      if (left <= 0) {
        const now = Date.now()
        const turn = turnAt(ticket, full, now)
        const retryAfterMs = Math.max(RETRY_AFTER_MIN_MS, turn.at - now)
        const firstRetryMs = Math.min(retryAfterMs, Math.max(FIRST_RETRY_MIN_MS, medianHeldMs() ?? FIRST_RETRY_DEFAULT_MS))
        const before = aheadFor(ticket, full).length
        // Told when to come back: counted in later calls' worst cases until then. Only a relayed
        // call is asked again by its gateway, under its op id: its turn is kept for that ask.
        ticket.toldUntil = now + retryAfterMs
        if (c.relayed && c.callId) ticket.keptUntil = now + RESEND_GAP_MS
        const drop = setTimeout(() => dropExpired(Date.now()), retryAfterMs + 1)
        drop.unref?.()
        wakeHeads()
        return { full, waitedMs: now - t0, retryAfterMs, retryCapped: turn.capped, firstRetryMs, ahead: before }
      }
      await waitTurn(ticket, Math.min(left, hooks.pollMs, Math.max(1, refreshAt - Date.now())), c.signal)
      if (gone()) return leftLine()
    }
  } catch (err) {
    leave(ticket)
    throw err
  }
}

/** Tests: how many tickets the line holds (waiting, or told to come back). */
export function lineLengthForTest(): number {
  return line.length
}

/** Tests: an empty line. */
export function resetLineForTest(): void {
  line.length = 0
}
