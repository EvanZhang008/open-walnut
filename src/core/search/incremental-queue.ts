export type IncrementalOperation = 'sync' | 'delete';

interface PendingChange {
  generation: number;
  operation: IncrementalOperation;
  /** Goes at the next flush, whatever its ID's cooldown: kept until it is synced. */
  now?: boolean;
}

export interface IncrementalQueueOptions {
  debounceMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Per-ID cooldown: after a successful sync of an ID, further syncs of that
   *  SAME ID are held until the cooldown elapses (they are never dropped — the
   *  latest change flushes once the window opens). Deletes bypass the cooldown.
   *  0 (default) = flush at debounce cadence, the pre-cooldown behavior.
   *
   *  Why: an active session emits session:result every turn; each flush makes
   *  the index worker re-read + re-embed the whole conversation (observed: one
   *  46MB session re-embedded 62×/day with 5GB worker RSS peaks). Search
   *  freshness doesn't need turn-level granularity. */
  minIntervalMs?: number;
  /**
   * With `minIntervalMs`: when an ID this process has not synced was last synced (ms; undefined
   * when never or not known), asked once per ID before its first sync. A restart does not open the
   * cooldown: the live server restarts dozens of times a day, and each start synced every working
   * session again within seconds, whatever the one before it had just written (2026-12-11).
   * A throw reads as not known.
   */
  lastSyncedAt?: (id: string) => number | undefined | Promise<number | undefined>;
  dispatch: (ids: string[]) => Promise<void>;
  onSuccess?: (counts: { synced: number; deleted: number }) => void;
  onError?: (error: unknown, retryInMs: number) => void;
}

/** IDs whose earlier sync time is remembered as asked: past this they are asked about again. */
const ASKED_MAX = 20_000;
/** The earlier sync times are read this many in a row before the loop gives way. */
const LEARN_YIELD_EVERY = 50;

export interface IncrementalQueue {
  /** `now`: this change does not wait for the ID's cooldown (`minIntervalMs`). */
  enqueue: (id: string, operation: IncrementalOperation, opts?: { now?: boolean }) => void;
  flushNow: () => Promise<void>;
  stop: () => Promise<void>;
}

function retryAfterHint(error: unknown): number {
  if (!error || typeof error !== 'object' || !('retryAfterMs' in error)) return 0;
  const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, value)
    : 0;
}

/**
 * Debounce entity changes and retain them until the dispatcher acknowledges the
 * batch. Per-ID generations prevent an older successful batch from deleting a
 * newer event that arrived while the worker was running.
 */
