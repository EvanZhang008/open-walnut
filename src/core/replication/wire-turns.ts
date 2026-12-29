/**
 * Who sends on a host's link now. Every copy of a host rides one stream lane, paced to about 10 KB/s
 * where a relay cuts faster ones (kind.ts PUT_BATCH_BYTES), so a kind of many MB (the Threads: 56 MB is
 * 95 minutes there) would hold back the tasks and sessions a person waits for, and a thread changed
 * meanwhile would wait for all of it. Such a kind goes last (`goesLast`): its puts are small, each waits
 * while a round of any other kind runs on that target, and its round ends after a while: the next one
 * builds the manifest anew, newest first, and asks only for what is still missing.
 */

/** Other kinds hold a put back this long at most: they never stop one that goes last for good. */
export const WIRE_WAIT_MS = 30_000

export interface GoesLast {
  /** A put's size, a larger row alone: how long another kind may have to wait for one in flight. */
  putBytes: number
  /** The puts of one round end after this. */
  roundMs: number
}

const running = new Map<string, number>()
const waiting = new Map<string, Set<() => void>>()

/** `fn`, a round of an ordinary kind on `target`: what goes last waits until it is done. */
export async function onWire<T>(target: string, fn: () => Promise<T>): Promise<T> {
  running.set(target, (running.get(target) ?? 0) + 1)
  try { return await fn() } finally {
    const left = running.get(target)! - 1
    if (left > 0) running.set(target, left)
    else {
      running.delete(target)
      for (const go of waiting.get(target) ?? []) go()
    }
  }
}

function wireFree(target: string): Promise<void> {
  if (!running.has(target)) return Promise.resolve()
  return new Promise((resolve) => {
    const set = waiting.get(target) ?? new Set()
    waiting.set(target, set)
    const go = (): void => { clearTimeout(timer); set.delete(go); if (set.size === 0) waiting.delete(target); resolve() }
    const timer = setTimeout(go, WIRE_WAIT_MS)
    timer.unref?.()
    set.add(go)
  })
}

/** One round's puts of a kind on `target`: `bytes` a put, `turn()` before each one, `over()` after it (the round ends there). */
export interface WireTurns { bytes: number; turn(): Promise<void>; over(): boolean }

export function wireTurns(goesLast: GoesLast | undefined, target: string, putBytes: number): WireTurns {
  if (!goesLast) return { bytes: putBytes, turn: () => Promise.resolve(), over: () => false }
  const from = Date.now()
  return { bytes: goesLast.putBytes, turn: () => wireFree(target), over: () => Date.now() - from >= goesLast.roundMs }
}
