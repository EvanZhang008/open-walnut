/**
 * One least-recently-read cache with a character budget, an optional entry cap and an idle age, for
 * the caches that hold parsed transcripts (session-history.ts, sessions/host-history-reads.ts,
 * history-window-parsed.ts, history-tail-window.ts). Each had its own Map, its own running total
 * and its own "drop the oldest until it fits" loop, and none of them knew how long an entry had
 * sat unread (2026-11-30: a server 10 minutes old held 128 MB of kept answers and 91 MB of parsed
 * windows, almost all of it read once by a background walker and never again).
 *
 * The entry read last is never dropped by a fit or an idle sweep, whatever its size: the session
 * the user watches is polled, and re-reading one whale per poll costs more than holding it.
 */

export type DropWhy = 'budget' | 'shed' | 'idle';

/** Upper edges of the age buckets a hit is counted in; the last bucket is "older". */
export const HIT_AGE_EDGES_MS = [60_000, 10 * 60_000, 30 * 60_000] as const;

export interface LruStats {
  /** Reads that found their entry, by how long the entry had sat unread (HIT_AGE_EDGES_MS, then older). */
  hitsByAge: number[];
  /** Entries dropped, by why (an explicit delete or a replace is no drop). */
  drops: Record<DropWhy, number>;
}

interface Slot<V> { value: V; chars: number; readAt: number }

export interface BudgetLruOptions<V> {
  /** At most this many entries (fit drops the least recently read past it). */
  maxEntries?: number;
  /** The clock (tests). */
  now?: () => number;
  /** Called for every entry a fit or an idle sweep drops, after it left the cache. */
  onDrop?: (key: string, value: V, why: DropWhy) => void;
  /** Entries a fit for room ('budget') never drops; whoever names them bounds what they hold. */
  stays?: (key: string) => boolean;
}

export class BudgetLru<V> {
  private readonly map = new Map<string, Slot<V>>();
  private held = 0;
  private readonly now: () => number;
  readonly stats: LruStats = { hitsByAge: HIT_AGE_EDGES_MS.map(() => 0).concat(0), drops: { budget: 0, shed: 0, idle: 0 } };

  constructor(private readonly opts: BudgetLruOptions<V> = {}) {
    this.now = opts.now ?? (() => Date.now());
  }

  get size(): number { return this.map.size; }
  /** Characters held, as each entry was counted when it was set. */
  get chars(): number { return this.held; }
  has(key: string): boolean { return this.map.has(key); }
  keys(): string[] { return [...this.map.keys()]; }
  /** The entry read (or set) last. */
  /** The most recently read or set key; walks the Map without copying it. */
  newestKey(): string | undefined {
    let last: string | undefined;
    for (const key of this.map.keys()) last = key;
    return last;
  }

  /** The entry without counting as a read. */
  peek(key: string): V | undefined { return this.map.get(key)?.value; }

  /** The entry, now the most recently read. */
  get(key: string): V | undefined {
    const slot = this.map.get(key);
    if (!slot) return undefined;
    const at = this.now();
    const age = at - slot.readAt;
    let bucket = HIT_AGE_EDGES_MS.findIndex((edge) => age < edge);
    if (bucket < 0) bucket = HIT_AGE_EDGES_MS.length;
    this.stats.hitsByAge[bucket]! += 1;
    slot.readAt = at;
    this.map.delete(key);
    this.map.set(key, slot);
    return slot.value;
  }

  /** Hold `value` as the newest entry, replacing the one under `key`. Drops nothing: call fit(). */
  set(key: string, value: V, chars: number): void {
    this.delete(key);
    this.map.set(key, { value, chars, readAt: this.now() });
    this.held += chars;
  }

  delete(key: string): boolean {
    const slot = this.map.get(key);
    if (!slot) return false;
    this.held -= slot.chars;
    this.map.delete(key);
    return true;
  }

  clear(): void {
    this.map.clear();
    this.held = 0;
  }

  /**
   * Drop the least recently read until the entry cap holds and `chars + reserved` fits `budget`
   * (`reserved`: what another holder sharing the budget keeps). `spare` stays (default: the newest).
   * `first`: entries that go before any other, least recently read first (an answer read once and
   * not again before one a poll reads every few seconds). Returns how many were dropped.
   */
  fit(budget: number, reserved = 0, why: 'budget' | 'shed' = 'budget', spare?: string, first?: (value: V, key: string) => boolean): number {
    const max = this.opts.maxEntries ?? Infinity;
    const stays = why === 'budget' ? this.opts.stays : undefined;
    // The common case (it already fits) costs no copy of the keys.
    if (this.map.size <= max && this.held + reserved <= budget) return 0;
    spare ??= this.newestKey();
    let dropped = 0;
    if (first) {
      for (const key of this.keys()) {
        if (this.map.size <= max && this.held + reserved <= budget) return dropped;
        if (key === spare || stays?.(key) || !first(this.map.get(key)!.value, key)) continue;
        dropped += this.drop(key, why);
      }
    }
    for (const key of this.keys()) {
      if (this.map.size <= max && this.held + reserved <= budget) break;
      if (key === spare || stays?.(key)) continue;
      dropped += this.drop(key, why);
    }
    return dropped;
  }

  /**
   * Drop every entry unread for longer than `idleMs(value, key)`, except `spare` (default: the newest).
   * Returns how many were dropped.
   */
  dropIdle(idleMs: (value: V, key: string) => number, at = this.now(), spare: string | undefined = this.newestKey()): number {
    let dropped = 0;
    for (const [key, slot] of [...this.map]) {
      if (key === spare || at - slot.readAt <= idleMs(slot.value, key)) continue;
      dropped += this.drop(key, 'idle');
    }
    return dropped;
  }

  /** What is held, by a label of the caller's choosing (the memory sample's breakdown). */
  tally(label: (value: V, key: string) => string): Map<string, { entries: number; chars: number }> {
    const out = new Map<string, { entries: number; chars: number }>();
    for (const [key, slot] of this.map) {
      const l = label(slot.value, key);
      const t = out.get(l) ?? { entries: 0, chars: 0 };
      t.entries += 1;
      t.chars += slot.chars;
      out.set(l, t);
    }
    return out;
  }

  private drop(key: string, why: DropWhy): number {
    const slot = this.map.get(key);
    if (!slot) return 0;
    this.delete(key);
    this.stats.drops[why] += 1;
    this.opts.onDrop?.(key, slot.value, why);
    return 1;
  }
}

/** One line for the memory sample: hits by age, then drops by why. */
export function describeLruStats(s: LruStats): string {
  const [a, b, c, d] = s.hitsByAge;
  return `hits<1m=${a} <10m=${b} <30m=${c} older=${d} drops=budget:${s.drops.budget},shed:${s.drops.shed},idle:${s.drops.idle}`;
}