export function createIncrementalQueue(
  options: IncrementalQueueOptions,
): IncrementalQueue {
  const debounceMs = Math.max(0, options.debounceMs ?? 2_000);
  const retryBaseMs = Math.max(0, options.retryBaseMs ?? 1_000);
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? 30_000);
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
  const pending = new Map<string, PendingChange>();
  const lastSyncedAt = new Map<string, number>();
  /** IDs whose earlier sync time was asked for (lastSyncedAt option): once each. */
  const asked = new Set<string>();
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let retryAttempt = 0;
  let retryNotBefore = 0;
  let stopped = false;
  let learning: Promise<void> | null = null;

  function schedule(delayMs: number): void {
    if (stopped || timer || inFlight || pending.size === 0) return;
    const effectiveDelay = Math.max(delayMs, retryNotBefore - Date.now());
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, effectiveDelay);
  }

  /** Cooldown remaining for an ID; 0 = dispatchable now. Deletes always pass —
   *  removing a deleted entity from the index must not wait. */
  function holdMsFor(id: string, change: PendingChange, now: number): number {
    if (minIntervalMs === 0 || change.operation === 'delete' || change.now) return 0;
    const last = lastSyncedAt.get(id);
    if (last === undefined) return 0;
    return Math.max(0, last + minIntervalMs - now);
  }

  /** The earlier sync time of each pending ID this process has not synced, taken once (see the option). */
  async function learnEarlierSyncs(): Promise<void> {
    const read = options.lastSyncedAt;
    if (!read) return;
    if (asked.size > ASKED_MAX) asked.clear();
    let reads = 0;
    for (const [id, change] of [...pending]) {
      if (change.operation === 'delete' || asked.has(id) || lastSyncedAt.has(id)) continue;
      asked.add(id);
      // A read may be synchronous (a row of the index), and a start can have hundreds pending:
      // the loop gives way to the rest of the server every few.
      if (++reads % LEARN_YIELD_EVERY === 0) await new Promise<void>((resolve) => { setImmediate(resolve); });
      let at: number | undefined;
      try { at = await read(id); } catch { at = undefined; }
      // A time ahead of the clock counts as now; a sync of this process meanwhile is the newer fact.
      if (at !== undefined && Number.isFinite(at) && !lastSyncedAt.has(id)) lastSyncedAt.set(id, Math.min(at, Date.now()));
    }
  }

  async function flush(): Promise<void> {
    if (stopped || inFlight || pending.size === 0) {
      await inFlight;
      return;
    }
    if (options.lastSyncedAt && minIntervalMs > 0) {
      if (learning) { await learning; return flush(); }
      learning = learnEarlierSyncs().finally(() => { learning = null; });
      await learning;
      if (stopped || inFlight || pending.size === 0) {
        await inFlight;
        return;
      }
    }

    // Partition by cooldown: dispatch ready IDs now, leave held IDs pending
    // (their latest generation is preserved) and wake when the earliest
    // cooldown expires.
    const now = Date.now();
    const snapshot = new Map<string, PendingChange>();
    let earliestHold = Infinity;
    for (const [id, change] of pending) {
      const hold = holdMsFor(id, change, now);
      if (hold <= 0) snapshot.set(id, change);
      else earliestHold = Math.min(earliestHold, hold);
    }
    if (snapshot.size === 0) {
      if (earliestHold !== Infinity) schedule(earliestHold);
      return;
    }
    let retryDelay = debounceMs;
    const run = (async () => {
      // Yield once so inFlight is assigned before a synchronously throwing
      // dispatcher can reach finally and clear it.
      await Promise.resolve();
      try {
        await options.dispatch([...snapshot.keys()]);
        const syncedAt = Date.now();
        for (const [id, sent] of snapshot) {
          if (sent.operation === 'sync') lastSyncedAt.set(id, syncedAt);
          else lastSyncedAt.delete(id);
          if (pending.get(id)?.generation === sent.generation) {
            pending.delete(id);
          }
        }
        retryAttempt = 0;
        retryNotBefore = 0;
        try {
          options.onSuccess?.({
            synced: [...snapshot.values()]
              .filter((change) => change.operation === 'sync').length,
            deleted: [...snapshot.values()]
              .filter((change) => change.operation === 'delete').length,
          });
        } catch {
          // Observability callbacks must not alter delivery semantics.
        }
      } catch (error) {
        retryAttempt++;
        retryDelay = Math.min(
          retryMaxMs,
          retryBaseMs * (2 ** Math.max(0, retryAttempt - 1)),
        );
        retryDelay = Math.max(retryDelay, retryAfterHint(error));
        retryNotBefore = Date.now() + retryDelay;
        try {
          options.onError?.(error, retryDelay);
        } catch {
          // Observability callbacks must not poison the retry loop.
        }
      } finally {
        inFlight = null;
        if (!stopped && pending.size > 0) schedule(retryDelay);
      }
    })();

    inFlight = run;
    await run;
  }

  return {
    enqueue(id, operation, opts) {
      if (stopped || !id) return;
      const now = opts?.now === true || pending.get(id)?.now === true;
      pending.set(id, {
        generation: ++generation,
        operation,
        ...(now ? { now } : {}),
      });
      if (timer && retryNotBefore > Date.now()) return;
      if (timer) clearTimeout(timer);
      timer = null;
      schedule(debounceMs);
    },
    async flushNow() {
      if (timer) clearTimeout(timer);
      timer = null;
      retryNotBefore = 0;
      await flush();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await inFlight;
      pending.clear();
    },
  };
}
