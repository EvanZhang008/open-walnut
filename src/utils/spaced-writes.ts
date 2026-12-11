/**
 * Writes of a file kept apart in time: a file asked to be written many times in a row is written
 * at once the first time (unless its file is younger than the gap, below), then at most once
 * every `gapMs`, the last ask always written (when the gap is up, or by `flush`: the server's
 * stop).
 *
 * Why (2026-12-10): files written whole for every small change were most of what the live server
 * still sent to disk (a 1.2 MB task list 15 to 29 times in ten minutes, a session's 1 MB view for
 * each of its turns). Their readers in the process read memory, so the file only has to be current
 * when the process ends: the caller keeps what it would write and hands it over when asked.
 *
 * A restart does not start the gap anew: a key this process has not written yet counts its gap
 * from when its file was last written (`lastWrittenAt`, the file's own time).
 *
 * Why (2026-12-11): the live server restarts 25 to 47 times a day, and every start wrote each of
 * these files again within seconds of its stop's flush (each working session's 1.2 MB view, the
 * task list, the thread record: 27 MB a start).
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
   * Returns how long the write it armed waits, or null when one already waited. A key this
   * process has not written yet may wait longer than that: its file's own time is read when the
   * wait is up, and holds the write back while the file is younger than the gap. A caller that
   * must see an unheld write done uses `askNow`.
   */
  ask(key: K, minWaitMs?: number): number | null;
  /**
   * Ask for a write of `key` and wait for it when nothing holds it back (no write of it in the
   * last `gapMs`, by this process or in its file's own time); resolves at once when it waits.
   * Never throws.
   */
  askNow(key: K): Promise<void>;
  /** A write of `key` was asked for and has not begun (an `askNow` reading its file's time too). */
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
  /**
   * When `key`'s file was last written (ms, its mtime; undefined when there is none), asked once
   * for a key this process has not written: a file an earlier process wrote less than the gap ago
   * holds the first write back as a write of this process would. `null`: the caller says why its
   * writes take no such time (every ask of it already waits a whole gap, say).
   */
  lastWrittenAt: ((key: K) => Promise<number | undefined>) | null;
  onError?(key: K, err: unknown): void;
  now?(): number;
}

/** The keys whose last write is remembered: past this the oldest are forgotten (their next write is not held back). */
const LAST_KEPT = 5_000;

export function createSpacedWrites<K>(opts: SpacedWritesOptions<K>): SpacedWrites<K> {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  const lastAt = new Map<K, number>();
  /** Keys whose file's own time was asked for (or that this process wrote): asked once each. */
  const known = new Set<K>();
  /** The reads of a file's own time under way: a second asker waits for the same one. */
  const learning = new Map<K, Promise<void>>();
  /** Keys an `askNow` reads the file's time of, by how many: asked for, no wait armed yet. A flush writes them. */
  const asking = new Map<K, number>();
  const chains = new Map<K, Promise<void>>();
  /** Keys whose last write threw: a flush writes them again. */
  const failed = new Set<K>();
  const now = opts.now ?? Date.now;
  const gap = (): number => (typeof opts.gapMs === 'function' ? opts.gapMs() : opts.gapMs);

  function remember(key: K, at: number): void {
    lastAt.delete(key);
    lastAt.set(key, at);
    known.add(key);
    if (lastAt.size > LAST_KEPT) lastAt.delete(lastAt.keys().next().value as K);
    // A key forgotten here is asked about again: its file knows.
    if (known.size > 2 * LAST_KEPT) known.clear();
  }

  /** The file's own time of a key this process has not written, taken once: after it `lastAt` decides. */
  function learn(key: K): Promise<void> | undefined {
    const read = opts.lastWrittenAt;
    if (!read || known.has(key)) return learning.get(key);
    known.add(key);
    let asked: Promise<number | undefined>;
    try { asked = Promise.resolve(read(key)); } catch { asked = Promise.resolve(undefined); }
    const run: Promise<void> = asked.catch(() => undefined).then((at) => {
      // A write of this process meanwhile is the newer fact, and a key dropped meanwhile is another
      // file (this read is no longer the one under way). A file time ahead of the clock counts as now.
      if (at !== undefined && Number.isFinite(at) && !lastAt.has(key) && learning.get(key) === run) remember(key, Math.min(at, now()));
    });
    learning.set(key, run);
    void run.then(() => { if (learning.get(key) === run) learning.delete(key); });
    return run;
  }

  /** The time left before `key` may be written (0: nothing holds it back). */
  const held = (key: K): number => {
    const last = lastAt.get(key);
    return last === undefined ? 0 : Math.max(0, last + gap() - now());
  };

  function arm(key: K, wait: number): void {
    const timer = setTimeout(() => { void due(key, timer); }, wait);
    timer.unref?.();
    timers.set(key, timer);
  }

  /** The wait of `key` is up: written now, unless its file's own time (learned here) still holds it back. */
  async function due(key: K, timer: ReturnType<typeof setTimeout>): Promise<void> {
    const read = learn(key);
    if (read) {
      await read;
      // Flushed, dropped or cleared while the file was read: that decided it.
      if (timers.get(key) !== timer) return;
      const left = held(key);
      if (left > 0) { arm(key, left); return; }
    }
    timers.delete(key);
    void begin(key);
  }

  function begin(key: K): Promise<void> {
    remember(key, now());
    const run = (chains.get(key) ?? Promise.resolve())
      .then(() => { failed.delete(key); return opts.write(key); })
      .catch((err: unknown) => { failed.add(key); opts.onError?.(key, err); });
    chains.set(key, run);
    void run.then(() => { if (chains.get(key) === run) chains.delete(key); });
    return run;
  }

  const writes: SpacedWrites<K> = {
    ask(key, minWaitMs = opts.settleMs ?? 0) {
      if (timers.has(key)) return null;
      const wait = Math.max(minWaitMs, held(key));
      arm(key, wait);
      return wait;
    },
    async askNow(key) {
      const read = learn(key);
      if (read) {
        // The ask stands while the file's time is read: a flush (the stop's) writes it.
        asking.set(key, (asking.get(key) ?? 0) + 1);
        await read;
        const left = asking.get(key);
        // Flushed, dropped or cleared meanwhile: that decided it.
        if (left === undefined) { await chains.get(key); return; }
        if (left > 1) asking.set(key, left - 1); else asking.delete(key);
      }
      if (writes.ask(key) === 0) await writes.flush(key);
    },
    waiting: (key) => timers.has(key) || asking.has(key),
    busy: (key) => timers.has(key) || asking.has(key) || chains.has(key) || failed.has(key),
    async flush(key) {
      const asked = (k: K): boolean => timers.has(k) || failed.has(k) || asking.has(k);
      const keys = key === undefined ? [...new Set([...timers.keys(), ...failed, ...asking.keys()])] : asked(key) ? [key] : [];
      for (const k of keys) { clearTimeout(timers.get(k)); timers.delete(k); asking.delete(k); }
      const begun = keys.map(begin);
      await Promise.all(key === undefined ? [...begun, ...chains.values()] : [...begun, chains.get(key)]);
    },
    drop(key) {
      clearTimeout(timers.get(key));
      timers.delete(key);
      lastAt.delete(key);
      known.delete(key);
      learning.delete(key);
      asking.delete(key);
      failed.delete(key);
    },
    clear() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear(); lastAt.clear(); known.clear(); learning.clear(); asking.clear(); chains.clear(); failed.clear();
    },
  };
  return writes;
}
