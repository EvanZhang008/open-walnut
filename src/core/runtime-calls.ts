/**
 * The runtime calls Walnut itself makes on the loop thread, timed for the blocking-call ledger
 * (blocking-calls.ts): a full collection it asks for (observability/gc-nudge.ts) and a walk of the
 * heap by type (observability/memory-ledger.ts). Neither is SQLite or a child start, so the ledger
 * saw neither, and a stall they made named no call.
 *
 * A leaf module: the ledger installs its sink here (installBlockingCallTiming), so the callers
 * import nothing of the ledger's. With no sink the call costs one null check.
 */
import { performance } from 'node:perf_hooks'

/** What the ledger does with one timed runtime call. */
export type RuntimeCallSink = (what: string, start: number, ms: number) => void

let sink: RuntimeCallSink | null = null

export function setRuntimeCallSink(next: RuntimeCallSink | null): void {
  sink = next
}

/** Run `call` (a runtime call of the loop thread, named `what`) and tell the ledger how long it held the thread. */
export function timeRuntimeCall<T>(what: string, call: () => T): T {
  const to = sink
  if (!to) return call()
  const start = performance.now()
  try {
    return call()
  } finally {
    try { to(what, start, performance.now() - start) } catch { /* timing never changes the call's result */ }
  }
}
