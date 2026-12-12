/**
 * The bus's boot window (event-bus.ts beginBootWindow): from the boot's start until it is done, every
 * event is kept, and a subscriber that comes in that time is handed, before anything new, what it would
 * have got had it been there, in order, once.
 *
 * Why: startServer answers requests before many of its subscribers come (the session runner, Main, the
 * task outbox, the dependency unblock, ...). An event sent to one of them in that moment went to no one
 * (2026-12-12: 6 of 6 sessions started the moment a just-started server answered never ran).
 *
 * Order: a subscriber's replay starts after its own setup (the rest of the tick it subscribed in), and an
 * event emitted before the replay caught up is not handed to it directly: the replay hands it, after the
 * ones before it. A subscriber that left during the window and comes back gets only what it missed since
 * it left. One that is replaced (subscribed again under its name) gets nothing again.
 *
 * Bounded: at most BOOT_WINDOW_MAX_EVENTS kept (the oldest dropped first, said in the log once), and the
 * window closes by itself BOOT_WINDOW_MAX_MS after it opened if the boot never says it is done.
 */
import type { BusEvent } from './event-bus.js'
import { log } from '../logging/index.js'

export const BOOT_WINDOW_MAX_EVENTS = 5_000
export const BOOT_WINDOW_MAX_MS = 300_000

export class BootWindow {
  private open = false
  private kept: BusEvent[] = []
  /** The sequence number of kept[0]; the next event recorded gets base + kept.length. */
  private base = 0
  /** Where the window opened, and where each subscriber that left during it left. */
  private startSeq = 0
  private leftAt = new Map<string, number>()
  /** Subscribers catching up: the next sequence number each is handed. */
  private cursors = new Map<string, number>()
  private droppedSaid = false
  private timer: ReturnType<typeof setTimeout> | null = null

  begin(): void {
    // A replay of an earlier window still pending (a stop and a start in one tick) ends here.
    this.cursors.clear()
    this.reset()
    this.open = true
    this.timer = setTimeout(() => {
      if (!this.open) return
      log.bus.warn('the boot window closed by itself: the boot never said it was done', { maxMs: BOOT_WINDOW_MAX_MS })
      this.end()
    }, BOOT_WINDOW_MAX_MS)
    this.timer.unref?.()
  }

  end(): void {
    this.open = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.leftAt.clear()
    // Replays still under way keep what they need; the rest goes now.
    if (this.cursors.size === 0) this.reset()
  }

  isOpen(): boolean { return this.open }

  /** Whether `name` is still being handed what it missed (an emit must not reach it directly). */
  replaying(name: string): boolean { return this.cursors.has(name) }

  /** Every emit: kept while the window is open, or while a replay still needs what comes next. */
  record(event: BusEvent): void {
    if (!this.open && this.cursors.size === 0) return
    this.kept.push(event)
    if (this.kept.length > BOOT_WINDOW_MAX_EVENTS) {
      this.kept.shift()
      this.base++
      if (!this.droppedSaid) {
        this.droppedSaid = true
        log.bus.warn('the boot window holds its most events: the oldest dropped', { max: BOOT_WINDOW_MAX_EVENTS })
      }
    }
  }

  /** A subscriber came that was not there: offer it what it missed, after its own setup (`hand` says whether it took one). */
  joined(name: string, hand: (event: BusEvent) => boolean): void {
    if (!this.open) return
    const from = this.leftAt.get(name) ?? this.startSeq
    this.leftAt.delete(name)
    if (from >= this.base + this.kept.length) return
    this.cursors.set(name, from)
    setImmediate(() => this.drain(name, hand))
  }

  /** A subscriber left: if it comes back during the window, it is handed what it missed from here. */
  left(name: string): void {
    this.cursors.delete(name)
    if (this.open) this.leftAt.set(name, this.base + this.kept.length)
    else if (this.cursors.size === 0) this.reset()
  }

  private drain(name: string, hand: (event: BusEvent) => boolean): void {
    let next = this.cursors.get(name)
    if (next === undefined) return
    let handed = 0
    let offered = 0
    const names = new Set<string>()
    if (next < this.base) {
      log.bus.warn('a subscriber missed boot events the window had dropped', { subscriber: name, lost: this.base - next })
      next = this.base
    }
    // Events its handlers emit meanwhile are kept and handed in this same loop, after the earlier ones.
    // Bounded: a handler that emits what it gets itself would otherwise feed this loop for ever.
    while (this.cursors.get(name) !== undefined && next < this.base + this.kept.length && offered < 2 * BOOT_WINDOW_MAX_EVENTS) {
      const event = this.kept[next - this.base]!
      next++
      this.cursors.set(name, next)
      offered++
      if (!hand(event)) continue
      handed++
      if (names.size < 30) names.add(event.name)
    }
    this.cursors.delete(name)
    // `names`: the kinds it took (its own routing rule picks among what was kept).
    if (handed) log.bus.info('boot events handed to a subscriber that came late', { subscriber: name, events: handed, names: [...names] })
    if (!this.open && this.cursors.size === 0) this.reset()
  }

  private reset(): void {
    this.kept = []
    this.base = 0
    this.startSeq = 0
    this.leftAt.clear()
    this.droppedSaid = false
  }
}
