/**
 * The bus's boot window (event-bus.ts beginBootWindow): from the boot's start until it is done, every
 * event is kept, and a boot subscriber (one that subscribes with `bootReplay: true`) that comes in that
 * time is handed, before anything new, what it would have got had it been there, in order, once.
 *
 * Why: startServer answers requests before many of its subscribers come (the session runner, Main, the
 * task outbox, the dependency unblock, ...). An event sent to one of them in that moment went to no one
 * (2026-12-12: 6 of 6 sessions started the moment a just-started server answered never ran). Opt-in: a
 * subscriber that starts with a snapshot of its own (a stream a request opens) must get live events
 * only, or it would see what its snapshot holds again.
 *
 * Order: a subscriber's replay starts after its own setup (the rest of the tick it subscribed in), and an
 * event emitted before the replay caught up is not handed to it directly: the replay hands it, after the
 * ones before it. A subscriber that left during the window and comes back gets only what it missed since
 * it left. One that is replaced (subscribed again under its name) gets nothing again.
 *
 * Bounded: at most BOOT_WINDOW_MAX_EVENTS kept, and streaming deltas (`*-delta`) apart, at most
 * BOOT_WINDOW_MAX_DELTAS, so a stream never pushes out a lifecycle event (a session:result). The oldest
 * of a kind goes first, said in the log once, and a replay counts what it lost. The window closes by
 * itself BOOT_WINDOW_MAX_MS after it opened if the boot never says it is done.
 */
import type { BusEvent } from './event-bus.js'
import { log } from '../logging/index.js'

export const BOOT_WINDOW_MAX_EVENTS = 5_000
export const BOOT_WINDOW_MAX_DELTAS = 500
export const BOOT_WINDOW_MAX_MS = 300_000

const isDelta = (event: BusEvent) => event.name.endsWith('-delta')

interface Kept { seq: number; event: BusEvent; delta: boolean }

export class BootWindow {
  private open = false
  /** Kept events in sequence order (a drop can leave a gap in the sequence numbers). */
  private kept: Kept[] = []
  private deltas = 0
  /** The sequence number the next recorded event gets. */
  private nextSeq = 0
  /** Where the window opened, and where each subscriber that left during it left. */
  private startSeq = 0
  private leftAt = new Map<string, number>()
  /** Subscribers catching up: the next sequence number each is handed. */
  private cursors = new Map<string, number>()
  private dropped = { events: 0, deltas: 0 }
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The subscribers there when the last window closed (null while one is open, or before the first). */
  private closedWith: Set<string> | null = null

  begin(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    // A replay of an earlier window still pending (a stop and a start in one tick) ends here.
    this.cursors.clear()
    this.reset()
    this.closedWith = null
    this.open = true
    this.timer = setTimeout(() => {
      if (!this.open) return
      log.bus.warn('the boot window closed by itself: the boot never said it was done', { maxMs: BOOT_WINDOW_MAX_MS })
      this.end()
    }, BOOT_WINDOW_MAX_MS)
    this.timer.unref?.()
  }

