/**
 * The line at a full cap of host_copy, host_http and host_mcp: a call waits for a place in the
 * order it came, instead of being refused at once.
 *
 * 2026-12-25: a task sent its screenshots over in batches of 3 to 6 parallel host_copy calls. Each
 * copy took under half a second, yet every call past the second was refused the moment it came
 * (host.busy{cap=copies-task}: 18 refusals in 7 minutes) and its agent had to send it again, though
 * a place freed within the second and the call may wait up to a minute.
 *
 * `take` runs in the same step as the count, so two calls never share one place. When a place frees
 * (freed), the earliest call whose cap has room takes it. host_exec has a line of its own
 * (host-exec-line.ts): its runs live on the hosts, outlast their calls and go beside a full cap.
 * A call refused here has waited already, so a host's gateway does not ask it again (gateway-core.ts
 * BUSY_AGAIN_OPS): it waits behind long work, and its agent is told what holds the places.
 */
import { AsyncResource } from 'node:async_hooks'

export interface PlaceCall<T, C extends string> {
  /** The full cap this call meets now, or null when it may take its place. */
  full: () => C | null
  /** Takes the place: synchronous, and `full` counts it from then on. */
  take: () => T
  /** The longest wait. */
  maxMs: number
  /** Ends when the caller stops waiting: the call leaves the line and never takes a place. */
  gone?: AbortSignal
}

export type PlaceAnswer<T, C extends string> =
  | { taken: T; waitedMs: number }
  | { full: C; waitedMs: number }
  | { left: true; waitedMs: number }

export interface PlaceLine {
  wait<T, C extends string>(call: PlaceCall<T, C>): Promise<PlaceAnswer<T, C>>
  /** A place freed: whoever is first in line for it takes it now. */
  freed(): void
  /** Tests: how many calls wait. */
  length(): number
}

export function placeLine(): PlaceLine {
  /** Each waiting call's own try at its place, in the order they came. */
  const line: Array<() => void> = []
  const freed = (): void => { for (const tryNow of [...line]) tryNow() }

  return {
    freed,
    length: () => line.length,
    wait<T, C extends string>(call: PlaceCall<T, C>): Promise<PlaceAnswer<T, C>> {
      const t0 = Date.now()
      // A place can free with nobody saying so (a deadline passed): the calls ahead look first.
      freed()
      return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let over = false
        const leave = (): void => {
          over = true
          const i = line.indexOf(tryNow)
          if (i >= 0) line.splice(i, 1)
          clearTimeout(timer)
          call.gone?.removeEventListener('abort', onGone)
        }
        const end = (answer: PlaceAnswer<T, C>): void => { leave(); resolve(answer) }
        const waitedMs = (): number => Date.now() - t0
        /** Takes the place when there is one; the full cap otherwise. */
        const look = (): C | null => {
          try {
            const full = call.full()
            if (full === null) end({ taken: call.take(), waitedMs: waitedMs() })
            return full
          } catch (err) {
            leave()
            reject(err)
            return null
          }
        }
        // In this call's own async context: the call that frees a place never lends the next one its marks (person-call.ts).
        const tryNow = AsyncResource.bind((): void => { if (!over) look() })
        const onGone = (): void => end({ left: true, waitedMs: waitedMs() })
        if (call.gone?.aborted) return onGone()
        const full = look()
        if (full === null) return
        if (call.maxMs <= 0) return end({ full, waitedMs: 0 })
        line.push(tryNow)
        call.gone?.addEventListener('abort', onGone)
        timer = setTimeout(() => {
          const still = look()
          if (still !== null) end({ full: still, waitedMs: waitedMs() })
        }, call.maxMs)
      })
    },
  }
}

/** How long a refused call waited, as its refusal says it. */
export function waitedSaid(ms: number): string {
  return ms < 1_000 ? 'and this call had no time to wait' : `and none ended in the ${Math.round(ms / 1000)} s this call waited`
}
