/**
 * A least-recently-used map with string keys, bounded by its entries and by the characters its keys
 * and string values hold (a few huge texts must not pin megabytes), and `memoByText`, a pure
 * function of one string remembered in one.
 *
 * The one cache of its kind: code highlighting (web/src/utils/code-block.ts), rendered markdown
 * (web/src/utils/markdown.ts) and the row checks a chat makes of every message on every pass
 * (history-turn-window.ts, history-injected-banner.ts, card-tag.ts) all keep theirs here.
 */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();
  private chars = 0;

  constructor(private readonly maxEntries: number, private readonly maxChars = Number.POSITIVE_INFINITY) {}

  get size(): number {
    return this.map.size;
  }

  /** The value, now the most recently used; undefined when absent. */
  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (hit !== undefined) {
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return hit;
  }

  set(key: string, value: V): void {
    const before = this.map.get(key);
    if (before !== undefined) {
      this.chars -= weight(key, before);
      this.map.delete(key);
    }
    // One entry past the whole bound is not held, and pushes out nothing to make room for itself.
    const w = weight(key, value);
    if (w > this.maxChars) return;
    this.map.set(key, value);
    this.chars += w;
    while (this.map.size > this.maxEntries || this.chars > this.maxChars) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.chars -= weight(oldest, this.map.get(oldest)!);
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
    this.chars = 0;
  }
}

/** A string value equal to its key is the same string held once (a text with nothing to take off). */
function weight(key: string, value: unknown): number {
  return key.length + (typeof value === 'string' && value !== key ? value.length : 0);
}

/**
 * `fn`, remembered for the texts it was last asked about. Only for a pure function of the text whose
 * answer nobody changes (a string, a boolean, a number): every caller gets the same value.
 *
 * The bounds suit one page of chats (a few thousand rows): src/lib runs on the server and on every
 * host too, where a memo must not hold megabytes of transcripts. A chat of more rows than
 * `maxEntries`, read top to bottom each pass, gains nothing (each read pushes out the next one).
 * A value that is not a string (a caller outside the types) is answered and never remembered.
 */
export function memoByText<T extends string | boolean | number>(
  fn: (text: string) => T,
  maxEntries = 2_000,
  maxChars = 2_000_000,
): (text: string) => T {
  const cache = new BoundedCache<T>(maxEntries, maxChars);
  return (text: string) => {
    if (typeof text !== 'string') return fn(text);
    const hit = cache.get(text);
    if (hit !== undefined) return hit;
    const value = fn(text);
    cache.set(text, value);
    return value;
  };
}
