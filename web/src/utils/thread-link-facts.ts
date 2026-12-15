/**
 * What the renderer knows about thread ids written in text (experiment thread_id_links): whether
 * they link at all, and what an earlier click learned about each one. Nothing here asks the server:
 * an id is resolved only on a click (components/org/ThreadLinkOpener.tsx), so a chat that names a
 * hundred ids makes no request until one is clicked. A found id keeps its title (the link's hover)
 * and its holder; an id no thread has is drawn as plain text from then on, and asked again only
 * after MISSING_MS (a thread made a moment later, a lookup that ran on a replica).
 *
 * Dependency-free but for the entity-label store (also dependency-free): the markdown test tier
 * runs this in a bare node env. A change tells every rendered surface through that store's version,
 * which also clears markdown.ts's render cache.
 */
import { noteLinkFactsChanged } from '../stores/entity-label-store';

export interface ThreadFound { node: string; title?: string; closed?: boolean }

const MISSING_MS = 30_000;
let on = false;
const found = new Map<string, ThreadFound>();
const missing = new Map<string, number>();

/** The switch (thread_id_links), set by the app (ThreadLinkOpener.tsx); off, no thread id links. */
export function setThreadLinksOn(next: boolean): void {
  if (on === next) return;
  on = next;
  noteLinkFactsChanged();
}

export function threadLinksOn(): boolean {
  return on;
}

/** What a lookup said: the thread's holder, or null for an id no thread has. */
export function noteThreadLookup(id: string, hit: ThreadFound | null, now = Date.now()): void {
  const before = found.get(id);
  if (hit) {
    missing.delete(id);
    found.set(id, hit);
    if (before && before.title === hit.title && before.node === hit.node && before.closed === hit.closed) return;
  } else {
    const wasMissing = threadIdMissing(id, now);
    found.delete(id);
    missing.set(id, now);
    if (wasMissing) return;
  }
  noteLinkFactsChanged();
}

export function threadFound(id: string): ThreadFound | undefined {
  return found.get(id);
}

/** An id a lookup found no thread for, a short while ago. */
export function threadIdMissing(id: string, now = Date.now()): boolean {
  const at = missing.get(id);
  return at !== undefined && now - at < MISSING_MS;
}

export function resetThreadLinkFactsForTesting(): void {
  on = false;
  found.clear();
  missing.clear();
  noteLinkFactsChanged();
}
