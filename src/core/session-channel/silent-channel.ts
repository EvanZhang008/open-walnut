/**
 * A session channel that is open and carries nothing (leader-side.ts): the leader asked the host for
 * rows it is owed, and no channel frame at all came back on the link. A healthy host answers any
 * ask with frames (the resync's `row` record, live, or the replay it is still sending), and says its
 * hello the moment a link opens, so silence on a link with an ask standing means the link is held
 * somewhere between the two ends. The link is closed and dialed again, with why in the log, and
 * the rows asked on it are asked again once the new link has caught up.
 *
 * 2026-12-17: the Mac woke and linked clouddev at 03:07:46; it asked for one owed row 6 times from
 * 03:08:25 and clouddev ran every resync, yet no channel frame reached the Mac (its memory bursts
 * read channel-in 0) until the whole host link went silent and closed at 03:09:47. The row came at
 * 03:10:08, nearly two minutes late.
 *
 *   pending   from the link's attach (the hello is owed) or the first ask after a frame, until any
 *             frame arrives on the link
 *   stuck     a second ask while pending, at least `minMs` after the pending began, or `ms` with
 *             no frame at all since it began (a timer: no further ask needed)
 *   backoff   each stuck link doubles the next link's bounds, up to MAX_MS; a frame that answers a
 *             pending ask puts them back
 *
 * A host of this build answers every resync with a `resynced` frame (channel.ts READS_RESYNC_ACK),
 * rows it lacks too; an older host answers only with the rows it has, so leader-side.ts lets a row
 * asked again after a stuck link judge no link for a while (`reasked`), never a loop of redials.
 */

/** No channel frame this long after the link opened or an ask: the link is stuck. */
export const SILENT_ASK_MS = 20_000
/** A second ask with no frame since the first, at least this long after it: the link is stuck. */
export const SILENT_ASK_MIN_MS = 5_000
/** The most the bounds grow to after links that were judged stuck one after another. */
export const SILENT_ASK_MAX_MS = 5 * 60_000

export interface SilentStuck {
  why: 'no_hello' | 'asks_unanswered' | 'ask_unanswered'
  /** ms since the pending began. */
  silentMs: number
  /** Asks made while pending. */
  asks: number
  /** The sessions those asks named: asked again on the next link. */
  sids: string[]
}

export interface SilentChannelWatch {
  /** An ask (resync) went on the link. */
  asked(sids: readonly string[]): void
  /** A channel frame arrived on the link. */
  heard(): void
  /** The link closed: nothing more fires. */
  close(): void
}

export interface SilentBounds { ms: number; minMs: number }

/** Per host: how much the bounds have grown (a stuck link doubles them; an answered ask resets them). */
export function silentBackoff(base: SilentBounds = { ms: SILENT_ASK_MS, minMs: SILENT_ASK_MIN_MS }) {
  let strikes = 0
  return {
    bounds(): SilentBounds {
      const k = 2 ** Math.min(strikes, 8)
      return { ms: Math.min(base.ms * k, Math.max(base.ms, SILENT_ASK_MAX_MS)), minMs: Math.min(base.minMs * k, Math.max(base.minMs, SILENT_ASK_MAX_MS)) }
    },
    stuck(): void { strikes++ },
    answered(): void { strikes = 0 },
    get strikes(): number { return strikes },
  }
}

/**
 * Watch one link. `onStuck` runs at most once. `onAnswered`: a frame came while an ask stood (the
 * backoff resets). Pending starts at the attach: the host's hello is the frame it owes first.
 */
export function watchSilentChannel(o: {
  bounds: SilentBounds
  onStuck(stuck: SilentStuck): void
  onAnswered?(): void
  now?: () => number
  after?: (ms: number, fn: () => void) => { cancel(): void }
}): SilentChannelWatch {
  const now = o.now ?? Date.now
  const after = o.after ?? ((ms: number, fn: () => void) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return { cancel: () => clearTimeout(t) }
  })
  let done = false
  let heardAny = false
  let since: number | null = null
  let asks = 0
  const sids = new Set<string>()
  let timer: { cancel(): void } | null = null
  const fire = (why: SilentStuck['why']): void => {
    if (done || since === null) return
    done = true
    timer?.cancel()
    timer = null
    o.onStuck({ why, silentMs: now() - since, asks, sids: [...sids] })
  }
  const begin = (): void => {
    since = now()
    timer = after(o.bounds.ms, () => fire(heardAny ? 'ask_unanswered' : 'no_hello'))
  }
  begin()
  return {
    asked(list) {
      if (done) return
      for (const sid of list) sids.add(sid)
      if (since === null) { asks = 1; begin(); return }
      asks++
      // Two asks in a row with no frame between them (the attach's pending holds no ask of its own).
      if (asks >= 2 && now() - since >= o.bounds.minMs) fire('asks_unanswered')
    },
    heard() {
      if (done) return
      const wasAsked = since !== null && asks > 0
      heardAny = true
      since = null
      asks = 0
      sids.clear()
      timer?.cancel()
      timer = null
      if (wasAsked) o.onAnswered?.()
    },
    close() {
      done = true
      timer?.cancel()
      timer = null
    },
  }
}
