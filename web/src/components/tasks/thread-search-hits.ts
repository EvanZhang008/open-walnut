/**
 * Thread hits of a search answer (experiment threads_search), one model for every search screen
 * that draws them: the phone search layer's Threads group and the Home task panel's Threads filter.
 * The server sends one row per request of a thread (src/core/search/thread-docs.ts ThreadHit); a
 * screen shows one row per thread, its best ranked request, as the answer orders them.
 */

/** What a search row carries for a thread (`thread` on a row of type `thread`). */
export interface ServerThreadRef {
  node: string;
  threadId: string;
  req?: number;
  messageId?: string;
  /** The thread itself is closed (the thread record's own flag). */
  closed?: boolean;
  /** The matched REQUEST is done, not the thread: another request of it may still be open, so no
   *  row draws it as the thread's state (threadStateWord). */
  done?: boolean;
}

export interface ServerThreadRow {
  type: string;
  title: string;
  snippet?: string;
  thread?: ServerThreadRef;
}

export interface ThreadHitRow {
  /** The task whose Threads hold it. */
  node: string;
  threadId: string;
  /** The request's number on its node (`#57`), absent on a thread written before numbers. */
  req?: number;
  messageId?: string;
  title: string;
  snippet?: string;
  /** The thread is closed: the one state a hit knows of its thread on its own. */
  closed: boolean;
}

/** One row per thread, in the answer's order (its best request first). */
export function threadRowsOf(server: readonly ServerThreadRow[]): ThreadHitRow[] {
  const out: ThreadHitRow[] = [];
  const seen = new Set<string>();
  for (const h of server) {
    const t = h.type === 'thread' ? h.thread : undefined;
    if (!t?.node || !t.threadId) continue;
    const key = `${t.node}/${t.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      node: t.node,
      threadId: t.threadId,
      ...(typeof t.req === 'number' ? { req: t.req } : {}),
      ...(t.messageId ? { messageId: t.messageId } : {}),
      title: h.title,
      ...(h.snippet ? { snippet: h.snippet } : {}),
      closed: !!t.closed,
    });
  }
  return out;
}

/**
 * The one quiet state word a thread row may carry on its own: Closed, else none. A hit is one
 * request of its thread, so the request's own Done is never said as the thread's (2026-12-09
 * review: a thread with one done request and others open read "Done"). A screen that draws the
 * thread's card too says the card's state instead (ThreadSearchRows `states`).
 */
export function threadStateWord(row: Pick<ThreadHitRow, 'closed'>): 'Closed' | undefined {
  return row.closed ? 'Closed' : undefined;
}

/** What separates the parts of a thread row's second line. */
export const THREAD_META_SEP = ' \u00b7 ';

/**
 * A thread row's second line, in parts: `where` is `#n · agent` (either part may be missing),
 * `state` the quiet Closed. Every screen draws these parts joined by THREAD_META_SEP.
 */
export function threadMetaParts(
  row: Pick<ThreadHitRow, 'req' | 'closed'>,
  agentName?: string,
): { where: string; state?: 'Closed' } {
  const where = [typeof row.req === 'number' ? `#${row.req}` : '', agentName ?? ''].filter(Boolean).join(THREAD_META_SEP);
  const state = threadStateWord(row);
  return { where, ...(state ? { state } : {}) };
}

/** The second line as one text: `#n · agent · Closed`, for a screen that draws it as one run of words. */
export function threadMetaLine(row: Pick<ThreadHitRow, 'req' | 'closed'>, agentName?: string): string {
  const { where, state } = threadMetaParts(row, agentName);
  return [where, state ?? ''].filter(Boolean).join(THREAD_META_SEP);
}

/** Thread rows a screen shows: one screen of them (api/thread-search.ts asks for a few request rows each). */
export const THREAD_ROWS_SHOWN = 20;

/**
 * Whether a screen showing `shown` threads may say more match ("20+", "Showing the first 20"): only
 * a full screen of them, and only when the answer was `cut` (more threads than a screen, or the
 * server's page of request rows was full). One thread's requests filling that page say nothing of
 * other threads, so a screen short of full says its count as it is (2026-12-09 review: one thread
 * filled the page and the head line read "1+ threads"). The one rule Home, the phone and an agent's
 * Threads view all count by (searchThreadRows, keepListedHere, foundThreadsLabel).
 */
export function moreThreadsThanShown(shown: number, cut: boolean): boolean {
  return cut && shown >= THREAD_ROWS_SHOWN;
}

/**
 * The number of threads a search found, as a screen says it: "20+" when a full screen shows and more
 * may match (moreThreadsThanShown). Not a node's thread count (core/org/thread-view.ts counts those).
 */
export function foundThreadsLabel(count: number, more: boolean): string {
  return moreThreadsThanShown(count, more) ? `${count}+` : String(count);
}

/** The same said with what it counts ("1 thread", "3 threads", "20+ threads"): Home's row tail and a Threads view's hits. */
export function foundThreadsWords(count: number, more: boolean): string {
  return `${foundThreadsLabel(count, more)} ${count === 1 ? 'thread' : 'threads'}`;
}

/** The words of a search a row marks where they appear (HighlightedTitle marks the whole phrase first). */
export function matchWordsOf(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter((w) => w.length >= 2))];
}

/** One key per thread across agents: `<node>/<thread>`. */
export const threadHitKey = (row: Pick<ThreadHitRow, 'node' | 'threadId'>): string => `${row.node}/${row.threadId}`;
