/**
 * When this machine starved this server: the spans in which the event loop's
 * holds read `starved` or `paging` (stall-cause.ts, cause `machine`), so a wait
 * measured on the wall clock can count that time as the machine's.
 *
 * Why (2026-12-12, the send.delivery alarm at 46 s, 43 s and 27 s): the Mac had
 * gone into Low Power Sleep at 1 % battery and woke from hibernation when the
 * charger was attached. For the next two minutes its load average read 97 to
 * 490 on 14 cores, free memory 57 to 208 MB, the data disk 100 % full for a
 * minute, and every loop hold of a second or more (seven of them, 06:13:09 to
 * 06:15:03) read `starved`: the loop thread ran 15 % of the hold. A send's
 * store step (`enqueue.store`) took 8 to 22 s, where it takes milliseconds on
 * the same code at any other time. The loop stall alarms already counted those
 * holds as the machine's (eventloop.stall.machine); the delivery alarm counted
 * the same minutes as Walnut's delivery path.
 *
 * An episode: the holds with a machine verdict, joined into one span when the
 * gap from one to the next is at most STARVED_BRIDGE_MS and no hold in the gap
 * read Walnut's own (a verdict of cause `own`: cpu, gc, off-cpu). Between two
 * starved holds that close, the machine was starved too: only holds of a second
 * or more get a verdict, and in that minute the holds under a second came every
 * two to ten seconds. A hold of Walnut's own in the gap shows the loop ran
 * Walnut's work there, so the gap is not bridged and that wait stays Walnut's
 * (review of 2026-12-12). A lone hold is an episode of its own length, and the
 * time after an episode's last hold is never one (whether it lasted is not
 * known). In normal use a machine verdict comes a few times a day (2026-12-10
 * and 11: six in two days, none within a minute of another), so a bridge never
 * forms there.
 *
 * In memory only: an episode lasts minutes, and a wait that runs across a
 * restart already leaves the restart out (sleep-ledger.ts serverDownIntervals).
 *
 * Leaf module: no imports.
 */

export interface StarvedSpan { start: number; end: number }

/** The longest gap between two starved holds that still reads as one episode. */
export const STARVED_BRIDGE_MS = 60_000
/** Holds kept: an episode makes a handful, a bad hour a few dozen. */
export const STARVED_LEDGER_MAX = 500
/** Holds older than this are dropped: a delivery wait this old is parked or gone. */
export const STARVED_LEDGER_KEEP_MS = 6 * 60 * 60_000

let holds: StarvedSpan[] = []
/** When a hold with a verdict of Walnut's own ended: no bridge crosses one. */
let ownHolds: number[] = []

function keep<T>(list: T[], at: T, endOf: (t: T) => number, now: number): T[] {
  // Holds come in time order: sort only when one did not.
  list.push(at)
  if (list.length > 1 && endOf(list[list.length - 2]!) > endOf(at)) list.sort((a, b) => endOf(a) - endOf(b))
  const keepFrom = now - STARVED_LEDGER_KEEP_MS
  if (list.length > STARVED_LEDGER_MAX || endOf(list[0]!) < keepFrom) return list.filter((h) => endOf(h) >= keepFrom).slice(-STARVED_LEDGER_MAX)
  return list
}

/** A loop hold whose verdict was the machine's, from `start` to `end` (epoch ms). */
export function noteMachineStarvedHold(start: number, end: number, now = Date.now()): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) return
  holds = keep(holds, { start, end }, (h) => h.end, now)
}

/** A loop hold whose verdict was Walnut's own (cpu, gc, off-cpu), ended at `end` (epoch ms). */
export function noteOwnHold(end: number, now = Date.now()): void {
  if (!Number.isFinite(end)) return
  ownHolds = keep(ownHolds, end, (t) => t, now)
}

/** The episodes (holds joined across short gaps with no hold of Walnut's own in them), oldest first. */
export function starvedEpisodes(): StarvedSpan[] {
  const out: StarvedSpan[] = []
  for (const h of [...holds].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    const ownBetween = last ? ownHolds.some((t) => t > last.end && t <= h.start) : false
    if (last && h.start - last.end <= STARVED_BRIDGE_MS && !ownBetween) last.end = Math.max(last.end, h.end)
    else if (last && h.start <= last.end) last.end = Math.max(last.end, h.end)
    else out.push({ start: h.start, end: h.end })
  }
  return out
}

/** The parts of starvation episodes inside `[from, to]`. */
export function machineStarvedIntervals(from: number, to: number): StarvedSpan[] {
  if (!(to > from)) return []
  const out: StarvedSpan[] = []
  for (const e of starvedEpisodes()) {
    const a = Math.max(from, e.start)
    const b = Math.min(to, e.end)
    if (b > a) out.push({ start: a, end: b })
  }
  return out
}

/** Tests only. */
export function _resetMachineStarvedLedgerForTesting(): void {
  holds = []
  ownHolds = []
}
