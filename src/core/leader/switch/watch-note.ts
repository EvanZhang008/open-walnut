/**
 * The automatic takeover's watch, told to the witnesses (docs/reference/leader-switch-hosts.md, "On a phone, with the
 * leader away"). After each round the watch (takeover-watch.ts) leaves its verdict as a switch note under the reserved
 * id WATCH_NOTE_ID at every witness it reaches with no link (ways a and b, switch-notes.ts), so a server the phone
 * reaches while the leader is away (the cloud companion, which keeps a witness) can say what the standby saw
 * (watch-view.ts). Only the verdict: the watch's state, the machine the witnesses name, whether its permission ran out
 * at a majority, how many witnesses answered. Never a key, the config or anything of the home; a note is never trusted
 * for safety and changes nothing the watch judges.
 *
 * When: once the verdict changes, and while it stays the same every WATCH_NOTE_EVERY_MS. Never awaited by the round,
 * one at a time; one no witness took is said once in the log and not tried again before the next change or the next
 * WATCH_NOTE_EVERY_MS. Nothing while the copy's config has the experiment off (notesAccessOf names no witnesses then).
 */
import type { NotesAccess } from './switch-notes.js'
import type { TakeoverReading, TakeoverVerdict } from './takeover.js'
import type { TakeoverWatchStatus } from './takeover-watch.js'
import { WATCH_NOTE_ID, WATCH_WHY_MAX, type SwitchNote } from './witness-wire.js'

/** How often an unchanged verdict is left again (watch-view.ts counts a note older than WATCH_NOTE_STALE_MS as stale). */
export const WATCH_NOTE_EVERY_MS = 5 * 60_000

/** What the watch read in its round, when it read: the answers, and its verdict on them. */
export interface WatchSeen {
  reading: Pick<TakeoverReading, 'answered' | 'of'>
  verdict: Pick<TakeoverVerdict, 'gone' | 'from'>
}

/** The reason a note gives while the takeover is off and the watch reads only to tell it (takeover-watch.ts). */
export const TAKEOVER_OFF_WHY = 'the automatic takeover is off'

/** The note of one round: the status the watch holds, and what it read (`takeoverOff`: it read only for this note). */
export function watchNoteOf(me: string, status: TakeoverWatchStatus, seen: WatchSeen | null, takeoverOff: boolean): Omit<SwitchNote, 'at'> {
  const why = takeoverOff ? TAKEOVER_OFF_WHY : status.why
  const leader = seen?.verdict.from ?? status.leader
  return {
    switchId: WATCH_NOTE_ID, machine: me, step: status.state,
    ...(why ? { why: why.slice(0, WATCH_WHY_MAX) } : {}),
    ...(leader ? { leader } : {}),
    ...(seen ? { gone: seen.verdict.gone, answered: seen.reading.answered, of: seen.reading.of, needed: Math.floor(seen.reading.of / 2) + 1 } : {}),
    ...(status.goneForMs !== undefined && !takeoverOff ? { goneForMs: status.goneForMs } : {}),
  }
}

/** What makes a note new: everything but how long the leader has been gone (that grows each round). */
function changeKey(n: Omit<SwitchNote, 'at'>): string {
  return JSON.stringify([n.step, n.why ?? '', n.leader ?? '', n.gone ?? null, n.answered ?? null, n.of ?? null])
}

export interface WatchNoter {
  /** After a round: leave its note when it is new or due; returns at once (the write runs on its own). */
  leave(status: TakeoverWatchStatus, seen: WatchSeen | null, takeoverOff: boolean): void
  /** Tests: the write under way, if any. */
  pending(): Promise<void> | null
}

export function createWatchNoter(o: {
  me: string
  /** The notes access of the copy (switch-notes.ts notesAccessOf over the copy's home), or null: the experiment off there. */
  access: () => Promise<NotesAccess | null>
  write: (a: NotesAccess, note: Omit<SwitchNote, 'at'>) => Promise<number>
  log: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
  live: () => boolean
  now?: () => number
}): WatchNoter {
  const now = o.now ?? Date.now
  let lastKey = ''
  let lastAt = -Infinity
  let running: Promise<void> | null = null
  const toldFailed = new Set<string>()
  return {
    leave(status, seen, takeoverOff) {
      if (running || !o.live()) return
      const note = watchNoteOf(o.me, status, seen, takeoverOff)
      const key = changeKey(note)
      if (key === lastKey && now() - lastAt < WATCH_NOTE_EVERY_MS) return
      // Counted as left before it is: a note no witness took is not tried again before the next change or the next turn.
      lastKey = key
      lastAt = now()
      running = (async () => {
        const access = await o.access().catch(() => null)
        if (!access || !o.live()) return
        const took = await o.write(access, note).catch(() => 0)
        if (took > 0) { toldFailed.clear(); return }
        if (toldFailed.has(key)) return
        toldFailed.add(key)
        o.log('warn', 'leader takeover: no witness took the watch\'s note; the phone reads the leader as unknown until one does', { state: note.step, witnesses: access.places.length })
      })().finally(() => { running = null })
    },
    pending: () => running,
  }
}
