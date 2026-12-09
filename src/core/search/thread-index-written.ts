/**
 * Told after the thread index (thread-search-index.ts) took a write: a node's sync wrote or removed
 * its documents (thread-index.ts syncThreadNodes), the file was deleted (the switch went off), or it
 * was opened empty. The search result memo (core/search.ts) listens and drops the answers that hold
 * thread rows, so a thread opened, changed, closed or removed is found (or gone) on the next search
 * instead of 20 s later. No imports: the memo and the index both load it without a cycle.
 * Guard: tests/core/search/thread-search-result-cache.test.ts.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

export function onThreadIndexWritten(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function noteThreadIndexWritten(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* a listener never fails the write */ }
  }
}
