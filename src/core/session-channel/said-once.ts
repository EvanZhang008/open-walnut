/**
 * Said once per key (a host and a session, a reason): what keeps the channel's warnings to one line
 * per thing however often a host repeats it (refused-sessions.ts, dropped-records.ts). `everyMs`: a
 * key is said again after this long (none: once per process). Bounded at `max` keys, cleared when
 * full (a flood says some keys twice, never grows without end).
 */
export function saidOnce(max: number, everyMs = Number.POSITIVE_INFINITY) {
  const said = new Map<string, number>()
  return {
    /** Is `key` to be said now (not said within the window)? Marked said when it is. */
    take(key: string, now = Date.now()): boolean {
      const last = said.get(key)
      if (last !== undefined && now - last < everyMs) return false
      if (said.size >= max) said.clear()
      said.set(key, now)
      return true
    },
    clear(): void { said.clear() },
  }
}