  /** The boot is done or stopped; `subscribers` are the names there now. */
  end(subscribers: string[] = []): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.open) {
      this.closedWith = new Set(subscribers)
      log.bus.info('boot window closed', { kept: this.kept.length - this.deltas, keptDeltas: this.deltas, dropped: this.dropped.events, droppedDeltas: this.dropped.deltas, replaying: this.cursors.size })
    }
    this.open = false
    this.leftAt.clear()
    // Replays still under way keep what they need; the rest goes now.
    if (this.cursors.size === 0) this.reset()
  }

  isOpen(): boolean { return this.open }

  /** A boot subscriber that comes after the window closed, and was not there when it did: it missed what the boot sent it. */
  cameAfterClose(name: string): boolean { return !this.open && this.closedWith !== null && !this.closedWith.has(name) }

  /** Whether `name` is still being handed what it missed (an emit must not reach it directly). */
  replaying(name: string): boolean { return this.cursors.has(name) }

  /** Every emit: kept while the window is open, or while a replay still needs what comes next. */
  record(event: BusEvent): void {
    if (!this.open && this.cursors.size === 0) return
    const delta = isDelta(event)
    this.kept.push({ seq: this.nextSeq++, event, delta })
    if (delta && ++this.deltas > BOOT_WINDOW_MAX_DELTAS) this.dropOldest(true)
    else if (!delta && this.kept.length - this.deltas > BOOT_WINDOW_MAX_EVENTS) this.dropOldest(false)
  }

  private dropOldest(delta: boolean): void {
    const i = this.kept.findIndex((k) => k.delta === delta)
    if (i < 0) return
    this.kept.splice(i, 1)
    if (delta) this.deltas--
    const first = delta ? this.dropped.deltas++ === 0 : this.dropped.events++ === 0
    if (first) log.bus.warn('the boot window holds its most events of a kind: the oldest dropped', { kind: delta ? 'delta' : 'event', max: delta ? BOOT_WINDOW_MAX_DELTAS : BOOT_WINDOW_MAX_EVENTS })
  }

  /** A boot subscriber came that was not there: offer it what it missed, after its own setup (`hand` says whether it took one). */
  joined(name: string, hand: (event: BusEvent) => boolean): void {
    if (!this.open) return
    const from = this.leftAt.get(name) ?? this.startSeq
    this.leftAt.delete(name)
    if (from >= this.nextSeq) return
    this.cursors.set(name, from)
    setImmediate(() => this.drain(name, hand))
  }

  /** A subscriber left: if it comes back during the window, it is handed what it missed from here. */
  left(name: string): void {
    this.cursors.delete(name)
    if (this.open) this.leftAt.set(name, this.nextSeq)
    else if (this.cursors.size === 0) this.reset()
  }

  /** The index of the first kept event with a sequence number at or after `seq` (kept.length when none). */
  private at(seq: number): number {
    let lo = 0
    let hi = this.kept.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.kept[mid]!.seq < seq) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  private drain(name: string, hand: (event: BusEvent) => boolean): void {
    let next = this.cursors.get(name)
    if (next === undefined) return
    let handed = 0
    let offered = 0
    let lost = 0
    const names = new Set<string>()
    // Events its handlers emit meanwhile are kept and handed in this same loop, after the earlier ones;
    // one dropped meanwhile (a full window) is skipped, each read finds the next one kept.
    // Bounded: a handler that emits what it gets itself would otherwise feed this loop for ever.
    while (this.cursors.get(name) !== undefined && offered < 2 * (BOOT_WINDOW_MAX_EVENTS + BOOT_WINDOW_MAX_DELTAS)) {
      const i = this.at(next)
      const entry = this.kept[i]
      if (!entry) break
      lost += entry.seq - next
      next = entry.seq + 1
      this.cursors.set(name, next)
      offered++
      let took = false
      try { took = hand(entry.event) } catch (err) {
        log.bus.error('a boot event could not be handed to a subscriber that came late', { subscriber: name, eventName: entry.event.name, error: err instanceof Error ? err.message : String(err) })
      }
      if (!took) continue
      handed++
      if (names.size < 30) names.add(entry.event.name)
    }
    const bounded = offered >= 2 * (BOOT_WINDOW_MAX_EVENTS + BOOT_WINDOW_MAX_DELTAS)
    if (bounded) log.bus.warn('a replay stopped at its bound: a handler kept emitting what it is handed', { subscriber: name, offered, left: this.kept.length - this.at(next) })
    this.cursors.delete(name)
    if (lost) log.bus.warn('a subscriber that came late missed boot events the window had dropped', { subscriber: name, lost })
    // `names`: the kinds it took (its own routing rule picks among what was kept).
    if (handed) log.bus.info('boot events handed to a subscriber that came late', { subscriber: name, events: handed, names: [...names] })
    if (!this.open && this.cursors.size === 0) this.reset()
  }

  private reset(): void {
    this.kept = []
    this.deltas = 0
    this.nextSeq = 0
    this.startSeq = 0
    this.leftAt.clear()
    this.dropped = { events: 0, deltas: 0 }
  }
}
