/**
 * Writes of a file kept apart in time: a file asked to be written many times in a row is written
 * at once the first time, then at most once every `gapMs`, the last ask always written (when the
 * gap is up, or by `flush`: the server's stop).
 *
 * Why (2026-12-10): files written whole for every small change were most of what the live server
 * still sent to disk (a 1.2 MB task list 15 to 29 times in ten minutes, a session's 1 MB view for
 * each of its turns). Their readers in the process read memory, so the file only has to be current
 * when the process ends: the caller keeps what it would write and hands it over when asked.
 *
 * The caller's `write(key)` reads what is to be written when it runs, never when it was asked.
 * Writes of one key run one after another. A write that throws is reported (`onError`) and not
 * tried again by itself: the next ask writes, and so does a flush (the stop's), which takes a
 * key whose last write failed as one still waiting.
 */

export interface SpacedWrites<K> {
  /**
   * Ask for a write of `key`: after `settleMs` (or `minWaitMs`) when its last write began `gapMs`
   * ago or more, else when that long has passed. An ask while one waits changes nothing.
   * Returns how long the write it armed waits (0: nothing holds it back, and a caller that must
   * see it done may `flush(key)`), or null when one already waited.
   */
  ask(key: K, minWaitMs?: number): number | null;
  /** A write of `key` was asked for and has not begun. */
  waiting(key: K): boolean;
  /** A write of `key` waits, is under way, or failed with none made since: what it writes must stay readable. */
  busy(key: K): boolean;
  /** Write now what waits (of `key`, or of every key), and wait for the writes under way. Never throws. */
  flush(key?: K): Promise<void>;
  /** Forget a waiting write of `key` (what it would write is gone) and when it was last written. */
  drop(key: K): void;
  /** Forget everything: what waits is not written (tests, a store opened anew). */
  clear(): void;
}

export interface SpacedWritesOptions<K> {
  /** The least time between the starts of two writes of one key; read at each ask. */
  gapMs: number | (() => number);
  /** How long an ask waits before its write even when the gap is up, so a burst is one write (default 0). */
  settleMs?: number;
  write(key: K): Promise<void> | void;
  onError?(key: K, err: unknown): void;
  now?(): number;
}

/** The keys whose last write is remembered: past this the oldest are forgotten (their next write is not held back). */
const LAST_KEPT = 5_000;

export function createSpacedWrites<K>(opts: SpacedWritesOptions<K>): SpacedWrites<K> {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  const lastAt = new Map<K, number>();
  const chains = new Map<K, Promise<void>>();
  /** Keys whose last write threw: a flush writes them again. */
  const failed = new Set<K>();
  const now = opts.now ?? Date.now;
  const gap = (): number => (typeof opts.gapMs === 'function' ? opts.gapMs() : opts.gapMs);

  function begin(key: K): Promise<void> {
    lastAt.delete(key);
    lastAt.set(key, now());
    if (lastAt.size > LAST_KEPT) lastAt.delete(lastAt.keys().next().value as K);
    const run = (chains.get(key) ?? Promise.resolve())
      .then(() => { failed.delete(key); return opts.write(key); })
      .catch((err: unknown) => { failed.add(key); opts.onError?.(key, err); });
    chains.set(key, run);
    void run.then(() => { if (chains.get(key) === run) chains.delete(key); });
    return run;
  }

  return {
    ask(key, minWaitMs = opts.settleMs ?? 0) {
      if (timers.has(key)) return null;
      const last = lastAt.get(key);
      const wait = Math.max(minWaitMs, last === undefined ? 0 : last + gap() - now());
      const timer = setTimeout(() => { timers.delete(key); void begin(key); }, wait);
      timer.unref?.();
      timers.set(key, timer);
      return wait;
    },
    waiting: (key) => timers.has(key),
    busy: (key) => timers.has(key) || chains.has(key) || failed.has(key),
    async flush(key) {
      const keys = key === undefined ? [...new Set([...timers.keys(), ...failed])] : timers.has(key) || failed.has(key) ? [key] : [];
      for (const k of keys) { clearTimeout(timers.get(k)); timers.delete(k); }
      const begun = keys.map(begin);
      await Promise.all(key === undefined ? [...begun, ...chains.values()] : [...begun, chains.get(key)]);
    },
    drop(key) {
      clearTimeout(timers.get(key));
      timers.delete(key);
      lastAt.delete(key);
      failed.delete(key);
    },
    clear() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear(); lastAt.clear(); chains.clear(); failed.clear();
    },
  };
}
