/**
 * One Walnut server update delta plan per new file and old file, shared by every host that asks for it
 * (walnut-file-delta.ts planDeltaAgainst).
 *
 * After the server's machine wakes, several hosts can reconnect at once on the same old build. If each
 * planned the delta to the new file on its own, the plans would be identical, and each would unpack the
 * whole file and hold several times its size in buffers. A plan depends only on the new file's gz and
 * the old file's block hashes (and whether it is cut into pieces), so hosts asking for the same one
 * wait on one computation, and the result stays PLAN_KEEP_MS for a host that asks just after
 * (at most MAX_KEPT_PLANS, none while memory is short). A plan an upload still holds is shared past
 * that too (while-held.ts): letting it go here would free nothing. A plan against another old file is its own
 * computation, run one after another with every other heavy buffer job (heavy-buffers.ts).
 *
 * A shared plan is read only: its arrays are frozen.
 */
import crypto from 'node:crypto'
import { memoryPressureShedding } from '../core/memory-pressure.js'
import { registerMemoryHolder } from '../core/observability/memory-ledger.js'
import { withHeavyBuffers, type HeavyBufferJob } from '../core/observability/heavy-buffers.js'
import { WhileHeld, type HoldWeakly } from '../lib/while-held.js'
import type { WalnutFileDelta } from './walnut-file-delta.js'

/** How long a finished plan stays for the next host that asks (hosts reconnect over a minute or so after a wake). */
export const PLAN_KEEP_MS = 3 * 60_000
/** The most finished plans kept: one per old build the hosts run, a couple at a time. */
export const MAX_KEPT_PLANS = 2
/** A gz hashed a step at a time, a turn between, so 90 MB never holds the event loop. */
const HASH_STEP_BYTES = 4 * 1024 * 1024

export type ComputeDeltaPlan = (gz: Buffer, baseHashes: readonly string[], opts: { pieces?: boolean; job: HeavyBufferJob }) => Promise<WalnutFileDelta | null>

export interface DeltaPlanShare {
  /** The plan of `gz` against a base with `baseHashes`: computed once for every caller with the same inputs. */
  plan(gz: Buffer, baseHashes: readonly string[], opts?: { pieces?: boolean; gzSha256?: string }): Promise<WalnutFileDelta | null>
  /** Plans computed (not shared) since this share was made. */
  readonly computed: number
  /** Finished plans kept now, and the bytes they hold. */
  kept(): { entries: number; bytes: number }
}

/** The bytes a plan holds: its pieces' gzip members, or its payload. */
export function planBytes(plan: WalnutFileDelta | null): number {
  if (!plan) return 0
  return plan.pieces ? plan.pieces.reduce((n, p) => n + p.gz.length, 0) : plan.payload?.length ?? 0
}

const gzSums = new WeakMap<Buffer, Promise<string>>()
/** The sha256 of `gz`, once per buffer, a step at a time. */
export function gzSha256Of(gz: Buffer): Promise<string> {
  let sum = gzSums.get(gz)
  if (!sum) {
    sum = (async () => {
      const h = crypto.createHash('sha256')
      for (let at = 0; at < gz.length; at += HASH_STEP_BYTES) {
        h.update(gz.subarray(at, at + HASH_STEP_BYTES))
        if (at + HASH_STEP_BYTES < gz.length) await new Promise((resolve) => setImmediate(resolve))
      }
      return h.digest('hex')
    })()
    gzSums.set(gz, sum)
  }
  return sum
}

function freeze(plan: WalnutFileDelta | null): WalnutFileDelta | null {
  if (!plan) return plan
  Object.freeze(plan.changed)
  if (plan.pieces) Object.freeze(plan.pieces)
  return Object.freeze(plan)
}

export function createDeltaPlanShare(o: {
  compute: ComputeDeltaPlan
  now?: () => number
  keepMs?: number
  maxKept?: number
  underPressure?: () => boolean
  /** How a plan in use is found again without holding it (default a WeakRef). */
  weakly?: HoldWeakly
}): DeltaPlanShare {
  const now = o.now ?? Date.now
  const keepMs = o.keepMs ?? PLAN_KEEP_MS
  const maxKept = o.maxKept ?? MAX_KEPT_PLANS
  const underPressure = o.underPressure ?? memoryPressureShedding
  const inFlight = new Map<string, Promise<WalnutFileDelta | null>>()
  /** Finished plans by key, oldest first. */
  const done = new Map<string, { plan: WalnutFileDelta | null; at: number }>()
  const inUse = new WhileHeld<string, WalnutFileDelta>(o.weakly)
  let computed = 0
  const sweep = (): void => {
    const t = now()
    // Memory short now: no kept plan is worth its bytes (a host asking again recomputes it).
    if (underPressure()) done.clear()
    for (const [key, entry] of done) if (t - entry.at >= keepMs) done.delete(key)
    while (done.size > maxKept) done.delete(done.keys().next().value!)
  }
  return {
    async plan(gz, baseHashes, opts = {}) {
      const base = crypto.createHash('sha256').update(baseHashes.join('\n')).digest('hex')
      const key = `${opts.gzSha256 ?? await gzSha256Of(gz)}\n${opts.pieces ? 'pieces' : 'stream'}\n${baseHashes.length}\n${base}`
      sweep()
      const kept = done.get(key)
      if (kept) return kept.plan
      const used = inUse.find(key)
      if (used) return used
      const running = inFlight.get(key)
      if (running) return running
      const started = (async () => {
        try {
          const plan = freeze(await withHeavyBuffers(`delta plan of the walnut file (${baseHashes.length} base blocks)`, gz.length, (job) => {
            computed++
            return o.compute(gz, baseHashes, { pieces: opts.pieces, job })
          }))
          if (plan) inUse.note(key, plan)
          if (!underPressure()) { done.set(key, { plan, at: now() }); sweep() }
          return plan
        } finally {
          inFlight.delete(key)
        }
      })()
      inFlight.set(key, started)
      return started
    },
    get computed() { return computed },
    kept() {
      sweep()
      return { entries: done.size, bytes: [...done.values()].reduce((n, e) => n + planBytes(e.plan), 0) }
    },
  }
}

let shared: DeltaPlanShare | null = null
/** The process's share (planWalnutFileDelta passed in: this module never imports it, so no cycle). */
export function sharedDeltaPlans(compute: ComputeDeltaPlan): DeltaPlanShare {
  if (!shared) {
    const share = createDeltaPlanShare({ compute })
    shared = share
    registerMemoryHolder({ name: 'delta-plan-share.kept', budgetBytes: 160 * 1024 * 1024, read: () => share.kept() })
  }
  return shared
}

/** Tests only: the next sharedDeltaPlans() makes a new share. */
export function _resetSharedDeltaPlansForTesting(): void { shared = null }
