/**
 * One watch of the other machine, asked again and again (real-world.ts: the Mac's production watch and dialog watch). A watch that
 * cannot be read is no watch: after `maxFails` failed reads in a row (an error, or no answer in `limitMs`) `lost` is called, once, and
 * the polling ends. A read under way is never doubled by the next one.
 */
export interface WatchPoll<T> {
  everyMs: number
  /** How long one read may take before it counts as failed. */
  limitMs: number
  maxFails: number
  read: () => Promise<T>
  on: (v: T) => void
  lost: (lastError: string) => void
}
/** Start it; the returned function ends it. */
export function pollWatch<T>(o: WatchPoll<T>): () => void {
  let fails = 0
  let busy = false
  let over = false
  const stop = () => { over = true; clearInterval(timer) }
  const once = async () => {
    if (busy || over) return
    busy = true
    let limit: ReturnType<typeof setTimeout> | undefined
    try {
      const v = await Promise.race([o.read(), new Promise<never>((_, rej) => { limit = setTimeout(() => rej(new Error(`no answer in ${o.limitMs / 1000} s`)), o.limitMs) })])
      if (over) return
      fails = 0
      o.on(v)
    } catch (err) {
      if (!over && ++fails >= o.maxFails) { stop(); o.lost(err instanceof Error ? err.message : String(err)) }
    } finally { clearTimeout(limit); busy = false }
  }
  const timer = setInterval(() => { void once() }, o.everyMs)
  timer.unref?.()
  return stop
}
